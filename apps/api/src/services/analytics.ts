import {
  Category,
  IssueStatus,
  type AnalyticsHeatmapRes,
  type AnalyticsQuery,
  type AnalyticsSummaryRes,
  type HeatmapPoint,
} from '@civicpulse/shared';
import type { DatabaseClient } from '../db/index.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';

export const HEATMAP_MAX_POINTS = 2000;

export interface AnalyticsService {
  getSummary(user: AuthUser, query: AnalyticsQuery): Promise<AnalyticsSummaryRes>;
  getHeatmap(user: AuthUser, query: AnalyticsQuery): Promise<AnalyticsHeatmapRes>;
}

interface StatusCountRow {
  [key: string]: unknown;
  status: IssueStatus;
  cnt: string | number;
}

interface CategoryCountRow {
  [key: string]: unknown;
  category: Category;
  cnt: string | number;
}

interface AckMedianRow {
  [key: string]: unknown;
  median_ack_hours: string | number | null;
}

interface AgeingRow {
  [key: string]: unknown;
  lt24h: string | number;
  d1to3: string | number;
  d3to7: string | number;
  gt7d: string | number;
}

interface HeatmapRow {
  [key: string]: unknown;
  lat: string | number;
  lng: string | number;
  weight: string | number;
}

function normalizeFrom(raw: string | undefined): string | null {
  if (!raw) return null;
  return raw.length === 10 ? `${raw}T00:00:00.000Z` : raw;
}

function normalizeTo(raw: string | undefined): string | null {
  if (!raw) return null;
  return raw.length === 10 ? `${raw}T23:59:59.999Z` : raw;
}

