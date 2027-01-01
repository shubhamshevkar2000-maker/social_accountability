import { z } from 'zod';
import {
  Category,
  IssueStatus,
  LocationSource,
  ModerationAction,
  OfficerStatusTarget,
  UserRole,
  VerificationStatus,
} from '../enums/index.js';
import { Geo, createPageSchema } from './common.js';
import { IssueCard, IssueDetail, IssueMedia } from './issues.js';

/** Age filter buckets for API-019 GET /officer/issues (TASK-027, FR-020). */
export const OfficerAgeFilter = z.enum(['all', 'lt24h', '1to3d', '3to7d', 'gt7d']);
export type OfficerAgeFilter = z.infer<typeof OfficerAgeFilter>;

/** Query parameters for API-019 GET /officer/issues (docs/03 §4, FR-020, FR-033). */
export const OfficerQueueQuery = z.object({
  status: IssueStatus.optional(),
  category: Category.optional(),
  wardId: z.uuid().optional(),
  departmentId: z.uuid().optional(),
  age: OfficerAgeFilter.default('all'),
  unrouted: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type OfficerQueueQuery = z.infer<typeof OfficerQueueQuery>;

/** Staff queue row returned by API-019 GET /officer/issues (no restricted citizen PII). */
export const OfficerQueueItem = IssueCard.extend({
  wardId: z.uuid().nullable(),
  wardName: z.string().nullable(),
  departmentId: z.uuid().nullable(),
  departmentName: z.string().nullable(),
  assignedTo: z.uuid().nullable(),
  assignedToName: z.string().nullable(),
  isSafetyHazard: z.boolean(),
});
export type OfficerQueueItem = z.infer<typeof OfficerQueueItem>;

/** Cursor-paginated officer queue response for API-019. */
export const OfficerQueuePage = createPageSchema(OfficerQueueItem);
export type OfficerQueuePage = z.infer<typeof OfficerQueuePage>;

/** Staff-scoped issue detail returned by API-035 GET /officer/issues/:id (404 out of scope). */
export const OfficerIssueDetail = IssueDetail.extend({
  wardId: z.uuid().nullable(),
  wardName: z.string().nullable(),
  departmentId: z.uuid().nullable(),
  assignedTo: z.uuid().nullable(),
  assignedToName: z.string().nullable(),
  isSafetyHazard: z.boolean(),
  suggestedAction: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  isAiGenerated: z.boolean(),
  aiModel: z.string().nullable(),
});
export type OfficerIssueDetail = z.infer<typeof OfficerIssueDetail>;

/** Verification statuses that permit officer lifecycle actions (docs/03 §5). */
export const OFFICER_ACTIONABLE_VERIFICATION_STATUSES = [
  'ai_verified',
  'community_verified',
  'moderator_verified',
] as const satisfies readonly VerificationStatus[];

/** Statuses from which an issue may be assigned or rerouted (API-021, docs/03 §5). */
export const OFFICER_ASSIGNABLE_STATUSES = [
  'open',
  'acknowledged',
  'assigned',
  'in_progress',
  'reopened',
] as const satisfies readonly IssueStatus[];

/** Statuses from which an officer/assignee may transition to `in_progress` (API-022, docs/03 §5). */
export const OFFICER_START_WORK_STATUSES = [
  'acknowledged',
  'assigned',
] as const satisfies readonly IssueStatus[];

/** Request body for API-020 POST /officer/issues/:id/acknowledge (docs/03 §4). */
export const AcknowledgeReq = z.object({
  note: z.string().trim().max(500).optional(),
});
export type AcknowledgeReq = z.infer<typeof AcknowledgeReq>;

/** Department option returned by API-036 GET /officer/issues/:id/routing-options. */
export const RoutingDepartmentOption = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
});
export type RoutingDepartmentOption = z.infer<typeof RoutingDepartmentOption>;

/** Assignable staff option returned by API-036 GET /officer/issues/:id/routing-options (no PII). */
export const RoutingAssigneeOption = z.object({
  id: z.uuid(),
  displayName: z.string(),
  role: UserRole,
});
export type RoutingAssigneeOption = z.infer<typeof RoutingAssigneeOption>;

/** Response for API-036 GET /officer/issues/:id/routing-options. */
export const OfficerRoutingOptionsRes = z.object({
  departments: z.array(RoutingDepartmentOption),
  assignees: z.array(RoutingAssigneeOption),
});
export type OfficerRoutingOptionsRes = z.infer<typeof OfficerRoutingOptionsRes>;

/** Request body for API-023 POST /officer/issues/:id/resolution (docs/03 §3). */
export const ResolutionReq = z
  .object({
    uploadId: z.uuid(),
    note: z.string().trim().min(5).max(500),
    location: Geo,
    locationSource: LocationSource,
    capturedAt: z.iso.datetime(),
  })
  .refine((v) => v.locationSource === 'gps' || v.note.length >= 10, {
    error: 'Mandatory note (min 10 chars) required when locationSource is manual',
    path: ['note'],
  });
export type ResolutionReq = z.infer<typeof ResolutionReq>;

/** Request body for API-022 POST /officer/issues/:id/status (docs/03 §3). */
export const StatusReq = z.object({
  to: OfficerStatusTarget,
  note: z.string().max(500).optional(),
});
export type StatusReq = z.infer<typeof StatusReq>;

