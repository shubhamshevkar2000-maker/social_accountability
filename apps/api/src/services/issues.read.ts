import type {
  CursorQuery,
  IssueCard,
  IssueCardPage,
  IssueDetail,
  NearbyQuery,
  ReactionType,
  TimelineEntry,
} from '@civicpulse/shared';
import { and, eq } from 'drizzle-orm';
import type { DatabaseClient } from '../db/index.js';
import { issueConfirmations } from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { isIssueInScope } from '../plugins/rbac.js';
import { decodeCursor, encodeCursor } from './cursors.js';
import { resolveEvidenceMedia } from './media.js';
import type { StorageClient } from './storage.js';

export interface IssueReadService {
  getNearby(query: NearbyQuery): Promise<IssueCardPage>;
  getIssueDetail(issueId: string, viewer: AuthUser | null): Promise<IssueDetail>;
  getIssueTimeline(issueId: string, viewer: AuthUser | null): Promise<{ items: TimelineEntry[] }>;
  getMyIssues(user: AuthUser, query: CursorQuery): Promise<IssueCardPage>;
}

export interface IssueReadServiceDeps {
  db: DatabaseClient;
  storage: StorageClient;
}

interface FeedRow {
  [key: string]: unknown;
  id: string;
  category: IssueCard['category'];
  summary: string | null;
  lat: number;
  lng: number;
  gps_accuracy_m: number | null;
  distance_m: number | null;
  distance_cursor?: number | null;
  verification_status: IssueCard['verificationStatus'];
  status: IssueCard['status'];
  severity: number | null;
  confirmation_count: number;
  affected_count: number;
  is_hidden: boolean;
  created_at: string | Date;
  created_at_cursor: string;
  priority_score: number | null;
  ev_kind: 'original' | 'evidence' | 'after' | null;
  ev_object_path: string | null;
  ev_blur_path: string | null;
  ev_public_path: string | null;
  ev_capture_source: 'camera' | 'gallery' | 'browser' | null;
  ev_contains_pii: boolean | null;
}

