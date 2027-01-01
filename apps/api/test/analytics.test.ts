import { randomUUID } from 'node:crypto';
import type { AnalyticsHeatmapRes, AnalyticsSummaryRes } from '@civicpulse/shared';
import { describe, expect, it } from 'vitest';
import { createDb } from '../src/db/index.js';
import type { AuthUser } from '../src/plugins/auth.js';
import { buildServer } from '../src/server.js';

const REQUIRE_LIVE_DB =
  process.env.REQUIRE_LIVE_DB === 'true' || process.env.REQUIRE_LIVE_DB === '1';
const LOCAL_DB_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

function makeFakeUser(id: string, overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id,
    displayName: 'Staff User',
    role: 'ward_officer',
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

describe('API-024 & API-025 RBAC and query validation (offline)', () => {
  it('enforces 401 anon, 403 citizen/field_staff, and 400 invalid date range', async () => {
    const users = new Map<string, AuthUser>([
      ['tok-citizen', makeFakeUser(randomUUID(), { role: 'citizen' })],
      ['tok-field', makeFakeUser(randomUUID(), { role: 'field_staff' })],
      ['tok-officer', makeFakeUser(randomUUID(), { role: 'ward_officer' })],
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
      analyticsService: {
        async getSummary() {
          throw new Error('should not be reached');
        },
        async getHeatmap() {
          throw new Error('should not be reached');
        },
      },
    });

    try {
      for (const url of [
        '/api/v1/officer/analytics/summary',
        '/api/v1/officer/analytics/heatmap',
      ]) {
        expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
        expect(
          (
            await app.inject({
              method: 'GET',
              url,
              headers: { authorization: 'Bearer tok-citizen' },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: 'GET',
              url,
              headers: { authorization: 'Bearer tok-field' },
            })
          ).statusCode,
        ).toBe(403);
        expect(
          (
            await app.inject({
              method: 'GET',
              url: `${url}?from=2026-12-31&to=2026-12-01`,
              headers: { authorization: 'Bearer tok-officer' },
            })
          ).statusCode,
        ).toBe(400);
        expect(
          (
            await app.inject({
              method: 'GET',
              url: `${url}?wardId=not-a-uuid`,
              headers: { authorization: 'Bearer tok-officer' },
            })
          ).statusCode,
        ).toBe(400);
      }
    } finally {
      await app.close();
    }
  });
});

describe.skipIf(!REQUIRE_LIVE_DB)('API-024 & API-025 live Postgres analytics & heatmap', () => {
  it('computes scoped counts, median ack hours, ageing buckets, heatmap points, and 403 widening guard', async () => {
    const db = createDb(LOCAL_DB_URL);
    const userIds: string[] = [];
    const issueIds: string[] = [];

    const citizenId = randomUUID();
    const wardOfficerId = randomUUID();
    const deptHeadId = randomUUID();
    const superAdminId = randomUUID();
    userIds.push(citizenId, wardOfficerId, deptHeadId, superAdminId);

    const r1 = randomUUID(); // ROADS open <24h (sev 5)
    const r2 = randomUUID(); // ROADS acknowledged 2d old (ack after 4h)
    const r3 = randomUUID(); // ROADS resolved 10d old (ack after 2h, excluded from ageing!)
    const s1 = randomUUID(); // SWM open 5d old (sev 3)
    const hiddenIssue = randomUUID(); // hidden -> excluded everywhere
    const pendingIssue = randomUUID(); // pending_verification -> excluded everywhere
    issueIds.push(r1, r2, r3, s1, hiddenIssue, pendingIssue);

    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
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
          VALUES (${uid}::uuid, 'authenticated', 'authenticated', ${`ana-${uid}@civicpulse.local`})
        `;
      }

      await db.queryClient`UPDATE users SET role = 'ward_officer' WHERE id = ${wardOfficerId}::uuid`;
      await db.queryClient`UPDATE users SET role = 'dept_head' WHERE id = ${deptHeadId}::uuid`;
      await db.queryClient`UPDATE users SET role = 'super_admin' WHERE id = ${superAdminId}::uuid`;

      await db.queryClient`
        INSERT INTO staff_assignments (user_id, ward_id, department_id)
        VALUES
          (${wardOfficerId}::uuid, ${vashiWard.id}::uuid, ${roadsDept.id}::uuid),
          (${deptHeadId}::uuid, ${vashiWard.id}::uuid, ${swmDept.id}::uuid)
      `;

      const insertIssue = async (opts: {
        id: string;
        deptId: string;
        category: string;
        status: string;
        verification: string;
        severity: number;
        ageHours: number;
        hidden?: boolean;
        ackAfterHours?: number;
        lng?: number;
        lat?: number;
      }) => {
        await db.queryClient`
          INSERT INTO issues (
            id, reporter_id, ward_id, department_id, category, severity, confidence,
            summary, location, location_source, captured_at, created_at,
            idempotency_key, request_hash, verification_status, status, is_hidden
          )
          VALUES (
            ${opts.id}::uuid, ${citizenId}::uuid, ${vashiWard.id}::uuid, ${opts.deptId}::uuid,
            ${opts.category}::issue_category, ${opts.severity}, 0.9,
            'Analytics test',
            ST_SetSRID(ST_MakePoint(${opts.lng ?? 72.9981234}, ${opts.lat ?? 19.0771234}), 4326)::geography,
            'gps',
            now() - (${opts.ageHours} * interval '1 hour'),
            now() - (${opts.ageHours} * interval '1 hour'),
            ${randomUUID()}::uuid, 'analytics-test',
            ${opts.verification}::verification_status,
            ${opts.status}::issue_status,
            ${opts.hidden ?? false}
          )
        `;
        if (opts.ackAfterHours !== undefined) {
          await db.queryClient`
            INSERT INTO issue_status_logs (issue_id, actor_id, actor_type, from_status, to_status, created_at)
            VALUES (
              ${opts.id}::uuid, ${wardOfficerId}::uuid, 'staff', 'open', 'acknowledged',
              now() - (${opts.ageHours - opts.ackAfterHours} * interval '1 hour')
            )
          `;
        }
      };

      await insertIssue({
        id: r1,
        deptId: roadsDept.id,
        category: 'pothole',
        status: 'open',
        verification: 'ai_verified',
        severity: 5,
        ageHours: 6,
      });
      await insertIssue({
        id: r2,
        deptId: roadsDept.id,
        category: 'pothole',
        status: 'acknowledged',
        verification: 'community_verified',
        severity: 3,
        ageHours: 48,
        ackAfterHours: 4,
      });
      await insertIssue({
        id: r3,
        deptId: roadsDept.id,
        category: 'pothole',
        status: 'resolved',
        verification: 'moderator_verified',
        severity: 2,
        ageHours: 240,
        ackAfterHours: 2,
      });
      await insertIssue({
        id: s1,
        deptId: swmDept.id,
        category: 'garbage',
        status: 'open',
        verification: 'ai_verified',
        severity: 3,
        ageHours: 120,
        lat: 19.0812345,
        lng: 72.9994567,
      });
      await insertIssue({
        id: hiddenIssue,
        deptId: roadsDept.id,
        category: 'pothole',
        status: 'open',
        verification: 'ai_verified',
        severity: 5,
        ageHours: 1,
        hidden: true,
      });
      await insertIssue({
        id: pendingIssue,
        deptId: roadsDept.id,
        category: 'pothole',
        status: 'open',
        verification: 'pending_verification',
        severity: 5,
        ageHours: 1,
      });

      const tokenMap = new Map<string, string>([
        ['tok-officer', wardOfficerId],
        ['tok-head', deptHeadId],
        ['tok-admin', superAdminId],
      ]);

      const app = await buildServer({
        db,
        logger: false,
        auth: {
          verifyToken: async (token) => {
            const uid = tokenMap.get(token);
            if (!uid) throw new Error('invalid');
            return { sub: uid };
          },
        },
      });

      try {
        // 1) ward_officer sees ONLY ROADS (3 verified non-hidden issues; median ack = (2+4)/2 = 3h)
        const officerSummaryRes = await app.inject({
          method: 'GET',
          url: '/api/v1/officer/analytics/summary',
          headers: { authorization: 'Bearer tok-officer' },
        });
        expect(officerSummaryRes.statusCode).toBe(200);
        const officerSummary = officerSummaryRes.json() as AnalyticsSummaryRes;
        expect(officerSummary.totalIssues).toBeGreaterThanOrEqual(3);
        expect(officerSummary.byCategory.pothole).toBeGreaterThanOrEqual(3);
        expect(officerSummary.byCategory.garbage).toBe(0);
        expect(officerSummary.medianAckHours).toBe(3);
        expect(officerSummary.ageing.lt24h).toBeGreaterThanOrEqual(1);
        expect(officerSummary.ageing.d1to3).toBeGreaterThanOrEqual(1);

        // 2) Attempting to widen scope with departmentId=SWM -> 403
        const widenRes = await app.inject({
          method: 'GET',
          url: `/api/v1/officer/analytics/summary?departmentId=${swmDept.id}`,
          headers: { authorization: 'Bearer tok-officer' },
        });
        expect(widenRes.statusCode).toBe(403);

        // 3) dept_head scoped to SWM sees garbage only and 0 potholes
        const headSummaryRes = await app.inject({
          method: 'GET',
          url: '/api/v1/officer/analytics/summary',
          headers: { authorization: 'Bearer tok-head' },
        });
        expect(headSummaryRes.statusCode).toBe(200);
        const headSummary = headSummaryRes.json() as AnalyticsSummaryRes;
        expect(headSummary.byCategory.garbage).toBeGreaterThanOrEqual(1);
        expect(headSummary.byCategory.pothole).toBe(0);

        // 4) super_admin heatmap with rounded coords and department filter
        const hmRes = await app.inject({
          method: 'GET',
          url: `/api/v1/officer/analytics/heatmap?departmentId=${swmDept.id}`,
          headers: { authorization: 'Bearer tok-admin' },
        });
        expect(hmRes.statusCode).toBe(200);
        const hm = hmRes.json() as AnalyticsHeatmapRes;
        expect(hm.points.some((p) => p[0] === 19.08123 && p[1] === 72.99946 && p[2] === 3)).toBe(
          true,
        );

        // 5) Future date window returns clean empty result (no NaN/null errors)
        const emptySummaryRes = await app.inject({
          method: 'GET',
          url: '/api/v1/officer/analytics/summary?from=2099-01-01&to=2099-01-31',
          headers: { authorization: 'Bearer tok-admin' },
        });
        expect(emptySummaryRes.statusCode).toBe(200);
        const emptySummary = emptySummaryRes.json() as AnalyticsSummaryRes;
        expect(emptySummary.totalIssues).toBe(0);
        expect(emptySummary.medianAckHours).toBeNull();
        expect(emptySummary.ageing).toEqual({ lt24h: 0, d1to3: 0, d3to7: 0, gt7d: 0 });

        const emptyHmRes = await app.inject({
          method: 'GET',
          url: '/api/v1/officer/analytics/heatmap?from=2099-01-01&to=2099-01-31',
          headers: { authorization: 'Bearer tok-admin' },
        });
        expect(emptyHmRes.statusCode).toBe(200);
        expect((emptyHmRes.json() as AnalyticsHeatmapRes).points).toEqual([]);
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
