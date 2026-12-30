import { z } from 'zod';

/** Mirrors SQL enum `user_role` (docs/03 §1, §3). */
export const UserRole = z.enum([
  'citizen',
  'field_staff',
  'ward_officer',
  'dept_head',
  'super_admin',
]);
export type UserRole = z.infer<typeof UserRole>;

/** Mirrors SQL enum `issue_category` (docs/03 §1, §3) and Pydantic `Category` (docs/04 AI-009). */
export const Category = z.enum([
  'pothole',
  'garbage',
  'open_manhole',
  'exposed_wire',
  'streetlight',
  'water_leak',
  'drainage',
  'fallen_tree',
  'encroachment',
  'other',
]);
export type Category = z.infer<typeof Category>;

/** Mirrors SQL enum `verification_status` (docs/03 §1, §3). */
export const VerificationStatus = z.enum([
  'pending_verification',
  'ai_verified',
  'needs_community_verification',
  'community_verified',
  'moderator_verified',
  'flagged',
  'rejected',
  'manual_review',
]);
export type VerificationStatus = z.infer<typeof VerificationStatus>;

/** Mirrors SQL enum `issue_status` (docs/03 §1, §3). */
export const IssueStatus = z.enum([
  'open',
  'acknowledged',
  'assigned',
  'in_progress',
  'resolved_pending_verification',
  'resolved',
  'closed',
  'reopened',
  'merged',
]);
export type IssueStatus = z.infer<typeof IssueStatus>;

/** Mirrors SQL enum `reaction_type` (docs/03 §1, §3). */
export const ReactionType = z.enum(['confirm', 'im_affected', 'report_incorrect']);
export type ReactionType = z.infer<typeof ReactionType>;

/** Mirrors SQL enum `evidence_kind` (docs/03 §1, §3). */
export const EvidenceKind = z.enum(['original', 'evidence', 'after']);
export type EvidenceKind = z.infer<typeof EvidenceKind>;

/** Mirrors SQL check `issue_evidence.capture_source` (docs/03 §1, §3). */
export const CaptureSource = z.enum(['camera', 'gallery', 'browser']);
export type CaptureSource = z.infer<typeof CaptureSource>;

/** Mirrors SQL check `issue_evidence.location_source` (docs/03 §1, §3). */
export const LocationSource = z.enum(['gps', 'manual']);
export type LocationSource = z.infer<typeof LocationSource>;

/** Placeholder shown when media URL is withheld (docs/03 §1 media contract, §3). */
export const MediaPlaceholder = z.enum(['pending', 'pii', 'hidden']);
export type MediaPlaceholder = z.infer<typeof MediaPlaceholder>;

/** Feed sort modes for API-007 (docs/03 §3, §6). */
export const NearbySort = z.enum(['nearby', 'recent', 'priority']);
export type NearbySort = z.infer<typeof NearbySort>;

/** Allowed status transitions via API-022 (docs/03 §3). */
export const OfficerStatusTarget = z.enum(['in_progress']);
export type OfficerStatusTarget = z.infer<typeof OfficerStatusTarget>;

/** Mirrors SQL check `moderation_actions.action` (docs/03 DB-014, §3). */
export const ModerationAction = z.enum([
  'approve',
  'reject',
  'recategorise',
  'hide',
  'restore',
]);
export type ModerationAction = z.infer<typeof ModerationAction>;

/** Mirrors SQL check `push_tokens.platform` (docs/03 DB-013, API-017). */
export const PushPlatform = z.enum(['android', 'ios']);
export type PushPlatform = z.infer<typeof PushPlatform>;
