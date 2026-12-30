import { ApiError, MeRes, type PatchMeReq } from '@civicpulse/shared';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import { issueConfirmations, pushTokens, users } from '../src/db/schema.js';
import { createDbAuthUserLoader, type AuthUser } from '../src/plugins/auth.js';
import { createMeService, type MeService } from '../src/routes/me.js';
import { buildServer } from '../src/server.js';
import { createSupabaseAdminClient } from '../src/services/supabaseAdmin.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DEFAULT_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;

const CITIZEN_ID = '00000000-0000-4000-8000-000000000101';
const SUSPENDED_ID = '00000000-0000-4000-8000-000000000102';
const WARD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const CITIZEN_USER: AuthUser = {
  id: CITIZEN_ID,
  displayName: 'Asha',
  role: 'ward_officer',
  isModerator: true,
  isSuspended: false,
  consentAcceptedAt: null,
  consentVersion: null,
  locale: 'en',
  createdAt: new Date('2026-12-01T00:00:00Z'),
  scopes: [{ wardId: WARD_ID, departmentId: null }],
};

const SUSPENDED_USER: AuthUser = {
  ...CITIZEN_USER,
  id: SUSPENDED_ID,
  isSuspended: true,
};

describe('supabaseAdmin helper', () => {
  it('calls DELETE /auth/v1/admin/users/:id with service role headers and handles 204/404/500', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response('boom', { status: 500 }));

    const admin = createSupabaseAdminClient({
      supabaseUrl: `${DEFAULT_LOCAL_SUPABASE_URL}/`,
      serviceRoleKey: 'mock-service-key',
      fetchImpl: fetchMock,
    });

    await admin.deleteAuthUser(CITIZEN_ID);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `${DEFAULT_LOCAL_SUPABASE_URL}/auth/v1/admin/users/${CITIZEN_ID}`,
      {
        method: 'DELETE',
        headers: {
          apikey: 'mock-service-key',
          Authorization: 'Bearer mock-service-key',
        },
      },
    );

    await expect(admin.deleteAuthUser(CITIZEN_ID)).resolves.toBeUndefined();
    await expect(admin.deleteAuthUser(CITIZEN_ID)).rejects.toMatchObject({
      statusCode: 503,
      code: 'AUTH_ADMIN_ERROR',
    });
  });
});

