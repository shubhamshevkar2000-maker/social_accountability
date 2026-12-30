import {
  ApiError,
  IssueCardPage,
  IssueDetail,
  TimelineEntry,
} from '@civicpulse/shared';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import { issueConfirmations, issueEvidence, issueStatusLogs, users } from '../src/db/schema.js';
import { createDbAuthUserLoader } from '../src/plugins/auth.js';
import { buildServer } from '../src/server.js';
import { decodeCursor, encodeCursor } from '../src/services/cursors.js';
import { createIssueReadService, type IssueReadService } from '../src/services/issues.read.js';
import { resolveEvidenceMedia } from '../src/services/media.js';
import {
  PRIVATE_MEDIA_BUCKET,
  PUBLIC_MEDIA_BUCKET,
  type StorageClient,
} from '../src/services/storage.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DEFAULT_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;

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

describe('cursor & media helpers (CI-safe)', () => {
  it('encodes and decodes valid cursors and rejects malformed or mismatched sort cursors', () => {
    const id = randomUUID();
    const encoded = encodeCursor({
      sort: 'recent',
      createdAt: '2026-12-30T06:00:00.123456Z',
      id,
    });
    expect(decodeCursor(encoded, 'recent')).toEqual({
      sort: 'recent',
      createdAt: '2026-12-30T06:00:00.123456Z',
      id,
    });

    expect(() => decodeCursor(encoded, 'nearby')).toThrow(/Invalid pagination cursor/);
    expect(() => decodeCursor('!!!not-base64!!!', 'recent')).toThrow(/Malformed/);
    expect(() =>
      decodeCursor(Buffer.from('not-json', 'utf8').toString('base64url'), 'recent'),
    ).toThrow(/Malformed/);
  });

  it('enforces media visibility contract for pending, PII, hidden, public, and privileged viewers', async () => {
    const storage = createMockStorage();
    const baseEvidence = {
      kind: 'original' as const,
      objectPath: 'original/u1/private.jpg',
      blurPath: null,
      publicPath: 'public/u1/clean.jpg',
      containsPii: false,
    };

    // Pending without blur -> null + placeholder 'pending'
    expect(
      await resolveEvidenceMedia(storage, baseEvidence, {
        verificationStatus: 'pending_verification',
        isHidden: false,
        canViewPrivateOriginal: false,
      }),
    ).toEqual({ url: null, kind: 'original', blurred: true, placeholder: 'pending' });

    // Pending with blur -> signed blur URL
    const pendingBlur = await resolveEvidenceMedia(
      storage,
      { ...baseEvidence, blurPath: 'blur/u1/small.jpg' },
      { verificationStatus: 'pending_verification', isHidden: false, canViewPrivateOriginal: false },
    );
    expect(pendingBlur.blurred).toBe(true);
    expect(pendingBlur.url).toContain('blur/u1/small.jpg');
    expect(pendingBlur.url).not.toContain('original/u1/private.jpg');

    // needs_community_verification + containsPii=false -> unblurred public_path
    const commPublic = await resolveEvidenceMedia(storage, baseEvidence, {
      verificationStatus: 'needs_community_verification',
      isHidden: false,
      canViewPrivateOriginal: false,
    });
    expect(commPublic).toEqual({
      url: `${DEFAULT_LOCAL_SUPABASE_URL}/storage/v1/object/public/${PUBLIC_MEDIA_BUCKET}/public/u1/clean.jpg`,
      kind: 'original',
      blurred: false,
      placeholder: null,
    });

    // containsPii=true without blur -> null + placeholder 'pii'
    expect(
      await resolveEvidenceMedia(
        storage,
        { ...baseEvidence, containsPii: true },
        { verificationStatus: 'ai_verified', isHidden: false, canViewPrivateOriginal: false },
      ),
    ).toEqual({ url: null, kind: 'original', blurred: true, placeholder: 'pii' });

    // Hidden -> null + placeholder 'hidden'
    expect(
      await resolveEvidenceMedia(storage, baseEvidence, {
        verificationStatus: 'ai_verified',
        isHidden: true,
        canViewPrivateOriginal: false,
      }),
    ).toEqual({ url: null, kind: 'original', blurred: true, placeholder: 'hidden' });

    // Privileged viewer -> signed private original URL
    const priv = await resolveEvidenceMedia(storage, baseEvidence, {
      verificationStatus: 'pending_verification',
      isHidden: false,
      canViewPrivateOriginal: true,
    });
    expect(priv.blurred).toBe(false);
    expect(priv.placeholder).toBeNull();
    expect(priv.url).toContain('original/u1/private.jpg');
  });
});