/** Request body for API-021 POST /officer/issues/:id/assign (docs/03 §3). */
export const AssignReq = z
  .object({
    assigneeId: z.uuid().optional(),
    departmentId: z.uuid().optional(),
    reason: z.string().max(300).optional(),
  })
  .refine((v) => Boolean(v.assigneeId || v.departmentId), {
    error: 'Either assigneeId or departmentId must be provided',
  });
export type AssignReq = z.infer<typeof AssignReq>;

/** Request body for API-028 POST /moderation/issues/:id/decision (docs/03 §3). */
export const DecisionReq = z.object({
  action: ModerationAction,
  reason: z.string().max(300).optional(),
  category: Category.optional(),
});
export type DecisionReq = z.infer<typeof DecisionReq>;

const ISO_DATE_OR_DATETIME = z.union([z.iso.datetime(), z.iso.date()]);

/** Query parameters for API-024 /analytics/summary and API-025 /analytics/heatmap (TASK-029). */
export const AnalyticsQuery = z
  .object({
    from: ISO_DATE_OR_DATETIME.optional(),
    to: ISO_DATE_OR_DATETIME.optional(),
    wardId: z.uuid().optional(),
    departmentId: z.uuid().optional(),
  })
  .refine(
    (v) => {
      if (!v.from || !v.to) return true;
      return new Date(v.from).getTime() <= new Date(v.to).getTime();
    },
    { error: "'from' must be on or before 'to'", path: ['to'] },
  );
export type AnalyticsQuery = z.infer<typeof AnalyticsQuery>;

/** Ageing buckets for active (unresolved) issues in API-024. */
export const AgeingBuckets = z.object({
  lt24h: z.number().int().nonnegative(),
  d1to3: z.number().int().nonnegative(),
  d3to7: z.number().int().nonnegative(),
  gt7d: z.number().int().nonnegative(),
});
export type AgeingBuckets = z.infer<typeof AgeingBuckets>;

/** Response payload for API-024 GET /officer/analytics/summary (docs/03 §4, FR-023). */
export const AnalyticsSummaryRes = z.object({
  totalIssues: z.number().int().nonnegative(),
  byStatus: z.record(IssueStatus, z.number().int().nonnegative()),
  byCategory: z.record(Category, z.number().int().nonnegative()),
  medianAckHours: z.number().nonnegative().nullable(),
  ageing: AgeingBuckets,
});
export type AnalyticsSummaryRes = z.infer<typeof AnalyticsSummaryRes>;

/** Weighted spatial coordinate tuple `[lat, lng, weight]` for API-025. */
export const HeatmapPoint = z.tuple([
  z.number().min(-90).max(90),
  z.number().min(-180).max(180),
  z.number().positive(),
]);
export type HeatmapPoint = z.infer<typeof HeatmapPoint>;

/** Response payload for API-025 GET /officer/analytics/heatmap (docs/03 §4, FR-023). */
export const AnalyticsHeatmapRes = z.object({
  points: z.array(HeatmapPoint),
});
export type AnalyticsHeatmapRes = z.infer<typeof AnalyticsHeatmapRes>;

/** Queue filter tabs for API-027 GET /moderation/queue (TASK-030, docs/01 §2.4). */
export const ModerationQueueFilter = z.enum([
  'all',
  'pii',
  'flagged',
  'incorrect',
  'appealed',
  'stale',
  'hidden',
]);
export type ModerationQueueFilter = z.infer<typeof ModerationQueueFilter>;

/** Primary reason an issue entered the moderation queue. */
export const ModerationQueueReason = z.enum([
  'pii',
  'flagged',
  'incorrect',
  'appealed',
  'manual_review',
  'stale',
  'hidden',
]);
export type ModerationQueueReason = z.infer<typeof ModerationQueueReason>;

/** Query parameters for API-027 GET /moderation/queue. */
export const ModerationQueueQuery = z.object({
  filter: ModerationQueueFilter.default('all'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ModerationQueueQuery = z.infer<typeof ModerationQueueQuery>;

/** Moderation queue item and decision response payload (API-027, API-028). */
export const ModerationQueueItem = z.object({
  id: z.uuid(),
  category: Category.nullable(),
  categoryHint: Category.nullable(),
  summary: z.string().nullable(),
  description: z.string().nullable(),
  location: Geo,
  wardId: z.uuid().nullable(),
  wardName: z.string().nullable(),
  departmentId: z.uuid().nullable(),
  departmentName: z.string().nullable(),
  verificationStatus: VerificationStatus,
  status: IssueStatus,
  severity: z.number().int().min(1).max(5).nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  suggestedAction: z.string().nullable(),
  aiModel: z.string().nullable(),
  isAiGenerated: z.boolean(),
  isHidden: z.boolean(),
  fromGallery: z.boolean(),
  containsPii: z.boolean(),
  rejectionReason: z.string().nullable(),
  appealedAt: z.iso.datetime().nullable(),
  appealReason: z.string().nullable(),
  incorrectCount: z.number().int().nonnegative(),
  incorrectWeight: z.number().nonnegative(),
  incorrectReasons: z.array(z.string()),
  queueReason: ModerationQueueReason,
  priority: z.number().int().min(1).max(10),
  media: z.array(IssueMedia),
  createdAt: z.iso.datetime(),
});
export type ModerationQueueItem = z.infer<typeof ModerationQueueItem>;

/** Cursor-paginated moderation queue response for API-027. */
export const ModerationQueuePage = createPageSchema(ModerationQueueItem);
export type ModerationQueuePage = z.infer<typeof ModerationQueuePage>;