describe('/api/v1/me routes (mocked service, CI-safe)', () => {
  function createMockMeService(): {
    service: MeService;
    updateProfile: ReturnType<typeof vi.fn>;
    deleteAccount: ReturnType<typeof vi.fn>;
  } {
    const updateProfile = vi.fn(async (user: AuthUser, patch: PatchMeReq): Promise<MeRes> => ({
      id: user.id,
      displayName: patch.displayName ?? user.displayName,
      role: user.role,
      isModerator: user.isModerator,
      locale: patch.locale ?? user.locale,
      consentAcceptedAt:
        patch.consentVersion !== undefined
          ? '2026-12-30T06:00:00.000Z'
          : (user.consentAcceptedAt?.toISOString() ?? null),
      consentVersion: patch.consentVersion ?? user.consentVersion,
      scopes: [...user.scopes],
    }));
    const deleteAccount = vi.fn(async () => undefined);
    return {
      service: { updateProfile, deleteAccount },
      updateProfile,
      deleteAccount,
    };
  }

  async function makeServer(mockService: MeService) {
    return buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: async (id) => {
          if (id === CITIZEN_ID) return CITIZEN_USER;
          if (id === SUSPENDED_ID) return SUSPENDED_USER;
          return null;
        },
      },
      meService: mockService,
    });
  }

  it('rejects unauthenticated requests with 401 and suspended users with 403', async () => {
    const mock = createMockMeService();
    const app = await makeServer(mock.service);
    try {
      for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
        const anonRes = await app.inject({ method, url: '/api/v1/me' });
        expect(anonRes.statusCode, `anon ${method}`).toBe(401);
        expect(ApiError.parse(anonRes.json()).error.code).toBe('UNAUTHORIZED');

        const suspRes = await app.inject({
          method,
          url: '/api/v1/me',
          headers: { authorization: `Bearer ${SUSPENDED_ID}` },
        });
        expect(suspRes.statusCode, `suspended ${method}`).toBe(403);
        expect(ApiError.parse(suspRes.json()).error.code).toBe('ACCOUNT_SUSPENDED');
      }
    } finally {
      await app.close();
    }
  });

  it('GET /api/v1/me returns exact MeRes contract with scopes', async () => {
    const mock = createMockMeService();
    const app = await makeServer(mock.service);
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/me',
        headers: { authorization: `Bearer ${CITIZEN_ID}` },
      });
      expect(res.statusCode).toBe(200);
      const parsed = MeRes.parse(res.json());
      expect(parsed).toEqual({
        id: CITIZEN_ID,
        displayName: 'Asha',
        role: 'ward_officer',
        isModerator: true,
        locale: 'en',
        consentAcceptedAt: null,
        consentVersion: null,
        scopes: [{ wardId: WARD_ID, departmentId: null }],
      });
      expect(res.json()).not.toHaveProperty('email');
      expect(res.json()).not.toHaveProperty('trustScore');
      expect(res.json()).not.toHaveProperty('isSuspended');
    } finally {
      await app.close();
    }
  });

  it('PATCH /api/v1/me updates profile/consent and rejects invalid bodies with 400', async () => {
    const mock = createMockMeService();
    const app = await makeServer(mock.service);
    const headers = { authorization: `Bearer ${CITIZEN_ID}` };
    try {
      const okRes = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me',
        headers,
        payload: { displayName: '  Rohan  ', locale: 'en', consentVersion: 'v1' },
      });
      expect(okRes.statusCode).toBe(200);
      const parsed = MeRes.parse(okRes.json());
      expect(parsed.displayName).toBe('Rohan');
      expect(parsed.consentVersion).toBe('v1');
      expect(parsed.consentAcceptedAt).toBe('2026-12-30T06:00:00.000Z');
      expect(mock.updateProfile).toHaveBeenCalledTimes(1);

      const emptyRes = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me',
        headers,
        payload: {},
      });
      expect(emptyRes.statusCode).toBe(400);
      expect(ApiError.parse(emptyRes.json()).error.code).toBe('VALIDATION_ERROR');

      const longNameRes = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me',
        headers,
        payload: { displayName: 'x'.repeat(41) },
      });
      expect(longNameRes.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('DELETE /api/v1/me returns 204 No Content', async () => {
    const mock = createMockMeService();
    const app = await makeServer(mock.service);
    try {
      const res = await app.inject({
        method: 'DELETE',
        url: '/api/v1/me',
        headers: { authorization: `Bearer ${CITIZEN_ID}` },
      });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
      expect(mock.deleteAccount).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});

describe('/api/v1/me integration (live Postgres / local Supabase)', () => {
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

  it('updates profile/consent, deletes user & push token, anonymises issue, and reconciles counts', async () => {
    if (!dbReachable || !db) {
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const tempUserId = randomUUID();
    const tempIssueId = randomUUID();
    const pushTokenValue = `ExponentPushToken[test-${tempUserId}]`;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = process.env.SUPABASE_URL ?? DEFAULT_LOCAL_SUPABASE_URL;

    // Use real Auth Admin API when SUPABASE_SERVICE_ROLE_KEY is provided; otherwise delete auth.users via SQL.
    const supabaseAdmin = serviceRoleKey
      ? createSupabaseAdminClient({ supabaseUrl, serviceRoleKey })
      : {
          async deleteAuthUser(userId: string): Promise<void> {
            await db?.db.execute(sql`DELETE FROM auth.users WHERE id = ${userId}::uuid`);
          },
        };

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: createDbAuthUserLoader(db),
      },
      meService: createMeService(db, supabaseAdmin),
    });

    try {
      if (serviceRoleKey) {
        const createRes = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/admin/users`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: serviceRoleKey,
            Authorization: `Bearer ${serviceRoleKey}`,
          },
          body: JSON.stringify({
            id: tempUserId,
            email: `test-${tempUserId}@example.local`,
            email_confirm: true,
          }),
        });
        expect(createRes.status).toBe(200);
      } else {
        await db.db.execute(
          sql`INSERT INTO auth.users (id, email) VALUES (${tempUserId}::uuid, ${`test-${tempUserId}@example.local`})`,
        );
      }

      const headers = { authorization: `Bearer ${tempUserId}` };

      // PATCH /me captures consent server-side
      const patchRes = await app.inject({
        method: 'PATCH',
        url: '/api/v1/me',
        headers,
        payload: { displayName: 'Me Test', locale: 'en', consentVersion: 'v1' },
      });
      expect(patchRes.statusCode).toBe(200);
      const patched = MeRes.parse(patchRes.json());
      expect(patched.displayName).toBe('Me Test');
      expect(patched.consentVersion).toBe('v1');
      expect(patched.consentAcceptedAt).not.toBeNull();

      // Insert push token, issue, and reaction owned by tempUserId
      await db.db.insert(pushTokens).values({
        token: pushTokenValue,
        userId: tempUserId,
        platform: 'android',
      });
      await db.db.execute(sql`
        INSERT INTO issues (
          id, reporter_id, idempotency_key, request_hash,
          location, location_source, captured_at,
          confirmation_count, affected_count
        ) VALUES (
          ${tempIssueId}::uuid, ${tempUserId}::uuid, ${randomUUID()}::uuid, 'test-hash',
          ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography, 'gps', now(),
          1, 1
        )
      `);
      await db.db.insert(issueConfirmations).values([
        { issueId: tempIssueId, userId: tempUserId, type: 'confirm', weight: 1 },
        { issueId: tempIssueId, userId: tempUserId, type: 'im_affected', weight: 1 },
      ]);

      // DELETE /me removes auth user, public user, push token, anonymises issue, and reconciles counts
      const delRes = await app.inject({
        method: 'DELETE',
        url: '/api/v1/me',
        headers,
      });
      expect(delRes.statusCode).toBe(204);

      const authRows = await db.queryClient<{ id: string }[]>`
        SELECT id FROM auth.users WHERE id = ${tempUserId}::uuid
      `;
      expect(authRows).toHaveLength(0);

      const userRows = await db.db.select().from(users).where(eq(users.id, tempUserId));
      expect(userRows).toHaveLength(0);

      const tokenRows = await db.db
        .select()
        .from(pushTokens)
        .where(eq(pushTokens.token, pushTokenValue));
      expect(tokenRows).toHaveLength(0);

      const [issueRow] = await db.queryClient<
        { reporter_id: string | null; confirmation_count: number; affected_count: number }[]
      >`
        SELECT reporter_id, confirmation_count, affected_count
        FROM issues
        WHERE id = ${tempIssueId}::uuid
      `;
      expect(issueRow).toEqual({
        reporter_id: null,
        confirmation_count: 0,
        affected_count: 0,
      });
    } finally {
      await app.close();
      await db.db.execute(sql`DELETE FROM issues WHERE id = ${tempIssueId}::uuid`);
      await db.db.execute(sql`DELETE FROM auth.users WHERE id = ${tempUserId}::uuid`);
    }
  });
});
