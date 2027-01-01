import {
  Category,
  EvidenceKind,
  IssueStatus,
  ReactionType,
  UserRole,
  VerificationStatus,
} from '@civicpulse/shared';
import {
  bigint,
  boolean,
  customType,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/** Drizzle enums mirroring SQL enums (migrations remain the schema source of truth). */
const userRoleValues = UserRole.options as [UserRole, ...UserRole[]];
export const userRoleEnum = pgEnum('user_role', userRoleValues);

const categoryValues = Category.options as [Category, ...Category[]];
export const issueCategoryEnum = pgEnum('issue_category', categoryValues);

const verificationStatusValues = VerificationStatus.options as [
  VerificationStatus,
  ...VerificationStatus[],
];
export const verificationStatusEnum = pgEnum('verification_status', verificationStatusValues);

const issueStatusValues = IssueStatus.options as [IssueStatus, ...IssueStatus[]];
export const issueStatusEnum = pgEnum('issue_status', issueStatusValues);

const evidenceKindValues = EvidenceKind.options as [EvidenceKind, ...EvidenceKind[]];
export const evidenceKindEnum = pgEnum('evidence_kind', evidenceKindValues);

const reactionTypeValues = ReactionType.options as [ReactionType, ...ReactionType[]];
export const reactionTypeEnum = pgEnum('reaction_type', reactionTypeValues);

/** Raw PostGIS geography column placeholder; write/read values via PostGIS SQL expressions. */
const geographyPoint = customType<{ data: unknown; driverData: unknown }>({
  dataType() {
    return 'geography(Point,4326)';
  },
});

const geographyMultiPolygon = customType<{ data: unknown; driverData: unknown }>({
  dataType() {
    return 'geography(MultiPolygon,4326)';
  },
});

/** DB-001 [v1.0-MVP]: application user profile, role, moderator, and consent state. */
export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  displayName: text('display_name'),
  role: userRoleEnum('role').notNull().default('citizen'),
  isModerator: boolean('is_moderator').notNull().default(false),
  trustScore: integer('trust_score').notNull().default(50),
  locale: text('locale').notNull().default('en'),
  isSuspended: boolean('is_suspended').notNull().default(false),
  consentAcceptedAt: timestamp('consent_accepted_at', { withTimezone: true }),
  consentVersion: text('consent_version'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** DB-002 [v1.0-MVP]: administrative wards with PostGIS MultiPolygon boundaries. */
export const wards = pgTable('wards', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  city: text('city').notNull(),
  boundary: geographyMultiPolygon('boundary').notNull(),
  isPlaceholder: boolean('is_placeholder').notNull().default(false),
});

/** DB-003 [v1.0-MVP]: municipal departments. */
export const departments = pgTable('departments', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  isActive: boolean('is_active').notNull().default(true),
});

/** DB-004 [v1.0-MVP]: deterministic (ward_id, category) -> department_id routing rules. */
export const departmentRoutingRules = pgTable(
  'department_routing_rules',
  {
    wardId: uuid('ward_id')
      .notNull()
      .references(() => wards.id),
    category: issueCategoryEnum('category').notNull(),
    departmentId: uuid('department_id')
      .notNull()
      .references(() => departments.id),
  },
  (t) => [primaryKey({ columns: [t.wardId, t.category] })],
);

/** DB-005 [v1.0-MVP]: jurisdiction scope assignments for staff accounts. */
export const staffAssignments = pgTable('staff_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  wardId: uuid('ward_id').references(() => wards.id),
  departmentId: uuid('department_id').references(() => departments.id),
});

