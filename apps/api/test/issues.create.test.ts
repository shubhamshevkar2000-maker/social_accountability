import { ApiError, IssueDetail, type CreateIssueReq } from '@civicpulse/shared';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import {
  issueEvidence,
  issues,
  issueStatusLogs,
  jobOutbox,
  uploadIntents,
  users,
} from '../src/db/schema.js';
import { createDbAuthUserLoader, type AuthUser } from '../src/plugins/auth.js';
import { AppError } from '../src/plugins/errorHandler.js';
import { buildServer } from '../src/server.js';
import {
  computeIssueRequestHash,
  createIssueService,
  type IssueService,
} from '../src/services/issues.js';
import {
  createSupabaseStorageClient,
  PRIVATE_MEDIA_BUCKET,
  type StorageClient,
} from '../src/services/storage.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DEFAULT_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;

const CITIZEN_ID = '00000000-0000-4000-8000-000000000301';
const NO_CONSENT_ID = '00000000-0000-4000-8000-000000000302';
const OFFICER_ID = '00000000-0000-4000-8000-000000000303';
const UPLOAD_ID = '44444444-4444-4444-8444-444444444401';

const VASHI_LOCATION = { lat: 19.077, lng: 72.998, accuracyM: 12 };
const OUTSIDE_LOCATION = { lat: 19.12, lng: 72.85, accuracyM: 15 };

const BASE_REQ: CreateIssueReq = {
  uploadId: UPLOAD_ID,
  description: 'Open pothole near bus stop',
  categoryHint: 'pothole',
  location: VASHI_LOCATION,
  locationSource: 'gps',
  capturedAt: '2026-12-30T06:00:00.000Z',
  captureSource: 'camera',
};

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
  [NO_CONSENT_ID]: {
    id: NO_CONSENT_ID,
    displayName: 'No Consent',
    role: 'citizen',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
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
    consentAcceptedAt: new Date('2026-12-30T00:00:00Z'),
    consentVersion: 'v1',
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
};

