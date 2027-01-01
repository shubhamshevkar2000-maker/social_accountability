import type {
  Category,
  DecisionReq,
  ModerationAction,
  ModerationQueueFilter,
  ModerationQueueReason,
} from '@civicpulse/shared';

export const MODERATION_FILTER_LABELS: Record<ModerationQueueFilter, string> = {
  all: 'All Active',
  pii: 'Privacy / PII',
  flagged: 'AI Flagged',
  incorrect: 'Incorrect Reports',
  appealed: 'Appeals / Manual',
  stale: 'Stale Pending',
  hidden: 'Hidden',
};

export const MODERATION_REASON_LABELS: Record<ModerationQueueReason, string> = {
  pii: 'Privacy / PII Review',
  flagged: 'AI Flagged',
  incorrect: 'Community Flagged',
  appealed: 'Appealed Rejection',
  manual_review: 'Manual Review',
  stale: 'Stale Pending (>30m)',
  hidden: 'Hidden',
};

export type ModerationValidationResult =
  | { readonly ok: true; readonly payload: DecisionReq }
  | { readonly ok: false; readonly error: string };

/** Client-side validator matching API-028 `DecisionReq` rules (docs/03 §4). */
export function validateModerationDecisionDraft(input: {
  readonly action: ModerationAction;
  readonly reason: string;
  readonly category: Category | '';
}): ModerationValidationResult {
  const trimmedReason = input.reason.trim();
  if (trimmedReason.length > 300) {
    return { ok: false, error: 'Reason must be 300 characters or fewer.' };
  }

  if (input.action === 'reject' && trimmedReason.length < 3) {
    return { ok: false, error: 'Provide a reason (min 3 characters) to reject this report.' };
  }
  if (input.action === 'hide' && trimmedReason.length < 3) {
    return { ok: false, error: 'Provide a reason (min 3 characters) to hide this report.' };
  }
  if (input.action === 'recategorise' && !input.category) {
    return { ok: false, error: 'Select a target category before recategorising.' };
  }

  return {
    ok: true,
    payload: {
      action: input.action,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
      ...(input.category ? { category: input.category } : {}),
    },
  };
}