function roundCoord5(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

function emptySummary(): AnalyticsSummaryRes {
  const byStatus = {} as Record<IssueStatus, number>;
  for (const s of IssueStatus.options) {
    byStatus[s] = 0;
  }
  const byCategory = {} as Record<Category, number>;
  for (const c of Category.options) {
    byCategory[c] = 0;
  }
  return {
    totalIssues: 0,
    byStatus,
    byCategory,
    medianAckHours: null,
    ageing: { lt24h: 0, d1to3: 0, d3to7: 0, gt7d: 0 },
  };
}

/**
 * Ensures client-requested `wardId`/`departmentId` filters never widen scope beyond
 * the authenticated user's DB-backed `staff_assignments` (throws 403 otherwise).
 */
export function assertAnalyticsFilterInScope(user: AuthUser, query: AnalyticsQuery): void {
  if (user.role === 'super_admin') {
    return;
  }

  if (query.wardId !== undefined) {
    const allowed = user.scopes.some(
      (s) => s.wardId === null || s.wardId === query.wardId,
    );
    if (!allowed) {
      throw AppError.forbidden('Requested ward is outside your assigned scope', 'FORBIDDEN');
    }
  }

  if (query.departmentId !== undefined) {
    const allowed = user.scopes.some(
      (s) => s.departmentId === null || s.departmentId === query.departmentId,
    );
    if (!allowed) {
      throw AppError.forbidden('Requested department is outside your assigned scope', 'FORBIDDEN');
    }
  }
}

/** Creates the Postgres implementation for API-024 and API-025. */
export function createAnalyticsService(db: DatabaseClient): AnalyticsService {
  return {
    async getSummary(user: AuthUser, query: AnalyticsQuery): Promise<AnalyticsSummaryRes> {
      assertAnalyticsFilterInScope(user, query);
      if (user.role !== 'super_admin' && user.scopes.length === 0) {
        return emptySummary();
      }

      const fromIso = normalizeFrom(query.from);
      const toIso = normalizeTo(query.to);
      const wardId = query.wardId ?? null;
      const departmentId = query.departmentId ?? null;

      const [statusRows, categoryRows, ackRows, ageingRows] = await Promise.all([
        db.queryClient<StatusCountRow[]>`
          SELECT i.status, count(*)::int AS cnt
          FROM issues i
          WHERE NOT i.is_hidden
            AND i.status <> 'merged'
            AND i.verification_status IN ('ai_verified', 'community_verified', 'moderator_verified')
            AND (${fromIso}::timestamptz IS NULL OR i.created_at >= ${fromIso}::timestamptz)
            AND (${toIso}::timestamptz IS NULL OR i.created_at <= ${toIso}::timestamptz)
            AND (${wardId}::uuid IS NULL OR i.ward_id = ${wardId}::uuid)
            AND (${departmentId}::uuid IS NULL OR i.department_id = ${departmentId}::uuid)
            AND (
              CASE
                WHEN ${user.role === 'super_admin'} THEN TRUE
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
          GROUP BY i.status
        `,
        db.queryClient<CategoryCountRow[]>`
          SELECT coalesce(i.category, 'other'::issue_category) AS category, count(*)::int AS cnt
          FROM issues i
          WHERE NOT i.is_hidden
            AND i.status <> 'merged'
            AND i.verification_status IN ('ai_verified', 'community_verified', 'moderator_verified')
            AND (${fromIso}::timestamptz IS NULL OR i.created_at >= ${fromIso}::timestamptz)
            AND (${toIso}::timestamptz IS NULL OR i.created_at <= ${toIso}::timestamptz)
            AND (${wardId}::uuid IS NULL OR i.ward_id = ${wardId}::uuid)
            AND (${departmentId}::uuid IS NULL OR i.department_id = ${departmentId}::uuid)
            AND (
              CASE
                WHEN ${user.role === 'super_admin'} THEN TRUE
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
          GROUP BY coalesce(i.category, 'other'::issue_category)
        `,
        db.queryClient<AckMedianRow[]>`
          SELECT
            percentile_cont(0.5) WITHIN GROUP (
              ORDER BY GREATEST(0, extract(epoch FROM (ack.first_ack_at - i.created_at)) / 3600.0)
            ) AS median_ack_hours
          FROM issues i
          INNER JOIN LATERAL (
            SELECT min(l.created_at) AS first_ack_at
            FROM issue_status_logs l
            WHERE l.issue_id = i.id AND l.to_status = 'acknowledged'
          ) ack ON ack.first_ack_at IS NOT NULL
          WHERE NOT i.is_hidden
            AND i.status <> 'merged'
            AND i.verification_status IN ('ai_verified', 'community_verified', 'moderator_verified')
            AND (${fromIso}::timestamptz IS NULL OR i.created_at >= ${fromIso}::timestamptz)
            AND (${toIso}::timestamptz IS NULL OR i.created_at <= ${toIso}::timestamptz)
            AND (${wardId}::uuid IS NULL OR i.ward_id = ${wardId}::uuid)
            AND (${departmentId}::uuid IS NULL OR i.department_id = ${departmentId}::uuid)
            AND (
              CASE
                WHEN ${user.role === 'super_admin'} THEN TRUE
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
        `,
        db.queryClient<AgeingRow[]>`
          SELECT
            count(*) FILTER (WHERE i.created_at >= now() - interval '24 hours')::int AS lt24h,
            count(*) FILTER (
              WHERE i.created_at < now() - interval '24 hours'
                AND i.created_at >= now() - interval '72 hours'
            )::int AS d1to3,
            count(*) FILTER (
              WHERE i.created_at < now() - interval '72 hours'
                AND i.created_at >= now() - interval '7 days'
            )::int AS d3to7,
            count(*) FILTER (WHERE i.created_at < now() - interval '7 days')::int AS gt7d
          FROM issues i
          WHERE NOT i.is_hidden
            AND i.status NOT IN ('resolved', 'closed', 'merged')
            AND i.verification_status IN ('ai_verified', 'community_verified', 'moderator_verified')
            AND (${fromIso}::timestamptz IS NULL OR i.created_at >= ${fromIso}::timestamptz)
            AND (${toIso}::timestamptz IS NULL OR i.created_at <= ${toIso}::timestamptz)
            AND (${wardId}::uuid IS NULL OR i.ward_id = ${wardId}::uuid)
            AND (${departmentId}::uuid IS NULL OR i.department_id = ${departmentId}::uuid)
            AND (
              CASE
                WHEN ${user.role === 'super_admin'} THEN TRUE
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
        `,
      ]);

      const summary = emptySummary();
      let total = 0;
      for (const row of statusRows) {
        const count = Number(row.cnt);
        summary.byStatus[row.status] = count;
        total += count;
      }
      summary.totalIssues = total;

      for (const row of categoryRows) {
        summary.byCategory[row.category] = Number(row.cnt);
      }

      const rawMedian = ackRows[0]?.median_ack_hours;
      const parsedMedian = rawMedian !== null && rawMedian !== undefined ? Number(rawMedian) : Number.NaN;
      summary.medianAckHours = Number.isFinite(parsedMedian)
        ? Math.round(parsedMedian * 100) / 100
        : null;

      const ageingRow = ageingRows[0];
      if (ageingRow) {
        summary.ageing = {
          lt24h: Number(ageingRow.lt24h),
          d1to3: Number(ageingRow.d1to3),
          d3to7: Number(ageingRow.d3to7),
          gt7d: Number(ageingRow.gt7d),
        };
      }

      return summary;
    },

    async getHeatmap(user: AuthUser, query: AnalyticsQuery): Promise<AnalyticsHeatmapRes> {
      assertAnalyticsFilterInScope(user, query);
      if (user.role !== 'super_admin' && user.scopes.length === 0) {
        return { points: [] };
      }

      const fromIso = normalizeFrom(query.from);
      const toIso = normalizeTo(query.to);
      const wardId = query.wardId ?? null;
      const departmentId = query.departmentId ?? null;

      const rows = await db.queryClient<HeatmapRow[]>`
        SELECT
          ST_Y(i.location::geometry) AS lat,
          ST_X(i.location::geometry) AS lng,
          GREATEST(1, coalesce(i.severity, 2))::double precision AS weight
        FROM issues i
        WHERE NOT i.is_hidden
          AND i.status <> 'merged'
          AND i.verification_status IN ('ai_verified', 'community_verified', 'moderator_verified')
          AND (${fromIso}::timestamptz IS NULL OR i.created_at >= ${fromIso}::timestamptz)
          AND (${toIso}::timestamptz IS NULL OR i.created_at <= ${toIso}::timestamptz)
          AND (${wardId}::uuid IS NULL OR i.ward_id = ${wardId}::uuid)
          AND (${departmentId}::uuid IS NULL OR i.department_id = ${departmentId}::uuid)
          AND (
            CASE
              WHEN ${user.role === 'super_admin'} THEN TRUE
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
        ORDER BY i.created_at DESC
        LIMIT ${HEATMAP_MAX_POINTS}
      `;

      const points: HeatmapPoint[] = rows.map((row) => [
        roundCoord5(Number(row.lat)),
        roundCoord5(Number(row.lng)),
        Math.max(1, Number(row.weight)),
      ]);

      return { points };
    },
  };
}
