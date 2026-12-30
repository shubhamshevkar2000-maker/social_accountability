import { z } from 'zod';
import {
  CaptureSource,
  Category,
  EvidenceKind,
  IssueStatus,
  LocationSource,
  MediaPlaceholder,
  NearbySort,
  ReactionType,
  VerificationStatus,
} from '../enums/index.js';
import { Geo, createPageSchema } from './common.js';

/** Request payload for API-006 POST /issues (docs/03 §3). */
export const CreateIssueReq = z.object({
  uploadId: z.uuid(),
  description: z.string().trim().max(500).optional(),
  categoryHint: Category.optional(),
  location: Geo,
  locationSource: LocationSource,
  capturedAt: z.iso.datetime(),
  captureSource: CaptureSource,
});
export type CreateIssueReq = z.infer<typeof CreateIssueReq>;

/** Media item inside IssueDetail (docs/03 §1 media contract, §3). */
export const IssueMedia = z.object({
  url: z.url().nullable(),
  kind: EvidenceKind,
  blurred: z.boolean(),
  placeholder: MediaPlaceholder.nullable(),
});
export type IssueMedia = z.infer<typeof IssueMedia>;

/** Public card representation returned by API-007 and API-010 (docs/03 §3). */
export const IssueCard = z.object({
  id: z.uuid(),
  category: Category.nullable(),
  summary: z.string().nullable(),
  thumbnailUrl: z.url().nullable(),
  location: Geo,
  distanceM: z.number().nullable(),
  verificationStatus: VerificationStatus,
  status: IssueStatus,
  severity: z.number().int().min(1).max(5).nullable(),
  confirmationCount: z.number().int(),
  affectedCount: z.number().int(),
  fromGallery: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type IssueCard = z.infer<typeof IssueCard>;

/** Full issue representation returned by API-006 and API-008 (docs/03 §3). */
export const IssueDetail = IssueCard.extend({
  description: z.string().nullable(),
  reporterName: z.string(),
  isMine: z.boolean(),
  myReactions: z.array(ReactionType),
  rejectionReason: z.string().nullable(),
  appealedAt: z.iso.datetime().nullable(),
  appealReason: z.string().nullable(),
  canAppeal: z.boolean(),
  departmentName: z.string().nullable(),
  media: z.array(IssueMedia),
});
export type IssueDetail = z.infer<typeof IssueDetail>;

/** Cursor-paginated IssueCard list response. */
export const IssueCardPage = createPageSchema(IssueCard);
export type IssueCardPage = z.infer<typeof IssueCardPage>;

/** Public timeline item returned by API-009 (docs/03 §3). */
export const TimelineEntry = z.object({
  toStatus: z.string(),
  actorType: z.string(),
  publicNote: z.string().nullable(),
  createdAt: z.iso.datetime(),
});
export type TimelineEntry = z.infer<typeof TimelineEntry>;

/** Query parameters for API-007 GET /issues/nearby (docs/03 §3). */
export const NearbyQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusM: z.coerce.number().int().min(500).max(10_000).default(2000),
  category: Category.optional(),
  sort: NearbySort.default('recent'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type NearbyQuery = z.infer<typeof NearbyQuery>;

/** Request body for API-011 PUT /issues/:id/reactions/:type (docs/03 §3). */
export const ReactionBody = z.object({
  reason: z.string().trim().min(3).max(300).optional(),
});
export type ReactionBody = z.infer<typeof ReactionBody>;

/** Response payload for API-011 PUT and API-012 DELETE /issues/:id/reactions/:type (docs/03 §4). */
export const ReactionCountsRes = z.object({
  confirmationCount: z.number().int().nonnegative(),
  affectedCount: z.number().int().nonnegative(),
  myReactions: z.array(ReactionType),
  verificationStatus: VerificationStatus,
});
export type ReactionCountsRes = z.infer<typeof ReactionCountsRes>;

/** Request body for API-032 POST /issues/:id/appeal (docs/03 §3). */
export const AppealReq = z.object({
  reason: z.string().trim().min(5).max(300),
});
export type AppealReq = z.infer<typeof AppealReq>;
