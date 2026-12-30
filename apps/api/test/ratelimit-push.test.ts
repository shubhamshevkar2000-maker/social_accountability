import {
  ApiError,
  type CreateIssueReq,
  type ReactionCountsRes,
} from '@civicpulse/shared';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import { pushTokens, uploadIntents, users } from '../src/db/schema.js';
import { createDbAuthUserLoader, type AuthUser } from '../src/plugins/auth.js';
import {
  createInMemorySlidingWindowLimiter,
  HOUR_MS,
  REACTION_LIMIT_PER_HOUR,
} from '../src/plugins/ratelimit.js';
import { createPushTokenService, type PushTokenService } from '../src/routes/push.js';
import { buildServer } from '../src/server.js';
import { createIssueService } from '../src/services/issues.js';
import { PRIVATE_MEDIA_BUCKET, type StorageClient } from '../src/services/storage.js';
import type { ReactionService } from '../src/services/verification.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DEFAULT_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;

const CITIZEN_ID = '00000000-0000-4000-8000-000000000501';
const OFFICER_ID = '00000000-0000-4000-8000-000000000502';
const SUSPENDED_ID = '00000000-0000-4000-8000-000000000503';
const ISSUE_ID = '66666666-6666-4666-8666-666666666601';

const FIXTURE_USERS: Record<string, AuthUser> = {
  [CITIZEN_ID]: {
    id: CITIZEN_ID,
    displayName: 'Citizen',
    role: 'citizen',
    isModerator: false,
    isSuspended: false,
    consentAcceptedAt: new Date('2026-12-01T00:00:00Z'),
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
    scopes: [],
  },
  [SUSPENDED_ID]: {
    id: SUSPENDED_ID,
    displayName: 'Suspended',
    role: 'citizen',
    isModerator: false,
    isSuspended: true,
    consentAcceptedAt: null,
    consentVersion: null,
    locale: 'en',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    scopes: [],
  },
};

function createMockStorage(): StorageClient {
  return {
    async createSignedUploadUrl(objectPath: string) {
      return {
        signedUrl: `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=up`,
        token: 'up',
        path: objectPath,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      };
    },
    async createSignedReadUrl(bucket: string, objectPath: string) {
      return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objectPath}?token=read`;
    },
    getPublicUrl(bucket: string, objectPath: string) {
      return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/public/${bucket}/${objectPath}`;
    },
    async verifyUploadedObject() {
      return { sizeBytes: 100_000, contentType: 'image/jpeg' };
    },
  };
}

describe('POST /api/v1/push-tokens & reaction rate limit (mocked, CI-safe)', () => {
  it('validates auth, suspended, PushTokenReq, and allows citizen + staff registration', async () => {
    const mockPush: PushTokenService = {
      registerToken: vi.fn(async () => undefined),
    };
    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: async (id) => FIXTURE_USERS[id] ?? null,
      },
      pushTokenService: mockPush,
    });

    try {
      const validPayload = { token: 'ExponentPushToken[abc123456789]', platform: 'android' };
      expect(
        (await app.inject({ method: 'POST', url: '/api/v1/push-tokens', payload: validPayload }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/push-tokens',
            headers: { authorization: `Bearer ${SUSPENDED_ID}` },
            payload: validPayload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/push-tokens',
            headers: { authorization: `Bearer ${CITIZEN_ID}` },
            payload: { token: 'short', platform: 'web' },
          })
        ).statusCode,
      ).toBe(400);

      const citRes = await app.inject({
        method: 'POST',
        url: '/api/v1/push-tokens',
        headers: { authorization: `Bearer ${CITIZEN_ID}` },
        payload: validPayload,
      });
      expect(citRes.statusCode).toBe(204);

      const staffRes = await app.inject({
        method: 'POST',
        url: '/api/v1/push-tokens',
        headers: { authorization: `Bearer ${OFFICER_ID}` },
        payload: { token: 'ExponentPushToken[staff123456]', platform: 'ios' },
      });
      expect(staffRes.statusCode).toBe(204);
      expect(mockPush.registerToken).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it('allows 60 reactions per hour and rejects the 61st with 429 + Retry-After', async () => {
    let now = 1_700_000_000_000;
    const limiter = createInMemorySlidingWindowLimiter({
      maxRequests: REACTION_LIMIT_PER_HOUR,
      windowMs: HOUR_MS,
      now: () => now,
    });
    const mockReaction: ReactionService = {
      putReaction: vi.fn(async (): Promise<ReactionCountsRes> => ({
        confirmationCount: 1,
        affectedCount: 0,
        myReactions: ['confirm'],
        verificationStatus: 'ai_verified',
      })),
      deleteReaction: vi.fn(async (): Promise<ReactionCountsRes> => ({
        confirmationCount: 0,
        affectedCount: 0,
        myReactions: [],
        verificationStatus: 'ai_verified',
      })),
    };

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: async (id) => FIXTURE_USERS[id] ?? null,
      },
      reactionService: mockReaction,
      reactionRateLimiter: limiter,
    });

    try {
      const headers = { authorization: `Bearer ${CITIZEN_ID}` };
      for (let i = 0; i < 60; i += 1) {
        const res = await app.inject({
          method: i % 2 === 0 ? 'PUT' : 'DELETE',
          url: `/api/v1/issues/${ISSUE_ID}/reactions/confirm`,
          headers,
        });
        expect(res.statusCode, `reaction #${i + 1}`).toBe(200);
      }

      const blocked = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${ISSUE_ID}/reactions/confirm`,
        headers,
      });
      expect(blocked.statusCode).toBe(429);
      expect(ApiError.parse(blocked.json()).error.code).toBe('RATE_LIMITED');
      const retryAfter = Number(blocked.headers['retry-after']);
      expect(retryAfter).toBeGreaterThan(0);

      // Advancing past 1 hour frees the sliding window
      now += HOUR_MS + 1000;
      const afterWindow = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${ISSUE_ID}/reactions/confirm`,
        headers,
      });
      expect(afterWindow.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
});

