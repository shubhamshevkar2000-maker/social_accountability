import { ReactionType, UserRole } from '@civicpulse/shared';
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

/** DB-006 [v1.0-MVP]: minimal issue columns needed for reaction-count reconciliation in TASK-008. */
export const issues = pgTable('issues', {
  id: uuid('id').primaryKey().defaultRandom(),
  reporterId: uuid('reporter_id').references(() => users.id, { onDelete: 'set null' }),
  confirmationCount: integer('confirmation_count').notNull().default(0),
  affectedCount: integer('affected_count').notNull().default(0),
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
