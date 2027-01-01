import { randomUUID } from 'node:crypto';
import type {
  AdminRoutingConfigRes,
  AdminStaffItem,
  AdminStaffPage,
  RoutingRuleItem,
} from '@civicpulse/shared';
import { describe, expect, it, vi } from 'vitest';
import { createDb } from '../src/db/index.js';
import type { AuthUser } from '../src/plugins/auth.js';
import { buildServer } from '../src/server.js';
import type { SupabaseAdminClient } from '../src/services/supabaseAdmin.js';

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

describe('API-029/030/033/034/037 super_admin RBAC & validation (offline)', () => {
  it('enforces 401 anon and 403 for all non-super_admin roles (incl. moderators)', async () => {
    const users = new Map<string, AuthUser>([
      ['tok-citizen', makeFakeUser(randomUUID(), { role: 'citizen' })],
      ['tok-mod-cit', makeFakeUser(randomUUID(), { role: 'citizen', isModerator: true })],
      ['tok-field', makeFakeUser(randomUUID(), { role: 'field_staff' })],
      ['tok-officer', makeFakeUser(randomUUID(), { role: 'ward_officer', isModerator: true })],
      ['tok-head', makeFakeUser(randomUUID(), { role: 'dept_head', isModerator: true })],
      ['tok-admin', makeFakeUser(randomUUID(), { role: 'super_admin' })],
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
      adminService: {
        async listStaff() {
          return { items: [], nextCursor: null };
        },
        async inviteStaff() {
          throw new Error('should not be reached');
        },
        async updateStaff() {
          throw new Error('should not be reached');
        },
        async getRoutingConfig() {
          return { wards: [], departments: [], rules: [] };
        },
        async upsertRoutingRule() {
          throw new Error('should not be reached');
        },
      },
    });

    try {
      const sampleId = randomUUID();
      const endpoints: { method: 'GET' | 'POST' | 'PATCH' | 'PUT'; url: string }[] = [
        { method: 'GET', url: '/api/v1/admin/staff' },
        { method: 'POST', url: '/api/v1/admin/staff' },
        { method: 'PATCH', url: `/api/v1/admin/staff/${sampleId}` },
        { method: 'GET', url: '/api/v1/admin/routing-rules' },
        { method: 'PUT', url: '/api/v1/admin/routing-rules' },
      ];

      for (const ep of endpoints) {
        expect((await app.inject({ method: ep.method, url: ep.url })).statusCode).toBe(401);
        for (const tok of ['tok-citizen', 'tok-mod-cit', 'tok-field', 'tok-officer', 'tok-head']) {
          expect(
            (
              await app.inject({
                method: ep.method,
                url: ep.url,
                headers: { authorization: `Bearer ${tok}` },
                payload: ep.method === 'GET' ? undefined : {},
              })
            ).statusCode,
          ).toBe(403);
        }
      }

      // super_admin passes guard; invalid payloads fail with 400
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/admin/staff',
            headers: { authorization: 'Bearer tok-admin' },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/staff',
            headers: { authorization: 'Bearer tok-admin' },
            payload: { email: 'bad', role: 'ward_officer' },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/admin/staff',
            headers: { authorization: 'Bearer tok-admin' },
            payload: { email: 'cit@civicpulse.local', role: 'citizen', isModerator: false },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: '/api/v1/admin/routing-rules',
            headers: { authorization: 'Bearer tok-admin' },
            payload: { wardId: 'bad', category: 'pothole', departmentId: sampleId },
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });
});

describe.skipIf(!REQUIRE_LIVE_DB)('API-029/030/033/034/037 live Postgres admin console', () => {
  it('invites staff safely, enforces self-suspend & last-admin guards, updates assignments, and upserts routing rules', async () => {
    const db = createDb(LOCAL_DB_URL);
    const invitedId = randomUUID();
    const adminId = randomUUID();
    const citizenId = randomUUID();
    const userIds = [adminId, citizenId, invitedId];

    let origOtherDeptId: string | null = null;
    let vashiWardId: string | null = null;

    const inviteAuthUser = vi.fn<(email: string) => Promise<{ id: string }>>(async () => {
      await db.queryClient`
        INSERT INTO auth.users (id, aud, role, email)
        VALUES (${invitedId}::uuid, 'authenticated', 'authenticated', ${`adm-inv-${invitedId}@civicpulse.local`})
      `;
      return { id: invitedId };
    });
    const deleteAuthUser = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
    const supabaseAdmin: SupabaseAdminClient = {
      inviteAuthUser,
      deleteAuthUser,
    };

    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      if (vashiWardId && origOtherDeptId) {
        await db.queryClient`
          UPDATE department_routing_rules
          SET department_id = ${origOtherDeptId}::uuid
          WHERE ward_id = ${vashiWardId}::uuid AND category = 'other'::issue_category
        `;
      }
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
      vashiWardId = vashiWard.id;

      const [origRule] = await db.queryClient<{ department_id: string }[]>`
        SELECT department_id FROM department_routing_rules
        WHERE ward_id = ${vashiWard.id}::uuid AND category = 'other'::issue_category
      `;
      origOtherDeptId = origRule?.department_id ?? null;

      await db.queryClient`
        INSERT INTO auth.users (id, aud, role, email)
        VALUES
          (${adminId}::uuid, 'authenticated', 'authenticated', ${`adm-${adminId}@civicpulse.local`}),
          (${citizenId}::uuid, 'authenticated', 'authenticated', ${`adm-cit-${citizenId}@civicpulse.local`})
      `;
      await db.queryClient`
        UPDATE users SET role = 'super_admin', display_name = 'Primary Admin' WHERE id = ${adminId}::uuid
      `;

      const app = await buildServer({
        db,
        supabaseAdmin,
        logger: false,
        auth: {
          verifyToken: async (token) => {
            if (token !== 'tok-admin') throw new Error('invalid');
            return { sub: adminId };
          },
        },
      });

      try {
        // 1) Invalid FK rejected BEFORE calling Supabase Auth invite
        const badFkInvite = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/staff',
          headers: { authorization: 'Bearer tok-admin' },
          payload: {
            email: 'badfk@civicpulse.local',
            role: 'ward_officer',
            assignments: [{ wardId: randomUUID(), departmentId: roadsDept.id }],
          },
        });
        expect(badFkInvite.statusCode).toBe(404);
        expect(inviteAuthUser).not.toHaveBeenCalled();

        // 2) Valid invite (deduplicates duplicate assignments) -> 201
        const inviteRes = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/staff',
          headers: { authorization: 'Bearer tok-admin' },
          payload: {
            email: 'newofficer@civicpulse.local',
            displayName: 'New Officer',
            role: 'ward_officer',
            isModerator: true,
            assignments: [
              { wardId: vashiWard.id, departmentId: roadsDept.id },
              { wardId: vashiWard.id, departmentId: roadsDept.id },
            ],
          },
        });
        expect(inviteRes.statusCode).toBe(201);
        const created = inviteRes.json() as AdminStaffItem;
        expect(created.id).toBe(invitedId);
        expect(created.role).toBe('ward_officer');
        expect(created.isModerator).toBe(true);
        expect(created.assignments).toHaveLength(1);
        expect(inviteAuthUser).toHaveBeenCalledTimes(1);

        // 3) List staff excludes ordinary citizens
        const listRes = await app.inject({
          method: 'GET',
          url: '/api/v1/admin/staff?limit=50',
          headers: { authorization: 'Bearer tok-admin' },
        });
        expect(listRes.statusCode).toBe(200);
        const list = listRes.json() as AdminStaffPage;
        expect(list.items.some((s) => s.id === invitedId)).toBe(true);
        expect(list.items.some((s) => s.id === adminId)).toBe(true);
        expect(list.items.some((s) => s.id === citizenId)).toBe(false);

        // 4) Self-suspend guard -> 409
        const selfSuspend = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/staff/${adminId}`,
          headers: { authorization: 'Bearer tok-admin' },
          payload: { isSuspended: true },
        });
        expect(selfSuspend.statusCode).toBe(409);

        // 5) Last active super_admin protection -> 409 (count other active super_admins first)
        const otherAdmins = await db.queryClient<{ id: string }[]>`
          SELECT id FROM users WHERE role = 'super_admin' AND NOT is_suspended AND id <> ${adminId}::uuid
        `;
        if (otherAdmins.length === 0) {
          const selfDemote = await app.inject({
            method: 'PATCH',
            url: `/api/v1/admin/staff/${adminId}`,
            headers: { authorization: 'Bearer tok-admin' },
            payload: { role: 'ward_officer' },
          });
          expect(selfDemote.statusCode).toBe(409);
        }

        // 6) Update invited staff: role, assignments, suspend -> reactivate
        const patchRes = await app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/staff/${invitedId}`,
          headers: { authorization: 'Bearer tok-admin' },
          payload: {
            role: 'dept_head',
            isSuspended: true,
            assignments: [{ wardId: null, departmentId: swmDept.id }],
          },
        });
        expect(patchRes.statusCode).toBe(200);
        const patched = patchRes.json() as AdminStaffItem;
        expect(patched.role).toBe('dept_head');
        expect(patched.isSuspended).toBe(true);
        expect(patched.assignments).toEqual([{ wardId: null, departmentId: swmDept.id }]);

        // 7) Routing config (API-037) and rule upsert (API-030)
        const cfgRes = await app.inject({
          method: 'GET',
          url: '/api/v1/admin/routing-rules',
          headers: { authorization: 'Bearer tok-admin' },
        });
        expect(cfgRes.statusCode).toBe(200);
        const cfg = cfgRes.json() as AdminRoutingConfigRes;
        expect(cfg.wards.some((w) => w.code === 'VASHI-PILOT')).toBe(true);
        expect(cfg.departments.length).toBeGreaterThanOrEqual(7);
        expect(cfg.rules.length).toBeGreaterThanOrEqual(10);

        const upsertRes = await app.inject({
          method: 'PUT',
          url: '/api/v1/admin/routing-rules',
          headers: { authorization: 'Bearer tok-admin' },
          payload: {
            wardId: vashiWard.id,
            category: 'other',
            departmentId: swmDept.id,
          },
        });
        expect(upsertRes.statusCode).toBe(200);
        const savedRule = upsertRes.json() as RoutingRuleItem;
        expect(savedRule.departmentCode).toBe('SWM');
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
