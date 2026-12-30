import { ApiError, MAX_UPLOAD_SIZE_BYTES, SignUploadRes } from '@civicpulse/shared';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import { uploadIntents, users } from '../src/db/schema.js';
import { createDbAuthUserLoader, type AuthUser } from '../src/plugins/auth.js';
import type { ScopedIssue } from '../src/plugins/rbac.js';
import { assertUploadPurposeAllowed, createUploadService } from '../src/routes/uploads.js';
import { buildServer } from '../src/server.js';
import {
  buildUploadObjectPath,
  claimUploadIntent,
  createSupabaseStorageClient,
  PRIVATE_MEDIA_BUCKET,
  type StorageClient,
} from '../src/services/storage.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DEFAULT_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;

const WARD_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WARD_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DEPT_ROADS = '11111111-1111-4111-8111-111111111111';
const DEPT_SWM = '22222222-2222-4222-8222-222222222222';

const CITIZEN_ID = '00000000-0000-4000-8000-000000000201';
const SUSPENDED_ID = '00000000-0000-4000-8000-000000000202';
const OFFICER_ID = '00000000-0000-4000-8000-000000000203';
const FIELD_ID = '00000000-0000-4000-8000-000000000204';
const ADMIN_ID = '00000000-0000-4000-8000-000000000205';

const ISSUE_IN_SCOPE = '33333333-3333-4333-8333-333333333301';
const ISSUE_OUT_OF_SCOPE = '33333333-3333-4333-8333-333333333302';
const ISSUE_FIELD_ASSIGNED = '33333333-3333-4333-8333-333333333303';
const ISSUE_UNROUTED = '33333333-3333-4333-8333-333333333304';
const ISSUE_MISSING = '33333333-3333-4333-8333-333333333399';

