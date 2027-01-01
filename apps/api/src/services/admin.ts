import type {
  AdminRoutingConfigRes,
  AdminStaffItem,
  AdminStaffPage,
  CursorQuery,
  InviteStaffReq,
  RoutingRuleItem,
  StaffAssignmentInput,
  UpdateStaffReq,
  UpsertRoutingRuleReq,
  UserRole,
} from '@civicpulse/shared';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { DatabaseClient } from '../db/index.js';
import {
  departmentRoutingRules,
  departments,
  staffAssignments,
  users,
  wards,
} from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { decodeCursor, encodeCursor } from './cursors.js';
import type { SupabaseAdminClient } from './supabaseAdmin.js';

export interface AdminService {
  listStaff(query: CursorQuery): Promise<AdminStaffPage>;
  inviteStaff(req: InviteStaffReq): Promise<AdminStaffItem>;
  updateStaff(targetId: string, actor: AuthUser, req: UpdateStaffReq): Promise<AdminStaffItem>;
  getRoutingConfig(): Promise<AdminRoutingConfigRes>;
  upsertRoutingRule(req: UpsertRoutingRuleReq): Promise<RoutingRuleItem>;
}

export interface AdminServiceDeps {
  db: DatabaseClient;
  supabaseAdmin: SupabaseAdminClient;
}

interface StaffRow {
  [key: string]: unknown;
  id: string;
  display_name: string | null;
  role: UserRole;
  is_moderator: boolean;
  is_suspended: boolean;
  created_at: string | Date;
  created_at_cursor: string;
}

interface RoutingRuleRow {
  [key: string]: unknown;
  ward_id: string;
  ward_name: string;
  category: RoutingRuleItem['category'];
  department_id: string;
  department_code: string;
  department_name: string;
}