describe('issue request hashing & signed read URL helper', () => {
  it('computes deterministic SHA-256 hash regardless of timestamp fractional format', () => {
    const hashA = computeIssueRequestHash(BASE_REQ);
    const hashB = computeIssueRequestHash({
      ...BASE_REQ,
      capturedAt: '2026-12-30T06:00:00Z',
    });
    const hashC = computeIssueRequestHash({
      ...BASE_REQ,
      description: 'Different description',
    });
    expect(hashA).toBe(hashB);
    expect(hashA).not.toBe(hashC);
    expect(hashA).toHaveLength(64);
  });

  it('creates signed read URLs targeting the requested bucket with expiresIn', async () => {
    const objectPath = `original/${CITIZEN_ID}/photo.jpg`;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          signedURL: `/object/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=read_123`,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const client = createSupabaseStorageClient({
      supabaseUrl: DEFAULT_LOCAL_SUPABASE_URL,
      serviceRoleKey: 'mock-key',
      fetchImpl: fetchMock,
    });

    const url = await client.createSignedReadUrl(PRIVATE_MEDIA_BUCKET, objectPath, 300);
    expect(url).toBe(
      `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=read_123`,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}`,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ expiresIn: 300 }),
      }),
    );
  });
});

describe('POST /api/v1/issues auth, RBAC, and validation matrix (mocked, CI-safe)', () => {
  it('enforces auth, citizen role, consent, Idempotency-Key, and CreateIssueReq validation', async () => {
    const mockService: IssueService = {
      createIssue: vi.fn(async () => ({
        created: true,
        issue: IssueDetail.parse({
          id: randomUUID(),
          category: null,
          summary: null,
          thumbnailUrl: 'https://example.supabase.co/storage/v1/object/sign/photo.jpg?token=t',
          location: VASHI_LOCATION,
          distanceM: null,
          verificationStatus: 'pending_verification',
          status: 'open',
          severity: null,
          confirmationCount: 0,
          affectedCount: 0,
          fromGallery: false,
          createdAt: '2026-12-30T06:00:00.000Z',
          description: BASE_REQ.description ?? null,
          reporterName: 'Citizen',
          isMine: true,
          myReactions: [],
          rejectionReason: null,
          appealedAt: null,
          appealReason: null,
          canAppeal: false,
          departmentName: null,
          media: [
            {
              url: 'https://example.supabase.co/storage/v1/object/sign/photo.jpg?token=t',
              kind: 'original',
              blurred: false,
              placeholder: null,
            },
          ],
        }),
      })),
    };

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: async (id) => FIXTURE_USERS[id] ?? null,
      },
      issueService: mockService,
    });

    const key = randomUUID();
    try {
      // Unauthenticated -> 401
      const anon = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { 'idempotency-key': key },
        payload: BASE_REQ,
      });
      expect(anon.statusCode).toBe(401);

      // Staff role -> 403
      const staff = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${OFFICER_ID}`, 'idempotency-key': key },
        payload: BASE_REQ,
      });
      expect(staff.statusCode).toBe(403);

      // Missing consent -> 422
      const noConsent = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${NO_CONSENT_ID}`, 'idempotency-key': key },
        payload: BASE_REQ,
      });
      expect(noConsent.statusCode).toBe(422);
      expect(ApiError.parse(noConsent.json()).error.code).toBe('CONSENT_REQUIRED');

      // Missing or invalid Idempotency-Key -> 400
      const missingKey = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${CITIZEN_ID}` },
        payload: BASE_REQ,
      });
      expect(missingKey.statusCode).toBe(400);
      expect(ApiError.parse(missingKey.json()).error.code).toBe('INVALID_IDEMPOTENCY_KEY');

      const badKey = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${CITIZEN_ID}`, 'idempotency-key': 'not-a-uuid' },
        payload: BASE_REQ,
      });
      expect(badKey.statusCode).toBe(400);

      // Invalid body -> 400
      const badBody = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${CITIZEN_ID}`, 'idempotency-key': key },
        payload: { ...BASE_REQ, description: 'a'.repeat(501) },
      });
      expect(badBody.statusCode).toBe(400);
      expect(ApiError.parse(badBody.json()).error.code).toBe('VALIDATION_ERROR');
    } finally {
      await app.close();
    }
  });
});

