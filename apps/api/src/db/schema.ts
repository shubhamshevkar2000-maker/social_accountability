import { UserRole } from '@civicpulse/shared';
import {
  boolean,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

/** Drizzle enum mirroring SQL `user_role` (migrations remain the schema source of truth). */
const userRoleValues = UserRole.options as [UserRole, ...UserRole[]];
export const userRoleEnum = pgEnum('user_role', userRoleValues);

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
