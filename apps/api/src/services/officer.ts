import {
  OFFICER_ACTIONABLE_VERIFICATION_STATUSES,
  OFFICER_ASSIGNABLE_STATUSES,
  OFFICER_START_WORK_STATUSES,
  type AcknowledgeReq,
  type AssignReq,
  type IssueStatus,
  type OfficerAgeFilter,
  type OfficerIssueDetail,
  type OfficerQueueItem,
  type OfficerQueuePage,
  type OfficerQueueQuery,
  type OfficerRoutingOptionsRes,
  type ReactionType,
  type ResolutionReq,
  type StatusReq,
  type UserRole,
  type VerificationStatus,
} from '@civicpulse/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { DatabaseClient } from '../db/index.js';
import {
  departments,
  issueConfirmations,
  issueEvidence,
  issues,
  issueStatusLogs,
  jobOutbox,
  users,
} from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { assertIssueInScope, isIssueInScope } from '../plugins/rbac.js';
import { decodeCursor, encodeCursor } from './cursors.js';
import { resolveEvidenceMedia } from './media.js';
import { claimUploadIntent, type StorageClient } from './storage.js';

export interface OfficerService {
  getOfficerQueue(user: AuthUser, query: OfficerQueueQuery): Promise<OfficerQueuePage>;
  getOfficerIssueDetail(issueId: string, user: AuthUser): Promise<OfficerIssueDetail>;
  getRoutingOptions(issueId: string, user: AuthUser): Promise<OfficerRoutingOptionsRes>;
  acknowledgeIssue(issueId: string, user: AuthUser, req: AcknowledgeReq): Promise<OfficerIssueDetail>;
  assignOrRerouteIssue(issueId: string, user: AuthUser, req: AssignReq): Promise<OfficerIssueDetail>;
  updateIssueStatus(issueId: string, user: AuthUser, req: StatusReq): Promise<OfficerIssueDetail>;
  resolveIssue(issueId: string, user: AuthUser, req: ResolutionReq): Promise<OfficerIssueDetail>;
}

export interface OfficerServiceDeps {
  db: DatabaseClient;
  storage: StorageClient;
}

interface OfficerQueueRow {
  [key: string]: unknown;
  id: string;
  ward_id: string | null;
  ward_name: string | null;
  department_id: string | null;
  department_name: string | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  category: OfficerQueueItem['category'];
  summary: string | null;
  lat: number;
  lng: number;
  gps_accuracy_m: number | null;
  verification_status: OfficerQueueItem['verificationStatus'];
  status: OfficerQueueItem['status'];
  severity: number | null;
  confirmation_count: number;
  affected_count: number;
  is_hidden: boolean;
  is_hazard: boolean;
  created_at: string | Date;
  created_at_cursor: string;
  ev_kind: 'original' | 'evidence' | 'after' | null;
  ev_object_path: string | null;
  ev_blur_path: string | null;
  ev_public_path: string | null;
  ev_capture_source: 'camera' | 'gallery' | 'browser' | null;
  ev_contains_pii: boolean | null;
}

interface OfficerDetailRow {
  [key: string]: unknown;
  id: string;
  reporter_id: string | null;
  reporter_display_name: string | null;
  ward_id: string | null;
  ward_name: string | null;
  department_id: string | null;
  department_name: string | null;
  assigned_to: string | null;
  assigned_to_name: string | null;
  category: OfficerIssueDetail['category'];
  summary: string | null;
  suggested_action: string | null;
  confidence: number | null;
  description: string | null;
  lat: number;
  lng: number;
  gps_accuracy_m: number | null;
  verification_status: OfficerIssueDetail['verificationStatus'];
  status: OfficerIssueDetail['status'];
  severity: number | null;
  confirmation_count: number;
  affected_count: number;
  rejection_reason: string | null;
  appealed_at: string | Date | null;
  appeal_reason: string | null;
  is_hidden: boolean;
  created_at: string | Date;
  ai_model: string | null;
}

interface EvidenceRow {
  [key: string]: unknown;
  kind: 'original' | 'evidence' | 'after';
  object_path: string;
  blur_path: string | null;
  public_path: string | null;
  capture_source: 'camera' | 'gallery' | 'browser';
  contains_pii: boolean | null;
}