/** DB-006 [v1.0-MVP]: civic issue reports. */
export const issues = pgTable('issues', {
  id: uuid('id').primaryKey().defaultRandom(),
  reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
  idempotencyKey: uuid('idempotency_key').notNull(),
  requestHash: text('request_hash').notNull(),
  description: text('description'),
  categoryHint: issueCategoryEnum('category_hint'),
  category: issueCategoryEnum('category'),
  location: geographyPoint('location').notNull(),
  gpsAccuracyM: real('gps_accuracy_m'),
  locationSource: text('location_source').notNull(),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull(),
  wardId: uuid('ward_id').references(() => wards.id),
  departmentId: uuid('department_id').references(() => departments.id),
  verificationStatus: verificationStatusEnum('verification_status')
    .notNull()
    .default('pending_verification'),
  status: issueStatusEnum('status').notNull().default('open'),
  severity: smallint('severity'),
  confidence: real('confidence'),
  summary: text('summary'),
  suggestedAction: text('suggested_action'),
  rejectionReason: text('rejection_reason'),
  appealedAt: timestamp('appealed_at', { withTimezone: true }),
  appealReason: text('appeal_reason'),
  confirmationCount: integer('confirmation_count').notNull().default(0),
  affectedCount: integer('affected_count').notNull().default(0),
  assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
  mergedIntoId: uuid('merged_into_id'),
  embeddingModel: text('embedding_model'),
  slaDueAt: timestamp('sla_due_at', { withTimezone: true }),
  isHidden: boolean('is_hidden').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** DB-016 [v1.0-MVP]: server-tracked signed upload intents for private media bucket. */
export const uploadIntents = pgTable('upload_intents', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  issueId: uuid('issue_id').references(() => issues.id, { onDelete: 'cascade' }),
  objectPath: text('object_path').notNull().unique(),
  purpose: evidenceKindEnum('purpose').notNull(),
  expectedSizeBytes: integer('expected_size_bytes').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** DB-007 [v1.0-MVP]: uploaded photo evidence linked to issues. */
export const issueEvidence = pgTable('issue_evidence', {
  id: uuid('id').primaryKey().defaultRandom(),
  issueId: uuid('issue_id')
    .notNull()
    .references(() => issues.id, { onDelete: 'cascade' }),
  uploaderId: uuid('uploader_id').references(() => users.id, { onDelete: 'set null' }),
  kind: evidenceKindEnum('kind').notNull(),
  objectPath: text('object_path').notNull().unique(),
  blurPath: text('blur_path'),
  publicPath: text('public_path'),
  captureSource: text('capture_source').notNull(),
  location: geographyPoint('location'),
  locationSource: text('location_source'),
  capturedAt: timestamp('captured_at', { withTimezone: true }),
  containsPii: boolean('contains_pii'),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** DB-008 [v1.0-MVP]: citizen reactions (confirm, im_affected, report_incorrect). */
export const issueConfirmations = pgTable(
  'issue_confirmations',
  {
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: reactionTypeEnum('type').notNull(),
    reason: text('reason'),
    weight: real('weight').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.userId, t.type] })],
);

/** DB-010 [v1.0-MVP]: append-only status audit trail. */
export const issueStatusLogs = pgTable('issue_status_logs', {
  id: bigint('id', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
  issueId: uuid('issue_id')
    .notNull()
    .references(() => issues.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
  actorType: text('actor_type').notNull(),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  publicNote: text('public_note'),
  internalNote: text('internal_note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** DB-012 [v1.0-MVP]: transactional outbox relayed by the Python AI worker. */
export const jobOutbox = pgTable('job_outbox', {
  id: bigint('id', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
  jobType: text('job_type').notNull(),
  payload: jsonb('payload').notNull(),
  status: text('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

/** DB-013 [v1.0-MVP]: registered Expo push notification tokens. */
export const pushTokens = pgTable('push_tokens', {
  token: text('token').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** DB-014 [v1.0-MVP]: audited moderator decisions. */
export const moderationActions = pgTable('moderation_actions', {
  id: bigint('id', { mode: 'bigint' }).generatedAlwaysAsIdentity().primaryKey(),
  issueId: uuid('issue_id')
    .notNull()
    .references(() => issues.id, { onDelete: 'cascade' }),
  moderatorId: uuid('moderator_id').references(() => users.id, { onDelete: 'set null' }),
  action: text('action').notNull(),
  reason: text('reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