interface DetailRow {
  [key: string]: unknown;
  id: string;
  reporter_id: string | null;
  reporter_display_name: string | null;
  ward_id: string | null;
  department_id: string | null;
  department_name: string | null;
  assigned_to: string | null;
  category: IssueDetail['category'];
  summary: string | null;
  description: string | null;
  lat: number;
  lng: number;
  gps_accuracy_m: number | null;
  verification_status: IssueDetail['verificationStatus'];
  status: IssueDetail['status'];
  severity: number | null;
  confirmation_count: number;
  affected_count: number;
  rejection_reason: string | null;
  appealed_at: string | Date | null;
  appeal_reason: string | null;
  is_hidden: boolean;
  created_at: string | Date;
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

interface TimelineRow {
  [key: string]: unknown;
  to_status: string;
  actor_type: string;
  public_note: string | null;
  created_at: string | Date;
}

function roundCoord5(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

function toIsoString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isRestrictedIssue(
  isHidden: boolean,
  verificationStatus: IssueDetail['verificationStatus'],
): boolean {
  return (
    isHidden ||
    verificationStatus === 'flagged' ||
    verificationStatus === 'rejected' ||
    verificationStatus === 'manual_review'
  );
}

function checkCanViewPrivate(
  viewer: AuthUser | null,
  issue: {
    reporterId: string | null;
    wardId: string | null;
    departmentId: string | null;
    assignedTo: string | null;
  },
): { isMine: boolean; canViewPrivate: boolean } {
  const isMine = viewer !== null && issue.reporterId !== null && viewer.id === issue.reporterId;
  const isModerator = viewer !== null && (viewer.isModerator || viewer.role === 'super_admin');
  const isStaffInScope =
    viewer !== null &&
    isIssueInScope(viewer, {
      wardId: issue.wardId,
      departmentId: issue.departmentId,
      assignedTo: issue.assignedTo,
    });
  return { isMine, canViewPrivate: isMine || isModerator || isStaffInScope };
}

async function mapFeedRowToCard(
  storage: StorageClient,
  row: FeedRow,
  canViewPrivateOriginal: boolean,
): Promise<IssueCard> {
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
          canViewPrivateOriginal,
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
    distanceM: row.distance_m !== null ? Math.round(Number(row.distance_m) * 10) / 10 : null,
    verificationStatus: row.verification_status,
    status: row.status,
    severity: row.severity !== null ? Number(row.severity) : null,
    confirmationCount: Number(row.confirmation_count),
    affectedCount: Number(row.affected_count),
    fromGallery: row.ev_capture_source === 'gallery',
    createdAt: toIsoString(row.created_at),
  };
}

/** Creates the Postgres + Storage implementation for API-007 through API-010. */
export function createIssueReadService(deps: IssueReadServiceDeps): IssueReadService {
  const { db, storage } = deps;

  async function loadIssueForVisibility(issueId: string): Promise<DetailRow> {
    const rows = await db.queryClient<DetailRow[]>`
      SELECT
        i.id,
        i.reporter_id,
        u.display_name AS reporter_display_name,
        i.ward_id,
        i.department_id,
        d.name AS department_name,
        i.assigned_to,
        i.category,
        i.summary,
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
        i.created_at
      FROM issues i
      LEFT JOIN users u ON u.id = i.reporter_id
      LEFT JOIN departments d ON d.id = i.department_id
      WHERE i.id = ${issueId}::uuid
      LIMIT 1
    `;
    const row = rows[0];
    if (!row) {
      throw AppError.notFound('Issue not found', 'NOT_FOUND');
    }
    return row;
  }

  return {
    async getNearby(query: NearbyQuery): Promise<IssueCardPage> {
      const fetchLimit = query.limit + 1;
      const categoryParam = query.category ?? null;

      let rows: FeedRow[];
      let originLat = query.lat;
      let originLng = query.lng;
      let asOfIso = new Date().toISOString();

      if (query.sort === 'recent') {
        const cursor = query.cursor ? decodeCursor(query.cursor, 'recent') : null;
        rows = await db.queryClient<FeedRow[]>`
          WITH o AS (
            SELECT ST_SetSRID(ST_MakePoint(${query.lng}, ${query.lat}), 4326)::geography AS g
          )
          SELECT
            i.id,
            i.category,
            i.summary,
            ST_Y(i.location::geometry) AS lat,
            ST_X(i.location::geometry) AS lng,
            i.gps_accuracy_m,
            ST_Distance(i.location, o.g) AS distance_m,
            round(ST_Distance(i.location, o.g)::numeric, 6)::double precision AS distance_cursor,
            i.verification_status,
            i.status,
            i.severity,
            i.confirmation_count,
            i.affected_count,
            i.is_hidden,
            i.created_at,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
            NULL::double precision AS priority_score,
            ev.kind AS ev_kind,
            ev.object_path AS ev_object_path,
            ev.blur_path AS ev_blur_path,
            ev.public_path AS ev_public_path,
            ev.capture_source AS ev_capture_source,
            ev.contains_pii AS ev_contains_pii
          FROM issues i
          CROSS JOIN o
          LEFT JOIN LATERAL (
            SELECT kind, object_path, blur_path, public_path, capture_source, contains_pii
            FROM issue_evidence e
            WHERE e.issue_id = i.id AND e.kind = 'original'
            ORDER BY e.created_at ASC, e.id ASC
            LIMIT 1
          ) ev ON true
          WHERE ST_DWithin(i.location, o.g, ${query.radiusM})
            AND NOT i.is_hidden
            AND i.status <> 'merged'
            AND i.verification_status NOT IN ('rejected', 'flagged', 'manual_review')
            AND (${categoryParam}::issue_category IS NULL OR i.category = ${categoryParam}::issue_category)
            AND (
              ${cursor?.createdAt ?? null}::timestamptz IS NULL
              OR (i.created_at, i.id) < (${cursor?.createdAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid)
            )
          ORDER BY i.created_at DESC, i.id DESC
          LIMIT ${fetchLimit}
        `;
      } else if (query.sort === 'nearby') {
        const cursor = query.cursor ? decodeCursor(query.cursor, 'nearby') : null;
        originLat = cursor ? cursor.originLat : query.lat;
        originLng = cursor ? cursor.originLng : query.lng;

        rows = await db.queryClient<FeedRow[]>`
          WITH o AS (
            SELECT ST_SetSRID(ST_MakePoint(${originLng}, ${originLat}), 4326)::geography AS g
          )
          SELECT
            i.id,
            i.category,
            i.summary,
            ST_Y(i.location::geometry) AS lat,
            ST_X(i.location::geometry) AS lng,
            i.gps_accuracy_m,
            ST_Distance(i.location, o.g) AS distance_m,
            round(ST_Distance(i.location, o.g)::numeric, 6)::double precision AS distance_cursor,
            i.verification_status,
            i.status,
            i.severity,
            i.confirmation_count,
            i.affected_count,
            i.is_hidden,
            i.created_at,
            to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
            NULL::double precision AS priority_score,
            ev.kind AS ev_kind,
            ev.object_path AS ev_object_path,
            ev.blur_path AS ev_blur_path,
            ev.public_path AS ev_public_path,
            ev.capture_source AS ev_capture_source,
            ev.contains_pii AS ev_contains_pii
          FROM issues i
          CROSS JOIN o
          LEFT JOIN LATERAL (
            SELECT kind, object_path, blur_path, public_path, capture_source, contains_pii
            FROM issue_evidence e
            WHERE e.issue_id = i.id AND e.kind = 'original'
            ORDER BY e.created_at ASC, e.id ASC
            LIMIT 1
          ) ev ON true
          WHERE ST_DWithin(i.location, o.g, ${query.radiusM})
            AND NOT i.is_hidden
            AND i.status <> 'merged'
            AND i.verification_status NOT IN ('rejected', 'flagged', 'manual_review')
            AND (${categoryParam}::issue_category IS NULL OR i.category = ${categoryParam}::issue_category)
            AND (
              ${cursor?.distanceM ?? null}::numeric IS NULL
              OR (round(ST_Distance(i.location, o.g)::numeric, 6), i.id) > (${cursor?.distanceM ?? null}::numeric, ${cursor?.id ?? null}::uuid)
            )
          ORDER BY round(ST_Distance(i.location, o.g)::numeric, 6) ASC, i.id ASC
          LIMIT ${fetchLimit}
        `;
      } else {
        const cursor = query.cursor ? decodeCursor(query.cursor, 'priority') : null;
        asOfIso = cursor ? cursor.asOf : new Date().toISOString();

        rows = await db.queryClient<FeedRow[]>`
          WITH o AS (
            SELECT ST_SetSRID(ST_MakePoint(${query.lng}, ${query.lat}), 4326)::geography AS g
          ),
          scored AS (
            SELECT
              i.id,
              i.category,
              i.summary,
              ST_Y(i.location::geometry) AS lat,
              ST_X(i.location::geometry) AS lng,
              i.gps_accuracy_m,
              ST_Distance(i.location, o.g) AS distance_m,
            round(ST_Distance(i.location, o.g)::numeric, 6)::double precision AS distance_cursor,
              i.verification_status,
              i.status,
              i.severity,
              i.confirmation_count,
              i.affected_count,
              i.is_hidden,
              i.created_at,
              to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
              round((
                (coalesce(i.severity, 2) * 10)
                + least(i.confirmation_count, 20)
                + least(i.affected_count, 20)
                - least(14, greatest(0, extract(epoch FROM (${asOfIso}::timestamptz - i.created_at)) / 86400.0))
              )::numeric, 6) AS priority_score,
              ev.kind AS ev_kind,
              ev.object_path AS ev_object_path,
              ev.blur_path AS ev_blur_path,
              ev.public_path AS ev_public_path,
              ev.capture_source AS ev_capture_source,
              ev.contains_pii AS ev_contains_pii
            FROM issues i
            CROSS JOIN o
            LEFT JOIN LATERAL (
              SELECT kind, object_path, blur_path, public_path, capture_source, contains_pii
              FROM issue_evidence e
              WHERE e.issue_id = i.id AND e.kind = 'original'
              ORDER BY e.created_at ASC, e.id ASC
              LIMIT 1
            ) ev ON true
            WHERE ST_DWithin(i.location, o.g, ${query.radiusM})
              AND NOT i.is_hidden
              AND i.status <> 'merged'
              AND i.verification_status NOT IN ('rejected', 'flagged', 'manual_review')
              AND (${categoryParam}::issue_category IS NULL OR i.category = ${categoryParam}::issue_category)
          )
          SELECT *
          FROM scored
          WHERE (
            ${cursor?.score ?? null}::numeric IS NULL
            OR (priority_score, id) < (${cursor?.score ?? null}::numeric, ${cursor?.id ?? null}::uuid)
          )
          ORDER BY priority_score DESC, id DESC
          LIMIT ${fetchLimit}
        `;
      }

      const hasMore = rows.length > query.limit;
      const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
      // Public nearby feed NEVER exposes private raw object_path URLs.
      const items = await Promise.all(
        pageRows.map((row) => mapFeedRowToCard(storage, row, false)),
      );

      let nextCursor: string | null = null;
      const last = pageRows[pageRows.length - 1];
      if (hasMore && last) {
        if (query.sort === 'recent') {
          nextCursor = encodeCursor({
            sort: 'recent',
            createdAt: last.created_at_cursor,
            id: last.id,
          });
        } else if (query.sort === 'nearby') {
          nextCursor = encodeCursor({
            sort: 'nearby',
            originLat,
            originLng,
            distanceM: Number(last.distance_cursor ?? last.distance_m),
            id: last.id,
          });
        } else {
          nextCursor = encodeCursor({
            sort: 'priority',
            asOf: asOfIso,
            score: Number(last.priority_score),
            id: last.id,
          });
        }
      }

      return { items, nextCursor };
    },

    async getIssueDetail(issueId: string, viewer: AuthUser | null): Promise<IssueDetail> {
      const row = await loadIssueForVisibility(issueId);
      const { isMine, canViewPrivate } = checkCanViewPrivate(viewer, {
        reporterId: row.reporter_id,
        wardId: row.ward_id,
        departmentId: row.department_id,
        assignedTo: row.assigned_to,
      });

      if (isRestrictedIssue(row.is_hidden, row.verification_status) && !canViewPrivate) {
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
              canViewPrivateOriginal: canViewPrivate,
            },
          ),
        ),
      );