interface LockedOfficerIssueRow {
  [key: string]: unknown;
  id: string;
  reporter_id: string | null;
  ward_id: string | null;
  department_id: string | null;
  assigned_to: string | null;
  verification_status: VerificationStatus;
  status: IssueStatus;
}

interface AssignableStaffRow {
  [key: string]: unknown;
  id: string;
  display_name: string | null;
  role: UserRole;
}

type DbTx = Parameters<Parameters<DatabaseClient['db']['transaction']>[0]>[0];

const ACTIONABLE_VERIFICATION_SET = new Set<VerificationStatus>(
  OFFICER_ACTIONABLE_VERIFICATION_STATUSES,
);
const ASSIGNABLE_STATUS_SET = new Set<IssueStatus>(OFFICER_ASSIGNABLE_STATUSES);
const START_WORK_STATUS_SET = new Set<IssueStatus>(OFFICER_START_WORK_STATUSES);
const STAFF_ROLES = new Set<UserRole>(['field_staff', 'ward_officer', 'dept_head', 'super_admin']);

function assertActionableVerification(status: VerificationStatus): void {
  if (!ACTIONABLE_VERIFICATION_SET.has(status)) {
    throw AppError.unprocessable(
      'Officer actions require a verified issue',
      'ISSUE_NOT_VERIFIED',
    );
  }
}

async function lockIssueForUpdate(tx: DbTx, issueId: string): Promise<LockedOfficerIssueRow> {
  const rows = await tx.execute<LockedOfficerIssueRow>(sql`
    SELECT
      id,
      reporter_id,
      ward_id,
      department_id,
      assigned_to,
      verification_status,
      status
    FROM issues
    WHERE id = ${issueId}::uuid
    FOR UPDATE
  `);
  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row) {
    throw AppError.notFound('Issue not found', 'NOT_FOUND');
  }
  return row;
}

