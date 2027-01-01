import { randomUUID } from 'node:crypto';
import type { ModerationQueueItem, ModerationQueuePage } from '@civicpulse/shared';
import { describe, expect, it, vi } from 'vitest';
import { createDb } from '../src/db/index.js';
import type { AuthUser } from '../src/plugins/auth.js';
import { buildServer } from '../src/server.js';
import type { StorageClient } from '../src/services/storage.js';

const REQUIRE_LIVE_DB =
  process.env.REQUIRE_LIVE_DB === 'true' || process.env.REQUIRE_LIVE_DB === '1';
const LOCAL_DB_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

function makeFakeUser(id: string, overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id,
    displayName: 'User',
    role: 'citizen',
    isModerator: false,
    locale: 'en',
    isSuspended: false,
    consentAcceptedAt: null,
    consentVersion: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    scopes: [],
    ...overrides,
  };
}

describe('API-027 & API-028 RBAC and validation (offline)', () => {
  it('enforces 401 anon, 403 non-moderator, and 400 invalid filter/action', async () => {
    const users = new Map<string, AuthUser>([
      ['tok-citizen', makeFakeUser(randomUUID(), { role: 'citizen', isModerator: false })],
      ['tok-field', makeFakeUser(randomUUID(), { role: 'field_staff', isModerator: false })],
      ['tok-officer', makeFakeUser(randomUUID(), { role: 'ward_officer', isModerator: false })],
      ['tok-mod', makeFakeUser(randomUUID(), { role: 'citizen', isModerator: true })],
    ]);

    const app = await buildServer({
      logger: false,
      auth: {
        verifyToken: async (token) => {
          const u = users.get(token);
          if (!u) throw new Error('bad token');
          return { sub: u.id };
        },
        loadUser: async (userId) => {
          for (const u of users.values()) {
            if (u.id === userId) return u;
          }
          return null;
        },
      },
      moderationService: {
        async getQueue() {
          return { items: [], nextCursor: null };
        },
        async decideIssue() {
          throw new Error('should not be reached');
        },
      },
    });

    try {
      const sampleId = randomUUID();
      expect((await app.inject({ method: 'GET', url: '/api/v1/moderation/queue' })).statusCode).toBe(
        401,
      );
      for (const tok of ['tok-citizen', 'tok-field', 'tok-officer']) {
        expect(
          (
            await app.inject({
              method: 'GET',
              url: '/api/v1/moderation/queue',
              headers: { authorization: `Bearer ${tok}` },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: 'POST',
              url: `/api/v1/moderation/issues/${sampleId}/decision`,
              headers: { authorization: `Bearer ${tok}` },
              payload: { action: 'approve' },
            })
          ).statusCode,
        ).toBe(403);
      }

      // Moderator allowed on queue
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/moderation/queue',
            headers: { authorization: 'Bearer tok-mod' },
          })
        ).statusCode,
      ).toBe(200);

      // Invalid filter / action -> 400
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/moderation/queue?filter=invalid',
            headers: { authorization: 'Bearer tok-mod' },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/moderation/issues/${sampleId}/decision`,
            headers: { authorization: 'Bearer tok-mod' },
            payload: { action: 'delete_forever' },
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe.skipIf(!REQUIRE_LIVE_DB)('API-027 & API-028 live Postgres moderation workflows', () => {
  it('orders queue accurately, enforces self-moderation guard, routes on approve, clears public_path on reject/hide, and logs audit + outbox', async () => {
    const db = createDb(LOCAL_DB_URL);
    const deletePublicObject = vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined);
    const storage: StorageClient = {
      async createSignedUploadUrl() {
        return { signedUrl: 'http://localhost/upload', token: 'tok', path: 'x', expiresAt: '' };
      },
      async createSignedReadUrl(bucket, path) {
        return `https://storage.local/${bucket}/${path}?token=mock`;
      },
      getPublicUrl(bucket, path) {
        return `https://storage.local/${bucket}/${path}`;
      },
      async verifyUploadedObject() {
        return { sizeBytes: 1024, contentType: 'image/jpeg' };
      },
      deletePublicObject,
    };

    const userIds: string[] = [];
    const issueIds: string[] = [];

    const modId = randomUUID();
    const reporterId = randomUUID();
    const f1 = randomUUID();
    const f2 = randomUUID();
    const f3 = randomUUID();
    userIds.push(modId, reporterId, f1, f2, f3);

    const issuePii = randomUUID();
    const issueFlagged = randomUUID();
    const issueIncorrect = randomUUID();
    const issueAppealed = randomUUID();
    const issueStale = randomUUID();
    const issueOwn = randomUUID();
    issueIds.push(issuePii, issueFlagged, issueIncorrect, issueAppealed, issueStale, issueOwn);

    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      await db.queryClient`DELETE FROM job_outbox WHERE (payload->>'issueId') = ANY(${issueIds}::text[])`;
      await db.queryClient`DELETE FROM issues WHERE id = ANY(${issueIds}::uuid[])`;
      await db.queryClient`DELETE FROM auth.users WHERE id = ANY(${userIds}::uuid[])`;
    };

    let appClosed = false;
    try {
      const [vashiWard] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM wards WHERE code = 'VASHI-PILOT'
      `;
      const [roadsDept] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM departments WHERE code = 'ROADS'
      `;
      const [swmDept] = await db.queryClient<{ id: string }[]>`
        SELECT id FROM departments WHERE code = 'SWM'
      `;
      if (!vashiWard || !roadsDept || !swmDept) {
        throw new Error('Seeded VASHI-PILOT / ROADS / SWM missing');
      }

      for (const uid of userIds) {
        await db.queryClient`
          INSERT INTO auth.users (id, aud, role, email)
          VALUES (${uid}::uuid, 'authenticated', 'authenticated', ${`mod-${uid}@civicpulse.local`})
        `;
      }

      await db.queryClient`
        UPDATE users SET role = 'ward_officer', is_moderator = true WHERE id = ${modId}::uuid
      `;

      const insertIssue = async (opts: {
        id: string;
        ownerId?: string;
        deptId?: string | null;
        category?: string | null;
        verification: string;
        ageMinutes?: number;
        containsPii?: boolean;
        publicPath?: string | null;
        appealedReason?: string | null;
      }) => {
        await db.queryClient`
          INSERT INTO issues (
            id, reporter_id, ward_id, department_id, category, category_hint,
            summary, location, location_source, captured_at, created_at,
            idempotency_key, request_hash, verification_status, status,
            appealed_at, appeal_reason
          )
          VALUES (
            ${opts.id}::uuid,
            ${opts.ownerId ?? reporterId}::uuid,
            ${vashiWard.id}::uuid,
            ${opts.deptId ?? null}::uuid,
            ${opts.category ?? 'pothole'}::issue_category,
            'pothole'::issue_category,
            'Mod test issue',
            ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography,
            'gps',
            now() - (${opts.ageMinutes ?? 60} * interval '1 minute'),
            now() - (${opts.ageMinutes ?? 60} * interval '1 minute'),
            ${randomUUID()}::uuid,
            'mod-test',
            ${opts.verification}::verification_status,
            'open',
            ${opts.appealedReason ? new Date().toISOString() : null}::timestamptz,
            ${opts.appealedReason ?? null}
          )
        `;
        await db.queryClient`
          INSERT INTO issue_evidence (
            id, issue_id, uploader_id, kind, object_path, public_path, capture_source, contains_pii
          )
          VALUES (
            ${randomUUID()}::uuid, ${opts.id}::uuid, ${opts.ownerId ?? reporterId}::uuid,
            'original', ${`orig/${opts.id}.jpg`}, ${opts.publicPath ?? null}, 'camera',
            ${opts.containsPii ?? false}
          )
        `;
      };

      await insertIssue({ id: issuePii, verification: 'manual_review', containsPii: true });
      await insertIssue({
        id: issueFlagged,
        verification: 'flagged',
        publicPath: `pub/${issueFlagged}.jpg`,
      });
      await insertIssue({
        id: issueIncorrect,
        verification: 'ai_verified',
        deptId: roadsDept.id,
        publicPath: `pub/${issueIncorrect}.jpg`,
      });
      await db.queryClient`
        INSERT INTO issue_confirmations (issue_id, user_id, type, reason, weight)
        VALUES
          (${issueIncorrect}::uuid, ${f1}::uuid, 'report_incorrect', 'Already repaired', 2),
          (${issueIncorrect}::uuid, ${f2}::uuid, 'report_incorrect', 'Wrong street', 2),
          (${issueIncorrect}::uuid, ${f3}::uuid, 'report_incorrect', 'Duplicate photo', 2)
      `;
      await insertIssue({
        id: issueAppealed,
        verification: 'manual_review',
        appealedReason: 'This was a real hazard in Sector 17',
      });
      await insertIssue({
        id: issueStale,
        verification: 'pending_verification',
        ageMinutes: 50,
      });
      await insertIssue({
        id: issueOwn,
        ownerId: modId,
        verification: 'flagged',
      });

      const app = await buildServer({
        db,
        storage,
        logger: false,
        auth: {
          verifyToken: async (token) => {
            if (token !== 'tok-mod') throw new Error('invalid');
            return { sub: modId };
          },
        },
      });

      try {
        // 1) Queue order check (pii -> flagged -> incorrect -> appealed -> stale)
        const qRes = await app.inject({
          method: 'GET',
          url: '/api/v1/moderation/queue?limit=50',
          headers: { authorization: 'Bearer tok-mod' },
        });
        expect(qRes.statusCode).toBe(200);
        const q = qRes.json() as ModerationQueuePage;
        const ourOrder = q.items
          .filter((item) => issueIds.includes(item.id))
          .map((item) => `${item.id}:${item.queueReason}`);
        expect(ourOrder).toEqual([
          `${issuePii}:pii`,
          `${issueFlagged}:flagged`,
          `${issueOwn}:flagged`,
          `${issueIncorrect}:incorrect`,
          `${issueAppealed}:appealed`,
          `${issueStale}:stale`,
        ]);

        // Incorrect reasons surfaced without leaking voter IDs
        const incItem = q.items.find((i) => i.id === issueIncorrect);
        expect(incItem?.incorrectCount).toBe(3);
        expect(incItem?.incorrectWeight).toBe(6);
        expect(incItem?.incorrectReasons).toHaveLength(3);

        // 2) Self-moderation blocked (403)
        const selfModRes = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueOwn}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'approve' },
        });
        expect(selfModRes.statusCode).toBe(403);

        // 3) Approve PII issue: routes deterministically to ROADS, keeps public_path NULL
        const approveRes = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issuePii}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'approve', reason: 'Verified genuine hazard, keep PII private' },
        });
        expect(approveRes.statusCode).toBe(200);
        const approved = approveRes.json() as ModerationQueueItem;
        expect(approved.verificationStatus).toBe('moderator_verified');
        expect(approved.departmentId).toBe(roadsDept.id);
        expect(approved.containsPii).toBe(true);

        const [piiEv] = await db.queryClient<{ public_path: string | null }[]>`
          SELECT public_path FROM issue_evidence WHERE issue_id = ${issuePii}::uuid
        `;
        expect(piiEv?.public_path).toBeNull();

        // 4) Reject requires reason (422), valid reject clears public_path & deletes public object
        const rejectNoReason = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueFlagged}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'reject' },
        });
        expect(rejectNoReason.statusCode).toBe(422);

        const rejectRes = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueFlagged}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'reject', reason: 'Photo appears to be a screen capture' },
        });
        expect(rejectRes.statusCode).toBe(200);
        expect((rejectRes.json() as ModerationQueueItem).verificationStatus).toBe('rejected');
        expect(deletePublicObject).toHaveBeenCalledWith(`pub/${issueFlagged}.jpg`);

        // 5) Recategorise requires category (422), valid garbage reroutes to SWM
        const recatMissing = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueIncorrect}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'recategorise' },
        });
        expect(recatMissing.statusCode).toBe(422);

        const recatRes = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueIncorrect}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'recategorise', category: 'garbage', reason: 'Clearly waste pile' },
        });
        expect(recatRes.statusCode).toBe(200);
        const recatted = recatRes.json() as ModerationQueueItem;
        expect(recatted.category).toBe('garbage');
        expect(recatted.departmentId).toBe(swmDept.id);

        // 6) Hide requires reason (422), valid hides & clears public_path, then restore
        const hideMissing = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueIncorrect}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'hide' },
        });
        expect(hideMissing.statusCode).toBe(422);

        const hideRes = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueIncorrect}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'hide', reason: 'Temporary takedown during review' },
        });
        expect(hideRes.statusCode).toBe(200);
        expect((hideRes.json() as ModerationQueueItem).isHidden).toBe(true);
        expect(deletePublicObject).toHaveBeenCalledWith(`pub/${issueIncorrect}.jpg`);

        const hiddenQueue = await app.inject({
          method: 'GET',
          url: '/api/v1/moderation/queue?filter=hidden',
          headers: { authorization: 'Bearer tok-mod' },
        });
        expect(hiddenQueue.statusCode).toBe(200);
        expect((hiddenQueue.json() as ModerationQueuePage).items.some((i) => i.id === issueIncorrect)).toBe(true);

        const restoreRes = await app.inject({
          method: 'POST',
          url: `/api/v1/moderation/issues/${issueIncorrect}/decision`,
          headers: { authorization: 'Bearer tok-mod' },
          payload: { action: 'restore', reason: 'Reviewed and safe' },
        });
        expect(restoreRes.statusCode).toBe(200);
        expect((restoreRes.json() as ModerationQueueItem).isHidden).toBe(false);

        // Verify audit trail & push outbox rows
        const modLogs = await db.queryClient<{ action: string }[]>`
          SELECT action FROM moderation_actions
          WHERE issue_id = ANY(${[issuePii, issueFlagged, issueIncorrect]}::uuid[])
          ORDER BY id ASC
        `;
        expect(modLogs.map((l) => l.action)).toEqual([
          'approve',
          'reject',
          'recategorise',
          'hide',
          'restore',
        ]);

        const pushEvents = await db.queryClient<{ event: string }[]>`
          SELECT payload->>'event' AS event FROM job_outbox
          WHERE job_type = 'send_push' AND (payload->>'issueId') = ANY(${[issuePii, issueFlagged]}::text[])
          ORDER BY id ASC
        `;
        expect(pushEvents.map((e) => e.event)).toEqual(['moderator_verified', 'rejected']);
      } finally {
        await cleanup();
        await app.close();
        appClosed = true;
      }
    } finally {
      if (!appClosed) {
        await cleanup();
        await db.close();
      }
    }
  });
});
