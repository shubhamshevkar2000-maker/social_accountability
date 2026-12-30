import { PatchMeReq, type MeRes } from '@civicpulse/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { DatabaseClient } from '../db/index.js';
import { issueConfirmations, issues, pushTokens, users } from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { SupabaseAdminClient } from '../services/supabaseAdmin.js';

export interface MeService {
  updateProfile(user: AuthUser, patch: PatchMeReq): Promise<MeRes>;
  deleteAccount(user: AuthUser): Promise<void>;
}

export interface MeRouteDeps {
  guards: RbacGuards;
  service: MeService;
}

/** Maps an authenticated DB user to the public-safe MeRes DTO (never email/phone/trustScore). */
export function toMeRes(user: AuthUser): MeRes {
  return {
    id: user.id,
    displayName: user.displayName,
    role: user.role,
    isModerator: user.isModerator,
    locale: user.locale,
    consentAcceptedAt: user.consentAcceptedAt ? user.consentAcceptedAt.toISOString() : null,
    consentVersion: user.consentVersion,
    scopes: user.scopes.map((scope) => ({
      wardId: scope.wardId,
      departmentId: scope.departmentId,
    })),
  };
}

/** Creates the DB + Supabase Auth Admin implementation for /me routes. */
export function createMeService(
  db: DatabaseClient,
  supabaseAdmin: SupabaseAdminClient,
): MeService {
  return {
    async updateProfile(user: AuthUser, patch: PatchMeReq): Promise<MeRes> {
      const updateValues: {
        displayName?: string;
        locale?: string;
        consentVersion?: string;
        consentAcceptedAt?: ReturnType<typeof sql>;
      } = {};

      if (patch.displayName !== undefined) {
        updateValues.displayName = patch.displayName;
      }
      if (patch.locale !== undefined) {
        updateValues.locale = patch.locale;
      }
      if (patch.consentVersion !== undefined) {
        updateValues.consentVersion = patch.consentVersion;
        updateValues.consentAcceptedAt = sql`now()`;
      }

      const [updated] = await db.db
        .update(users)
        .set(updateValues)
        .where(eq(users.id, user.id))
        .returning({
          id: users.id,
          displayName: users.displayName,
          role: users.role,
          isModerator: users.isModerator,
          locale: users.locale,
          consentAcceptedAt: users.consentAcceptedAt,
          consentVersion: users.consentVersion,
        });

      if (!updated) {
        throw AppError.notFound('User not found', 'NOT_FOUND');
      }

      return {
        id: updated.id,
        displayName: updated.displayName,
        role: updated.role,
        isModerator: updated.isModerator,
        locale: updated.locale,
        consentAcceptedAt: updated.consentAcceptedAt
          ? updated.consentAcceptedAt.toISOString()
          : null,
        consentVersion: updated.consentVersion,
        scopes: user.scopes.map((scope) => ({
          wardId: scope.wardId,
          departmentId: scope.departmentId,
        })),
      };
    },

    async deleteAccount(user: AuthUser): Promise<void> {
      // Collect affected issues before deleting auth.users (which cascades issue_confirmations).
      const reactedRows = await db.db
        .selectDistinct({ issueId: issueConfirmations.issueId })
        .from(issueConfirmations)
        .where(eq(issueConfirmations.userId, user.id));
      const affectedIssueIds = reactedRows.map((row) => row.issueId);

      // Delete auth.users first so a transient Auth Admin outage does not partially strip DB state.
      // Cascades delete users, push_tokens, staff_assignments, upload_intents, issue_confirmations;
      // ON DELETE SET NULL anonymises issues.reporter_id, issue_evidence.uploader_id, issue_status_logs.actor_id.
      await supabaseAdmin.deleteAuthUser(user.id);

      // Explicit cleanup safety in case user row lingered, then reconcile denormalised reaction counts.
      await db.db.delete(pushTokens).where(eq(pushTokens.userId, user.id));

      if (affectedIssueIds.length > 0) {
        await db.db
          .update(issues)
          .set({
            confirmationCount: sql`(
              SELECT count(*)::int FROM issue_confirmations c
              WHERE c.issue_id = ${issues.id} AND c.type = 'confirm'
            )`,
            affectedCount: sql`(
              SELECT count(*)::int FROM issue_confirmations c
              WHERE c.issue_id = ${issues.id} AND c.type = 'im_affected'
            )`,
          })
          .where(inArray(issues.id, affectedIssueIds));
      }
    },
  };
}

/** Registers API-002 (GET /me), API-003 (PATCH /me), and API-004 (DELETE /me). */
export function registerMeRoutes(app: FastifyInstance, deps: MeRouteDeps): void {
  const { guards, service } = deps;

  app.get('/me', { preHandler: [guards.requireAuth] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    return toMeRes(user);
  });

  app.patch('/me', { preHandler: [guards.requireAuth] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const patch = PatchMeReq.parse(request.body ?? {});
    return service.updateProfile(user, patch);
  });

  app.delete('/me', { preHandler: [guards.requireAuth] }, async (request, reply) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    await service.deleteAccount(user);
    return reply.code(204).send();
  });
}
