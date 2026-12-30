import { ApiError } from '@civicpulse/shared';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { generateKeyPair, jwtVerify, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import { staffAssignments, users } from '../src/db/schema.js';
import {
  createDbAuthUserLoader,
  extractBearerToken,
  type AuthUser,
  type TokenVerifier,
} from '../src/plugins/auth.js';
import { AppError } from '../src/plugins/errorHandler.js';
import { assertIssueInScope, isIssueInScope, type ScopedIssue } from '../src/plugins/rbac.js';
import { buildServer } from '../src/server.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;
const TEST_ISSUER = 'http://127.0.0.1:54321/auth/v1';

const WARD_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WARD_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DEPT_ROADS = '11111111-1111-4111-8111-111111111111';
const DEPT_SWM = '22222222-2222-4222-8222-222222222222';

const FIXTURE_USERS: Record<string, AuthUser> = {
  '00000000-0000-4000-8000-000000000001': {
    id: '00000000-0000-4000-8000-000000000001',
    displayName: 'Citizen Consented',
    role: 'citizen',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: new Date('2026-12-30T00:00:00Z'),
    consentVersion: 'v1',
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
  '00000000-0000-4000-8000-000000000002': {
    id: '00000000-0000-4000-8000-000000000002',
    displayName: 'Citizen No Consent',
    role: 'citizen',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
  '00000000-0000-4000-8000-000000000003': {
    id: '00000000-0000-4000-8000-000000000003',
    displayName: 'Suspended User',
    role: 'citizen',
    isModerator: false,
    isSuspended: true,
    consentAcceptedAt: new Date('2026-12-30T00:00:00Z'),
    consentVersion: 'v1',
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
  '00000000-0000-4000-8000-000000000004': {
    id: '00000000-0000-4000-8000-000000000004',
    displayName: 'Citizen Moderator',
    role: 'citizen',
    isModerator: true,
    isSuspended: false,
    consentAcceptedAt: new Date('2026-12-30T00:00:00Z'),
    consentVersion: 'v1',
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
  '00000000-0000-4000-8000-000000000005': {
    id: '00000000-0000-4000-8000-000000000005',
    displayName: 'Field Staff',
    role: 'field_staff',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [{ wardId: WARD_A, departmentId: DEPT_ROADS }],
  },
  '00000000-0000-4000-8000-000000000006': {
    id: '00000000-0000-4000-8000-000000000006',
    displayName: 'Ward Officer Scoped',
    role: 'ward_officer',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [{ wardId: WARD_A, departmentId: DEPT_ROADS }],
  },
  '00000000-0000-4000-8000-000000000007': {
    id: '00000000-0000-4000-8000-000000000007',
    displayName: 'Ward Officer All Depts',
    role: 'ward_officer',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [{ wardId: WARD_A, departmentId: null }],
  },
  '00000000-0000-4000-8000-000000000008': {
    id: '00000000-0000-4000-8000-000000000008',
    displayName: 'Dept Head Ward Scoped',
    role: 'dept_head',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [{ wardId: WARD_A, departmentId: DEPT_ROADS }],
  },
  '00000000-0000-4000-8000-000000000009': {
    id: '00000000-0000-4000-8000-000000000009',
    displayName: 'Dept Head Global',
    role: 'dept_head',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [{ wardId: null, departmentId: DEPT_ROADS }],
  },
  '00000000-0000-4000-8000-000000000010': {
    id: '00000000-0000-4000-8000-000000000010',
    displayName: 'Super Admin',
    role: 'super_admin',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
};

const USER_IDS = {
  citizen: '00000000-0000-4000-8000-000000000001',
  noConsent: '00000000-0000-4000-8000-000000000002',
  suspended: '00000000-0000-4000-8000-000000000003',
  moderator: '00000000-0000-4000-8000-000000000004',
  fieldStaff: '00000000-0000-4000-8000-000000000005',
  wardOfficerScoped: '00000000-0000-4000-8000-000000000006',
  wardOfficerAllDepts: '00000000-0000-4000-8000-000000000007',
  deptHeadWard: '00000000-0000-4000-8000-000000000008',
  deptHeadGlobal: '00000000-0000-4000-8000-000000000009',
  superAdmin: '00000000-0000-4000-8000-000000000010',
} as const;

const ISSUES: Record<string, ScopedIssue> = {
  wardARoadsUnassigned: { wardId: WARD_A, departmentId: DEPT_ROADS, assignedTo: null },
  wardARoadsAssignedField: {
    wardId: WARD_A,
    departmentId: DEPT_ROADS,
    assignedTo: USER_IDS.fieldStaff,
  },
  wardASwm: { wardId: WARD_A, departmentId: DEPT_SWM, assignedTo: null },
  wardBRoads: { wardId: WARD_B, departmentId: DEPT_ROADS, assignedTo: null },
  wardAUnrouted: { wardId: WARD_A, departmentId: null, assignedTo: null },
  wardBUnrouted: { wardId: WARD_B, departmentId: null, assignedTo: null },
};

describe('auth header parsing', () => {
  it('returns null when header is absent and rejects malformed headers', () => {
    expect(extractBearerToken(undefined)).toBeNull();
    expect(extractBearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    expect(() => extractBearerToken('')).toThrow(AppError);
    expect(() => extractBearerToken('Basic abc123')).toThrow(AppError);
    expect(() => extractBearerToken('Bearer')).toThrow(AppError);
    expect(() => extractBearerToken('Bearer a b')).toThrow(AppError);
  });
});

describe('auth & RBAC matrix tests (ES256 signed JWT, mocked DB)', () => {
  let signJwt: (
    sub: string,
    options?: { expired?: boolean; extraClaims?: Record<string, unknown> },
  ) => Promise<string>;
  let verifyToken: TokenVerifier;
  let wrongKeyToken: string;

  beforeAll(async () => {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const wrongKey = await generateKeyPair('ES256');

    signJwt = async (sub, opts) => {
      const builder = new SignJWT(opts?.extraClaims ?? {})
        .setProtectedHeader({ alg: 'ES256' })
        .setSubject(sub)
        .setIssuer(TEST_ISSUER)
        .setAudience('authenticated')
        .setIssuedAt();
      if (opts?.expired) {
        builder.setExpirationTime(Math.floor(Date.now() / 1000) - 60);
      } else {
        builder.setExpirationTime('1h');
      }
      return builder.sign(privateKey);
    };

    wrongKeyToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'ES256' })
      .setSubject(USER_IDS.citizen)
      .setIssuer(TEST_ISSUER)
      .setAudience('authenticated')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(wrongKey.privateKey);

    verifyToken = async (token: string) => {
      try {
        const { payload } = await jwtVerify(token, publicKey, {
          issuer: TEST_ISSUER,
          audience: 'authenticated',
        });
        if (typeof payload.sub !== 'string') {
          throw AppError.unauthorized('Invalid token subject', 'INVALID_TOKEN');
        }
        return { sub: payload.sub };
      } catch (err) {
        if (err instanceof AppError) {
          throw err;
        }
        throw AppError.unauthorized('Invalid or expired token', 'INVALID_TOKEN');
      }
    };
  });

  async function makeTestServer() {
    return buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken,
        loadUser: async (id) => FIXTURE_USERS[id] ?? null,
      },
      registerTestRoutes: (v1, guards) => {
        v1.get('/test/optional', { preHandler: [guards.optionalAuth] }, async (req) => ({
          userId: req.authUser?.id ?? null,
        }));
        v1.get('/test/protected', { preHandler: [guards.requireAuth] }, async (req) => ({
          userId: req.authUser?.id,
          role: req.authUser?.role,
        }));
        v1.post(
          '/test/citizen-write',
          { preHandler: [guards.requireRole('citizen'), guards.requireConsent] },
          async () => ({ ok: true }),
        );
        v1.get(
          '/test/officer',
          { preHandler: [guards.requireRole('ward_officer', 'dept_head', 'super_admin')] },
          async () => ({ ok: true }),
        );
        v1.get('/test/moderation', { preHandler: [guards.requireModerator] }, async () => ({
          ok: true,
        }));
        v1.get('/test/admin', { preHandler: [guards.requireRole('super_admin')] }, async () => ({
          ok: true,
        }));
        v1.get<{ Params: { key: string }; Querystring: { allowUnrouted?: string } }>(
          '/test/scoped/:key',
          { preHandler: [guards.requireAuth] },
          async (req) => {
            const issue = ISSUES[req.params.key];
            if (!issue || !req.authUser) {
              throw AppError.notFound('Issue not found');
            }
            const allowUnrouted = req.query.allowUnrouted !== 'false';
            assertIssueInScope(req.authUser, issue, { allowUnrouted });
            return { ok: true };
          },
        );
      },
    });
  }

  it('handles anonymous, invalid, expired, and unknown-user JWT cases', async () => {
    const app = await makeTestServer();
    try {
      const optAnon = await app.inject({ method: 'GET', url: '/api/v1/test/optional' });
      expect(optAnon.statusCode).toBe(200);
      expect(optAnon.json()).toEqual({ userId: null });

      const optInvalid = await app.inject({
        method: 'GET',
        url: '/api/v1/test/optional',
        headers: { authorization: `Bearer ${wrongKeyToken}` },
      });
      expect(optInvalid.statusCode).toBe(401);
      expect(ApiError.parse(optInvalid.json()).error.code).toBe('INVALID_TOKEN');

      const protAnon = await app.inject({ method: 'GET', url: '/api/v1/test/protected' });
      expect(protAnon.statusCode).toBe(401);
      expect(ApiError.parse(protAnon.json()).error.code).toBe('UNAUTHORIZED');

      const expiredToken = await signJwt(USER_IDS.citizen, { expired: true });
      const protExpired = await app.inject({
        method: 'GET',
        url: '/api/v1/test/protected',
        headers: { authorization: `Bearer ${expiredToken}` },
      });
      expect(protExpired.statusCode).toBe(401);

      const protBadSig = await app.inject({
        method: 'GET',
        url: '/api/v1/test/protected',
        headers: { authorization: `Bearer ${wrongKeyToken}` },
      });
      expect(protBadSig.statusCode).toBe(401);

      const missingUserToken = await signJwt('00000000-0000-4000-8000-999999999999');
      const protMissing = await app.inject({
        method: 'GET',
        url: '/api/v1/test/protected',
        headers: { authorization: `Bearer ${missingUserToken}` },
      });
      expect(protMissing.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('ignores spoofed role, moderator, and scope claims inside JWT (DB always wins)', async () => {
    const app = await makeTestServer();
    try {
      const spoofed = await signJwt(USER_IDS.citizen, {
        extraClaims: {
          role: 'super_admin',
          is_moderator: true,
          ward_id: WARD_A,
          department_id: DEPT_ROADS,
        },
      });
      const headers = { authorization: `Bearer ${spoofed}` };

      const profileRes = await app.inject({ method: 'GET', url: '/api/v1/test/protected', headers });
      expect(profileRes.statusCode).toBe(200);
      expect(profileRes.json()).toEqual({ userId: USER_IDS.citizen, role: 'citizen' });

      const adminRes = await app.inject({ method: 'GET', url: '/api/v1/test/admin', headers });
      expect(adminRes.statusCode).toBe(403);

      const modRes = await app.inject({ method: 'GET', url: '/api/v1/test/moderation', headers });
      expect(modRes.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('rejects suspended users with 403 and unconsented citizens with 422', async () => {
    const app = await makeTestServer();
    try {
      const suspendedToken = await signJwt(USER_IDS.suspended);
      const suspProt = await app.inject({
        method: 'GET',
        url: '/api/v1/test/protected',
        headers: { authorization: `Bearer ${suspendedToken}` },
      });
      expect(suspProt.statusCode).toBe(403);
      expect(ApiError.parse(suspProt.json()).error.code).toBe('ACCOUNT_SUSPENDED');

      const suspOpt = await app.inject({
        method: 'GET',
        url: '/api/v1/test/optional',
        headers: { authorization: `Bearer ${suspendedToken}` },
      });
      expect(suspOpt.statusCode).toBe(403);

      const noConsentToken = await signJwt(USER_IDS.noConsent);
      const noConsentRes = await app.inject({
        method: 'POST',
        url: '/api/v1/test/citizen-write',
        headers: { authorization: `Bearer ${noConsentToken}` },
      });
      expect(noConsentRes.statusCode).toBe(422);
      expect(ApiError.parse(noConsentRes.json()).error.code).toBe('CONSENT_REQUIRED');

      const consentedToken = await signJwt(USER_IDS.citizen);
      const okRes = await app.inject({
        method: 'POST',
        url: '/api/v1/test/citizen-write',
        headers: { authorization: `Bearer ${consentedToken}` },
      });
      expect(okRes.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it('enforces role matrix (allowed and wrong-role 403)', async () => {
    const app = await makeTestServer();
    try {
      const roleCases: Array<{
        userId: string;
        route: string;
        method?: 'GET' | 'POST';
        expected: number;
      }> = [
        { userId: USER_IDS.citizen, route: '/api/v1/test/officer', expected: 403 },
        { userId: USER_IDS.citizen, route: '/api/v1/test/admin', expected: 403 },
        { userId: USER_IDS.citizen, route: '/api/v1/test/moderation', expected: 403 },
        { userId: USER_IDS.moderator, route: '/api/v1/test/moderation', expected: 200 },
        { userId: USER_IDS.moderator, route: '/api/v1/test/officer', expected: 403 },
        {
          userId: USER_IDS.wardOfficerScoped,
          route: '/api/v1/test/citizen-write',
          method: 'POST',
          expected: 403,
        },
        { userId: USER_IDS.wardOfficerScoped, route: '/api/v1/test/officer', expected: 200 },
        { userId: USER_IDS.wardOfficerScoped, route: '/api/v1/test/admin', expected: 403 },
        { userId: USER_IDS.fieldStaff, route: '/api/v1/test/officer', expected: 403 },
        { userId: USER_IDS.deptHeadWard, route: '/api/v1/test/officer', expected: 200 },
        { userId: USER_IDS.deptHeadWard, route: '/api/v1/test/admin', expected: 403 },
        { userId: USER_IDS.superAdmin, route: '/api/v1/test/officer', expected: 200 },
        { userId: USER_IDS.superAdmin, route: '/api/v1/test/moderation', expected: 200 },
        { userId: USER_IDS.superAdmin, route: '/api/v1/test/admin', expected: 200 },
      ];

      for (const tc of roleCases) {
        const token = await signJwt(tc.userId);
        const res = await app.inject({
          method: tc.method ?? 'GET',
          url: tc.route,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode, `${tc.userId} ${tc.route}`).toBe(tc.expected);
      }
    } finally {
      await app.close();
    }
  });

  it('enforces jurisdiction scope matrix (returns 404 for out-of-scope, never 403)', async () => {
    const app = await makeTestServer();
    try {
      const scopeCases: Array<{
        label: string;
        userId: string;
        issueKey: string;
        allowUnrouted?: boolean;
        expected: 200 | 404;
      }> = [
        // citizen never in staff scope
        { label: 'citizen', userId: USER_IDS.citizen, issueKey: 'wardARoadsUnassigned', expected: 404 },

        // field_staff: only assigned issues, never unrouted
        {
          label: 'field_staff assigned',
          userId: USER_IDS.fieldStaff,
          issueKey: 'wardARoadsAssignedField',
          expected: 200,
        },
        {
          label: 'field_staff unassigned',
          userId: USER_IDS.fieldStaff,
          issueKey: 'wardARoadsUnassigned',
          expected: 404,
        },
        {
          label: 'field_staff unrouted',
          userId: USER_IDS.fieldStaff,
          issueKey: 'wardAUnrouted',
          expected: 404,
        },

        // ward_officer (ward A, ROADS)
        {
          label: 'ward_officer in scope',
          userId: USER_IDS.wardOfficerScoped,
          issueKey: 'wardARoadsUnassigned',
          expected: 200,
        },
        {
          label: 'ward_officer wrong dept',
          userId: USER_IDS.wardOfficerScoped,
          issueKey: 'wardASwm',
          expected: 404,
        },
        {
          label: 'ward_officer wrong ward',
          userId: USER_IDS.wardOfficerScoped,
          issueKey: 'wardBRoads',
          expected: 404,
        },
        {
          label: 'ward_officer cannot access unrouted',
          userId: USER_IDS.wardOfficerScoped,
          issueKey: 'wardAUnrouted',
          expected: 404,
        },

        // ward_officer (ward A, department_id = NULL => all departments in ward A, still no unrouted)
        {
          label: 'ward_officer all depts SWM',
          userId: USER_IDS.wardOfficerAllDepts,
          issueKey: 'wardASwm',
          expected: 200,
        },
        {
          label: 'ward_officer all depts wrong ward',
          userId: USER_IDS.wardOfficerAllDepts,
          issueKey: 'wardBRoads',
          expected: 404,
        },
        {
          label: 'ward_officer all depts no unrouted',
          userId: USER_IDS.wardOfficerAllDepts,
          issueKey: 'wardAUnrouted',
          expected: 404,
        },

        // dept_head (ward A, ROADS)
        {
          label: 'dept_head ward in scope',
          userId: USER_IDS.deptHeadWard,
          issueKey: 'wardARoadsUnassigned',
          expected: 200,
        },
        {
          label: 'dept_head ward wrong dept',
          userId: USER_IDS.deptHeadWard,
          issueKey: 'wardASwm',
          expected: 404,
        },
        {
          label: 'dept_head ward wrong ward',
          userId: USER_IDS.deptHeadWard,
          issueKey: 'wardBRoads',
          expected: 404,
        },
        {
          label: 'dept_head ward unrouted same ward',
          userId: USER_IDS.deptHeadWard,
          issueKey: 'wardAUnrouted',
          expected: 200,
        },
        {
          label: 'dept_head ward unrouted disallowed',
          userId: USER_IDS.deptHeadWard,
          issueKey: 'wardAUnrouted',
          allowUnrouted: false,
          expected: 404,
        },
        {
          label: 'dept_head ward unrouted wrong ward',
          userId: USER_IDS.deptHeadWard,
          issueKey: 'wardBUnrouted',
          expected: 404,
        },

        // dept_head (ward_id = NULL, ROADS => all wards + all unrouted)
        {
          label: 'dept_head global ward B roads',
          userId: USER_IDS.deptHeadGlobal,
          issueKey: 'wardBRoads',
          expected: 200,
        },
        {
          label: 'dept_head global wrong dept',
          userId: USER_IDS.deptHeadGlobal,
          issueKey: 'wardASwm',
          expected: 404,
        },
        {
          label: 'dept_head global unrouted ward B',
          userId: USER_IDS.deptHeadGlobal,
          issueKey: 'wardBUnrouted',
          expected: 200,
        },

        // super_admin: everything
        {
          label: 'super_admin wrong ward/dept',
          userId: USER_IDS.superAdmin,
          issueKey: 'wardASwm',
          expected: 200,
        },
        {
          label: 'super_admin unrouted ward B',
          userId: USER_IDS.superAdmin,
          issueKey: 'wardBUnrouted',
          expected: 200,
        },
      ];

      for (const tc of scopeCases) {
        const token = await signJwt(tc.userId);
        const query = tc.allowUnrouted === false ? '?allowUnrouted=false' : '';
        const res = await app.inject({
          method: 'GET',
          url: `/api/v1/test/scoped/${tc.issueKey}${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode, tc.label).toBe(tc.expected);
        if (tc.expected === 404) {
          expect(ApiError.parse(res.json()).error.code).toBe('NOT_FOUND');
        }
      }

      const suspended = FIXTURE_USERS[USER_IDS.suspended];
      expect(suspended).toBeDefined();
      if (suspended) {
        expect(isIssueInScope(suspended, ISSUES.wardARoadsUnassigned as ScopedIssue)).toBe(false);
      }
    } finally {
      await app.close();
    }
  });
});

describe('DB-backed auth user loader (live Postgres / local Supabase)', () => {
  let db: DatabaseClient | null = null;
  let dbReachable = false;

  beforeAll(async () => {
    const candidate = createDb(TEST_DB_URL);
    dbReachable = await candidate.ping();
    if (dbReachable) {
      db = candidate;
    } else {
      await candidate.close();
    }
  });

  afterAll(async () => {
    if (db) {
      await db.close();
    }
  });

  it('loads role, moderator, consent, and staff_assignments from Postgres', async () => {
    if (!dbReachable || !db) {
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const tempUserId = randomUUID();
    const consentAt = new Date('2026-12-30T05:00:00.000Z');
    const [ward] = await db.queryClient<{ id: string }[]>`
      SELECT id FROM wards WHERE code = 'VASHI-PILOT' LIMIT 1
    `;
    const [dept] = await db.queryClient<{ id: string }[]>`
      SELECT id FROM departments WHERE code = 'ROADS' LIMIT 1
    `;
    expect(ward?.id).toBeTruthy();
    expect(dept?.id).toBeTruthy();

    try {
      // Triggers on_auth_user_created() to insert the matching public.users row.
      await db.db.execute(
        sql`INSERT INTO auth.users (id, email) VALUES (${tempUserId}::uuid, ${`test-${tempUserId}@example.local`})`,
      );
      await db.db
        .update(users)
        .set({
          displayName: 'Test Officer',
          role: 'ward_officer',
          isModerator: true,
          consentAcceptedAt: consentAt,
          consentVersion: 'v1',
        })
        .where(eq(users.id, tempUserId));
      await db.db.insert(staffAssignments).values({
        userId: tempUserId,
        wardId: ward?.id ?? null,
        departmentId: dept?.id ?? null,
      });

      const loadUser = createDbAuthUserLoader(db);
      const loaded = await loadUser(tempUserId);
      expect(loaded).not.toBeNull();
      expect(loaded?.id).toBe(tempUserId);
      expect(loaded?.displayName).toBe('Test Officer');
      expect(loaded?.role).toBe('ward_officer');
      expect(loaded?.isModerator).toBe(true);
      expect(loaded?.isSuspended).toBe(false);
      expect(loaded?.consentVersion).toBe('v1');
      expect(loaded?.consentAcceptedAt?.toISOString()).toBe(consentAt.toISOString());
      expect(loaded?.scopes).toEqual([
        { wardId: ward?.id ?? null, departmentId: dept?.id ?? null },
      ]);

      const missing = await loadUser(randomUUID());
      expect(missing).toBeNull();
    } finally {
      await db.db.execute(sql`DELETE FROM auth.users WHERE id = ${tempUserId}::uuid`);
    }
  });
});
