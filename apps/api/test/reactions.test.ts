import { ApiError, IssueDetail, ReactionCountsRes } from '@civicpulse/shared';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import {
  issueEvidence,
  issues,
  issueStatusLogs,
  jobOutbox,
  users,
} from '../src/db/schema.js';
import { createDbAuthUserLoader, type AuthUser } from '../src/plugins/auth.js';
import { buildServer } from '../src/server.js';
import { createIssueReadService } from '../src/services/issues.read.js';
import {
  PRIVATE_MEDIA_BUCKET,
  type StorageClient,
} from '../src/services/storage.js';
import {
  createAppealService,
  createReactionService,
  type AppealService,
  type ReactionService,
} from '../src/services/verification.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DEFAULT_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;

const CITIZEN_ID = '00000000-0000-4000-8000-000000000401';
const NO_CONSENT_ID = '00000000-0000-4000-8000-000000000402';
const OFFICER_ID = '00000000-0000-4000-8000-000000000403';
const ISSUE_ID = '55555555-5555-4555-8555-555555555501';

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

function createMockStorage(): StorageClient {
  return {
    async createSignedUploadUrl(objectPath: string) {
      return {
        signedUrl: `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${objectPath}?token=up`,
        token: 'up',
        path: objectPath,
        expiresAt: '2026-12-30T12:00:00.000Z',
      };
    },
    async createSignedReadUrl(bucket: string, objectPath: string) {
      return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/sign/${bucket}/${objectPath}?token=read`;
    },
    getPublicUrl(bucket: string, objectPath: string) {
      return `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/public/${bucket}/${objectPath}`;
    },
    async verifyUploadedObject() {
      return { sizeBytes: 1000, contentType: 'image/jpeg' };
    },
  };
}

describe('reactions & appeals auth/RBAC/validation matrix (mocked, CI-safe)', () => {
  it('enforces auth, citizen role, consent, reaction type, and AppealReq validation', async () => {
    const mockReaction: ReactionService = {
      putReaction: vi.fn(async (): Promise<ReactionCountsRes> => ({
        confirmationCount: 1,
        affectedCount: 0,
        myReactions: ['confirm'],
        verificationStatus: 'needs_community_verification',
      })),
      deleteReaction: vi.fn(async (): Promise<ReactionCountsRes> => ({
        confirmationCount: 0,
        affectedCount: 0,
        myReactions: [],
        verificationStatus: 'needs_community_verification',
      })),
    };
    const mockAppeal: AppealService = {
      submitAppeal: vi.fn(),
    };

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: async (id) => FIXTURE_USERS[id] ?? null,
      },
      reactionService: mockReaction,
      appealService: mockAppeal,
    });

    try {
      // Unauthenticated -> 401
      expect(
        (await app.inject({ method: 'PUT', url: `/api/v1/issues/${ISSUE_ID}/reactions/confirm` }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: `/api/v1/issues/${ISSUE_ID}/reactions/confirm`,
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/issues/${ISSUE_ID}/appeal`,
            payload: { reason: 'Clear hazard visible in photo' },
          })
        ).statusCode,
      ).toBe(401);

      // Staff role -> 403
      const staffHeaders = { authorization: `Bearer ${OFFICER_ID}` };
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `/api/v1/issues/${ISSUE_ID}/reactions/confirm`,
            headers: staffHeaders,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/issues/${ISSUE_ID}/appeal`,
            headers: staffHeaders,
            payload: { reason: 'Clear hazard visible in photo' },
          })
        ).statusCode,
      ).toBe(403);

      // Missing consent -> 422
      const noConsentHeaders = { authorization: `Bearer ${NO_CONSENT_ID}` };
      const noConsentReact = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${ISSUE_ID}/reactions/confirm`,
        headers: noConsentHeaders,
      });
      expect(noConsentReact.statusCode).toBe(422);
      expect(ApiError.parse(noConsentReact.json()).error.code).toBe('CONSENT_REQUIRED');

      const noConsentAppeal = await app.inject({
        method: 'POST',
        url: `/api/v1/issues/${ISSUE_ID}/appeal`,
        headers: noConsentHeaders,
        payload: { reason: 'Clear hazard visible in photo' },
      });
      expect(noConsentAppeal.statusCode).toBe(422);

      // Invalid reaction type -> 400
      const citHeaders = { authorization: `Bearer ${CITIZEN_ID}` };
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `/api/v1/issues/${ISSUE_ID}/reactions/upvote`,
            headers: citHeaders,
          })
        ).statusCode,
      ).toBe(400);

      // Invalid AppealReq -> 400
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/issues/${ISSUE_ID}/appeal`,
            headers: citHeaders,
            payload: { reason: 'no' },
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe('reactions, community verification & appeal integration (live Postgres)', () => {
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

  it('verifies threshold routing, anti-abuse rule, and one-time rejection appeal', async () => {
    if (!dbReachable || !db) {
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const reporterId = randomUUID();
    const u1 = randomUUID();
    const u2 = randomUUID();
    const u3 = randomUUID();
    const u4 = randomUUID();
    const u5 = randomUUID();
    const storage = createMockStorage();
    const issueReadService = createIssueReadService({ db, storage });

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      db,
      storage,
      auth: {
        verifyToken: async (token) => ({ sub: token }),
        loadUser: createDbAuthUserLoader(db),
      },
      issueReadService,
      reactionService: createReactionService(db),
      appealService: createAppealService(db, issueReadService),
    });

    const createdIssueIds: string[] = [];
    try {
      const userIds = [reporterId, u1, u2, u3, u4, u5];
      for (const id of userIds) {
        await db.db.execute(
          sql`INSERT INTO auth.users (id, email) VALUES (${id}::uuid, ${`t-${id}@example.local`})`,
        );
        await db.db
          .update(users)
          .set({
            displayName: `User ${id.slice(0, 4)}`,
            role: 'citizen',
            consentAcceptedAt: new Date(),
            consentVersion: 'v1',
          })
          .where(eq(users.id, id));
      }

      const [vashiWard] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM wards WHERE code = 'VASHI-PILOT' LIMIT 1
      `;
      const [swmDept] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM departments WHERE code = 'SWM' LIMIT 1
      `;
      expect(vashiWard?.id).toBeTruthy();
      expect(swmDept?.id).toBeTruthy();

      const insertIssue = async (opts: {
        verificationStatus: string;
        category: string;
        rejectionReason?: string | null;
      }): Promise<string> => {
        const id = randomUUID();
        createdIssueIds.push(id);
        await db?.db.execute(sql`
          INSERT INTO issues (
            id, reporter_id, idempotency_key, request_hash, description, category,
            location, location_source, captured_at, ward_id,
            verification_status, status, rejection_reason
          ) VALUES (
            ${id}::uuid, ${reporterId}::uuid, ${randomUUID()}::uuid, 'test-hash',
            'Test garbage pile', ${opts.category}::issue_category,
            ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography, 'gps', now(),
            ${vashiWard?.id ?? null}::uuid, ${opts.verificationStatus}::verification_status,
            'open', ${opts.rejectionReason ?? null}
          )
        `);
        await db?.db.insert(issueEvidence).values({
          issueId: id,
          uploaderId: reporterId,
          kind: 'original',
          objectPath: `original/${reporterId}/${id}.jpg`,
          captureSource: 'camera',
          containsPii: false,
        });
        return id;
      };

      const communityIssueId = await insertIssue({
        verificationStatus: 'needs_community_verification',
        category: 'garbage',
      });
      const rejectedIssueId = await insertIssue({
        verificationStatus: 'rejected',
        category: 'garbage',
        rejectionReason: 'Unclear photo',
      });

      // 1. report_incorrect without reason -> 400
      const noReason = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${communityIssueId}/reactions/report_incorrect`,
        headers: { authorization: `Bearer ${u1}` },
        payload: {},
      });
      expect(noReason.statusCode).toBe(400);
      expect(ApiError.parse(noReason.json()).error.code).toBe('REASON_REQUIRED');

      // 2. Self-confirm -> 422 (confirmation_count remains 0)
      const selfConfirm = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${communityIssueId}/reactions/confirm`,
        headers: { authorization: `Bearer ${reporterId}` },
      });
      expect(selfConfirm.statusCode).toBe(422);
      expect(ApiError.parse(selfConfirm.json()).error.code).toBe('SELF_CONFIRM_NOT_ALLOWED');

      // 3. 1st and 2nd confirmers + idempotent replay -> stays needs_community_verification, department_id NULL
      const c1 = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${communityIssueId}/reactions/confirm`,
        headers: { authorization: `Bearer ${u1}` },
      });
      expect(c1.statusCode).toBe(200);
      expect(ReactionCountsRes.parse(c1.json())).toMatchObject({
        confirmationCount: 1,
        affectedCount: 0,
        myReactions: ['confirm'],
        verificationStatus: 'needs_community_verification',
      });

      const c2 = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${communityIssueId}/reactions/confirm`,
        headers: { authorization: `Bearer ${u2}` },
      });
      expect(c2.statusCode).toBe(200);
      expect(ReactionCountsRes.parse(c2.json()).verificationStatus).toBe(
        'needs_community_verification',
      );

      // Replay u2 confirm -> idempotent (still 2 distinct confirmers)
      const c2Replay = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${communityIssueId}/reactions/confirm`,
        headers: { authorization: `Bearer ${u2}` },
      });
      expect(c2Replay.statusCode).toBe(200);
      expect(ReactionCountsRes.parse(c2Replay.json())).toMatchObject({
        confirmationCount: 2,
        verificationStatus: 'needs_community_verification',
      });

      const [beforeThird] = await db.db
        .select({ departmentId: issues.departmentId })
        .from(issues)
        .where(eq(issues.id, communityIssueId));
      expect(beforeThird?.departmentId).toBeNull();

      // 4. 3rd distinct confirmer -> community_verified, routed to SWM, logs + send_push outbox
      const c3 = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${communityIssueId}/reactions/confirm`,
        headers: { authorization: `Bearer ${u3}` },
      });
      expect(c3.statusCode).toBe(200);
      expect(ReactionCountsRes.parse(c3.json())).toMatchObject({
        confirmationCount: 3,
        verificationStatus: 'community_verified',
      });

      const [afterThird] = await db.db
        .select({
          verificationStatus: issues.verificationStatus,
          departmentId: issues.departmentId,
        })
        .from(issues)
        .where(eq(issues.id, communityIssueId));
      expect(afterThird?.verificationStatus).toBe('community_verified');
      expect(afterThird?.departmentId).toBe(swmDept?.id);

      const sysLogs = await db.db
        .select()
        .from(issueStatusLogs)
        .where(eq(issueStatusLogs.issueId, communityIssueId));
      expect(sysLogs.some((l) => l.toStatus === 'community_verified' && l.actorType === 'system')).toBe(
        true,
      );

      const pushOutbox = await db.db
        .select()
        .from(jobOutbox)
        .where(sql`${jobOutbox.payload}->>'issueId' = ${communityIssueId}`);
      expect(pushOutbox.some((o) => o.jobType === 'send_push' && o.status === 'pending')).toBe(true);

      // 5. DELETE confirm decrements count without downgrading community_verified
      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/issues/${communityIssueId}/reactions/confirm`,
        headers: { authorization: `Bearer ${u3}` },
      });
      expect(delRes.statusCode).toBe(200);
      expect(ReactionCountsRes.parse(delRes.json())).toMatchObject({
        confirmationCount: 2,
        myReactions: [],
        verificationStatus: 'community_verified',
      });

      // Deleting absent reaction is idempotent
      const delAgain = await app.inject({
        method: 'DELETE',
        url: `/api/v1/issues/${communityIssueId}/reactions/confirm`,
        headers: { authorization: `Bearer ${u3}` },
      });
      expect(delAgain.statusCode).toBe(200);
      expect(ReactionCountsRes.parse(delAgain.json()).confirmationCount).toBe(2);

      // 6. im_affected increment/decrement + 5 report_incorrect never hide or reject issue
      const affAdd = await app.inject({
        method: 'PUT',
        url: `/api/v1/issues/${communityIssueId}/reactions/im_affected`,
        headers: { authorization: `Bearer ${u1}` },
      });
      expect(ReactionCountsRes.parse(affAdd.json()).affectedCount).toBe(1);

      const affDel = await app.inject({
        method: 'DELETE',
        url: `/api/v1/issues/${communityIssueId}/reactions/im_affected`,
        headers: { authorization: `Bearer ${u1}` },
      });
      expect(ReactionCountsRes.parse(affDel.json()).affectedCount).toBe(0);

      for (const id of [u1, u2, u3, u4, u5]) {
        const rep = await app.inject({
          method: 'PUT',
          url: `/api/v1/issues/${communityIssueId}/reactions/report_incorrect`,
          headers: { authorization: `Bearer ${id}` },
          payload: { reason: 'Already cleared earlier' },
        });
        expect(rep.statusCode).toBe(200);
      }

      const [afterReports] = await db.db
        .select({
          isHidden: issues.isHidden,
          verificationStatus: issues.verificationStatus,
        })
        .from(issues)
        .where(eq(issues.id, communityIssueId));
      expect(afterReports?.isHidden).toBe(false);
      expect(afterReports?.verificationStatus).toBe('community_verified');

      // 7. Appeal flow (API-032)
      const otherAppeal = await app.inject({
        method: 'POST',
        url: `/api/v1/issues/${rejectedIssueId}/appeal`,
        headers: { authorization: `Bearer ${u1}` },
        payload: { reason: 'Not my issue' },
      });
      expect(otherAppeal.statusCode).toBe(404);

      const nonRejectedAppeal = await app.inject({
        method: 'POST',
        url: `/api/v1/issues/${communityIssueId}/appeal`,
        headers: { authorization: `Bearer ${reporterId}` },
        payload: { reason: 'Trying to appeal verified issue' },
      });
      expect(nonRejectedAppeal.statusCode).toBe(422);
      expect(ApiError.parse(nonRejectedAppeal.json()).error.code).toBe('APPEAL_NOT_ALLOWED');

      const validAppeal = await app.inject({
        method: 'POST',
        url: `/api/v1/issues/${rejectedIssueId}/appeal`,
        headers: { authorization: `Bearer ${reporterId}` },
        payload: { reason: 'Garbage dump is clearly visible on main road' },
      });
      expect(validAppeal.statusCode).toBe(200);
      const appealedDetail = IssueDetail.parse(validAppeal.json());
      expect(appealedDetail.verificationStatus).toBe('manual_review');
      expect(appealedDetail.canAppeal).toBe(false);
      expect(appealedDetail.appealedAt).not.toBeNull();
      expect(appealedDetail.appealReason).toBe('Garbage dump is clearly visible on main road');

      const appealLogs = await db.db
        .select()
        .from(issueStatusLogs)
        .where(eq(issueStatusLogs.issueId, rejectedIssueId));
      expect(
        appealLogs.some(
          (l) =>
            l.fromStatus === 'rejected' &&
            l.toStatus === 'manual_review' &&
            l.actorType === 'citizen',
        ),
      ).toBe(true);

      const secondAppeal = await app.inject({
        method: 'POST',
        url: `/api/v1/issues/${rejectedIssueId}/appeal`,
        headers: { authorization: `Bearer ${reporterId}` },
        payload: { reason: 'Appealing a second time' },
      });
      expect(secondAppeal.statusCode).toBe(409);
      expect(ApiError.parse(secondAppeal.json()).error.code).toBe('ALREADY_APPEALED');
    } finally {
      for (const id of createdIssueIds) {
        await db.db.execute(sql`DELETE FROM job_outbox WHERE payload->>'issueId' = ${id}`);
        await db.db.execute(sql`DELETE FROM issues WHERE id = ${id}::uuid`);
      }
      await db.db.execute(
        sql`DELETE FROM auth.users WHERE id IN (${reporterId}::uuid, ${u1}::uuid, ${u2}::uuid, ${u3}::uuid, ${u4}::uuid, ${u5}::uuid)`,
      );
      await app.close();
      db = null;
    }
  });
});
