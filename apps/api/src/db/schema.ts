import { EvidenceKind, IssueStatus, ReactionType, UserRole } from '@civicpulse/shared';
import {
  boolean,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/** Drizzle enums mirroring SQL enums (migrations remain the schema source of truth). */
const userRoleValues = UserRole.options as [UserRole, ...UserRole[]];
export const userRoleEnum = pgEnum('user_role', userRoleValues);

const reactionTypeValues = ReactionType.options as [ReactionType, ...ReactionType[]];
export const reactionTypeEnum = pgEnum('reaction_type', reactionTypeValues);

const evidenceKindValues = EvidenceKind.options as [EvidenceKind, ...EvidenceKind[]];
export const evidenceKindEnum = pgEnum('evidence_kind', evidenceKindValues);

const issueStatusValues = IssueStatus.options as [IssueStatus, ...IssueStatus[]];
export const issueStatusEnum = pgEnum('issue_status', issueStatusValues);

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

/** DB-005 [v1.0-MVP]: jurisdiction scope assignments for staff accounts. */
export const staffAssignments = pgTable('staff_assignments', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  wardId: uuid('ward_id'),
  departmentId: uuid('department_id'),
});

/** DB-006 [v1.0-MVP]: columns needed for reaction reconciliation (TASK-008) & scope checks (TASK-009). */
export const issues = pgTable('issues', {
  id: uuid('id').primaryKey().defaultRandom(),
  reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
  wardId: uuid('ward_id'),
  departmentId: uuid('department_id'),
  assignedTo: uuid('assigned_to').references(() => users.id, { onDelete: 'set null' }),
  status: issueStatusEnum('status').notNull().default('open'),
  confirmationCount: integer('confirmation_count').notNull().default(0),
  affectedCount: integer('affected_count').notNull().default(0),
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

/** DB-013 [v1.0-MVP]: registered Expo push notification tokens. */
export const pushTokens = pgTable('push_tokens', {
  token: text('token').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
