import { randomUUID } from 'node:crypto';
import type {
  OfficerIssueDetail,
  OfficerQueuePage,
  OfficerRoutingOptionsRes,
} from '@civicpulse/shared';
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
        async getRoutingOptions() {
          const { AppError } = await import('../src/plugins/errorHandler.js');
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        },
        async acknowledgeIssue() {
          const { AppError } = await import('../src/plugins/errorHandler.js');
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        },
        async assignOrRerouteIssue() {
          const { AppError } = await import('../src/plugins/errorHandler.js');
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        },
        async updateIssueStatus() {
          const { AppError } = await import('../src/plugins/errorHandler.js');
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        },
        async resolveIssue() {
          const { AppError } = await import('../src/plugins/errorHandler.js');
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        },
      },
    });

    try {
      const sampleId = randomUUID();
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

      // TASK-028 mutation RBAC: citizen & field_staff strictly 403 on officer actions
      for (const path of ['acknowledge', 'assign', 'resolution']) {
        const citMut = await app.inject({
          method: 'POST',
          url: `/api/v1/officer/issues/${sampleId}/${path}`,
          headers: { authorization: 'Bearer tok-citizen' },
          payload: {},
        });
        expect(citMut.statusCode).toBe(403);

        const fieldMut = await app.inject({
          method: 'POST',
          url: `/api/v1/officer/issues/${sampleId}/${path}`,
          headers: { authorization: 'Bearer tok-field' },
          payload: {},
        });
        expect(fieldMut.statusCode).toBe(403);
      }

      const citStatus = await app.inject({
        method: 'POST',
        url: `/api/v1/officer/issues/${sampleId}/status`,
        headers: { authorization: 'Bearer tok-citizen' },
        payload: { to: 'in_progress' },
      });
      expect(citStatus.statusCode).toBe(403);

      const fieldRoutingOpts = await app.inject({
        method: 'GET',
        url: `/api/v1/officer/issues/${sampleId}/routing-options`,
        headers: { authorization: 'Bearer tok-field' },
      });
      expect(fieldRoutingOpts.statusCode).toBe(403);

      // Validation errors (400) before hitting service
      const badAssign = await app.inject({
        method: 'POST',
        url: `/api/v1/officer/issues/${sampleId}/assign`,
        headers: { authorization: 'Bearer tok-officer' },
        payload: {},
      });
      expect(badAssign.statusCode).toBe(400);

      const badStatus = await app.inject({
        method: 'POST',
        url: `/api/v1/officer/issues/${sampleId}/status`,
        headers: { authorization: 'Bearer tok-officer' },
        payload: { to: 'closed' },
      });
      expect(badStatus.statusCode).toBe(400);

      const badManualResolution = await app.inject({
        method: 'POST',
        url: `/api/v1/officer/issues/${sampleId}/resolution`,
        headers: { authorization: 'Bearer tok-officer' },
        payload: {
          uploadId: randomUUID(),
          note: 'Too short',
          location: { lat: 19.077, lng: 72.998 },
          locationSource: 'manual',
          capturedAt: new Date().toISOString(),
        },
      });
      expect(badManualResolution.statusCode).toBe(400);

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

    it('runs full acknowledge -> assign -> in_progress -> resolve, reroute, out-of-scope 404, and outbox/logs atomicity', async () => {
      const db = createDb(LOCAL_DB_URL);
      const userIds: string[] = [];
      const issueIds: string[] = [];
      const uploadIds: string[] = [];

      const citizenId = randomUUID();
      const wardOfficerId = randomUUID();
      const fieldStaffAssignedId = randomUUID();
      const fieldStaffOtherId = randomUUID();
      const deptHeadId = randomUUID();
      userIds.push(citizenId, wardOfficerId, fieldStaffAssignedId, fieldStaffOtherId, deptHeadId);

      const issueLifecycle = randomUUID();
      const issueReroute = randomUUID();
      const issueUnrouted = randomUUID();
      issueIds.push(issueLifecycle, issueReroute, issueUnrouted);

      const afterUploadId = randomUUID();
      const wrongUserUploadId = randomUUID();
      uploadIds.push(afterUploadId, wrongUserUploadId);

      let cleaned = false;
      const cleanup = async () => {
        if (cleaned) return;
        cleaned = true;
        await db.queryClient`DELETE FROM job_outbox WHERE (payload->>'issueId') = ANY(${issueIds}::text[])`;
        await db.queryClient`DELETE FROM upload_intents WHERE id = ANY(${uploadIds}::uuid[])`;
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
            VALUES (${uid}::uuid, 'authenticated', 'authenticated', ${`off28-${uid}@civicpulse.local`})
          `;
        }

        await db.queryClient`UPDATE users SET role = 'ward_officer', display_name = 'Ward Officer' WHERE id = ${wardOfficerId}::uuid`;
        await db.queryClient`UPDATE users SET role = 'field_staff', display_name = 'Field Tech' WHERE id = ${fieldStaffAssignedId}::uuid`;
        await db.queryClient`UPDATE users SET role = 'field_staff', display_name = 'Other Tech' WHERE id = ${fieldStaffOtherId}::uuid`;
        await db.queryClient`UPDATE users SET role = 'dept_head', display_name = 'SWM Head' WHERE id = ${deptHeadId}::uuid`;

        await db.queryClient`
          INSERT INTO staff_assignments (user_id, ward_id, department_id)
          VALUES
            (${wardOfficerId}::uuid, ${vashiWard.id}::uuid, ${roadsDept.id}::uuid),
            (${fieldStaffAssignedId}::uuid, ${vashiWard.id}::uuid, ${roadsDept.id}::uuid),
            (${deptHeadId}::uuid, ${vashiWard.id}::uuid, ${swmDept.id}::uuid)
        `;

        const insertVerifiedIssue = async (id: string, deptId: string | null, summary: string) => {
          await db.queryClient`
            INSERT INTO issues (
              id, reporter_id, ward_id, department_id, category, severity, confidence,
              summary, location, location_source, captured_at, idempotency_key, request_hash,
              verification_status, status
            )
            VALUES (
              ${id}::uuid, ${citizenId}::uuid, ${vashiWard.id}::uuid, ${deptId}::uuid,
              'pothole'::issue_category, 4, 0.9,
              ${summary}, ST_SetSRID(ST_MakePoint(72.998, 19.077), 4326)::geography, 'gps',
              now(), ${randomUUID()}::uuid, 'officer-28-test',
              'ai_verified', 'open'
            )
          `;
          await db.queryClient`
            INSERT INTO issue_evidence (id, issue_id, uploader_id, kind, object_path, capture_source)
            VALUES (${randomUUID()}::uuid, ${id}::uuid, ${citizenId}::uuid, 'original', ${`orig/${id}.jpg`}, 'camera')
          `;
        };

        await insertVerifiedIssue(issueLifecycle, roadsDept.id, 'Lifecycle pothole');
        await insertVerifiedIssue(issueReroute, roadsDept.id, 'Misrouted garbage');
        await insertVerifiedIssue(issueUnrouted, null, 'Unrouted issue');

        await db.queryClient`
          INSERT INTO upload_intents (id, user_id, issue_id, object_path, purpose, expected_size_bytes, expires_at)
          VALUES
            (${afterUploadId}::uuid, ${wardOfficerId}::uuid, ${issueLifecycle}::uuid, ${`after/${afterUploadId}.jpg`}, 'after', 2048, now() + interval '15 minutes'),
            (${wrongUserUploadId}::uuid, ${deptHeadId}::uuid, ${issueLifecycle}::uuid, ${`after/${wrongUserUploadId}.jpg`}, 'after', 2048, now() + interval '15 minutes')
        `;

        const tokenMap = new Map<string, string>([
          ['tok-officer', wardOfficerId],
          ['tok-field', fieldStaffAssignedId],
          ['tok-other-field', fieldStaffOtherId],
          ['tok-head', deptHeadId],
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
          // 1) Resolve before in_progress -> 409
          const earlyResolve = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/resolution`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: {
              uploadId: afterUploadId,
              note: 'Tried resolving while still open',
              location: { lat: 19.077, lng: 72.998 },
              locationSource: 'manual',
              capturedAt: new Date().toISOString(),
            },
          });
          expect(earlyResolve.statusCode).toBe(409);

          // 2) Acknowledge: open -> acknowledged
          const ackRes = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/acknowledge`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: { note: 'Scheduled inspection' },
          });
          expect(ackRes.statusCode).toBe(200);
          expect((ackRes.json() as OfficerIssueDetail).status).toBe('acknowledged');

          // Duplicate acknowledge -> 409
          const dupAck = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/acknowledge`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: {},
          });
          expect(dupAck.statusCode).toBe(409);

          // 3) Routing options (API-036)
          const optsRes = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues/${issueLifecycle}/routing-options`,
            headers: { authorization: 'Bearer tok-officer' },
          });
          expect(optsRes.statusCode).toBe(200);
          const opts = optsRes.json() as OfficerRoutingOptionsRes;
          expect(opts.departments.some((d) => d.code === 'SWM')).toBe(true);
          expect(opts.assignees.some((a) => a.id === fieldStaffAssignedId)).toBe(true);

          // ward_officer cannot view routing options for unrouted issue -> 404
          const officerUnroutedOpts = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues/${issueUnrouted}/routing-options`,
            headers: { authorization: 'Bearer tok-officer' },
          });
          expect(officerUnroutedOpts.statusCode).toBe(404);

          // 4) Reject citizen assignee -> 422
          const badAssignee = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/assign`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: { assigneeId: citizenId },
          });
          expect(badAssignee.statusCode).toBe(422);

          // Valid assign: acknowledged -> assigned
          const assignRes = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/assign`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: { assigneeId: fieldStaffAssignedId, reason: 'Nearest crew' },
          });
          expect(assignRes.statusCode).toBe(200);
          const assignedDetail = assignRes.json() as OfficerIssueDetail;
          expect(assignedDetail.status).toBe('assigned');
          expect(assignedDetail.assignedTo).toBe(fieldStaffAssignedId);

          // 5) Unassigned field_staff cannot start work -> 404; assigned field_staff succeeds
          const otherStart = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/status`,
            headers: { authorization: 'Bearer tok-other-field' },
            payload: { to: 'in_progress' },
          });
          expect(otherStart.statusCode).toBe(404);

          const startRes = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/status`,
            headers: { authorization: 'Bearer tok-field' },
            payload: { to: 'in_progress', note: 'Crew on site' },
          });
          expect(startRes.statusCode).toBe(200);
          expect((startRes.json() as OfficerIssueDetail).status).toBe('in_progress');

          // 6) Wrong-user uploadId rejected -> 403
          const wrongUpload = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/resolution`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: {
              uploadId: wrongUserUploadId,
              note: 'Manual upload by officer with valid length',
              location: { lat: 19.077, lng: 72.998 },
              locationSource: 'manual',
              capturedAt: new Date().toISOString(),
            },
          });
          expect(wrongUpload.statusCode).toBe(403);

          // 7) Valid resolution with After photo -> resolved
          const resolveRes = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/resolution`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: {
              uploadId: afterUploadId,
              note: 'Filled pothole and compacted asphalt',
              location: { lat: 19.077, lng: 72.998 },
              locationSource: 'manual',
              capturedAt: new Date().toISOString(),
            },
          });
          expect(resolveRes.statusCode).toBe(200);
          const resolvedDetail = resolveRes.json() as OfficerIssueDetail;
          expect(resolvedDetail.status).toBe('resolved');
          expect(resolvedDetail.media.some((m) => m.kind === 'after')).toBe(true);

          // Confirm DB side effects: issue_evidence, issue_status_logs (actor_type='staff'), job_outbox
          const afterEv = await db.queryClient<{ kind: string; capture_source: string; location_source: string }[]>`
            SELECT kind, capture_source, location_source
            FROM issue_evidence
            WHERE issue_id = ${issueLifecycle}::uuid AND kind = 'after'
          `;
          expect(afterEv).toEqual([
            { kind: 'after', capture_source: 'browser', location_source: 'manual' },
          ]);

          const logs = await db.queryClient<{ actor_type: string; to_status: string }[]>`
            SELECT actor_type, to_status
            FROM issue_status_logs
            WHERE issue_id = ${issueLifecycle}::uuid
            ORDER BY id ASC
          `;
          expect(logs.map((l) => `${l.actor_type}:${l.to_status}`)).toEqual([
            'staff:acknowledged',
            'staff:assigned',
            'staff:in_progress',
            'staff:resolved',
          ]);

          const outboxEvents = await db.queryClient<{ event: string }[]>`
            SELECT payload->>'event' AS event
            FROM job_outbox
            WHERE job_type = 'send_push' AND payload->>'issueId' = ${issueLifecycle}
            ORDER BY id ASC
          `;
          expect(outboxEvents.map((e) => e.event)).toEqual([
            'acknowledged',
            'assigned',
            'in_progress',
            'resolved',
          ]);

          // 8) Reroute of resolved issue -> 409
          const rerouteResolved = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueLifecycle}/assign`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: { departmentId: swmDept.id, reason: 'Too late' },
          });
          expect(rerouteResolved.statusCode).toBe(409);

          // 9) Reroute validation: missing reason -> 422, dept+assignee -> 422
          const rerouteNoReason = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueReroute}/assign`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: { departmentId: swmDept.id },
          });
          expect(rerouteNoReason.statusCode).toBe(422);

          const rerouteWithAssignee = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueReroute}/assign`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: {
              departmentId: swmDept.id,
              assigneeId: fieldStaffAssignedId,
              reason: 'Wrong dept',
            },
          });
          expect(rerouteWithAssignee.statusCode).toBe(422);

          // 10) Valid reroute (ROADS -> SWM): clears assignee, resets to open
          const rerouteRes = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueReroute}/assign`,
            headers: { authorization: 'Bearer tok-officer' },
            payload: { departmentId: swmDept.id, reason: 'Waste issue, not road repair' },
          });
          expect(rerouteRes.statusCode).toBe(200);
          const reroutedDetail = rerouteRes.json() as OfficerIssueDetail;
          expect(reroutedDetail.departmentId).toBe(swmDept.id);
          expect(reroutedDetail.assignedTo).toBeNull();
          expect(reroutedDetail.status).toBe('open');

          // Original ward_officer can no longer open it -> 404
          const afterRerouteFetch = await app.inject({
            method: 'GET',
            url: `/api/v1/officer/issues/${issueReroute}`,
            headers: { authorization: 'Bearer tok-officer' },
          });
          expect(afterRerouteFetch.statusCode).toBe(404);

          // 11) dept_head routes an unrouted issue cleanly
          const routeUnrouted = await app.inject({
            method: 'POST',
            url: `/api/v1/officer/issues/${issueUnrouted}/assign`,
            headers: { authorization: 'Bearer tok-head' },
            payload: { departmentId: swmDept.id, reason: 'Manual triage to SWM' },
          });
          expect(routeUnrouted.statusCode).toBe(200);
          expect((routeUnrouted.json() as OfficerIssueDetail).departmentId).toBe(swmDept.id);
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