describe('report quotas & push token upsert (live Postgres / local Supabase, Redis offline)', () => {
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

  it('enforces 5/hr, 15/day, 3/day new-account quotas, allows idempotent replay, and upserts push tokens', async () => {
    if (!dbReachable || !db) {
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const oldUser = randomUUID();
    const newUser = randomUUID();
    const dailyUser = randomUUID();
    const pushToken = `ExponentPushToken[live-${randomUUID()}]`;
    const storage = createMockStorage();

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      db,
      storage,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: createDbAuthUserLoader(db),
      },
      issueService: createIssueService({ db, storage }),
      pushTokenService: createPushTokenService(db),
    });

    const createdIssueIds: string[] = [];
    const makeIntent = async (userId: string): Promise<string> => {
      const uploadId = randomUUID();
      await db?.db.insert(uploadIntents).values({
        id: uploadId,
        userId,
        objectPath: `original/${userId}/${uploadId}.jpg`,
        purpose: 'original',
        expectedSizeBytes: 200_000,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      });
      return uploadId;
    };
    const makeReq = (uploadId: string): CreateIssueReq => ({
      uploadId,
      description: 'Rate limit test report',
      location: { lat: 19.077, lng: 72.998, accuracyM: 10 },
      locationSource: 'gps',
      capturedAt: '2026-12-30T06:00:00.000Z',
      captureSource: 'camera',
    });

    try {
      for (const id of [oldUser, newUser, dailyUser]) {
        await db.db.execute(
          sql`INSERT INTO auth.users (id, email) VALUES (${id}::uuid, ${`rl-${id}@example.local`})`,
        );
      }

      // Established accounts (> 24 h old) vs brand-new account (< 24 h old)
      await db.db
        .update(users)
        .set({
          role: 'citizen',
          consentAcceptedAt: new Date(),
          consentVersion: 'v1',
          createdAt: new Date(Date.now() - 48 * HOUR_MS),
        })
        .where(eq(users.id, oldUser));
      await db.db
        .update(users)
        .set({
          role: 'citizen',
          consentAcceptedAt: new Date(),
          consentVersion: 'v1',
          createdAt: new Date(Date.now() - 48 * HOUR_MS),
        })
        .where(eq(users.id, dailyUser));
      await db.db
        .update(users)
        .set({
          role: 'citizen',
          consentAcceptedAt: new Date(),
          consentVersion: 'v1',
          createdAt: new Date(),
        })
        .where(eq(users.id, newUser));

      // 1. Established user: 5/hour succeed, 6th -> 429 + Retry-After, replay of 5th -> 200
      let fifthKey = '';
      let fifthReq: CreateIssueReq | null = null;
      for (let i = 1; i <= 5; i += 1) {
        const key = randomUUID();
        const uploadId = await makeIntent(oldUser);
        const req = makeReq(uploadId);
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/issues',
          headers: { authorization: `Bearer ${oldUser}`, 'idempotency-key': key },
          payload: req,
        });
        expect(res.statusCode, `oldUser report #${i}`).toBe(201);
        createdIssueIds.push((res.json() as { id: string }).id);
        if (i === 5) {
          fifthKey = key;
          fifthReq = req;
        }
      }

      const sixthUploadId = await makeIntent(oldUser);
      const sixthRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${oldUser}`, 'idempotency-key': randomUUID() },
        payload: makeReq(sixthUploadId),
      });
      expect(sixthRes.statusCode).toBe(429);
      expect(ApiError.parse(sixthRes.json()).error.code).toBe('RATE_LIMITED');
      expect(Number(sixthRes.headers['retry-after'])).toBeGreaterThan(0);

      // Idempotent replay of 5th report must still return 200 (never 429)
      const replayRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${oldUser}`, 'idempotency-key': fifthKey },
        payload: fifthReq ?? {},
      });
      expect(replayRes.statusCode).toBe(200);

      // 2. Established user with 15 reports spread > 1 h ago in last 24 h -> 16th returns 429
      for (let i = 0; i < 15; i += 1) {
        const id = randomUUID();
        createdIssueIds.push(id);
        const minutesAgo = 90 + i * 30; // 1.5h to 8.5h ago
        await db.db.execute(sql`
          INSERT INTO issues (
            id, reporter_id, idempotency_key, request_hash,
            location, location_source, captured_at, created_at
          ) VALUES (
            ${id}::uuid, ${dailyUser}::uuid, ${randomUUID()}::uuid, 'daily-seed',
            ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography, 'gps',
            now() - (${minutesAgo} * interval '1 minute'),
            now() - (${minutesAgo} * interval '1 minute')
          )
        `);
      }

      const sixteenthUploadId = await makeIntent(dailyUser);
      const sixteenthRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${dailyUser}`, 'idempotency-key': randomUUID() },
        payload: makeReq(sixteenthUploadId),
      });
      expect(sixteenthRes.statusCode).toBe(429);
      expect(Number(sixteenthRes.headers['retry-after'])).toBeGreaterThan(0);

      // 3. New account (< 24 h old): 3 succeed, 4th -> 429
      for (let i = 1; i <= 3; i += 1) {
        const uploadId = await makeIntent(newUser);
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/issues',
          headers: { authorization: `Bearer ${newUser}`, 'idempotency-key': randomUUID() },
          payload: makeReq(uploadId),
        });
        expect(res.statusCode, `newUser report #${i}`).toBe(201);
        createdIssueIds.push((res.json() as { id: string }).id);
      }

      const fourthUploadId = await makeIntent(newUser);
      const fourthRes = await app.inject({
        method: 'POST',
        url: '/api/v1/issues',
        headers: { authorization: `Bearer ${newUser}`, 'idempotency-key': randomUUID() },
        payload: makeReq(fourthUploadId),
      });
      expect(fourthRes.statusCode).toBe(429);
      expect(ApiError.parse(fourthRes.json()).error.code).toBe('RATE_LIMITED');

      // 4. Push token upsert reassigns user_id, updates platform and updated_at
      const reg1 = await app.inject({
        method: 'POST',
        url: '/api/v1/push-tokens',
        headers: { authorization: `Bearer ${oldUser}` },
        payload: { token: pushToken, platform: 'android' },
      });
      expect(reg1.statusCode).toBe(204);
      const [row1] = await db.db
        .select()
        .from(pushTokens)
        .where(eq(pushTokens.token, pushToken));
      expect(row1?.userId).toBe(oldUser);
      expect(row1?.platform).toBe('android');

      await new Promise((resolve) => setTimeout(resolve, 20));
      const reg2 = await app.inject({
        method: 'POST',
        url: '/api/v1/push-tokens',
        headers: { authorization: `Bearer ${newUser}` },
        payload: { token: pushToken, platform: 'ios' },
      });
      expect(reg2.statusCode).toBe(204);
      const [row2] = await db.db
        .select()
        .from(pushTokens)
        .where(eq(pushTokens.token, pushToken));
      expect(row2?.userId).toBe(newUser);
      expect(row2?.platform).toBe('ios');
      expect(row1).toBeDefined();
      expect(row2).toBeDefined();
      if (row1 && row2) {
        expect(row2.updatedAt.getTime()).toBeGreaterThanOrEqual(row1.updatedAt.getTime());
      }
    } finally {
      for (const id of createdIssueIds) {
        await db.db.execute(sql`DELETE FROM job_outbox WHERE payload->>'issueId' = ${id}`);
        await db.db.execute(sql`DELETE FROM issues WHERE id = ${id}::uuid`);
      }
      await db.db.execute(
        sql`DELETE FROM auth.users WHERE id IN (${oldUser}::uuid, ${newUser}::uuid, ${dailyUser}::uuid)`,
      );
      await app.close();
      db = null;
    }
  });
});