type DbOrTx = Pick<DatabaseClient['db'], 'select'>;

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function dedupeAssignments(assignments: readonly StaffAssignmentInput[]): StaffAssignmentInput[] {
  const seen = new Set<string>();
  const unique: StaffAssignmentInput[] = [];
  for (const a of assignments) {
    const key = `${a.wardId ?? 'NULL'}:${a.departmentId ?? 'NULL'}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push({ wardId: a.wardId, departmentId: a.departmentId });
    }
  }
  return unique;
}

async function validateAssignmentFks(
  executor: DbOrTx,
  assignments: readonly StaffAssignmentInput[],
): Promise<void> {
  const wardIds = [...new Set(assignments.map((a) => a.wardId).filter((w): w is string => w !== null))];
  const deptIds = [
    ...new Set(assignments.map((a) => a.departmentId).filter((d): d is string => d !== null)),
  ];

  if (wardIds.length > 0) {
    const foundWards = await executor
      .select({ id: wards.id })
      .from(wards)
      .where(inArray(wards.id, wardIds));
    if (foundWards.length !== wardIds.length) {
      throw AppError.notFound('One or more assigned wards do not exist', 'WARD_NOT_FOUND');
    }
  }

  if (deptIds.length > 0) {
    const foundDepts = await executor
      .select({ id: departments.id })
      .from(departments)
      .where(inArray(departments.id, deptIds));
    if (foundDepts.length !== deptIds.length) {
      throw AppError.notFound(
        'One or more assigned departments do not exist',
        'DEPARTMENT_NOT_FOUND',
      );
    }
  }
}

/** Creates the Postgres + Supabase Auth Admin implementation for API-029, 030, 033, 034, 037. */
export function createAdminService(deps: AdminServiceDeps): AdminService {
  const { db, supabaseAdmin } = deps;

  async function hydrateStaff(rows: readonly StaffRow[]): Promise<AdminStaffItem[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const assignmentRows = await db.db
      .select({
        userId: staffAssignments.userId,
        wardId: staffAssignments.wardId,
        departmentId: staffAssignments.departmentId,
      })
      .from(staffAssignments)
      .where(inArray(staffAssignments.userId, ids));

    const byUser = new Map<string, { wardId: string | null; departmentId: string | null }[]>();
    for (const a of assignmentRows) {
      const list = byUser.get(a.userId) ?? [];
      list.push({ wardId: a.wardId, departmentId: a.departmentId });
      byUser.set(a.userId, list);
    }

    return rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
      role: row.role,
      isModerator: Boolean(row.is_moderator),
      isSuspended: Boolean(row.is_suspended),
      assignments: byUser.get(row.id) ?? [],
      createdAt: toIsoString(row.created_at),
    }));
  }

  async function loadStaffById(userId: string): Promise<AdminStaffItem> {
    const rows = await db.queryClient<StaffRow[]>`
      SELECT
        id,
        display_name,
        role,
        is_moderator,
        is_suspended,
        created_at,
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
      FROM users
      WHERE id = ${userId}::uuid
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      throw AppError.notFound('Staff user not found', 'USER_NOT_FOUND');
    }
    const [hydrated] = await hydrateStaff([row]);
    if (!hydrated) {
      throw AppError.notFound('Staff user not found', 'USER_NOT_FOUND');
    }
    return hydrated;
  }

  return {
    async listStaff(query: CursorQuery): Promise<AdminStaffPage> {
      const cursor = query.cursor ? decodeCursor(query.cursor, 'admin_staff') : null;
      const fetchLimit = query.limit + 1;

      const rows = await db.queryClient<StaffRow[]>`
        SELECT
          id,
          display_name,
          role,
          is_moderator,
          is_suspended,
          created_at,
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
        FROM users
        WHERE (role <> 'citizen' OR is_moderator = true)
          AND (
            ${cursor ? true : false} = false
            OR (created_at, id) > (${cursor?.createdAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid)
          )
        ORDER BY created_at ASC, id ASC
        LIMIT ${fetchLimit}
      `;

      const hasMore = rows.length > query.limit;
      const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
      const items = await hydrateStaff(pageRows);

      let nextCursor: string | null = null;
      const last = pageRows[pageRows.length - 1];
      if (hasMore && last) {
        nextCursor = encodeCursor({
          sort: 'admin_staff',
          createdAt: last.created_at_cursor,
          id: last.id,
        });
      }

      return { items, nextCursor };
    },

    async inviteStaff(req: InviteStaffReq): Promise<AdminStaffItem> {
      if (!supabaseAdmin.inviteAuthUser) {
        throw AppError.serviceUnavailable('Staff invitations are not configured', 'AUTH_ADMIN_ERROR');
      }

      const uniqueAssignments = dedupeAssignments(req.assignments);
      // Validate FK references BEFORE calling Supabase Auth Admin so bad inputs never orphan auth users.
      await validateAssignmentFks(db.db, uniqueAssignments);

      const invited = await supabaseAdmin.inviteAuthUser(req.email);

      try {
        await db.db.transaction(async (tx) => {
          await tx
            .insert(users)
            .values({
              id: invited.id,
              displayName: req.displayName ?? null,
              role: req.role,
              isModerator: req.isModerator,
            })
            .onConflictDoUpdate({
              target: users.id,
              set: {
                role: req.role,
                isModerator: req.isModerator,
                ...(req.displayName !== undefined ? { displayName: req.displayName } : {}),
              },
            });

          await tx.delete(staffAssignments).where(eq(staffAssignments.userId, invited.id));
          if (uniqueAssignments.length > 0) {
            await tx.insert(staffAssignments).values(
              uniqueAssignments.map((a) => ({
                userId: invited.id,
                wardId: a.wardId,
                departmentId: a.departmentId,
              })),
            );
          }
        });
      } catch (err) {
        // Best-effort rollback of the Auth account so failed DB writes don't leave orphaned invites.
        await supabaseAdmin.deleteAuthUser(invited.id).catch(() => undefined);
        throw err;
      }

      return loadStaffById(invited.id);
    },

    async updateStaff(
      targetId: string,
      actor: AuthUser,
      req: UpdateStaffReq,
    ): Promise<AdminStaffItem> {
      if (targetId === actor.id && req.isSuspended === true) {
        throw AppError.conflict(
          'You cannot suspend your own super admin account',
          'SELF_SUSPEND_FORBIDDEN',
        );
      }

      await db.db.transaction(async (tx) => {
        const targetRows = await tx.execute<{
          id: string;
          role: UserRole;
          is_suspended: boolean;
        }>(sql`
          SELECT id, role, is_suspended
          FROM users
          WHERE id = ${targetId}::uuid
          FOR UPDATE
        `);
        const target = Array.isArray(targetRows) ? targetRows[0] : undefined;
        if (!target) {
          throw AppError.notFound('Staff user not found', 'USER_NOT_FOUND');
        }

        const nextRole = req.role ?? target.role;
        const nextSuspended = req.isSuspended ?? target.is_suspended;

        // Guard against removing or suspending the last active super_admin.
        const wasActiveAdmin = target.role === 'super_admin' && !target.is_suspended;
        const staysActiveAdmin = nextRole === 'super_admin' && !nextSuspended;
        if (wasActiveAdmin && !staysActiveAdmin) {
          const activeAdmins = await tx.execute<{ id: string }>(sql`
            SELECT id
            FROM users
            WHERE role = 'super_admin' AND NOT is_suspended
            FOR UPDATE
          `);
          const adminCount = Array.isArray(activeAdmins) ? activeAdmins.length : 0;
          if (adminCount <= 1) {
            throw AppError.conflict(
              'Cannot demote or suspend the last active super admin',
              'LAST_ADMIN_FORBIDDEN',
            );
          }
        }

        const hasUserChanges =
          req.role !== undefined || req.isModerator !== undefined || req.isSuspended !== undefined;
        if (hasUserChanges) {
          await tx
            .update(users)
            .set({
              ...(req.role !== undefined ? { role: req.role } : {}),
              ...(req.isModerator !== undefined ? { isModerator: req.isModerator } : {}),
              ...(req.isSuspended !== undefined ? { isSuspended: req.isSuspended } : {}),
            })
            .where(eq(users.id, targetId));
        }

        if (req.assignments !== undefined) {
          const uniqueAssignments = dedupeAssignments(req.assignments);
          await validateAssignmentFks(tx, uniqueAssignments);
          await tx.delete(staffAssignments).where(eq(staffAssignments.userId, targetId));
          if (uniqueAssignments.length > 0) {
            await tx.insert(staffAssignments).values(
              uniqueAssignments.map((a) => ({
                userId: targetId,
                wardId: a.wardId,
                departmentId: a.departmentId,
              })),
            );
          }
        }
      });

      return loadStaffById(targetId);
    },

    async getRoutingConfig(): Promise<AdminRoutingConfigRes> {
      const [wardRows, deptRows, ruleRows] = await Promise.all([
        db.db
          .select({
            id: wards.id,
            code: wards.code,
            name: wards.name,
            isPlaceholder: wards.isPlaceholder,
          })
          .from(wards)
          .orderBy(asc(wards.name)),
        db.db
          .select({
            id: departments.id,
            code: departments.code,
            name: departments.name,
            isActive: departments.isActive,
          })
          .from(departments)
          .orderBy(asc(departments.name)),
        db.queryClient<RoutingRuleRow[]>`
          SELECT
            r.ward_id,
            w.name AS ward_name,
            r.category,
            r.department_id,
            d.code AS department_code,
            d.name AS department_name
          FROM department_routing_rules r
          INNER JOIN wards w ON w.id = r.ward_id
          INNER JOIN departments d ON d.id = r.department_id
          ORDER BY w.name ASC, r.category ASC
        `,
      ]);

      return {
        wards: wardRows,
        departments: deptRows,
        rules: ruleRows.map((r) => ({
          wardId: r.ward_id,
          wardName: r.ward_name,
          category: r.category,
          departmentId: r.department_id,
          departmentCode: r.department_code,
          departmentName: r.department_name,
        })),
      };
    },

    async upsertRoutingRule(req: UpsertRoutingRuleReq): Promise<RoutingRuleItem> {
      const [ward] = await db.db
        .select({ id: wards.id, name: wards.name })
        .from(wards)
        .where(eq(wards.id, req.wardId))
        .limit(1);
      if (!ward) {
        throw AppError.notFound('Ward not found', 'WARD_NOT_FOUND');
      }

      const [dept] = await db.db
        .select({
          id: departments.id,
          code: departments.code,
          name: departments.name,
          isActive: departments.isActive,
        })
        .from(departments)
        .where(eq(departments.id, req.departmentId))
        .limit(1);
      if (!dept || !dept.isActive) {
        throw AppError.notFound('Active department not found', 'DEPARTMENT_NOT_FOUND');
      }

      await db.db
        .insert(departmentRoutingRules)
        .values({
          wardId: req.wardId,
          category: req.category,
          departmentId: req.departmentId,
        })
        .onConflictDoUpdate({
          target: [departmentRoutingRules.wardId, departmentRoutingRules.category],
          set: { departmentId: req.departmentId },
        });

      return {
        wardId: ward.id,
        wardName: ward.name,
        category: req.category,
        departmentId: dept.id,
        departmentCode: dept.code,
        departmentName: dept.name,
      };
    },
  };
}
