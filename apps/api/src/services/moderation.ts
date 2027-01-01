import type {
  Category,
  DecisionReq,
  IssueStatus,
  ModerationQueueItem,
  ModerationQueuePage,
  ModerationQueueQuery,
  ModerationQueueReason,
  VerificationStatus,
} from '@civicpulse/shared';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import type { DatabaseClient } from '../db/index.js';
import {
  departmentRoutingRules,
  issueEvidence,
  issues,
  issueStatusLogs,
  jobOutbox,
  moderationActions,
} from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { decodeCursor, encodeCursor } from './cursors.js';
import { resolveEvidenceMedia } from './media.js';
import type { StorageClient } from './storage.js';

export interface ModerationService {
  getQueue(user: AuthUser, query: ModerationQueueQuery): Promise<ModerationQueuePage>;
  decideIssue(issueId: string, user: AuthUser, req: DecisionReq): Promise<ModerationQueueItem>;
}

export interface ModerationServiceDeps {
  db: DatabaseClient;
  storage: StorageClient;
}

interface ModerationRow {
  [key: string]: unknown;
  id: string;
  category: Category | null;
  category_hint: Category | null;
  summary: string | null;
  description: string | null;
  lat: number | string;
  lng: number | string;
  gps_accuracy_m: number | string | null;
  ward_id: string | null;
  ward_name: string | null;
  department_id: string | null;
  department_name: string | null;
  verification_status: VerificationStatus;
  status: IssueStatus;
  severity: number | string | null;
  confidence: number | string | null;
  suggested_action: string | null;
  ai_model: string | null;
  is_hidden: boolean;
  from_gallery: boolean;
  contains_pii: boolean;
  rejection_reason: string | null;
  appealed_at: string | Date | null;
  appeal_reason: string | null;
  incorrect_count: number | string;
  incorrect_weight: number | string;
  incorrect_reasons: string[] | null;
  queue_reason: ModerationQueueReason;
  priority: number | string;
  created_at: string | Date;
  created_at_cursor: string;
}

interface EvidenceRow {
  [key: string]: unknown;
  kind: 'original' | 'evidence' | 'after';
  object_path: string;
  blur_path: string | null;
  public_path: string | null;
  contains_pii: boolean | null;
}

interface LockedModerationIssueRow {
  [key: string]: unknown;
  id: string;
  reporter_id: string | null;
  ward_id: string | null;
  department_id: string | null;
  category: Category | null;
  category_hint: Category | null;
  verification_status: VerificationStatus;
  status: IssueStatus;
  is_hidden: boolean;
}

type DbTx = Parameters<Parameters<DatabaseClient['db']['transaction']>[0]>[0];