function roundCoord5(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function buildAgeRange(age: OfficerAgeFilter, now: Date): { minCreatedAt: string | null; maxCreatedAt: string | null } {
  const msHour = 3_600_000;
  const nowMs = now.getTime();
  switch (age) {
    case 'lt24h':
      return { minCreatedAt: new Date(nowMs - 24 * msHour).toISOString(), maxCreatedAt: null };
    case '1to3d':
      return {
        minCreatedAt: new Date(nowMs - 72 * msHour).toISOString(),
        maxCreatedAt: new Date(nowMs - 24 * msHour).toISOString(),
      };
    case '3to7d':
      return {
        minCreatedAt: new Date(nowMs - 7 * 24 * msHour).toISOString(),
        maxCreatedAt: new Date(nowMs - 72 * msHour).toISOString(),
      };
    case 'gt7d':
      return { minCreatedAt: null, maxCreatedAt: new Date(nowMs - 7 * 24 * msHour).toISOString() };
    default:
      return { minCreatedAt: null, maxCreatedAt: null };
  }
}

/** Filters strictly via server-side RBAC scopes from DB (never trusts client query params alone). */
function matchesOfficerQueueScope(
  user: AuthUser,
  row: { wardId: string | null; departmentId: string | null; assignedTo: string | null },
  unroutedRequested: boolean,
): boolean {
  if (unroutedRequested) {
    if (row.departmentId !== null) return false;
    return isIssueInScope(user, row, { allowUnrouted: true, allowAssigned: false });
  }
  if (user.role === 'super_admin') {
    return true;
  }
  // Normal routed queue excludes unrouted items for ward_officer and dept_head.
  if (row.departmentId === null) {
    return false;
  }
  return isIssueInScope(user, row, { allowUnrouted: false, allowAssigned: false });
}

/** Creates the Postgres + Storage implementation for API-019 and API-035. */
export function createOfficerService(deps: OfficerServiceDeps): OfficerService {
  const { db, storage } = deps;

  async function loadOfficerDetail(issueId: string, user: AuthUser): Promise<OfficerIssueDetail> {
    const rows = await db.queryClient<OfficerDetailRow[]>`
        SELECT
          i.id,
          i.reporter_id,
          u.display_name AS reporter_display_name,
          i.ward_id,
          w.name AS ward_name,
          i.department_id,
          d.name AS department_name,
          i.assigned_to,
          assignee.display_name AS assigned_to_name,
          i.category,
          i.summary,
          i.suggested_action,
          i.confidence,
          i.description,
          ST_Y(i.location::geometry) AS lat,
          ST_X(i.location::geometry) AS lng,
          i.gps_accuracy_m,
          i.verification_status,
          i.status,
          i.severity,
          i.confirmation_count,
          i.affected_count,
          i.rejection_reason,
          i.appealed_at,
          i.appeal_reason,
          i.is_hidden,
          i.created_at,
          ai.model AS ai_model
        FROM issues i
        LEFT JOIN users u ON u.id = i.reporter_id
        LEFT JOIN wards w ON w.id = i.ward_id
        LEFT JOIN departments d ON d.id = i.department_id
        LEFT JOIN users assignee ON assignee.id = i.assigned_to
        LEFT JOIN LATERAL (
          SELECT model
          FROM ai_analyses a
          WHERE a.issue_id = i.id AND a.model <> 'stage1_gatekeeper'
          ORDER BY a.created_at DESC
          LIMIT 1
        ) ai ON true
        WHERE i.id = ${issueId}::uuid
        LIMIT 1
      `;

    const row = rows[0];
    if (!row) {
      throw AppError.notFound('Issue not found', 'NOT_FOUND');
    }

    const evidenceRows = await db.queryClient<EvidenceRow[]>`
        SELECT kind, object_path, blur_path, public_path, capture_source, contains_pii
        FROM issue_evidence
        WHERE issue_id = ${issueId}::uuid
        ORDER BY created_at ASC, id ASC
      `;

    const media = await Promise.all(
      evidenceRows.map((ev) =>
        resolveEvidenceMedia(
          storage,
          {
            kind: ev.kind,
            objectPath: ev.object_path,
            blurPath: ev.blur_path,
            publicPath: ev.public_path,
            containsPii: ev.contains_pii,
          },
          {
            verificationStatus: row.verification_status,
            isHidden: row.is_hidden,
            canViewPrivateOriginal: true,
          },
        ),
      ),
    );

    const reactionRows = await db.db
      .select({ type: issueConfirmations.type })
      .from(issueConfirmations)
      .where(
        and(eq(issueConfirmations.issueId, issueId), eq(issueConfirmations.userId, user.id)),
      );
    const myReactions: ReactionType[] = reactionRows.map((r) => r.type);
    const originalEvidence = evidenceRows.find((ev) => ev.kind === 'original');
    const severityNum = row.severity !== null ? Number(row.severity) : null;

    return {
      id: row.id,
      category: row.category,
      summary: row.summary,
      thumbnailUrl: media[0]?.url ?? null,
      location: {
        lat: roundCoord5(Number(row.lat)),
        lng: roundCoord5(Number(row.lng)),
        ...(row.gps_accuracy_m !== null ? { accuracyM: Number(row.gps_accuracy_m) } : {}),
      },
      distanceM: null,
      verificationStatus: row.verification_status,
      status: row.status,
      severity: severityNum,
      confirmationCount: Number(row.confirmation_count),
      affectedCount: Number(row.affected_count),
      fromGallery: originalEvidence?.capture_source === 'gallery',
      createdAt: toIsoString(row.created_at),
      description: row.description,
      reporterName: row.reporter_display_name ?? 'Resident',
      isMine: row.reporter_id !== null && row.reporter_id === user.id,
      myReactions,
      rejectionReason: row.rejection_reason,
      appealedAt: row.appealed_at ? toIsoString(row.appealed_at) : null,
      appealReason: row.appeal_reason,
      canAppeal: false,
      wardId: row.ward_id,
      wardName: row.ward_name,
      departmentId: row.department_id,
      departmentName: row.department_name,
      assignedTo: row.assigned_to,
      assignedToName: row.assigned_to_name,
      isSafetyHazard: severityNum !== null && severityNum >= 4,
      suggestedAction: row.suggested_action,
      confidence: row.confidence !== null ? Number(row.confidence) : null,
      isAiGenerated: row.ai_model !== null || row.summary !== null,
      aiModel: row.ai_model,
      media,
    };
  }

  return {
    async getOfficerQueue(user: AuthUser, query: OfficerQueueQuery): Promise<OfficerQueuePage> {
      const unrouted = query.unrouted === true;
      if (unrouted && user.role !== 'dept_head' && user.role !== 'super_admin') {
        throw AppError.forbidden('Only department heads and super admins can view unrouted issues', 'FORBIDDEN');
      }

      if (user.role !== 'super_admin' && user.scopes.length === 0) {
        return { items: [], nextCursor: null };
      }

      const cursor = query.cursor ? decodeCursor(query.cursor, 'officer_queue') : null;
      const { minCreatedAt, maxCreatedAt } = buildAgeRange(query.age, new Date());

      // Oversample moderately when caller has scoped assignments so we enforce exact DB RBAC
      // predicates alongside keyset cursoring without missing rows.
      const fetchLimit = query.limit + 1;
      const scopeWards = user.scopes
        .map((s) => s.wardId)
        .filter((w): w is string => w !== null);
      const scopeDepts = user.scopes
        .map((s) => s.departmentId)
        .filter((d): d is string => d !== null);
      const hasGlobalWardScope =
        user.role === 'super_admin' || user.scopes.some((s) => s.wardId === null);
      const hasGlobalDeptScope =
        user.role === 'super_admin' || user.scopes.some((s) => s.departmentId === null);

      const rows = await db.queryClient<OfficerQueueRow[]>`
        WITH candidates AS (
          SELECT
            i.id,
            i.ward_id,
            w.name AS ward_name,
            i.department_id,
            d.name AS department_name,
            i.assigned_to,
            assignee.display_name AS assigned_to_name,
            i.category,
            i.summary,
            ST_Y(i.location::geometry) AS lat,
            ST_X(i.location::geometry) AS lng,
            i.gps_accuracy_m,
            i.verification_status,
            i.status,
            i.severity,
            i.confirmation_count,
            i.affected_count,
            i.is_hidden,
            (coalesce(i.severity, 0) >= 4) AS is_hazard,
            i.created_at,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
            ev.kind AS ev_kind,
            ev.object_path AS ev_object_path,
            ev.blur_path AS ev_blur_path,
            ev.public_path AS ev_public_path,
            ev.capture_source AS ev_capture_source,
            ev.contains_pii AS ev_contains_pii
          FROM issues i
          LEFT JOIN wards w ON w.id = i.ward_id
          LEFT JOIN departments d ON d.id = i.department_id
          LEFT JOIN users assignee ON assignee.id = i.assigned_to
          LEFT JOIN LATERAL (
            SELECT kind, object_path, blur_path, public_path, capture_source, contains_pii
            FROM issue_evidence e
            WHERE e.issue_id = i.id AND e.kind = 'original'
            ORDER BY e.created_at ASC, e.id ASC
            LIMIT 1
          ) ev ON true
          WHERE NOT i.is_hidden
            AND i.status <> 'merged'
            AND i.verification_status IN ('ai_verified', 'community_verified', 'moderator_verified')
            AND (${query.status ?? null}::issue_status IS NULL OR i.status = ${query.status ?? null}::issue_status)
            AND (${query.category ?? null}::issue_category IS NULL OR i.category = ${query.category ?? null}::issue_category)
            AND (${query.wardId ?? null}::uuid IS NULL OR i.ward_id = ${query.wardId ?? null}::uuid)
            AND (${query.departmentId ?? null}::uuid IS NULL OR i.department_id = ${query.departmentId ?? null}::uuid)
            AND (${minCreatedAt}::timestamptz IS NULL OR i.created_at >= ${minCreatedAt}::timestamptz)
            AND (${maxCreatedAt}::timestamptz IS NULL OR i.created_at <= ${maxCreatedAt}::timestamptz)
            AND (
              CASE
                WHEN ${unrouted} THEN
                  i.department_id IS NULL
                  AND (
                    ${hasGlobalWardScope}
                    OR (i.ward_id IS NOT NULL AND i.ward_id = ANY(${scopeWards}::uuid[]))
                  )
                WHEN ${user.role === 'super_admin'} THEN
                  TRUE
                WHEN ${user.role === 'ward_officer'} THEN
                  i.ward_id IS NOT NULL
                  AND i.department_id IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM staff_assignments sa
                    WHERE sa.user_id = ${user.id}::uuid
                      AND sa.ward_id = i.ward_id
                      AND (sa.department_id IS NULL OR sa.department_id = i.department_id)
                  )
                ELSE
                  i.department_id IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM staff_assignments sa
                    WHERE sa.user_id = ${user.id}::uuid
                      AND (sa.ward_id IS NULL OR sa.ward_id = i.ward_id)
                      AND (sa.department_id IS NULL OR sa.department_id = i.department_id)
                  )
              END
            )
            AND (
              ${cursor ? true : false} = false
              OR (coalesce(i.severity, 0) >= 4) < ${cursor?.isHazard ?? false}
              OR (
                (coalesce(i.severity, 0) >= 4) = ${cursor?.isHazard ?? false}
                AND (i.created_at, i.id) > (${cursor?.createdAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid)
              )
            )
            AND (
              ${hasGlobalWardScope}
              OR ${unrouted}
              OR i.ward_id = ANY(${scopeWards}::uuid[])
            )
            AND (
              ${hasGlobalDeptScope}
              OR ${unrouted}
              OR i.department_id = ANY(${scopeDepts}::uuid[])
            )
        )
        SELECT *
        FROM candidates
        ORDER BY is_hazard DESC, created_at ASC, id ASC
        LIMIT ${fetchLimit}
      `;

      const scopedRows = rows.filter((row) =>
        matchesOfficerQueueScope(
          user,
          {
            wardId: row.ward_id,
            departmentId: row.department_id,
            assignedTo: row.assigned_to,
          },
          unrouted,
        ),
      );

      const hasMore = scopedRows.length > query.limit;
      const pageRows = hasMore ? scopedRows.slice(0, query.limit) : scopedRows;

      const items = await Promise.all(
        pageRows.map(async (row): Promise<OfficerQueueItem> => {
          const media = row.ev_object_path
            ? await resolveEvidenceMedia(
                storage,
                {
                  kind: row.ev_kind ?? 'original',
                  objectPath: row.ev_object_path,
                  blurPath: row.ev_blur_path,
                  publicPath: row.ev_public_path,
                  containsPii: row.ev_contains_pii,
                },
                {
                  verificationStatus: row.verification_status,
                  isHidden: row.is_hidden,
                  canViewPrivateOriginal: true,
                },
              )
            : null;

          return {
            id: row.id,
            category: row.category,
            summary: row.summary,
            thumbnailUrl: media?.url ?? null,
            location: {
              lat: roundCoord5(Number(row.lat)),
              lng: roundCoord5(Number(row.lng)),
              ...(row.gps_accuracy_m !== null ? { accuracyM: Number(row.gps_accuracy_m) } : {}),
            },
            distanceM: null,
            verificationStatus: row.verification_status,
            status: row.status,
            severity: row.severity !== null ? Number(row.severity) : null,
            confirmationCount: Number(row.confirmation_count),
            affectedCount: Number(row.affected_count),
            fromGallery: row.ev_capture_source === 'gallery',
            createdAt: toIsoString(row.created_at),
            wardId: row.ward_id,
            wardName: row.ward_name,
            departmentId: row.department_id,
            departmentName: row.department_name,
            assignedTo: row.assigned_to,
            assignedToName: row.assigned_to_name,
            isSafetyHazard: Boolean(row.is_hazard),
          };
        }),
      );

      let nextCursor: string | null = null;
      const last = pageRows[pageRows.length - 1];
      if (hasMore && last) {
        nextCursor = encodeCursor({
          sort: 'officer_queue',
          isHazard: Boolean(last.is_hazard),
          createdAt: last.created_at_cursor,
          id: last.id,
        });
      }

      return { items, nextCursor };
    },

    async getOfficerIssueDetail(issueId: string, user: AuthUser): Promise<OfficerIssueDetail> {
      const [scopeRow] = await db.db
        .select({
          wardId: issues.wardId,
          departmentId: issues.departmentId,
          assignedTo: issues.assignedTo,
        })
        .from(issues)
        .where(eq(issues.id, issueId))
        .limit(1);

      if (!scopeRow) {
        throw AppError.notFound('Issue not found', 'NOT_FOUND');
      }

      // CRITICAL (docs/02 §7, TASK-027 Done criterion): out-of-scope ALWAYS returns 404.
      assertIssueInScope(user, scopeRow);

      return loadOfficerDetail(issueId, user);
    },

    async getRoutingOptions(issueId: string, user: AuthUser): Promise<OfficerRoutingOptionsRes> {
      const [scopeRow] = await db.db
        .select({
          wardId: issues.wardId,
          departmentId: issues.departmentId,
          assignedTo: issues.assignedTo,
        })
        .from(issues)
        .where(eq(issues.id, issueId))
        .limit(1);

      if (!scopeRow) {
        throw AppError.notFound('Issue not found', 'NOT_FOUND');
      }

      // Allow dept_head/super_admin to fetch routing options for unrouted issues (ward_officer -> 404).
      assertIssueInScope(user, scopeRow, { allowUnrouted: true, allowAssigned: false });

      const activeDepts = await db.db
        .select({
          id: departments.id,
          code: departments.code,
          name: departments.name,
        })
        .from(departments)
        .where(eq(departments.isActive, true))
        .orderBy(asc(departments.name));

      if (scopeRow.departmentId === null) {
        return { departments: activeDepts, assignees: [] };
      }

      const staffRows = await db.queryClient<AssignableStaffRow[]>`
        SELECT DISTINCT u.id, u.display_name, u.role
        FROM users u
        LEFT JOIN staff_assignments sa ON sa.user_id = u.id
        WHERE NOT u.is_suspended
          AND u.role IN ('field_staff', 'ward_officer', 'dept_head', 'super_admin')
          AND (
            u.role = 'super_admin'
            OR (
              (sa.ward_id IS NULL OR (${scopeRow.wardId}::uuid IS NOT NULL AND sa.ward_id = ${scopeRow.wardId}::uuid))
              AND (sa.department_id IS NULL OR sa.department_id = ${scopeRow.departmentId}::uuid)
            )
          )
        ORDER BY u.display_name ASC NULLS LAST, u.id ASC
      `;

      return {
        departments: activeDepts,
        assignees: staffRows.map((s) => ({
          id: s.id,
          displayName: s.display_name ?? 'Staff Member',
          role: s.role,
        })),
      };
    },

    async acknowledgeIssue(
      issueId: string,
      user: AuthUser,
      req: AcknowledgeReq,
    ): Promise<OfficerIssueDetail> {
      await db.db.transaction(async (tx) => {
        const locked = await lockIssueForUpdate(tx, issueId);
        assertIssueInScope(user, {
          wardId: locked.ward_id,
          departmentId: locked.department_id,
          assignedTo: locked.assigned_to,
        }, { allowUnrouted: false, allowAssigned: false });
        assertActionableVerification(locked.verification_status);

        if (locked.status !== 'open') {
          throw AppError.conflict(
            `Cannot acknowledge an issue in status '${locked.status}'`,
            'INVALID_STATUS_TRANSITION',
          );
        }

        const updated = await tx
          .update(issues)
          .set({ status: 'acknowledged' })
          .where(and(eq(issues.id, issueId), eq(issues.status, 'open')))
          .returning({ id: issues.id });

        if (updated.length === 0) {
          throw AppError.conflict('Issue status changed concurrently', 'STATUS_CONFLICT');
        }

        const publicNote = req.note?.trim() || 'Issue acknowledged';
        await tx.insert(issueStatusLogs).values({
          issueId,
          actorId: user.id,
          actorType: 'staff',
          fromStatus: 'open',
          toStatus: 'acknowledged',
          publicNote,
        });

        if (locked.reporter_id) {
          await tx.insert(jobOutbox).values({
            jobType: 'send_push',
            payload: {
              userId: locked.reporter_id,
              issueId,
              event: 'acknowledged',
            },
          });
        }
      });

      return loadOfficerDetail(issueId, user);
    },

    async assignOrRerouteIssue(
      issueId: string,
      user: AuthUser,
      req: AssignReq,
    ): Promise<OfficerIssueDetail> {
      await db.db.transaction(async (tx) => {
        const locked = await lockIssueForUpdate(tx, issueId);
        assertIssueInScope(user, {
          wardId: locked.ward_id,
          departmentId: locked.department_id,
          assignedTo: locked.assigned_to,
        }, { allowUnrouted: true, allowAssigned: false });
        assertActionableVerification(locked.verification_status);

        if (!ASSIGNABLE_STATUS_SET.has(locked.status)) {
          throw AppError.conflict(
            `Cannot assign or reroute an issue in status '${locked.status}'`,
            'INVALID_STATUS_TRANSITION',
          );
        }

        const trimmedReason = req.reason?.trim() ?? '';
        const nextDepartmentId = req.departmentId;
        const isDepartmentChange =
          nextDepartmentId !== undefined && nextDepartmentId !== locked.department_id;

        if (isDepartmentChange && nextDepartmentId !== undefined) {
          if (req.assigneeId !== undefined) {
            throw AppError.unprocessable(
              'Cannot assign a staff member while rerouting to a different department',
              'INVALID_REROUTE_REQUEST',
            );
          }
          if (!trimmedReason) {
            throw AppError.unprocessable(
              'A reason is required when rerouting an issue to another department',
              'MISSING_REROUTE_REASON',
            );
          }

          const [targetDept] = await tx
            .select({ id: departments.id, name: departments.name, isActive: departments.isActive })
            .from(departments)
            .where(eq(departments.id, nextDepartmentId))
            .limit(1);

          if (!targetDept || !targetDept.isActive) {
            throw AppError.unprocessable('Target department not found or inactive', 'INVALID_DEPARTMENT');
          }

          const updated = await tx
            .update(issues)
            .set({
              departmentId: targetDept.id,
              assignedTo: null,
              status: 'open',
            })
            .where(and(eq(issues.id, issueId), eq(issues.status, locked.status)))
            .returning({ id: issues.id });

          if (updated.length === 0) {
            throw AppError.conflict('Issue status changed concurrently', 'STATUS_CONFLICT');
          }

          await tx.insert(issueStatusLogs).values({
            issueId,
            actorId: user.id,
            actorType: 'staff',
            fromStatus: locked.status,
            toStatus: 'open',
            publicNote: `Rerouted to ${targetDept.name}`,
            internalNote: trimmedReason,
          });

          if (locked.reporter_id) {
            await tx.insert(jobOutbox).values({
              jobType: 'send_push',
              payload: {
                userId: locked.reporter_id,
                issueId,
                event: 'rerouted',
              },
            });
          }
          return;
        }

        // Same-department assignment path
        if (!req.assigneeId) {
          throw AppError.unprocessable(
            'Issue is already assigned to the selected department',
            'NO_CHANGE',
          );
        }
        if (locked.department_id === null) {
          throw AppError.unprocessable(
            'Route the issue to a department before assigning a staff member',
            'ISSUE_UNROUTED',
          );
        }

        const [assignee] = await tx
          .select({
            id: users.id,
            displayName: users.displayName,
            role: users.role,
            isSuspended: users.isSuspended,
          })
          .from(users)
          .where(eq(users.id, req.assigneeId))
          .limit(1);

        if (!assignee || assignee.isSuspended || !STAFF_ROLES.has(assignee.role)) {
          throw AppError.unprocessable(
            'Assignee must be an active staff account',
            'INVALID_ASSIGNEE',
          );
        }

        const nextStatus: IssueStatus =
          locked.status === 'open' ||
          locked.status === 'acknowledged' ||
          locked.status === 'reopened'
            ? 'assigned'
            : locked.status;

        const updated = await tx
          .update(issues)
          .set({
            assignedTo: assignee.id,
            status: nextStatus,
          })
          .where(and(eq(issues.id, issueId), eq(issues.status, locked.status)))
          .returning({ id: issues.id });

        if (updated.length === 0) {
          throw AppError.conflict('Issue status changed concurrently', 'STATUS_CONFLICT');
        }

        await tx.insert(issueStatusLogs).values({
          issueId,
          actorId: user.id,
          actorType: 'staff',
          fromStatus: locked.status,
          toStatus: nextStatus,
          publicNote: 'Issue assigned to department staff',
          internalNote: trimmedReason || null,
        });

        if (locked.reporter_id) {
          await tx.insert(jobOutbox).values({
            jobType: 'send_push',
            payload: {
              userId: locked.reporter_id,
              issueId,
              event: nextStatus,
            },
          });
        }
      });

      // Do NOT re-assert scope here so a successful reroute away from caller's department returns cleanly.
      return loadOfficerDetail(issueId, user);
    },

    async updateIssueStatus(
      issueId: string,
      user: AuthUser,
      req: StatusReq,
    ): Promise<OfficerIssueDetail> {
      await db.db.transaction(async (tx) => {
        const locked = await lockIssueForUpdate(tx, issueId);
        assertIssueInScope(user, {
          wardId: locked.ward_id,
          departmentId: locked.department_id,
          assignedTo: locked.assigned_to,
        }, { allowUnrouted: false, allowAssigned: true });
        assertActionableVerification(locked.verification_status);

        if (req.to !== 'in_progress' || !START_WORK_STATUS_SET.has(locked.status)) {
          throw AppError.conflict(
            `Cannot transition issue from '${locked.status}' to '${req.to}'`,
            'INVALID_STATUS_TRANSITION',
          );
        }

        const updated = await tx
          .update(issues)
          .set({ status: 'in_progress' })
          .where(and(eq(issues.id, issueId), eq(issues.status, locked.status)))
          .returning({ id: issues.id });

        if (updated.length === 0) {
          throw AppError.conflict('Issue status changed concurrently', 'STATUS_CONFLICT');
        }

        const publicNote = req.note?.trim() || 'Work started';
        await tx.insert(issueStatusLogs).values({
          issueId,
          actorId: user.id,
          actorType: 'staff',
          fromStatus: locked.status,
          toStatus: 'in_progress',
          publicNote,
        });

        if (locked.reporter_id) {
          await tx.insert(jobOutbox).values({
            jobType: 'send_push',
            payload: {
              userId: locked.reporter_id,
              issueId,
              event: 'in_progress',
            },
          });
        }
      });

      return loadOfficerDetail(issueId, user);
    },

    async resolveIssue(
      issueId: string,
      user: AuthUser,
      req: ResolutionReq,
    ): Promise<OfficerIssueDetail> {
      await db.db.transaction(async (tx) => {
        const locked = await lockIssueForUpdate(tx, issueId);
        assertIssueInScope(user, {
          wardId: locked.ward_id,
          departmentId: locked.department_id,
          assignedTo: locked.assigned_to,
        }, { allowUnrouted: false, allowAssigned: false });
        assertActionableVerification(locked.verification_status);

        if (locked.status !== 'in_progress') {
          throw AppError.conflict(
            `Cannot resolve an issue in status '${locked.status}'`,
            'INVALID_STATUS_TRANSITION',
          );
        }

        const claimed = await claimUploadIntent(tx, {
          uploadId: req.uploadId,
          userId: user.id,
          purpose: 'after',
          issueId,
        });

        await storage.verifyUploadedObject(
          claimed.objectPath,
          claimed.expectedSizeBytes,
          'image/jpeg',
        );

        await tx.insert(issueEvidence).values({
          issueId,
          uploaderId: user.id,
          kind: 'after',
          objectPath: claimed.objectPath,
          captureSource: 'browser',
          location: sql`ST_SetSRID(ST_MakePoint(${req.location.lng}, ${req.location.lat}), 4326)::geography`,
          locationSource: req.locationSource,
          capturedAt: new Date(req.capturedAt),
          note: req.note,
        });

        const updated = await tx
          .update(issues)
          .set({ status: 'resolved' })
          .where(and(eq(issues.id, issueId), eq(issues.status, 'in_progress')))
          .returning({ id: issues.id });

        if (updated.length === 0) {
          throw AppError.conflict('Issue status changed concurrently', 'STATUS_CONFLICT');
        }

        await tx.insert(issueStatusLogs).values({
          issueId,
          actorId: user.id,
          actorType: 'staff',
          fromStatus: 'in_progress',
          toStatus: 'resolved',
          publicNote: req.note,
        });

        if (locked.reporter_id) {
          await tx.insert(jobOutbox).values({
            jobType: 'send_push',
            payload: {
              userId: locked.reporter_id,
              issueId,
              event: 'resolved',
            },
          });
        }
      });

      return loadOfficerDetail(issueId, user);
    },
  };
}
