'use client';

import * as React from 'react';
import {
  Category,
  type ModerationAction,
  type ModerationQueueItem,
} from '@civicpulse/shared';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, RefreshCw, ShieldAlert, Tag, X, XCircle } from 'lucide-react';
import {
  AiGeneratedBadge,
  formatCategoryLabel,
  formatRelativeAge,
  StatusBadge,
  VerificationBadge,
} from '@/components/officer/issue-badges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ApiClientError, submitModerationDecision } from '@/lib/api';
import {
  MODERATION_REASON_LABELS,
  validateModerationDecisionDraft,
} from '@/lib/moderation';

export interface ModerationReviewDrawerProps {
  readonly item: ModerationQueueItem | null;
  readonly accessToken: string;
  readonly onClose: () => void;
  readonly onDecisionApplied: (updated: ModerationQueueItem, action: ModerationAction) => void;
}

export function ModerationReviewDrawer({
  item,
  accessToken,
  onClose,
  onDecisionApplied,
}: ModerationReviewDrawerProps) {
  const [reason, setReason] = React.useState('');
  const [category, setCategory] = React.useState<Category | ''>('');
  const [busyAction, setBusyAction] = React.useState<ModerationAction | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    setReason('');
    setCategory(item?.category ?? item?.categoryHint ?? '');
    setError(null);
  }, [item]);

  if (!item) return null;
  const currentItem = item;

  async function applyAction(action: ModerationAction) {
    setError(null);
    const check = validateModerationDecisionDraft({ action, reason, category });
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setBusyAction(action);
    try {
      const updated = await submitModerationDecision(
        currentItem.id,
        check.payload,
        accessToken,
      );
      setReason('');
      onDecisionApplied(updated, action);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to apply moderation decision. Please retry.',
      );
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-900/40"
      role="dialog"
      aria-modal="true"
      aria-label="Moderation review"
    >
      <div className="flex h-full w-full max-w-2xl flex-col bg-card shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-foreground">Review Report</h2>
            <p className="text-xs text-muted-foreground">
              {MODERATION_REASON_LABELS[currentItem.queueReason]} · {formatRelativeAge(currentItem.createdAt)}
            </p>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close review drawer">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Status badges */}
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={currentItem.queueReason === 'pii' ? 'destructive' : 'secondary'}>
              {MODERATION_REASON_LABELS[currentItem.queueReason]}
            </Badge>
            <VerificationBadge status={currentItem.verificationStatus} />
            <StatusBadge status={currentItem.status} />
            {currentItem.containsPii ? <Badge variant="destructive">Contains PII</Badge> : null}
            {currentItem.fromGallery ? <Badge variant="secondary">From gallery</Badge> : null}
            {currentItem.isHidden ? <Badge variant="secondary">Hidden from public</Badge> : null}
          </div>

          <div>
            <h3 className="text-xl font-bold text-foreground">
              {formatCategoryLabel(currentItem.category)}
            </h3>
            <p className="mt-1 text-xs text-muted-foreground">
              {currentItem.wardName ?? 'No ward'} · {currentItem.departmentName ?? 'Unrouted'} ·{' '}
              {currentItem.location.lat.toFixed(5)}, {currentItem.location.lng.toFixed(5)}
            </p>
          </div>

          {/* Evidence media (private signed URLs for moderators) */}
          <section className="space-y-2">
            <h4 className="text-sm font-semibold text-foreground">Evidence Media</h4>
            {currentItem.media.length === 0 ? (
              <p className="text-sm text-muted-foreground">No media attached.</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {currentItem.media.map((m, idx) => (
                  <div
                    key={`${m.kind}-${idx}`}
                    className="overflow-hidden rounded-lg border border-border bg-muted/40"
                  >
                    {m.url ? (
                      <div className="relative">
                        <img
                          src={m.url}
                          alt={`${m.kind} evidence`}
                          className="h-52 w-full object-cover"
                        />
                        <div className="absolute left-2 top-2 flex gap-1.5">
                          <Badge variant="secondary" className="bg-card/90">
                            {m.kind === 'after' ? 'After' : 'Before'}
                          </Badge>
                          {m.blurred ? <Badge variant="destructive">Blurred</Badge> : null}
                        </div>
                      </div>
                    ) : (
                      <div className="flex h-40 items-center justify-center text-xs text-muted-foreground">
                        Media unavailable
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {currentItem.containsPii ? (
              <p className="flex items-center gap-1.5 text-xs text-destructive">
                <ShieldAlert className="h-3.5 w-3.5" />
                PII flagged: approving keeps the original private and never copies it to the public bucket.
              </p>
            ) : null}
          </section>

          {/* Appeal / rejection / community flags context */}
          {currentItem.appealReason ? (
            <section className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm">
              <p className="font-medium text-amber-800 dark:text-amber-300">Citizen Appeal</p>
              <p className="mt-1 text-xs text-foreground">{currentItem.appealReason}</p>
            </section>
          ) : null}

          {currentItem.rejectionReason ? (
            <section className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
              <p className="font-medium text-foreground">Previous Rejection Reason</p>
              <p className="mt-1 text-xs text-muted-foreground">{currentItem.rejectionReason}</p>
            </section>
          ) : null}

          {currentItem.incorrectCount > 0 ? (
            <section className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <p className="flex items-center gap-1.5 font-medium text-destructive">
                <AlertTriangle className="h-4 w-4" />
                {currentItem.incorrectCount} community incorrect report
                {currentItem.incorrectCount === 1 ? '' : 's'} (weight {currentItem.incorrectWeight})
              </p>
              {currentItem.incorrectReasons.length > 0 ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-foreground">
                  {currentItem.incorrectReasons.map((r, idx) => (
                    <li key={idx}>{r}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {/* AI summary */}
          {currentItem.isAiGenerated || currentItem.summary || currentItem.suggestedAction ? (
            <section className="space-y-1.5 rounded-lg border border-primary/20 bg-primary/5 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <AiGeneratedBadge />
                {currentItem.confidence !== null ? (
                  <span className="text-xs text-muted-foreground">
                    Confidence: {Math.round(currentItem.confidence * 100)}%
                  </span>
                ) : null}
              </div>
              {currentItem.summary ? (
                <p className="text-sm font-medium text-foreground">{currentItem.summary}</p>
              ) : null}
              {currentItem.suggestedAction ? (
                <p className="text-xs text-muted-foreground">{currentItem.suggestedAction}</p>
              ) : null}
            </section>
          ) : null}

          {currentItem.description ? (
            <section className="space-y-1">
              <h4 className="text-sm font-semibold text-foreground">Citizen Description</h4>
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                {currentItem.description}
              </p>
            </section>
          ) : null}

          {/* Moderator Decision Form */}
          <section className="space-y-3 rounded-xl border border-border bg-muted/20 p-4">
            <h4 className="text-sm font-semibold text-foreground">Moderation Decision</h4>

            {error ? (
              <div
                role="alert"
                className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
              >
                {error}
              </div>
            ) : null}

            <div className="space-y-1">
              <label htmlFor="mod-category" className="text-xs text-muted-foreground">
                Category (used for Approve routing & Recategorise)
              </label>
              <select
                id="mod-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as Category | '')}
                disabled={busyAction !== null}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="">Keep current category…</option>
                {Category.options.map((cat) => (
                  <option key={cat} value={cat}>
                    {formatCategoryLabel(cat)}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <label htmlFor="mod-reason">Reason / audit note (required for Reject & Hide)</label>
                <span>{reason.trim().length}/300</span>
              </div>
              <textarea
                id="mod-reason"
                rows={3}
                maxLength={300}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={busyAction !== null}
                placeholder="Explain your moderation decision (logged in audit trail)."
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busyAction !== null}
                onClick={() => void applyAction('approve')}
              >
                <CheckCircle2 className="mr-1.5 h-4 w-4" />
                {busyAction === 'approve' ? 'Approving…' : 'Approve'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busyAction !== null}
                onClick={() => void applyAction('recategorise')}
              >
                <Tag className="mr-1.5 h-4 w-4" />
                {busyAction === 'recategorise' ? 'Updating…' : 'Recategorise'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busyAction !== null}
                onClick={() => void applyAction('reject')}
              >
                <XCircle className="mr-1.5 h-4 w-4" />
                {busyAction === 'reject' ? 'Rejecting…' : 'Reject'}
              </Button>
              {currentItem.isHidden ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void applyAction('restore')}
                >
                  <Eye className="mr-1.5 h-4 w-4" />
                  {busyAction === 'restore' ? 'Restoring…' : 'Restore'}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busyAction !== null}
                  onClick={() => void applyAction('hide')}
                >
                  <EyeOff className="mr-1.5 h-4 w-4" />
                  {busyAction === 'hide' ? 'Hiding…' : 'Hide'}
                </Button>
              )}
              {busyAction !== null ? (
                <RefreshCw className="my-auto h-4 w-4 animate-spin text-muted-foreground" />
              ) : null}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