function roundCoord5(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

async function lockIssueForModeration(tx: DbTx, issueId: string): Promise<LockedModerationIssueRow> {
  const rows = await tx.execute<LockedModerationIssueRow>(sql`
    SELECT
      id,
      reporter_id,
      ward_id,
      department_id,
      category,
      category_hint,
      verification_status,
      status,
      is_hidden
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

/** Deterministic DB routing lookup (AGENTS.md §4.9: never hardcode category->department). */
async function lookupDepartmentRule(
  tx: DbTx,
  wardId: string | null,
  category: Category | null,
): Promise<string | null> {
  if (!wardId || !category) return null;
  const [rule] = await tx
    .select({ departmentId: departmentRoutingRules.departmentId })
    .from(departmentRoutingRules)
    .where(
      and(
        eq(departmentRoutingRules.wardId, wardId),
        eq(departmentRoutingRules.category, category),
      ),
    )
    .limit(1);
  return rule?.departmentId ?? null;
}

/** Creates the Postgres + Storage implementation for API-027 and API-028. */
export function createModerationService(deps: ModerationServiceDeps): ModerationService {
  const { db, storage } = deps;

  async function hydrateItem(row: ModerationRow): Promise<ModerationQueueItem> {
    const evidenceRows = await db.queryClient<EvidenceRow[]>`
      SELECT kind, object_path, blur_path, public_path, contains_pii
      FROM issue_evidence
      WHERE issue_id = ${row.id}::uuid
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

    const severityNum = row.severity !== null ? Number(row.severity) : null;

    return {
      id: row.id,
      category: row.category,
      categoryHint: row.category_hint,
      summary: row.summary,
      description: row.description,
      location: {
        lat: roundCoord5(Number(row.lat)),
        lng: roundCoord5(Number(row.lng)),
        ...(row.gps_accuracy_m !== null ? { accuracyM: Number(row.gps_accuracy_m) } : {}),
      },
      wardId: row.ward_id,
      wardName: row.ward_name,
      departmentId: row.department_id,
      departmentName: row.department_name,
      verificationStatus: row.verification_status,
      status: row.status,
      severity: severityNum,
      confidence: row.confidence !== null ? Number(row.confidence) : null,
      suggestedAction: row.suggested_action,
      aiModel: row.ai_model,
      isAiGenerated: row.ai_model !== null || row.summary !== null,
      isHidden: Boolean(row.is_hidden),
      fromGallery: Boolean(row.from_gallery),
      containsPii: Boolean(row.contains_pii),
      rejectionReason: row.rejection_reason,
      appealedAt: row.appealed_at ? toIsoString(row.appealed_at) : null,
      appealReason: row.appeal_reason,
      incorrectCount: Number(row.incorrect_count),
      incorrectWeight: Number(row.incorrect_weight),
      incorrectReasons: Array.isArray(row.incorrect_reasons) ? row.incorrect_reasons : [],
      queueReason: row.queue_reason,
      priority: Number(row.priority),
      media,
      createdAt: toIsoString(row.created_at),
    };
  }

  async function loadModerationItemById(issueId: string): Promise<ModerationQueueItem> {
    const rows = await db.queryClient<ModerationRow[]>`
      SELECT
        i.id,
        i.category,
        i.category_hint,
        i.summary,
        i.description,
        ST_Y(i.location::geometry) AS lat,
        ST_X(i.location::geometry) AS lng,
        i.gps_accuracy_m,
        i.ward_id,
        w.name AS ward_name,
        i.department_id,
        d.name AS department_name,
        i.verification_status,
        i.status,
        i.severity,
        i.confidence,
        i.suggested_action,
        ai.model AS ai_model,
        i.is_hidden,
        coalesce(ev_agg.from_gallery, false) AS from_gallery,
        coalesce(ev_agg.contains_pii, false) AS contains_pii,
        i.rejection_reason,
        i.appealed_at,
        i.appeal_reason,
        coalesce(inc.incorrect_count, 0)::int AS incorrect_count,
        coalesce(inc.incorrect_weight, 0)::double precision AS incorrect_weight,
        coalesce(inc.incorrect_reasons, ARRAY[]::text[]) AS incorrect_reasons,
        CASE
          WHEN i.is_hidden THEN 'hidden'
          WHEN coalesce(ev_agg.contains_pii, false) AND i.verification_status <> 'rejected' AND i.status NOT IN ('resolved', 'closed', 'merged') THEN 'pii'
          WHEN i.verification_status = 'flagged' THEN 'flagged'
          WHEN coalesce(inc.incorrect_count, 0) >= 3 AND coalesce(inc.incorrect_weight, 0) >= 5 AND i.verification_status <> 'rejected' THEN 'incorrect'
          WHEN i.verification_status = 'manual_review' AND i.appealed_at IS NOT NULL THEN 'appealed'
          WHEN i.verification_status = 'manual_review' THEN 'manual_review'
          ELSE 'stale'
        END AS queue_reason,
        CASE
          WHEN i.is_hidden THEN 7
          WHEN coalesce(ev_agg.contains_pii, false) AND i.verification_status <> 'rejected' AND i.status NOT IN ('resolved', 'closed', 'merged') THEN 1
          WHEN i.verification_status = 'flagged' THEN 2
          WHEN coalesce(inc.incorrect_count, 0) >= 3 AND coalesce(inc.incorrect_weight, 0) >= 5 AND i.verification_status <> 'rejected' THEN 3
          WHEN i.verification_status = 'manual_review' AND i.appealed_at IS NOT NULL THEN 4
          WHEN i.verification_status = 'manual_review' THEN 5
          ELSE 6
        END::int AS priority,
        i.created_at,
        to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
      FROM issues i
      LEFT JOIN wards w ON w.id = i.ward_id
      LEFT JOIN departments d ON d.id = i.department_id
      LEFT JOIN LATERAL (
        SELECT
          bool_or(e.kind = 'original' AND e.capture_source = 'gallery') AS from_gallery,
          bool_or(coalesce(e.contains_pii, false)) AS contains_pii
        FROM issue_evidence e
        WHERE e.issue_id = i.id
      ) ev_agg ON true
      LEFT JOIN LATERAL (
        SELECT
          count(DISTINCT c.user_id)::int AS incorrect_count,
          coalesce(sum(c.weight), 0)::double precision AS incorrect_weight,
          array_remove(array_agg(nullif(btrim(c.reason), '')), NULL) AS incorrect_reasons
        FROM issue_confirmations c
        WHERE c.issue_id = i.id AND c.type = 'report_incorrect'
      ) inc ON true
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
    return hydrateItem(row);
  }

  return {
    async getQueue(_user: AuthUser, query: ModerationQueueQuery): Promise<ModerationQueuePage> {
      const cursor = query.cursor ? decodeCursor(query.cursor, 'moderation_queue') : null;
      const fetchLimit = query.limit + 1;

      const rows = await db.queryClient<ModerationRow[]>`
        WITH base AS (
          SELECT
            i.id,
            i.category,
            i.category_hint,
            i.summary,
            i.description,
            ST_Y(i.location::geometry) AS lat,
            ST_X(i.location::geometry) AS lng,
            i.gps_accuracy_m,
            i.ward_id,
            w.name AS ward_name,
            i.department_id,
            d.name AS department_name,
            i.verification_status,
            i.status,
            i.severity,
            i.confidence,
            i.suggested_action,
            ai.model AS ai_model,
            i.is_hidden,
            coalesce(ev_agg.from_gallery, false) AS from_gallery,
            coalesce(ev_agg.contains_pii, false) AS contains_pii,
            i.rejection_reason,
            i.appealed_at,
            i.appeal_reason,
            coalesce(inc.incorrect_count, 0)::int AS incorrect_count,
            coalesce(inc.incorrect_weight, 0)::double precision AS incorrect_weight,
            coalesce(inc.incorrect_reasons, ARRAY[]::text[]) AS incorrect_reasons,
            CASE
              WHEN i.is_hidden THEN 'hidden'
              WHEN coalesce(ev_agg.contains_pii, false) AND i.verification_status <> 'rejected' AND i.status NOT IN ('resolved', 'closed', 'merged') THEN 'pii'
              WHEN i.verification_status = 'flagged' THEN 'flagged'
              WHEN coalesce(inc.incorrect_count, 0) >= 3 AND coalesce(inc.incorrect_weight, 0) >= 5 AND i.verification_status <> 'rejected' THEN 'incorrect'
              WHEN i.verification_status = 'manual_review' AND i.appealed_at IS NOT NULL THEN 'appealed'
              WHEN i.verification_status = 'manual_review' THEN 'manual_review'
              WHEN i.verification_status = 'pending_verification' AND i.created_at < now() - interval '30 minutes' THEN 'stale'
              ELSE NULL
            END AS queue_reason,
            CASE
              WHEN i.is_hidden THEN 7
              WHEN coalesce(ev_agg.contains_pii, false) AND i.verification_status <> 'rejected' AND i.status NOT IN ('resolved', 'closed', 'merged') THEN 1
              WHEN i.verification_status = 'flagged' THEN 2
              WHEN coalesce(inc.incorrect_count, 0) >= 3 AND coalesce(inc.incorrect_weight, 0) >= 5 AND i.verification_status <> 'rejected' THEN 3
              WHEN i.verification_status = 'manual_review' AND i.appealed_at IS NOT NULL THEN 4
              WHEN i.verification_status = 'manual_review' THEN 5
              WHEN i.verification_status = 'pending_verification' AND i.created_at < now() - interval '30 minutes' THEN 6
              ELSE NULL
            END::int AS priority,
            i.created_at,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor
          FROM issues i
          LEFT JOIN wards w ON w.id = i.ward_id
          LEFT JOIN departments d ON d.id = i.department_id
          LEFT JOIN LATERAL (
            SELECT
              bool_or(e.kind = 'original' AND e.capture_source = 'gallery') AS from_gallery,
              bool_or(coalesce(e.contains_pii, false)) AS contains_pii
            FROM issue_evidence e
            WHERE e.issue_id = i.id
          ) ev_agg ON true
          LEFT JOIN LATERAL (
            SELECT
              count(DISTINCT c.user_id)::int AS incorrect_count,
              coalesce(sum(c.weight), 0)::double precision AS incorrect_weight,
              array_remove(array_agg(nullif(btrim(c.reason), '')), NULL) AS incorrect_reasons
            FROM issue_confirmations c
            WHERE c.issue_id = i.id AND c.type = 'report_incorrect'
          ) inc ON true
          LEFT JOIN LATERAL (
            SELECT model
            FROM ai_analyses a
            WHERE a.issue_id = i.id AND a.model <> 'stage1_gatekeeper'
            ORDER BY a.created_at DESC
            LIMIT 1
          ) ai ON true
        )
        SELECT *
        FROM base
        WHERE queue_reason IS NOT NULL
          AND (
            CASE ${query.filter}
              WHEN 'all' THEN priority < 7
              WHEN 'pii' THEN queue_reason = 'pii'
              WHEN 'flagged' THEN queue_reason = 'flagged'
              WHEN 'incorrect' THEN queue_reason = 'incorrect'
              WHEN 'appealed' THEN queue_reason IN ('appealed', 'manual_review')
              WHEN 'stale' THEN queue_reason = 'stale'
              WHEN 'hidden' THEN queue_reason = 'hidden'
              ELSE FALSE
            END
          )
          AND (
            ${cursor ? true : false} = false
            OR priority > ${cursor?.priority ?? 0}
            OR (
              priority = ${cursor?.priority ?? 0}
              AND (created_at, id) > (${cursor?.createdAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid)
            )
          )
        ORDER BY priority ASC, created_at ASC, id ASC
        LIMIT ${fetchLimit}
      `;

      const hasMore = rows.length > query.limit;
      const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
      const items = await Promise.all(pageRows.map((row) => hydrateItem(row)));

      let nextCursor: string | null = null;
      const last = pageRows[pageRows.length - 1];
      if (hasMore && last) {
        nextCursor = encodeCursor({
          sort: 'moderation_queue',
          priority: Number(last.priority),
          createdAt: last.created_at_cursor,
          id: last.id,
        });
      }

      return { items, nextCursor };
    },

    async decideIssue(
      issueId: string,
      user: AuthUser,
      req: DecisionReq,
    ): Promise<ModerationQueueItem> {
      const publicPathsToDelete: string[] = [];

      await db.db.transaction(async (tx) => {
        const locked = await lockIssueForModeration(tx, issueId);

        // Self-moderation guard: non-super-admins cannot moderate their own submitted issue.
        if (locked.reporter_id !== null && locked.reporter_id === user.id && user.role !== 'super_admin') {
          throw AppError.forbidden(
            'Moderators cannot take decisions on their own reports',
            'SELF_MODERATION_FORBIDDEN',
          );
        }

        const trimmedReason = req.reason?.trim() ?? '';

        if (req.action === 'approve') {
          const effectiveCategory = req.category ?? locked.category ?? locked.category_hint;
          let nextDepartmentId = locked.department_id;
          if (!nextDepartmentId && effectiveCategory) {
            nextDepartmentId = await lookupDepartmentRule(tx, locked.ward_id, effectiveCategory);
          }

          await tx
            .update(issues)
            .set({
              verificationStatus: 'moderator_verified',
              rejectionReason: null,
              isHidden: false,
              category: effectiveCategory,
              departmentId: nextDepartmentId,
            })
            .where(eq(issues.id, issueId));

          await tx.insert(moderationActions).values({
            issueId,
            moderatorId: user.id,
            action: 'approve',
            reason: trimmedReason || null,
          });

          await tx.insert(issueStatusLogs).values({
            issueId,
            actorId: user.id,
            actorType: 'moderator',
            fromStatus: locked.verification_status,
            toStatus: 'moderator_verified',
            publicNote: 'Approved by moderator',
            internalNote: trimmedReason || null,
          });

          if (locked.reporter_id) {
            await tx.insert(jobOutbox).values({
              jobType: 'send_push',
              payload: {
                userId: locked.reporter_id,
                issueId,
                event: 'moderator_verified',
              },
            });
          }
          return;
        }

        if (req.action === 'reject') {
          if (trimmedReason.length < 3) {
            throw AppError.unprocessable(
              'A reason (min 3 characters) is required when rejecting an issue',
              'MISSING_REJECT_REASON',
            );
          }

          const publishedRows = await tx
            .select({ publicPath: issueEvidence.publicPath })
            .from(issueEvidence)
            .where(and(eq(issueEvidence.issueId, issueId), isNotNull(issueEvidence.publicPath)));

          for (const ev of publishedRows) {
            if (ev.publicPath) publicPathsToDelete.push(ev.publicPath);
          }

          if (publicPathsToDelete.length > 0) {
            await tx
              .update(issueEvidence)
              .set({ publicPath: null })
              .where(eq(issueEvidence.issueId, issueId));
          }

          await tx
            .update(issues)
            .set({
              verificationStatus: 'rejected',
              rejectionReason: trimmedReason,
            })
            .where(eq(issues.id, issueId));

          await tx.insert(moderationActions).values({
            issueId,
            moderatorId: user.id,
            action: 'reject',
            reason: trimmedReason,
          });

          await tx.insert(issueStatusLogs).values({
            issueId,
            actorId: user.id,
            actorType: 'moderator',
            fromStatus: locked.verification_status,
            toStatus: 'rejected',
            publicNote: trimmedReason,
            internalNote: trimmedReason,
          });

          if (locked.reporter_id) {
            await tx.insert(jobOutbox).values({
              jobType: 'send_push',
              payload: {
                userId: locked.reporter_id,
                issueId,
                event: 'rejected',
              },
            });
          }
          return;
        }

        if (req.action === 'recategorise') {
          if (!req.category) {
            throw AppError.unprocessable(
              'A target category is required when recategorising an issue',
              'MISSING_CATEGORY',
            );
          }

          const routedDeptId = await lookupDepartmentRule(tx, locked.ward_id, req.category);
          const deptChanged = routedDeptId !== null && routedDeptId !== locked.department_id;
          const canResetAssignee =
            locked.status !== 'resolved' &&
            locked.status !== 'closed' &&
            locked.status !== 'merged';

          await tx
            .update(issues)
            .set({
              category: req.category,
              ...(routedDeptId !== null ? { departmentId: routedDeptId } : {}),
              ...(deptChanged && canResetAssignee ? { assignedTo: null } : {}),
            })
            .where(eq(issues.id, issueId));

          await tx.insert(moderationActions).values({
            issueId,
            moderatorId: user.id,
            action: 'recategorise',
            reason: trimmedReason || null,
          });

          await tx.insert(issueStatusLogs).values({
            issueId,
            actorId: user.id,
            actorType: 'moderator',
            fromStatus: locked.category ?? 'uncategorised',
            toStatus: req.category,
            publicNote: 'Category updated by moderator',
            internalNote: trimmedReason || null,
          });
          return;
        }

        if (req.action === 'hide') {
          if (trimmedReason.length < 3) {
            throw AppError.unprocessable(
              'A reason (min 3 characters) is required when hiding an issue',
              'MISSING_HIDE_REASON',
            );
          }

          const publishedRows = await tx
            .select({ publicPath: issueEvidence.publicPath })
            .from(issueEvidence)
            .where(and(eq(issueEvidence.issueId, issueId), isNotNull(issueEvidence.publicPath)));

          for (const ev of publishedRows) {
            if (ev.publicPath) publicPathsToDelete.push(ev.publicPath);
          }

          if (publicPathsToDelete.length > 0) {
            await tx
              .update(issueEvidence)
              .set({ publicPath: null })
              .where(eq(issueEvidence.issueId, issueId));
          }

          await tx
            .update(issues)
            .set({ isHidden: true })
            .where(eq(issues.id, issueId));

          await tx.insert(moderationActions).values({
            issueId,
            moderatorId: user.id,
            action: 'hide',
            reason: trimmedReason,
          });

          await tx.insert(issueStatusLogs).values({
            issueId,
            actorId: user.id,
            actorType: 'moderator',
            fromStatus: locked.is_hidden ? 'hidden' : 'visible',
            toStatus: 'hidden',
            publicNote: 'Hidden pending review',
            internalNote: trimmedReason,
          });
          return;
        }

        // restore
        await tx
          .update(issues)
          .set({ isHidden: false })
          .where(eq(issues.id, issueId));

        await tx.insert(moderationActions).values({
          issueId,
          moderatorId: user.id,
          action: 'restore',
          reason: trimmedReason || null,
        });

        await tx.insert(issueStatusLogs).values({
          issueId,
          actorId: user.id,
          actorType: 'moderator',
          fromStatus: locked.is_hidden ? 'hidden' : 'visible',
          toStatus: 'visible',
          publicNote: 'Restored by moderator',
          internalNote: trimmedReason || null,
        });
      });

      // Remove cleared public media objects after DB commit (404 ignored safely).
      const deletePublicObject = storage.deletePublicObject;
      if (deletePublicObject && publicPathsToDelete.length > 0) {
        await Promise.all(
          publicPathsToDelete.map((p) => deletePublicObject(p).catch(() => undefined)),
        );
      }

      return loadModerationItemById(issueId);
    },
  };
}
