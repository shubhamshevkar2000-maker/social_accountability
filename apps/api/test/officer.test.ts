import { randomUUID } from 'node:crypto';
import type { OfficerQueuePage } from '@civicpulse/shared';
import { describe, expect, it } from 'vitest';
import { createDb } from '../src/db/index.js';
import type { AuthUser } from '../src/plugins/auth.js';
import { buildServer } from '../src/server.js';
import type { StorageClient } from '../src/services/storage.js';

const REQUIRE_LIVE_DB =
  process.env.REQUIRE_LIVE_DB === 'true' || process.env.REQUIRE_LIVE_DB === '1';
const LOCAL_DB_URL =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

const MOCK_STORAGE: StorageClient = {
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
};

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

describe('API-019 & API-035 RBAC guards (offline)', () => {
  it('returns 401 anon, 403 citizen/field_staff, and 403 ward_officer unrouted=true', async () => {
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
      officerService: {
        async getOfficerQueue(_user, query) {
          if (query.unrouted) {
            const { AppError } = await import('../src/plugins/errorHandler.js');
            throw AppError.forbidden('Forbidden unrouted', 'FORBIDDEN');
          }
          return { items: [], nextCursor: null };
        },
        async getOfficerIssueDetail() {
          const { AppError } = await import('../src/plugins/errorHandler.js');
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        },
      },
    });

    try {
      const anon = await app.inject({ method: 'GET', url: '/api/v1/officer/issues' });
      expect(anon.statusCode).toBe(401);

      const cit = await app.inject({
        method: 'GET',
        url: '/api/v1/officer/issues',
        headers: { authorization: 'Bearer tok-citizen' },
      });
      expect(cit.statusCode).toBe(403);

      const field = await app.inject({
        method: 'GET',
        url: '/api/v1/officer/issues',
        headers: { authorization: 'Bearer tok-field' },
      });
      expect(field.statusCode).toBe(403);

      const unrouted = await app.inject({
        method: 'GET',
        url: '/api/v1/officer/issues?unrouted=true',
        headers: { authorization: 'Bearer tok-officer' },
      });
      expect(unrouted.statusCode).toBe(403);

      const badDetail = await app.inject({
        method: 'GET',
        url: `/api/v1/officer/issues/${randomUUID()}`,
        headers: { authorization: 'Bearer tok-officer' },
      });
      expect(badDetail.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});

describe.skipIf(!REQUIRE_LIVE_DB)(
  'API-019 & API-035 live Postgres scoping, pinning, and pagination',
  () => {
    it('enforces ward/dept scope, 404 out-of-scope detail, unrouted tab, hazard pin & cursors', async () => {
      const db = createDb(LOCAL_DB_URL);
      const userIds: string[] = [];
      const issueIds: string[] = [];

      const citizenId = randomUUID();
      const wardOfficerId = randomUUID();
      const deptHeadId = randomUUID();
      const superAdminId = randomUUID();
      userIds.push(citizenId, wardOfficerId, deptHeadId, superAdminId);

      const issueRoadsHazard = randomUUID();
      const issueRoadsOld = randomUUID();
      const issueSwm = randomUUID();
      const issueUnrouted = randomUUID();
      issueIds.push(issueRoadsHazard, issueRoadsOld, issueSwm, issueUnrouted);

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
            VALUES (${uid}::uuid, 'authenticated', 'authenticated', ${`off-${uid}@civicpulse.local`})
          `;
        }

        await db.queryClient`
          UPDATE users SET role = 'ward_officer' WHERE id = ${wardOfficerId}::uuid
        `;
        await db.queryClient`
          UPDATE users SET role = 'dept_head' WHERE id = ${deptHeadId}::uuid
        `;
        await db.queryClient`
          UPDATE users SET role = 'super_admin' WHERE id = ${superAdminId}::uuid
        `;

        // ward_officer assigned ONLY to (VASHI-PILOT, ROADS)
        await db.queryClient`
          INSERT INTO staff_assignments (user_id, ward_id, department_id)
          VALUES (${wardOfficerId}::uuid, ${vashiWard.id}::uuid, ${roadsDept.id}::uuid)
        `;
        // dept_head assigned to (VASHI-PILOT, SWM)
        await db.queryClient`
          INSERT INTO staff_assignments (user_id, ward_id, department_id)
          VALUES (${deptHeadId}::uuid, ${vashiWard.id}::uuid, ${swmDept.id}::uuid)
        `;

        // Insert 4 verified issues:
        // 1) ROADS hazard (newer, severity 5 -> MUST rank above older ROADS severity 2)
        // 2) ROADS older normal (severity 2)
        // 3) SWM normal (out of ward_officer's scope!)
        // 4) Unrouted (department_id NULL -> visible to dept_head/super_admin unrouted tab only)
        const insertIssue = async (
          id: string,
          deptId: string | null,
          category: string,
          severity: number,
          ageHours: number,
          summary: string,
        ) => {
          await db.queryClient`
            INSERT INTO issues (
              id, reporter_id, ward_id, department_id, category, severity, confidence,
              summary, suggested_action, location, location_source,
              captured_at, created_at, idempotency_key, request_hash,
              verification_status, status
            )
            VALUES (
              ${id}::uuid, ${citizenId}::uuid, ${vashiWard.id}::uuid, ${deptId}::uuid,
              ${category}::issue_category, ${severity}, 0.93,
              ${summary}, 'Inspect and repair',
              ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography, 'gps',
              now() - (${ageHours} * interval '1 hour'),
              now() - (${ageHours} * interval '1 hour'),
              ${randomUUID()}::uuid, 'officer-test',
              'ai_verified', 'open'
            )
          `;
          const evId = randomUUID();
          await db.queryClient`
            INSERT INTO issue_evidence (id, issue_id, uploader_id, kind, object_path, capture_source)
            VALUES (${evId}::uuid, ${id}::uuid, ${citizenId}::uuid, 'original', ${`orig/${id}.jpg`}, 'camera')
          `;
          await db.queryClient`
            INSERT INTO ai_analyses (issue_id, evidence_id, model, prompt_version, gate_outcome)
            VALUES (${id}::uuid, ${evId}::uuid, 'gemini-3.5-flash-lite', 'civic_v1', 'ai_verified')
          `;
        };

        await insertIssue(issueRoadsHazard, roadsDept.id, 'pothole', 5, 2, 'Deep road hazard');
        await insertIssue(issueRoadsOld, roadsDept.id, 'pothole', 2, 48, 'Minor pothole');
        await insertIssue(issueSwm, swmDept.id, 'garbage', 3, 12, 'Garbage pile');
        await insertIssue(issueUnrouted, null, 'other', 3, 6, 'Unrouted issue');

        const tokenMap = new Map<string, string>([
          ['tok-officer', wardOfficerId],
          ['tok-head', deptHeadId],
          ['tok-admin', superAdminId],
        ]);

        const app = await buildServer({
          db,
          storage: MOCK_STORAGE,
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
          // 1) ward_officer queue: sees ROADS only, hazard pinned ahead of older normal
          const p1Res = await app.inject({
            method: 'GET',
            url: '/api/v1/officer/issues?limit=1',
            headers: { authorization: 'Bearer tok-officer' },
          });
          expect(p1Res.statusCode).toBe(200);
          const p1 = p1Res.json() as OfficerQueuePage;
          expect(p1.items.map((i) => i.id)).toEqual([issueRoadsHazard]);
          expect(p1.items[0]?.isSafetyHazard).toBe(true);
          expect(p1.nextCursor).not.toBeNull();

          const p2Res = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues?limit=1&cursor=${encodeURIComponent(p1.nextCursor ?? '')}`,
            headers: { authorization: 'Bearer tok-officer' },
          });
          expect(p2Res.statusCode).toBe(200);
          const p2 = p2Res.json() as OfficerQueuePage;
          expect(p2.items.map((i) => i.id)).toEqual([issueRoadsOld]);

          // 2) ward_officer detail on out-of-scope SWM & unrouted issues -> 404!
          const swmDetail = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues/${issueSwm}`,
            headers: { authorization: 'Bearer tok-officer' },
          });
          expect(swmDetail.statusCode).toBe(404);

          const unroutedDetail = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues/${issueUnrouted}`,
            headers: { authorization: 'Bearer tok-officer' },
          });
          expect(unroutedDetail.statusCode).toBe(404);

          // 3) dept_head sees SWM on routed queue and unrouted issue on unrouted=true
          const headUnrouted = await app.inject({
            method: 'GET',
            url: '/api/v1/officer/issues?unrouted=true',
            headers: { authorization: 'Bearer tok-head' },
          });
          expect(headUnrouted.statusCode).toBe(200);
          expect(
            (headUnrouted.json() as OfficerQueuePage).items.some((i) => i.id === issueUnrouted),
          ).toBe(true);

          const headOutOfScope = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues/${issueRoadsHazard}`,
            headers: { authorization: 'Bearer tok-head' },
          });
          expect(headOutOfScope.statusCode).toBe(404);

          // 4) super_admin sees AI metadata on detail endpoint
          const adminDetail = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues/${issueRoadsHazard}`,
            headers: { authorization: 'Bearer tok-admin' },
          });
          expect(adminDetail.statusCode).toBe(200);
          const body = adminDetail.json();
          expect(body.isAiGenerated).toBe(true);
          expect(body.aiModel).toBe('gemini-3.5-flash-lite');
          expect(body.suggestedAction).toBe('Inspect and repair');
          expect(body.isSafetyHazard).toBe(true);

          // 5) CORS header echoed for allowed localhost origin
          const corsRes = await app.inject({
            method: 'OPTIONS',
            url: '/api/v1/officer/issues',
            headers: { origin: 'http://127.0.0.1:3000' },
          });
          expect(corsRes.statusCode).toBe(204);
          expect(corsRes.headers['access-control-allow-origin']).toBe('http://127.0.0.1:3000');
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
  },
);