const FIXTURE_USERS: Record<string, AuthUser> = {
  [CITIZEN_ID]: {
    id: CITIZEN_ID,
    displayName: 'Citizen',
    role: 'citizen',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: new Date('2026-12-30T00:00:00Z'),
    consentVersion: 'v1',
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
  [SUSPENDED_ID]: {
    id: SUSPENDED_ID,
    displayName: 'Suspended',
    role: 'citizen',
    isModerator: false,
    isSuspended: true,
    consentAcceptedAt: new Date('2026-12-30T00:00:00Z'),
    consentVersion: 'v1',
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
  [OFFICER_ID]: {
    id: OFFICER_ID,
    displayName: 'Officer',
    role: 'ward_officer',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [{ wardId: WARD_A, departmentId: DEPT_ROADS }],
  },
  [FIELD_ID]: {
    id: FIELD_ID,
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
  [ADMIN_ID]: {
    id: ADMIN_ID,
    displayName: 'Admin',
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

const FIXTURE_ISSUES: Record<string, ScopedIssue> = {
  [ISSUE_IN_SCOPE]: { wardId: WARD_A, departmentId: DEPT_ROADS, assignedTo: null },
  [ISSUE_OUT_OF_SCOPE]: { wardId: WARD_B, departmentId: DEPT_SWM, assignedTo: null },
  [ISSUE_FIELD_ASSIGNED]: { wardId: WARD_A, departmentId: DEPT_ROADS, assignedTo: FIELD_ID },
  [ISSUE_UNROUTED]: { wardId: WARD_A, departmentId: null, assignedTo: null },
};

describe('Supabase storage client', () => {
  it('signs upload URLs targeting issue-media-private and extracts token', async () => {
    const objectPath = buildUploadObjectPath('original', CITIZEN_ID, ISSUE_IN_SCOPE);
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          url: `/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=sig_abc123`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createSupabaseStorageClient({
      supabaseUrl: `${DEFAULT_LOCAL_SUPABASE_URL}/`,
      serviceRoleKey: 'mock-key',
      fetchImpl: fetchMock,
    });

    const signed = await client.createSignedUploadUrl(objectPath);
    expect(signed.path).toBe(objectPath);
    expect(signed.token).toBe('sig_abc123');
    expect(signed.signedUrl).toBe(
      `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=sig_abc123`,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}`,
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('verifies uploaded object existence, content-type, and size limits', async () => {
    const objectPath = `original/${CITIZEN_ID}/photo.jpg`;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: { 'content-type': 'image/jpeg', 'content-length': '250000' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: { 'content-type': 'image/png', 'content-length': '250000' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: { 'content-type': 'image/jpeg', 'content-length': '300000' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 200,
          headers: {
            'content-type': 'image/jpeg',
            'content-length': String(MAX_UPLOAD_SIZE_BYTES + 1),
          },
        }),
      );

    const client = createSupabaseStorageClient({
      supabaseUrl: DEFAULT_LOCAL_SUPABASE_URL,
      serviceRoleKey: 'mock-key',
      fetchImpl: fetchMock,
    });

    await expect(client.verifyUploadedObject(objectPath, 300_000)).resolves.toEqual({
      sizeBytes: 250_000,
      contentType: 'image/jpeg',
    });
    await expect(client.verifyUploadedObject(objectPath, 300_000)).rejects.toMatchObject({
      statusCode: 422,
      code: 'UPLOAD_MISSING',
    });
    await expect(client.verifyUploadedObject(objectPath, 300_000)).rejects.toMatchObject({
      statusCode: 422,
      code: 'INVALID_UPLOAD_TYPE',
    });
    await expect(client.verifyUploadedObject(objectPath, 200_000)).rejects.toMatchObject({
      statusCode: 422,
      code: 'INVALID_UPLOAD_SIZE',
    });
    await expect(
      client.verifyUploadedObject(objectPath, MAX_UPLOAD_SIZE_BYTES + 100),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'INVALID_UPLOAD_SIZE',
    });
  });
});

describe('POST /api/v1/uploads/sign role & purpose matrix (mocked storage, CI-safe)', () => {
  it('enforces purpose rules directly via assertUploadPurposeAllowed', () => {
    const citizen = FIXTURE_USERS[CITIZEN_ID] as AuthUser;
    const officer = FIXTURE_USERS[OFFICER_ID] as AuthUser;

    expect(() =>
      assertUploadPurposeAllowed(citizen, {
        purpose: 'original',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
      }),
    ).not.toThrow();
    expect(() =>
      assertUploadPurposeAllowed(citizen, {
        purpose: 'evidence',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
        issueId: ISSUE_IN_SCOPE,
      }),
    ).toThrow(/not enabled/i);
    expect(() =>
      assertUploadPurposeAllowed(officer, {
        purpose: 'after',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
        issueId: ISSUE_IN_SCOPE,
      }),
    ).not.toThrow();
  });

  it('handles auth, validation, role/purpose matrix, and scope checks', async () => {
    const insertedRows: Array<Record<string, unknown>> = [];
    const mockDb = {
      db: {
        insert: () => ({
          values: async (row: Record<string, unknown>) => {
            insertedRows.push(row);
          },
        }),
      },
    } as unknown as DatabaseClient;

    const mockStorage: StorageClient = {
      async createSignedUploadUrl(objectPath: string) {
        return {
          signedUrl: `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=tok_1`,
          token: 'tok_1',
          path: objectPath,
          expiresAt: '2026-12-30T12:00:00.000Z',
        };
      },
      async createSignedReadUrl(bucket: string, objectPath: string) {
        return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objectPath}?token=read_tok`;
      },
      getPublicUrl(bucket: string, objectPath: string) {
        return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/public/${bucket}/${objectPath}`;
      },
      async verifyUploadedObject() {
        return { sizeBytes: 1000, contentType: 'image/jpeg' };
      },
    };

    const uploadService = createUploadService({
      db: mockDb,
      storage: mockStorage,
      findIssueById: async (id) => FIXTURE_ISSUES[id] ?? null,
    });

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: async (id) => FIXTURE_USERS[id] ?? null,
      },
      uploadService,
    });

    try {
      // Unauthenticated -> 401
      const anon = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        payload: { purpose: 'original', contentType: 'image/jpeg', sizeBytes: 100_000 },
      });
      expect(anon.statusCode).toBe(401);

      // Suspended -> 403
      const susp = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${SUSPENDED_ID}` },
        payload: { purpose: 'original', contentType: 'image/jpeg', sizeBytes: 100_000 },
      });
      expect(susp.statusCode).toBe(403);

      // Validation errors -> 400
      for (const badPayload of [
        { purpose: 'original', contentType: 'image/png', sizeBytes: 100_000 },
        { purpose: 'original', contentType: 'image/jpeg', sizeBytes: MAX_UPLOAD_SIZE_BYTES + 1 },
        { purpose: 'original', contentType: 'image/jpeg', sizeBytes: 0 },
      ]) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/uploads/sign',
          headers: { authorization: `Bearer ${CITIZEN_ID}` },
          payload: badPayload,
        });
        expect(res.statusCode).toBe(400);
        expect(ApiError.parse(res.json()).error.code).toBe('VALIDATION_ERROR');
      }

      // Citizen original -> 200
      const citOk = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${CITIZEN_ID}` },
        payload: { purpose: 'original', contentType: 'image/jpeg', sizeBytes: 120_000 },
      });
      expect(citOk.statusCode).toBe(200);
      const citBody = SignUploadRes.parse(citOk.json());
      expect(citBody.path.startsWith(`original/${CITIZEN_ID}/`)).toBe(true);
      expect(insertedRows).toHaveLength(1);

      // Citizen after -> 403
      const citAfter = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${CITIZEN_ID}` },
        payload: {
          purpose: 'after',
          contentType: 'image/jpeg',
          sizeBytes: 120_000,
          issueId: ISSUE_IN_SCOPE,
        },
      });
      expect(citAfter.statusCode).toBe(403);

      // Citizen evidence (v1.1) -> 403 in v1.0
      const citEvidence = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${CITIZEN_ID}` },
        payload: {
          purpose: 'evidence',
          contentType: 'image/jpeg',
          sizeBytes: 120_000,
          issueId: ISSUE_IN_SCOPE,
        },
      });
      expect(citEvidence.statusCode).toBe(403);

      // Staff original -> 403
      const staffOrig = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${OFFICER_ID}` },
        payload: { purpose: 'original', contentType: 'image/jpeg', sizeBytes: 120_000 },
      });
      expect(staffOrig.statusCode).toBe(403);

      // Staff after without issueId -> 400
      const staffNoIssue = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${OFFICER_ID}` },
        payload: { purpose: 'after', contentType: 'image/jpeg', sizeBytes: 120_000 },
      });
      expect(staffNoIssue.statusCode).toBe(400);

      // Staff after out of scope / missing / unrouted -> 404
      for (const issueId of [ISSUE_OUT_OF_SCOPE, ISSUE_MISSING, ISSUE_UNROUTED]) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/uploads/sign',
          headers: { authorization: `Bearer ${OFFICER_ID}` },
          payload: { purpose: 'after', contentType: 'image/jpeg', sizeBytes: 120_000, issueId },
        });
        expect(res.statusCode, `officer ${issueId}`).toBe(404);
      }

      // Field staff unassigned -> 404; assigned -> 200
      const fieldUnassigned = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${FIELD_ID}` },
        payload: {
          purpose: 'after',
          contentType: 'image/jpeg',
          sizeBytes: 120_000,
          issueId: ISSUE_IN_SCOPE,
        },
      });
      expect(fieldUnassigned.statusCode).toBe(404);

      const fieldAssigned = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${FIELD_ID}` },
        payload: {
          purpose: 'after',
          contentType: 'image/jpeg',
          sizeBytes: 120_000,
          issueId: ISSUE_FIELD_ASSIGNED,
        },
      });
      expect(fieldAssigned.statusCode).toBe(200);

      // Officer in scope -> 200
      const offOk = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${OFFICER_ID}` },
        payload: {
          purpose: 'after',
          contentType: 'image/jpeg',
          sizeBytes: 120_000,
          issueId: ISSUE_IN_SCOPE,
        },
      });
      expect(offOk.statusCode).toBe(200);
      expect(SignUploadRes.parse(offOk.json()).path.startsWith(`after/${OFFICER_ID}/`)).toBe(true);

      // Super admin any routed issue -> 200
      const adminOk = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${ADMIN_ID}` },
        payload: {
          purpose: 'after',
          contentType: 'image/jpeg',
          sizeBytes: 120_000,
          issueId: ISSUE_OUT_OF_SCOPE,
        },
      });
      expect(adminOk.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('upload_intents & claimUploadIntent integration (live Postgres / local Supabase)', () => {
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

  it('persists upload_intents and strictly enforces claimUploadIntent guards', async () => {
    if (!dbReachable || !db) {
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const userA = randomUUID();
    const userB = randomUUID();
    const expiredId = randomUUID();
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const supabaseUrl = process.env.SUPABASE_URL ?? DEFAULT_LOCAL_SUPABASE_URL;

    const storage: StorageClient = serviceRoleKey
      ? createSupabaseStorageClient({ supabaseUrl, serviceRoleKey })
      : {
          async createSignedUploadUrl(objectPath: string) {
            return {
              signedUrl: `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=local_test`,
              token: 'local_test',
              path: objectPath,
              expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
            };
          },
          async createSignedReadUrl(bucket: string, objectPath: string) {
            return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objectPath}?token=read_tok`;
          },
          getPublicUrl(bucket: string, objectPath: string) {
            return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/public/${bucket}/${objectPath}`;
          },
          async verifyUploadedObject() {
            return { sizeBytes: 128, contentType: 'image/jpeg' };
          },
        };

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: createDbAuthUserLoader(db),
      },
      uploadService: createUploadService({ db, storage }),
    });

    let uploadedPath: string | null = null;
    try {
      await db.db.execute(
        sql`INSERT INTO auth.users (id, email) VALUES (${userA}::uuid, ${`a-${userA}@example.local`}), (${userB}::uuid, ${`b-${userB}@example.local`})`,
      );
      await db.db
        .update(users)
        .set({ role: 'citizen' })
        .where(eq(users.id, userA));

      // Sign a real upload intent
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/uploads/sign',
        headers: { authorization: `Bearer ${userA}` },
        payload: { purpose: 'original', contentType: 'image/jpeg', sizeBytes: 4096 },
      });
      expect(res.statusCode).toBe(200);
      const signed = SignUploadRes.parse(res.json());
      uploadedPath = signed.path;

      // Verify row exists in Postgres
      const [row] = await db.db
        .select()
        .from(uploadIntents)
        .where(eq(uploadIntents.id, signed.uploadId));
      expect(row?.userId).toBe(userA);
      expect(row?.consumedAt).toBeNull();

      // If SUPABASE_SERVICE_ROLE_KEY is provided, also verify real upload + HEAD verification
      if (serviceRoleKey) {
        const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
        const putRes = await fetch(signed.signedUrl, {
          method: 'PUT',
          headers: { 'content-type': 'image/jpeg' },
          body: tinyJpeg,
        });
        expect(putRes.ok).toBe(true);
        const verified = await storage.verifyUploadedObject(signed.path, 4096);
        expect(verified.contentType).toBe('image/jpeg');
        expect(verified.sizeBytes).toBe(tinyJpeg.byteLength);
      }

      // Another user's uploadId -> 403
      await expect(
        claimUploadIntent(db.db, {
          uploadId: signed.uploadId,
          userId: userB,
          purpose: 'original',
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

      // Mismatched purpose -> 422
      await expect(
        claimUploadIntent(db.db, {
          uploadId: signed.uploadId,
          userId: userA,
          purpose: 'after',
        }),
      ).rejects.toMatchObject({ statusCode: 422, code: 'INVALID_UPLOAD_PURPOSE' });

      // Expired uploadId -> 422
      await db.db.insert(uploadIntents).values({
        id: expiredId,
        userId: userA,
        objectPath: `original/${userA}/${expiredId}.jpg`,
        purpose: 'original',
        expectedSizeBytes: 1024,
        expiresAt: new Date(Date.now() - 60_000),
      });
      await expect(
        claimUploadIntent(db.db, {
          uploadId: expiredId,
          userId: userA,
          purpose: 'original',
        }),
      ).rejects.toMatchObject({ statusCode: 422, code: 'UPLOAD_INTENT_EXPIRED' });

      // Valid claim succeeds and marks consumed_at
      const claimed = await claimUploadIntent(db.db, {
        uploadId: signed.uploadId,
        userId: userA,
        purpose: 'original',
      });
      expect(claimed.consumedAt).not.toBeNull();

      // Replay claim -> 409
      await expect(
        claimUploadIntent(db.db, {
          uploadId: signed.uploadId,
          userId: userA,
          purpose: 'original',
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: 'UPLOAD_INTENT_CONSUMED' });
    } finally {
      if (uploadedPath && storage.deleteObject && serviceRoleKey) {
        await storage.deleteObject(uploadedPath).catch(() => undefined);
      }
      await app.close();
      await db.db.execute(
        sql`DELETE FROM auth.users WHERE id IN (${userA}::uuid, ${userB}::uuid)`,
      );
    }
  });
});
