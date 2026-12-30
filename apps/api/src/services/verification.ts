import type {
  AppealReq,
  Category,
  IssueDetail,
  IssueStatus,
  ReactionBody,
  ReactionCountsRes,
  ReactionType,
  VerificationStatus,
} from '@civicpulse/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { DatabaseClient } from '../db/index.js';
import {
  departmentRoutingRules,
  issueConfirmations,
  issues,
  issueStatusLogs,
  jobOutbox,
} from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import type { IssueReadService } from './issues.read.js';

export const COMMUNITY_VERIFY_MIN_USERS = 3;
export const COMMUNITY_VERIFY_MIN_WEIGHT = 3;

export interface ReactionService {
  putReaction(
    user: AuthUser,
    issueId: string,
    type: ReactionType,
    body: ReactionBody,
  ): Promise<ReactionCountsRes>;
  deleteReaction(
    user: AuthUser,
    issueId: string,
    type: ReactionType,
  ): Promise<ReactionCountsRes>;
}

export interface AppealService {
  submitAppeal(user: AuthUser, issueId: string, body: AppealReq): Promise<IssueDetail>;
}

interface LockedIssueRow {
  [key: string]: unknown;
  id: string;
  reporter_id: string | null;
  ward_id: string | null;
  category: Category | null;
  category_hint: Category | null;
  verification_status: VerificationStatus;
  status: IssueStatus;
  is_hidden: boolean;
  appealed_at: string | Date | null;
}

type DbTx = Parameters<Parameters<DatabaseClient['db']['transaction']>[0]>[0];

function isPubliclyReactable(issue: LockedIssueRow): boolean {
  return (
    !issue.is_hidden &&
    issue.status !== 'merged' &&
    issue.verification_status !== 'flagged' &&
    issue.verification_status !== 'rejected' &&
    issue.verification_status !== 'manual_review'
  );
}

/**
 * Recounts `confirmation_count` and `affected_count` inside a transaction holding `FOR UPDATE`
 * on the issue row, and promotes `needs_community_verification` -> `community_verified` once
 * >= 3 distinct non-reporters with combined weight >= 3 have confirmed (docs/01 §3, AGENTS.md §4.9).
 *
 * Reactions NEVER delete, reject, or hide (`is_hidden`) an issue.
 */
export async function recalculateReactionsAndVerify(
  tx: DbTx,
  lockedIssue: LockedIssueRow,
  allowPromotion: boolean,
): Promise<{
  confirmationCount: number;
  affectedCount: number;
  verificationStatus: VerificationStatus;
}> {
  const [counts] = await tx
    .select({
      confirmationCount: sql<number>`count(*) filter (where ${issueConfirmations.type} = 'confirm')::int`,
      affectedCount: sql<number>`count(*) filter (where ${issueConfirmations.type} = 'im_affected')::int`,
    })
    .from(issueConfirmations)
    .where(eq(issueConfirmations.issueId, lockedIssue.id));

  const confirmationCount = Number(counts?.confirmationCount ?? 0);
  const affectedCount = Number(counts?.affectedCount ?? 0);
  let verificationStatus = lockedIssue.verification_status;

  if (allowPromotion && lockedIssue.verification_status === 'needs_community_verification') {
    const [eligible] = await tx
      .select({
        distinctUsers: sql<number>`count(distinct ${issueConfirmations.userId})::int`,
        totalWeight: sql<number>`coalesce(sum(${issueConfirmations.weight}), 0)::double precision`,
      })
      .from(issueConfirmations)
      .where(
        lockedIssue.reporter_id !== null
          ? and(
              eq(issueConfirmations.issueId, lockedIssue.id),
              eq(issueConfirmations.type, 'confirm'),
              sql`${issueConfirmations.userId} <> ${lockedIssue.reporter_id}::uuid`,
            )
          : and(
              eq(issueConfirmations.issueId, lockedIssue.id),
              eq(issueConfirmations.type, 'confirm'),
            ),
      );

    const distinctUsers = Number(eligible?.distinctUsers ?? 0);
    const totalWeight = Number(eligible?.totalWeight ?? 0);

    if (
      distinctUsers >= COMMUNITY_VERIFY_MIN_USERS &&
      totalWeight >= COMMUNITY_VERIFY_MIN_WEIGHT
    ) {
      const effectiveCategory = lockedIssue.category ?? lockedIssue.category_hint;
      let routedDepartmentId: string | null = null;

      if (lockedIssue.ward_id !== null && effectiveCategory !== null) {
        const [rule] = await tx
          .select({ departmentId: departmentRoutingRules.departmentId })
          .from(departmentRoutingRules)
          .where(
            and(
              eq(departmentRoutingRules.wardId, lockedIssue.ward_id),
              eq(departmentRoutingRules.category, effectiveCategory),
            ),
          )
          .limit(1);
        routedDepartmentId = rule?.departmentId ?? null;
      }

      verificationStatus = 'community_verified';

      await tx
        .update(issues)
        .set({
          verificationStatus: 'community_verified',
          departmentId: routedDepartmentId,
          category: effectiveCategory,
          confirmationCount,
          affectedCount,
        })
        .where(eq(issues.id, lockedIssue.id));

      await tx.insert(issueStatusLogs).values({
        issueId: lockedIssue.id,
        actorId: null,
        actorType: 'system',
        fromStatus: 'needs_community_verification',
        toStatus: 'community_verified',
        publicNote: 'Verified by community',
      });

      if (lockedIssue.reporter_id !== null) {
        await tx.insert(jobOutbox).values({
          jobType: 'send_push',
          payload: {
            issueId: lockedIssue.id,
            userId: lockedIssue.reporter_id,
            event: 'community_verified',
          },
          status: 'pending',
        });
      }

      return { confirmationCount, affectedCount, verificationStatus };
    }
  }

  await tx
    .update(issues)
    .set({ confirmationCount, affectedCount })
    .where(eq(issues.id, lockedIssue.id));

  return { confirmationCount, affectedCount, verificationStatus };
}

