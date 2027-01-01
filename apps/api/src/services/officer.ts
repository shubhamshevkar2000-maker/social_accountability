import type {
  OfficerAgeFilter,
  OfficerIssueDetail,
  OfficerQueueItem,
  OfficerQueuePage,
  OfficerQueueQuery,
  ReactionType,
} from '@civicpulse/shared';
import { and, eq } from 'drizzle-orm';
import type { DatabaseClient } from '../db/index.js';
import { issueConfirmations } from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { assertIssueInScope, isIssueInScope } from '../plugins/rbac.js';
import { decodeCursor, encodeCursor } from './cursors.js';
import { resolveEvidenceMedia } from './media.js';
import type { StorageClient } from './storage.js';

export interface OfficerService {
  getOfficerQueue(user: AuthUser, query: OfficerQueueQuery): Promise<OfficerQueuePage>;
  getOfficerIssueDetail(issueId: string, user: AuthUser): Promise<OfficerIssueDetail>;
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

      // CRITICAL (docs/02 §7, TASK-027 Done criterion): out-of-scope ALWAYS returns 404.
      assertIssueInScope(user, {
        wardId: row.ward_id,
        departmentId: row.department_id,
        assignedTo: row.assigned_to,
      });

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
          and(
            eq(issueConfirmations.issueId, issueId),
            eq(issueConfirmations.userId, user.id),
          ),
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
    },
  };
}
