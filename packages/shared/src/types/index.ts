export type {
  CaptureSource,
  Category,
  EvidenceKind,
  IssueStatus,
  LocationSource,
  MediaPlaceholder,
  ModerationAction,
  NearbySort,
  OfficerStatusTarget,
  PushPlatform,
  ReactionType,
  UserRole,
  VerificationStatus,
} from '../enums/index.js';
export type {
  ApiError,
  ApiErrorBody,
  AppealReq,
  AssignReq,
  CreateIssueReq,
  CursorPayload,
  CursorQuery,
  DecisionReq,
  Geo,
  IssueCard,
  IssueCardPage,
  IssueDetail,
  IssueMedia,
  MeRes,
  NearbyCursorPayload,
  NearbyQuery,
  PatchMeReq,
  PriorityCursorPayload,
  PushTokenReq,
  ReactionBody,
  ReactionCountsRes,
  RecentCursorPayload,
  ResolutionReq,
  SignUploadReq,
  SignUploadRes,
  StaffAssignmentInput,
  StaffScopeRes,
  StatusReq,
  TimelineEntry,
  UpdateStaffReq,
} from '../schemas/index.js';

/** Generic cursor-paginated list response envelope (docs/03 §2). */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