/** Creates the Postgres implementation for API-011 and API-012. */
export function createReactionService(db: DatabaseClient): ReactionService {
  async function lockIssue(tx: DbTx, issueId: string): Promise<LockedIssueRow> {
    const rows = await tx.execute<LockedIssueRow>(sql`
      SELECT
        id,
        reporter_id,
        ward_id,
        category,
        category_hint,
        verification_status,
        status,
        is_hidden,
        appealed_at
      FROM issues
      WHERE id = ${issueId}::uuid
      FOR UPDATE
    `);
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row || !isPubliclyReactable(row)) {
      throw AppError.notFound('Issue not found', 'NOT_FOUND');
    }
    return row;
  }

  async function loadMyReactions(tx: DbTx, issueId: string, userId: string): Promise<ReactionType[]> {
    const rows = await tx
      .select({ type: issueConfirmations.type })
      .from(issueConfirmations)
      .where(
        and(eq(issueConfirmations.issueId, issueId), eq(issueConfirmations.userId, userId)),
      );
    return rows.map((r) => r.type);
  }

  return {
    async putReaction(
      user: AuthUser,
      issueId: string,
      type: ReactionType,
      body: ReactionBody,
    ): Promise<ReactionCountsRes> {
      if (type === 'report_incorrect' && !body.reason) {
        throw AppError.badRequest(
          'Reason is required when reporting an issue as incorrect',
          undefined,
          'REASON_REQUIRED',
        );
      }

      return db.db.transaction(async (tx) => {
        const lockedIssue = await lockIssue(tx, issueId);

        if (type === 'confirm' && lockedIssue.reporter_id === user.id) {
          throw AppError.unprocessable(
            'Reporters cannot confirm their own issue',
            'SELF_CONFIRM_NOT_ALLOWED',
          );
        }

        // v1.0-MVP rule: every reaction has weight = 1 (trust weighting begins in v1.1-Pilot).
        await tx
          .insert(issueConfirmations)
          .values({
            issueId,
            userId: user.id,
            type,
            reason: body.reason ?? null,
            weight: 1,
          })
          .onConflictDoUpdate({
            target: [
              issueConfirmations.issueId,
              issueConfirmations.userId,
              issueConfirmations.type,
            ],
            set: {
              reason: body.reason ?? null,
              weight: 1,
            },
          });

        const updated = await recalculateReactionsAndVerify(tx, lockedIssue, type === 'confirm');
        const myReactions = await loadMyReactions(tx, issueId, user.id);

        return {
          confirmationCount: updated.confirmationCount,
          affectedCount: updated.affectedCount,
          myReactions,
          verificationStatus: updated.verificationStatus,
        };
      });
    },

    async deleteReaction(
      user: AuthUser,
      issueId: string,
      type: ReactionType,
    ): Promise<ReactionCountsRes> {
      return db.db.transaction(async (tx) => {
        const lockedIssue = await lockIssue(tx, issueId);

        await tx
          .delete(issueConfirmations)
          .where(
            and(
              eq(issueConfirmations.issueId, issueId),
              eq(issueConfirmations.userId, user.id),
              eq(issueConfirmations.type, type),
            ),
          );

        // Deletion never downgrades an already community_verified issue.
        const updated = await recalculateReactionsAndVerify(tx, lockedIssue, false);
        const myReactions = await loadMyReactions(tx, issueId, user.id);

        return {
          confirmationCount: updated.confirmationCount,
          affectedCount: updated.affectedCount,
          myReactions,
          verificationStatus: updated.verificationStatus,
        };
      });
    },
  };
}

/** Creates the Postgres implementation for API-032 (one-time rejection appeal). */
export function createAppealService(
  db: DatabaseClient,
  issueReadService: IssueReadService,
): AppealService {
  return {
    async submitAppeal(user: AuthUser, issueId: string, body: AppealReq): Promise<IssueDetail> {
      await db.db.transaction(async (tx) => {
        const rows = await tx.execute<LockedIssueRow>(sql`
          SELECT
            id,
            reporter_id,
            ward_id,
            category,
            category_hint,
            verification_status,
            status,
            is_hidden,
            appealed_at
          FROM issues
          WHERE id = ${issueId}::uuid
          FOR UPDATE
        `);
        const row = Array.isArray(rows) ? rows[0] : undefined;

        // Reporter only (404 prevents probing other users' rejected reports).
        if (!row || row.reporter_id !== user.id) {
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        }
        if (row.appealed_at !== null) {
          throw AppError.conflict('This issue has already been appealed', 'ALREADY_APPEALED');
        }
        if (row.verification_status !== 'rejected') {
          throw AppError.unprocessable(
            'Only rejected issues can be appealed',
            'APPEAL_NOT_ALLOWED',
          );
        }

        await tx
          .update(issues)
          .set({
            verificationStatus: 'manual_review',
            appealedAt: sql`now()`,
            appealReason: body.reason,
          })
          .where(eq(issues.id, issueId));

        await tx.insert(issueStatusLogs).values({
          issueId,
          actorId: user.id,
          actorType: 'citizen',
          fromStatus: 'rejected',
          toStatus: 'manual_review',
          publicNote: 'Appeal submitted for moderator review',
        });
      });

      return issueReadService.getIssueDetail(issueId, user);
    },
  };
}