      let myReactions: ReactionType[] = [];
      if (viewer) {
        const reactionRows = await db.db
          .select({ type: issueConfirmations.type })
          .from(issueConfirmations)
          .where(
            and(
              eq(issueConfirmations.issueId, issueId),
              eq(issueConfirmations.userId, viewer.id),
            ),
          );
        myReactions = reactionRows.map((r) => r.type);
      }

      const originalEvidence = evidenceRows.find((ev) => ev.kind === 'original');
      const thumbnailUrl = media[0]?.url ?? null;

      return {
        id: row.id,
        category: row.category,
        summary: row.summary,
        thumbnailUrl,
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
        fromGallery: originalEvidence?.capture_source === 'gallery',
        createdAt: toIsoString(row.created_at),
        description: row.description,
        reporterName: row.reporter_display_name ?? 'Resident',
        isMine,
        myReactions,
        rejectionReason: canViewPrivate ? row.rejection_reason : null,
        appealedAt: row.appealed_at ? toIsoString(row.appealed_at) : null,
        appealReason: canViewPrivate ? row.appeal_reason : null,
        canAppeal: isMine && row.verification_status === 'rejected' && row.appealed_at === null,
        departmentName: row.department_name,
        media,
      };
    },

    async getIssueTimeline(
      issueId: string,
      viewer: AuthUser | null,
    ): Promise<{ items: TimelineEntry[] }> {
      const row = await loadIssueForVisibility(issueId);
      const { canViewPrivate } = checkCanViewPrivate(viewer, {
        reporterId: row.reporter_id,
        wardId: row.ward_id,
        departmentId: row.department_id,
        assignedTo: row.assigned_to,
      });

      if (isRestrictedIssue(row.is_hidden, row.verification_status) && !canViewPrivate) {
        throw AppError.notFound('Issue not found', 'NOT_FOUND');
      }

      const logRows = await db.queryClient<TimelineRow[]>`
        SELECT to_status, actor_type, public_note, created_at
        FROM issue_status_logs
        WHERE issue_id = ${issueId}::uuid
        ORDER BY id ASC
      `;

      return {
        items: logRows.map((entry) => ({
          toStatus: entry.to_status,
          actorType: entry.actor_type,
          publicNote: entry.public_note,
          createdAt: toIsoString(entry.created_at),
        })),
      };
    },

    async getMyIssues(user: AuthUser, query: CursorQuery): Promise<IssueCardPage> {
      const cursor = query.cursor ? decodeCursor(query.cursor, 'recent') : null;
      const fetchLimit = query.limit + 1;

      const rows = await db.queryClient<FeedRow[]>`
        SELECT
          i.id,
          i.category,
          i.summary,
          ST_Y(i.location::geometry) AS lat,
          ST_X(i.location::geometry) AS lng,
          i.gps_accuracy_m,
          NULL::double precision AS distance_m,
          i.verification_status,
          i.status,
          i.severity,
          i.confirmation_count,
          i.affected_count,
          i.is_hidden,
          i.created_at,
          to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_cursor,
          NULL::double precision AS priority_score,
          ev.kind AS ev_kind,
          ev.object_path AS ev_object_path,
          ev.blur_path AS ev_blur_path,
          ev.public_path AS ev_public_path,
          ev.capture_source AS ev_capture_source,
          ev.contains_pii AS ev_contains_pii
        FROM issues i
        LEFT JOIN LATERAL (
          SELECT kind, object_path, blur_path, public_path, capture_source, contains_pii
          FROM issue_evidence e
          WHERE e.issue_id = i.id AND e.kind = 'original'
          ORDER BY e.created_at ASC, e.id ASC
          LIMIT 1
        ) ev ON true
        WHERE i.reporter_id = ${user.id}::uuid
          AND (
            ${cursor?.createdAt ?? null}::timestamptz IS NULL
            OR (i.created_at, i.id) < (${cursor?.createdAt ?? null}::timestamptz, ${cursor?.id ?? null}::uuid)
          )
        ORDER BY i.created_at DESC, i.id DESC
        LIMIT ${fetchLimit}
      `;

      const hasMore = rows.length > query.limit;
      const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
      // Reporter can always view signed URLs for their own photos in My Reports.
      const items = await Promise.all(
        pageRows.map((row) => mapFeedRowToCard(storage, row, true)),
      );

      let nextCursor: string | null = null;
      const last = pageRows[pageRows.length - 1];
      if (hasMore && last) {
        nextCursor = encodeCursor({
          sort: 'recent',
          createdAt: last.created_at_cursor,
          id: last.id,
        });
      }

      return { items, nextCursor };
    },
  };
}
