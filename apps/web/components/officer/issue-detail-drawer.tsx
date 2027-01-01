'use client';

import * as React from 'react';
import type { IssueMedia, OfficerIssueDetail, TimelineEntry } from '@civicpulse/shared';
import { Clock, MapPin, ShieldAlert, X } from 'lucide-react';
import { IssueActionsPanel } from '@/components/officer/issue-actions-panel';
import {
  AiGeneratedBadge,
  formatCategoryLabel,
  formatRelativeAge,
  formatStatusLabel,
  SeverityBadge,
  StatusBadge,
  VerificationBadge,
} from '@/components/officer/issue-badges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ApiClientError, fetchIssueTimeline, fetchOfficerIssueDetail } from '@/lib/api';

const PLACEHOLDER_LABELS: Record<NonNullable<IssueMedia['placeholder']>, string> = {
  pending: 'Photo pending verification',
  pii: 'Hidden for privacy review',
  hidden: 'Photo unavailable',
};

export interface IssueDetailDrawerProps {
  readonly issueId: string | null;
  readonly accessToken: string;
  readonly onClose: () => void;
  readonly onIssueUpdated?: (
    updated: OfficerIssueDetail,
    meta: { rerouted: boolean; message: string },
  ) => void;
}

export function IssueDetailDrawer({
  issueId,
  accessToken,
  onClose,
  onIssueUpdated,
}: IssueDetailDrawerProps) {
  const [detail, setDetail] = React.useState<OfficerIssueDetail | null>(null);
  const [timeline, setTimeline] = React.useState<TimelineEntry[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<{ status: number; message: string } | null>(null);
  const [retryToken, setRetryToken] = React.useState(0);
  const [timelineRefreshToken, setTimelineRefreshToken] = React.useState(0);

  React.useEffect(() => {
    if (!issueId || timelineRefreshToken === 0) return;
    const currentIssueId = issueId;
    let active = true;
    void fetchIssueTimeline(currentIssueId, accessToken)
      .then((items) => {
        if (active) setTimeline(items);
      })
      .catch(() => {
        // Keep previously loaded timeline visible on background refresh error.
      });
    return () => {
      active = false;
    };
  }, [issueId, accessToken, timelineRefreshToken]);

  React.useEffect(() => {
    if (!issueId) {
      setDetail(null);
      setTimeline([]);
      setError(null);
      return;
    }

    const currentIssueId = issueId;
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const [issueData, timelineItems] = await Promise.all([
          fetchOfficerIssueDetail(currentIssueId, accessToken),
          fetchIssueTimeline(currentIssueId, accessToken),
        ]);
        if (!active) return;
        setDetail(issueData);
        setTimeline(timelineItems);
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiClientError) {
          setError({
            status: err.status,
            message:
              err.status === 404
                ? 'Issue not found or outside your assigned ward and department scope.'
                : err.message,
          });
        } else {
          setError({ status: 0, message: 'Unable to load issue details.' });
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [issueId, accessToken, retryToken]);

  if (!issueId) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-900/40"
      role="dialog"
      aria-modal="true"
      aria-label="Issue details"
    >
      <div className="flex h-full w-full max-w-2xl flex-col bg-card shadow-xl">
        <div className="flex items-center justify-between border-b border-border px-6 py-4">
          <h2 className="text-lg font-semibold text-foreground">Issue Details</h2>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close drawer">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 text-sm text-muted-foreground">
              <div className="mb-3 h-7 w-7 animate-spin rounded-full border-2 border-border border-t-primary" />
              Loading issue details…
            </div>
          ) : error ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-5">
              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
                <div>
                  <p className="font-medium text-destructive">
                    {error.status === 404 ? 'Unavailable (404)' : 'Failed to load issue'}
                  </p>
                  <p className="mt-1 text-sm text-destructive/90">{error.message}</p>
                  {error.status !== 404 ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      onClick={() => setRetryToken((t) => t + 1)}
                    >
                      Retry
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : detail ? (
            <div className="space-y-6">
              {/* Badges & title */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityBadge severity={detail.severity} />
                  <StatusBadge status={detail.status} />
                  <VerificationBadge status={detail.verificationStatus} />
                  {detail.fromGallery ? <Badge variant="secondary">From gallery</Badge> : null}
                </div>
                <h3 className="text-xl font-bold text-foreground">
                  {formatCategoryLabel(detail.category)}
                </h3>
                <p className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <span>Reported by {detail.reporterName}</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    {formatRelativeAge(detail.createdAt)}
                  </span>
                </p>
              </div>

              {/* Media evidence */}
              <section className="space-y-2">
                <h4 className="text-sm font-semibold text-foreground">Evidence Media</h4>
                {detail.media.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No media attached.</p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {detail.media.map((item, idx) => (
                      <div
                        key={`${item.kind}-${idx}`}
                        className="overflow-hidden rounded-lg border border-border bg-muted/40"
                      >
                        {item.url ? (
                          <div className="relative">
                            {/* Short-lived signed URLs bypass Next image optimization safely. */}
                            <img
                              src={item.url}
                              alt={`${item.kind} evidence`}
                              className="h-52 w-full object-cover"
                            />
                            <div className="absolute left-2 top-2 flex gap-1.5">
                              <Badge variant="secondary" className="bg-card/90">
                                {item.kind === 'after' ? 'After Resolution' : 'Before'}
                              </Badge>
                              {item.blurred ? (
                                <Badge variant="destructive">Blurred for privacy</Badge>
                              ) : null}
                            </div>
                          </div>
                        ) : (
                          <div className="flex h-40 flex-col items-center justify-center px-4 text-center text-xs text-muted-foreground">
                            {item.placeholder
                              ? PLACEHOLDER_LABELS[item.placeholder]
                              : 'Photo unavailable'}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* AI Summary card (FR-020 / TASK-027 AI-generated badge) */}
              {detail.isAiGenerated || detail.summary || detail.suggestedAction ? (
                <section className="rounded-lg border border-primary/20 bg-primary/5 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <AiGeneratedBadge />
                    {detail.confidence !== null ? (
                      <span className="text-xs text-muted-foreground">
                        Confidence: {Math.round(detail.confidence * 100)}%
                      </span>
                    ) : null}
                  </div>
                  {detail.summary ? (
                    <p className="text-sm font-medium text-foreground">{detail.summary}</p>
                  ) : null}
                  {detail.suggestedAction ? (
                    <p className="text-xs text-muted-foreground">
                      Suggested step: {detail.suggestedAction}
                    </p>
                  ) : null}
                </section>
              ) : null}

              {/* Routing & metadata */}
              <section className="grid gap-3 rounded-lg border border-border p-4 text-sm sm:grid-cols-2">
                <div>
                  <p className="text-xs text-muted-foreground">Ward</p>
                  <p className="font-medium text-foreground">{detail.wardName ?? 'Unassigned'}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Department</p>
                  <p className="font-medium text-foreground">
                    {detail.departmentName ?? 'Unrouted'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Assignee</p>
                  <p className="font-medium text-foreground">
                    {detail.assignedToName ?? 'Unassigned'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Community signals</p>
                  <p className="font-medium text-foreground">
                    {detail.confirmationCount} confirms · {detail.affectedCount} affected
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <p className="text-xs text-muted-foreground">Location</p>
                  <p className="inline-flex items-center gap-1 font-medium text-foreground">
                    <MapPin className="h-3.5 w-3.5 text-muted-foreground" />
                    {detail.location.lat.toFixed(5)}, {detail.location.lng.toFixed(5)}
                    {detail.location.accuracyM !== undefined
                      ? ` (±${Math.round(detail.location.accuracyM)}m)`
                      : ''}
                  </p>
                </div>
              </section>

              {/* Citizen description */}
              {detail.description ? (
                <section className="space-y-1">
                  <h4 className="text-sm font-semibold text-foreground">Citizen Description</h4>
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                    {detail.description}
                  </p>
                </section>
              ) : null}

              {/* Chronological timeline */}
              <section className="space-y-3">
                <h4 className="text-sm font-semibold text-foreground">Status Timeline</h4>
                {timeline.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No status updates recorded yet.</p>
                ) : (
                  <ol className="space-y-2 border-l border-border pl-4">
                    {timeline.map((entry, idx) => (
                      <li key={`${entry.createdAt}-${idx}`} className="relative">
                        <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary" />
                        <p className="text-sm font-medium text-foreground">
                          {formatStatusLabel(
                            (entry.toStatus as OfficerIssueDetail['status']) ?? 'open',
                          ) || entry.toStatus}
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            ({entry.actorType})
                          </span>
                        </p>
                        {entry.publicNote ? (
                          <p className="text-xs text-muted-foreground">{entry.publicNote}</p>
                        ) : null}
                        <p className="text-[11px] text-muted-foreground">
                          {new Date(entry.createdAt).toLocaleString()}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
              </section>

              <IssueActionsPanel
                issue={detail}
                accessToken={accessToken}
                onUpdated={(updated, meta) => {
                  setDetail(updated);
                  setTimelineRefreshToken((t) => t + 1);
                  onIssueUpdated?.(updated, meta);
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