describe('read endpoints validation (mocked, CI-safe)', () => {
  it('rejects invalid UUIDs, invalid lat/lng/radiusM, and unauthenticated /me/issues', async () => {
    const mockReadService: IssueReadService = {
      getNearby: vi.fn(async () => ({ items: [], nextCursor: null })),
      getIssueDetail: vi.fn(),
      getIssueTimeline: vi.fn(),
      getMyIssues: vi.fn(async () => ({ items: [], nextCursor: null })),
    };

    const app = await buildServer({
      logger: false,
      checkDb: async () => true,
      issueReadService: mockReadService,
      wardService: {
        locateWard: vi.fn(async () => ({ ward: null })),
      },
    });

    try {
      const badUuid = await app.inject({ method: 'GET', url: '/api/v1/issues/not-a-uuid' });
      expect(badUuid.statusCode).toBe(400);
      expect(ApiError.parse(badUuid.json()).error.code).toBe('VALIDATION_ERROR');

      const badTimelineUuid = await app.inject({
        method: 'GET',
        url: '/api/v1/issues/not-a-uuid/timeline',
      });
      expect(badTimelineUuid.statusCode).toBe(400);

      const badNearby = await app.inject({
        method: 'GET',
        url: '/api/v1/issues/nearby?lat=99&lng=72.99&radiusM=100',
      });
      expect(badNearby.statusCode).toBe(400);

      const badWard = await app.inject({
        method: 'GET',
        url: '/api/v1/wards/locate?lat=19.07&lng=999',
      });
      expect(badWard.statusCode).toBe(400);

      const unauthMine = await app.inject({ method: 'GET', url: '/api/v1/me/issues' });
      expect(unauthMine.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });
});

describe('read endpoints integration (live Postgres / local Supabase)', () => {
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

  it('paginates cleanly across recent/nearby/priority, protects privacy & media, and locates wards', async () => {
    if (!dbReachable || !db) {
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const reporterId = randomUUID();
    const otherUserId = randomUUID();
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
      issueReadService: createIssueReadService({ db, storage }),
    });

    const seededIds: string[] = [];
    const insertIssue = async (opts: {
      lat: number;
      lng: number;
      verificationStatus: string;
      status?: string;
      isHidden?: boolean;
      severity?: number | null;
      confirmations?: number;
      affected?: number;
      createdAt: string;
      rejectionReason?: string | null;
      publicPath?: string | null;
      blurPath?: string | null;
      containsPii?: boolean;
      captureSource?: 'camera' | 'gallery';
      category?: string | null;
      departmentId?: string | null;
      wardId?: string | null;
      description?: string;
    }): Promise<string> => {
      const id = randomUUID();
      seededIds.push(id);
      await db?.db.execute(sql`
        INSERT INTO issues (
          id, reporter_id, idempotency_key, request_hash, description, category,
          location, gps_accuracy_m, location_source, captured_at,
          ward_id, department_id, verification_status, status, severity,
          confirmation_count, affected_count, rejection_reason, is_hidden, created_at
        ) VALUES (
          ${id}::uuid, ${reporterId}::uuid, ${randomUUID()}::uuid, 'seed-hash',
          ${opts.description ?? 'Seeded civic issue'}, ${opts.category ?? 'pothole'}::issue_category,
          ST_SetSRID(ST_MakePoint(${opts.lng}, ${opts.lat}), 4326)::geography, 10, 'gps',
          ${opts.createdAt}::timestamptz, ${opts.wardId ?? null}::uuid, ${opts.departmentId ?? null}::uuid,
          ${opts.verificationStatus}::verification_status, ${opts.status ?? 'open'}::issue_status,
          ${opts.severity ?? null}::smallint, ${opts.confirmations ?? 0}, ${opts.affected ?? 0},
          ${opts.rejectionReason ?? null}, ${opts.isHidden ?? false}, ${opts.createdAt}::timestamptz
        )
      `);
      await db?.db.insert(issueEvidence).values({
        issueId: id,
        uploaderId: reporterId,
        kind: 'original',
        objectPath: `original/${reporterId}/${id}.jpg`,
        blurPath: opts.blurPath ?? null,
        publicPath: opts.publicPath ?? null,
        captureSource: opts.captureSource ?? 'camera',
        containsPii: opts.containsPii ?? false,
      });
      await db?.db.insert(issueStatusLogs).values({
        issueId: id,
        actorId: reporterId,
        actorType: 'citizen',
        fromStatus: null,
        toStatus: 'open',
        publicNote: 'Issue reported',
        internalNote: 'TOP-SECRET-INTERNAL-NOTE',
      });
      return id;
    };

    try {
      await db.db.execute(
        sql`INSERT INTO auth.users (id, email) VALUES (${reporterId}::uuid, ${`r-${reporterId}@example.local`}), (${otherUserId}::uuid, ${`o-${otherUserId}@example.local`})`,
      );
      await db.db
        .update(users)
        .set({ displayName: 'Asha' })
        .where(eq(users.id, reporterId));

      const [vashiWard] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM wards WHERE code = 'VASHI-PILOT' LIMIT 1
      `;
      const [roadsDept] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM departments WHERE code = 'ROADS' LIMIT 1
      `;

      const originLat = 19.077;
      const originLng = 72.998;

      // Visible issues (5 total so limit=2 yields 3 pages: 2 + 2 + 1)
      const v1 = await insertIssue({
        lat: 19.0770123,
        lng: 72.9980123,
        verificationStatus: 'ai_verified',
        severity: 5,
        confirmations: 4,
        affected: 3,
        createdAt: '2026-12-30T05:00:00.100001Z',
        publicPath: 'public/v1.jpg',
        wardId: vashiWard?.id,
        departmentId: roadsDept?.id,
      });
      const v2 = await insertIssue({
        lat: 19.078,
        lng: 72.999,
        verificationStatus: 'pending_verification',
        severity: 2,
        createdAt: '2026-12-30T05:00:00.100002Z',
        wardId: vashiWard?.id,
      });
      const v3 = await insertIssue({
        lat: 19.079,
        lng: 73.0,
        verificationStatus: 'needs_community_verification',
        severity: 3,
        confirmations: 1,
        createdAt: '2026-12-30T05:00:00.100003Z',
        publicPath: 'public/v3.jpg',
        containsPii: false,
        wardId: vashiWard?.id,
      });
      const v4 = await insertIssue({
        lat: 19.08,
        lng: 73.001,
        verificationStatus: 'community_verified',
        severity: 4,
        confirmations: 2,
        createdAt: '2026-12-30T05:00:00.100004Z',
        blurPath: 'blur/v4.jpg',
        containsPii: true,
        wardId: vashiWard?.id,
        departmentId: roadsDept?.id,
      });
      const v5 = await insertIssue({
        lat: 19.081,
        lng: 73.002,
        verificationStatus: 'moderator_verified',
        severity: 1,
        createdAt: '2026-12-30T05:00:00.100005Z',
        publicPath: 'public/v5.jpg',
        captureSource: 'gallery',
        wardId: vashiWard?.id,
        departmentId: roadsDept?.id,
      });

      // Excluded from public feed (5 total)
      const exFlagged = await insertIssue({
        lat: originLat,
        lng: originLng,
        verificationStatus: 'flagged',
        createdAt: '2026-12-30T05:01:00Z',
        wardId: vashiWard?.id,
      });
      const exRejected = await insertIssue({
        lat: originLat,
        lng: originLng,
        verificationStatus: 'rejected',
        rejectionReason: 'Photo shows a screen',
        createdAt: '2026-12-30T05:02:00Z',
        wardId: vashiWard?.id,
      });
      const exManual = await insertIssue({
        lat: originLat,
        lng: originLng,
        verificationStatus: 'manual_review',
        createdAt: '2026-12-30T05:03:00Z',
        wardId: vashiWard?.id,
      });
      const exMerged = await insertIssue({
        lat: originLat,
        lng: originLng,
        verificationStatus: 'ai_verified',
        status: 'merged',
        createdAt: '2026-12-30T05:04:00Z',
        wardId: vashiWard?.id,
      });
      const exHidden = await insertIssue({
        lat: originLat,
        lng: originLng,
        verificationStatus: 'ai_verified',
        isHidden: true,
        createdAt: '2026-12-30T05:05:00Z',
        wardId: vashiWard?.id,
      });

      const expectedVisible = new Set([v1, v2, v3, v4, v5]);
      const expectedExcluded = new Set([exFlagged, exRejected, exManual, exMerged, exHidden]);

      // 1. Test pagination across all 3 sort modes with limit=2 (0 gaps, 0 duplicates)
      for (const sort of ['recent', 'nearby', 'priority'] as const) {
        const collected: string[] = [];
        let cursor: string | null = null;
        let pages = 0;

        do {
          const qs = new URLSearchParams({
            lat: String(originLat),
            lng: String(originLng),
            radiusM: '5000',
            sort,
            limit: '2',
          });
          if (cursor) {
            qs.set('cursor', cursor);
          }
          const res = await app.inject({
            method: 'GET',
            url: `/api/v1/issues/nearby?${qs.toString()}`,
          });
          expect(res.statusCode, `nearby ${sort}`).toBe(200);
          const page = IssueCardPage.parse(res.json());
          for (const item of page.items) {
            collected.push(item.id);
            expect(expectedExcluded.has(item.id), `${sort} must exclude ${item.id}`).toBe(false);
          }
          cursor = page.nextCursor;
          pages += 1;
        } while (cursor !== null && pages < 10);

        const unique = new Set(collected);
        expect(unique.size, `${sort} unique`).toBe(collected.length);
        for (const id of expectedVisible) {
          expect(unique.has(id), `${sort} missing ${id}`).toBe(true);
        }
      }

      // Check malformed cursor -> 400
      const badCursorRes = await app.inject({
        method: 'GET',
        url: `/api/v1/issues/nearby?lat=${originLat}&lng=${originLng}&cursor=bad_cursor`,
      });
      expect(badCursorRes.statusCode).toBe(400);
      expect(ApiError.parse(badCursorRes.json()).error.code).toBe('INVALID_CURSOR');

      // 2. Verify privacy, 5-decimal rounding, and pending/PII media protection on API-008
      const otherDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/issues/${v2}`,
        headers: { authorization: `Bearer ${otherUserId}` },
      });
      expect(otherDetailRes.statusCode).toBe(200);
      const otherDetail = IssueDetail.parse(otherDetailRes.json());
      expect(otherDetail.thumbnailUrl).toBeNull();
      expect(otherDetail.media[0]).toEqual({
        url: null,
        kind: 'original',
        blurred: true,
        placeholder: 'pending',
      });
      const rawOther = otherDetailRes.body;
      expect(rawOther).not.toContain(reporterId);
      expect(rawOther).not.toContain('example.local');
      expect(rawOther).not.toContain('TOP-SECRET-INTERNAL-NOTE');
      expect(rawOther).not.toContain(`original/${reporterId}/${v2}.jpg`);

      // Check 5-decimal coordinate rounding on v1
      const v1Res = await app.inject({ method: 'GET', url: `/api/v1/issues/${v1}` });
      const v1Detail = IssueDetail.parse(v1Res.json());
      expect(v1Detail.location.lat).toBe(19.07701);
      expect(v1Detail.location.lng).toBe(72.99801);
      expect(v1Detail.departmentName).toBe('Roads & Pavements');
      expect(v1Detail.reporterName).toBe('Asha');

      // Reporter sees signed private URL for pending v2 in API-008
      const ownerV2Res = await app.inject({
        method: 'GET',
        url: `/api/v1/issues/${v2}`,
        headers: { authorization: `Bearer ${reporterId}` },
      });
      expect(ownerV2Res.statusCode).toBe(200);
      const ownerV2 = IssueDetail.parse(ownerV2Res.json());
      expect(ownerV2.isMine).toBe(true);
      expect(ownerV2.media[0]?.blurred).toBe(false);
      expect(ownerV2.media[0]?.url).toContain(`original/${reporterId}/${v2}.jpg`);

      // 3. Rejected issue: 404 to anon/other; 200 with canAppeal=true & rejectionReason to reporter
      const rejAnon = await app.inject({ method: 'GET', url: `/api/v1/issues/${exRejected}` });
      expect(rejAnon.statusCode).toBe(404);
      const rejOther = await app.inject({
        method: 'GET',
        url: `/api/v1/issues/${exRejected}`,
        headers: { authorization: `Bearer ${otherUserId}` },
      });
      expect(rejOther.statusCode).toBe(404);

      const rejOwner = await app.inject({
        method: 'GET',
        url: `/api/v1/issues/${exRejected}`,
        headers: { authorization: `Bearer ${reporterId}` },
      });
      expect(rejOwner.statusCode).toBe(200);
      const rejDetail = IssueDetail.parse(rejOwner.json());
      expect(rejDetail.canAppeal).toBe(true);
      expect(rejDetail.rejectionReason).toBe('Photo shows a screen');

      // Verify myReactions populated accurately
      await db.db.insert(issueConfirmations).values({
        issueId: v1,
        userId: otherUserId,
        type: 'confirm',
        weight: 1,
      });
      const v1Reacted = await app.inject({
        method: 'GET',
        url: `/api/v1/issues/${v1}`,
        headers: { authorization: `Bearer ${otherUserId}` },
      });
      expect(IssueDetail.parse(v1Reacted.json()).myReactions).toEqual(['confirm']);

      // 4. API-009 timeline: ordered, no internal_note; rejected hidden from anon
      const tlAnonRejected = await app.inject({
        method: 'GET',
        url: `/api/v1/issues/${exRejected}/timeline`,
      });
      expect(tlAnonRejected.statusCode).toBe(404);

      await db.db.insert(issueStatusLogs).values({
        issueId: v1,
        actorId: reporterId,
        actorType: 'ai',
        fromStatus: 'open',
        toStatus: 'open',
        publicNote: 'AI verified issue',
        internalNote: 'CONFIDENCE-RAW-SECRET',
      });
      const tlRes = await app.inject({ method: 'GET', url: `/api/v1/issues/${v1}/timeline` });
      expect(tlRes.statusCode).toBe(200);
      const tlBody = z.object({ items: z.array(TimelineEntry) }).parse(tlRes.json());
      expect(tlBody.items).toHaveLength(2);
      expect(tlBody.items[0]?.publicNote).toBe('Issue reported');
      expect(tlBody.items[1]?.publicNote).toBe('AI verified issue');
      expect(tlRes.body).not.toContain('TOP-SECRET-INTERNAL-NOTE');
      expect(tlRes.body).not.toContain('CONFIDENCE-RAW-SECRET');
      expect(tlRes.body).not.toContain(reporterId);

      // 5. API-010 My Reports includes pending/rejected with signed URLs
      const mineRes = await app.inject({
        method: 'GET',
        url: '/api/v1/me/issues?limit=20',
        headers: { authorization: `Bearer ${reporterId}` },
      });
      expect(mineRes.statusCode).toBe(200);
      const minePage = IssueCardPage.parse(mineRes.json());
      expect(minePage.items.length).toBeGreaterThanOrEqual(10);
      const minePending = minePage.items.find((i) => i.id === v2);
      expect(minePending?.thumbnailUrl).toContain(`original/${reporterId}/${v2}.jpg`);

      // 6. API-018 Ward locate
      const insideRes = await app.inject({
        method: 'GET',
        url: '/api/v1/wards/locate?lat=19.077&lng=72.998',
      });
      expect(insideRes.statusCode).toBe(200);
      expect(insideRes.json()).toEqual({
        ward: { id: vashiWard?.id, name: 'Vashi (Pilot Placeholder)' },
      });

      const outsideRes = await app.inject({
        method: 'GET',
        url: '/api/v1/wards/locate?lat=19.12&lng=72.85',
      });
      expect(outsideRes.statusCode).toBe(200);
      expect(outsideRes.json()).toEqual({ ward: null });
    } finally {
      // Remove close on shared db via buildServer onClose only after cleanup
      for (const id of seededIds) {
        await db.db.execute(sql`DELETE FROM issues WHERE id = ${id}::uuid`);
      }
      await db.db.execute(
        sql`DELETE FROM auth.users WHERE id IN (${reporterId}::uuid, ${otherUserId}::uuid)`,
      );
      await app.close();
      db = null; // closed by Fastify onClose hook
    }
  });
});