describe('POST /api/v1/issues integration (live Postgres / local Supabase, Redis offline)', () => {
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

  it('creates issue + evidence + log + outbox atomically, handles 10x concurrency & 409 conflict', async () => {
    if (!dbReachable || !db) {
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const userA = randomUUID();
    const userB = randomUUID();
    const missingObjUploadId = randomUUID();
    const vashiUploadId = randomUUID();
    const outsideUploadId = randomUUID();
    const concurrentUploadId = randomUUID();

    const missingObjects = new Set<string>([`original/${userA}/${missingObjUploadId}.jpg`]);

    const mockStorage: StorageClient = {
      async createSignedUploadUrl(objectPath: string) {
        return {
          signedUrl: `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=tok`,
          token: 'tok',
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
      async verifyUploadedObject(objectPath: string) {
        if (missingObjects.has(objectPath)) {
          throw AppError.unprocessable('Uploaded object not found', 'UPLOAD_MISSING');
        }
        return { sizeBytes: 120_000, contentType: 'image/jpeg' };
      },
    };

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: createDbAuthUserLoader(db),
      },
      issueService: createIssueService({ db, storage: mockStorage }),
    });

    const createdIssueIds: string[] = [];
    try {
      await db.db.execute(
        sql`INSERT INTO auth.users (id, email) VALUES (${userA}::uuid, ${`a-${userA}@example.local`}), (${userB}::uuid, ${`b-${userB}@example.local`})`,
      );
      await db.db
        .update(users)
        .set({
          displayName: 'Asha',
          role: 'citizen',
          consentAcceptedAt: new Date(),
          consentVersion: 'v1',
        })
        .where(eq(users.id, userA));
      await db.db
        .update(users)
        .set({
          displayName: 'Bala',
          role: 'citizen',
          consentAcceptedAt: new Date(),
          consentVersion: 'v1',
        })
        .where(eq(users.id, userB));

      const [vashiWard] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM wards WHERE code = 'VASHI-PILOT' LIMIT 1
      `;
      expect(vashiWard?.id).toBeTruthy();

      const future = new Date(Date.now() + 15 * 60 * 1000);
      await db.db.insert(uploadIntents).values([
        {
          id: missingObjUploadId,
          userId: userA,
          objectPath: `original/${userA}/${missingObjUploadId}.jpg`,
          purpose: 'original',
          expectedSizeBytes: 200_000,
          expiresAt: future,
        },
        {
          id: vashiUploadId,
          userId: userA,
          objectPath: `original/${userA}/${vashiUploadId}.jpg`,
          purpose: 'original',
          expectedSizeBytes: 200_000,
          expiresAt: future,
        },
        {
          id: outsideUploadId,
          userId: userA,
          objectPath: `original/${userA}/${outsideUploadId}.jpg`,
          purpose: 'original',
          expectedSizeBytes: 200_000,
          expiresAt: future,
        },
        {
          id: concurrentUploadId,
          userId: userA,
          objectPath: `original/${userA}/${concurrentUploadId}.jpg`,
          purpose: 'original',
          expectedSizeBytes: 200_000,
          expiresAt: future,
        },
      ]);

      // 1. Missing/unverified storage object -> 422, intent remains unconsumed
      const missingRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${userA}`, 'idempotency-key': randomUUID() },
        payload: { ...BASE_REQ, uploadId: missingObjUploadId },
      });
      expect(missingRes.statusCode).toBe(422);
      expect(ApiError.parse(missingRes.json()).error.code).toBe('UPLOAD_MISSING');
      const [stillUnconsumed] = await db.db
        .select({ consumedAt: uploadIntents.consumedAt })
        .from(uploadIntents)
        .where(eq(uploadIntents.id, missingObjUploadId));
      expect(stillUnconsumed?.consumedAt).toBeNull();

      // 2. Another user's uploadId -> 403
      const hijackRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${userB}`, 'idempotency-key': randomUUID() },
        payload: { ...BASE_REQ, uploadId: vashiUploadId },
      });
      expect(hijackRes.statusCode).toBe(403);

      // 3. Valid Vashi coordinate -> 201, ward_id resolved to VASHI-PILOT, all 4 rows created
      const vashiKey = randomUUID();
      const vashiRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${userA}`, 'idempotency-key': vashiKey },
        payload: { ...BASE_REQ, uploadId: vashiUploadId },
      });
      expect(vashiRes.statusCode).toBe(201);
      const vashiIssue = IssueDetail.parse(vashiRes.json());
      createdIssueIds.push(vashiIssue.id);
      expect(vashiIssue.verificationStatus).toBe('pending_verification');
      expect(vashiIssue.status).toBe('open');
      expect(vashiIssue.isMine).toBe(true);
      expect(vashiIssue.canAppeal).toBe(false);
      expect(vashiIssue.reporterName).toBe('Asha');
      expect(vashiIssue.media[0]).toMatchObject({
        kind: 'original',
        blurred: false,
        placeholder: null,
      });

      const [dbIssue] = await db.db
        .select({ wardId: issues.wardId, verificationStatus: issues.verificationStatus })
        .from(issues)
        .where(eq(issues.id, vashiIssue.id));
      expect(dbIssue?.wardId).toBe(vashiWard?.id);
      expect(dbIssue?.verificationStatus).toBe('pending_verification');

      const evRows = await db.db
        .select()
        .from(issueEvidence)
        .where(eq(issueEvidence.issueId, vashiIssue.id));
      expect(evRows).toHaveLength(1);

      const logRows = await db.db
        .select()
        .from(issueStatusLogs)
        .where(eq(issueStatusLogs.issueId, vashiIssue.id));
      expect(logRows).toHaveLength(1);
      expect(logRows[0]?.toStatus).toBe('open');
      expect(logRows[0]?.actorType).toBe('citizen');

      const outboxRows = await db.db
        .select()
        .from(jobOutbox)
        .where(sql`${jobOutbox.payload}->>'issueId' = ${vashiIssue.id}`);
      expect(outboxRows).toHaveLength(1);
      expect(outboxRows[0]?.jobType).toBe('analyze_issue');
      expect(outboxRows[0]?.status).toBe('pending');

      // 4. Outside-Vashi coordinate -> 201 with ward_id = null
      const outsideRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${userA}`, 'idempotency-key': randomUUID() },
        payload: {
          ...BASE_REQ,
          uploadId: outsideUploadId,
          location: OUTSIDE_LOCATION,
          captureSource: 'gallery',
        },
      });
      expect(outsideRes.statusCode).toBe(201);
      const outsideIssue = IssueDetail.parse(outsideRes.json());
      createdIssueIds.push(outsideIssue.id);
      expect(outsideIssue.fromGallery).toBe(true);
      const [dbOutside] = await db.db
        .select({ wardId: issues.wardId })
        .from(issues)
        .where(eq(issues.id, outsideIssue.id));
      expect(dbOutside?.wardId).toBeNull();

      // 5. 10 concurrent identical requests -> 1x 201, 9x 200, 1 issue row, 1 outbox row
      const raceKey = randomUUID();
      const racePayload: CreateIssueReq = {
        ...BASE_REQ,
        uploadId: concurrentUploadId,
        description: 'Concurrent retry test',
      };
      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          app.inject({
            method: 'POST',
            url: '/api/v1/issues',
            headers: { authorization: `Bearer ${userA}`, 'idempotency-key': raceKey },
            payload: racePayload,
          }),
        ),
      );

      const statuses = responses.map((r) => r.statusCode).sort((a, b) => a - b);
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 200)).toHaveLength(9);

      const raceIds = new Set(responses.map((r) => IssueDetail.parse(r.json()).id));
      expect(raceIds.size).toBe(1);
      const [raceIssueId] = [...raceIds];
      if (raceIssueId) {
        createdIssueIds.push(raceIssueId);
      }

      const dbRaceIssues = await db.db
        .select({ id: issues.id })
        .from(issues)
        .where(eq(issues.idempotencyKey, raceKey));
      expect(dbRaceIssues).toHaveLength(1);

      const dbRaceOutbox = await db.db
        .select({ id: jobOutbox.id })
        .from(jobOutbox)
        .where(sql`${jobOutbox.payload}->>'issueId' = ${raceIssueId}`);
      expect(dbRaceOutbox).toHaveLength(1);

      // 6. Same Idempotency-Key with different body -> 409
      const conflictRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${userA}`, 'idempotency-key': raceKey },
        payload: { ...racePayload, description: 'Tampered body' },
      });
      expect(conflictRes.statusCode).toBe(409);
      expect(ApiError.parse(conflictRes.json()).error.code).toBe('IDEMPOTENCY_CONFLICT');
    } finally {
      await app.close();
      for (const issueId of createdIssueIds) {
        await db.db.execute(sql`DELETE FROM job_outbox WHERE payload->>'issueId' = ${issueId}`);
        await db.db.execute(sql`DELETE FROM issues WHERE id = ${issueId}::uuid`);
      }
      await db.db.execute(
        sql`DELETE FROM auth.users WHERE id IN (${userA}::uuid, ${userB}::uuid)`,
      );
    }
  });
});
