'use client';

import * as React from 'react';
import {
  ModerationQueueFilter,
  type ModerationQueueItem,
} from '@civicpulse/shared';
import { AlertCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import { AccessDenied } from '@/components/access-denied';
import { ModerationReviewDrawer } from '@/components/moderation/moderation-review-drawer';
import {
  formatCategoryLabel,
  formatRelativeAge,
  VerificationBadge,
} from '@/components/officer/issue-badges';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ApiClientError, fetchModerationQueue } from '@/lib/api';
import { canAccessModeration, canAccessOfficerQueue } from '@/lib/auth';
import {
  MODERATION_FILTER_LABELS,
  MODERATION_REASON_LABELS,
} from '@/lib/moderation';
import { getSupabaseBrowserClient } from '@/lib/supabase';

export function ModerationQueueClient() {
  const { profile } = useStaffAuth();
  const [filter, setFilter] = React.useState<ModerationQueueFilter>('all');
  const [items, setItems] = React.useState<ModerationQueueItem[]>([]);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [accessToken, setAccessToken] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [selectedItem, setSelectedItem] = React.useState<ModerationQueueItem | null>(null);
  const [reloadNonce, setReloadNonce] = React.useState(0);

  const loadQueue = React.useCallback(
    async (cursor: string | undefined, append: boolean) => {
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }
      try {
        const {
          data: { session },
        } = await getSupabaseBrowserClient().auth.getSession();
        const token = session?.access_token ?? '';
        if (!token) {
          setError('Your session expired. Please sign in again.');
          return;
        }
        setAccessToken(token);

        const page = await fetchModerationQueue({ filter, cursor, limit: 20 }, token);
        setItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load the moderation queue. Please try again.',
        );
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [filter],
  );

  React.useEffect(() => {
    if (!canAccessModeration(profile)) return;
    void loadQueue(undefined, false);
  }, [profile, loadQueue, reloadNonce]);

  if (!canAccessModeration(profile)) {
    return (
      <AccessDenied
        message="Moderator privileges are required to view the Moderation Queue."
        actionHref={canAccessOfficerQueue(profile) ? '/issues' : '/login'}
        actionLabel={canAccessOfficerQueue(profile) ? 'Go to Issue Queue' : 'Back to sign in'}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Moderation Queue</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Ordered by privacy/PII, AI flagged, weighted incorrect reports, appealed rejections, and stale pending items.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setReloadNonce((n) => n + 1)}
          disabled={loading}
        >
          <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Filter tabs */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Moderation queue filters">
        {ModerationQueueFilter.options.map((f) => (
          <Button
            key={f}
            role="tab"
            aria-selected={filter === f}
            variant={filter === f ? 'default' : 'outline'}
            size="sm"
            onClick={() => {
              setFilter(f);
              setSelectedItem(null);
            }}
          >
            {MODERATION_FILTER_LABELS[f]}
          </Button>
        ))}
      </div>

      {notice ? (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          <span>{notice}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {error ? (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-5">
            <div className="flex items-start gap-2.5 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <Button variant="outline" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : loading ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-sm text-muted-foreground">
            <div className="mb-3 h-7 w-7 animate-spin rounded-full border-2 border-border border-t-primary" />
            Loading moderation queue…
          </CardContent>
        </Card>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="py-16 text-center">
            <ShieldCheck className="mx-auto mb-3 h-8 w-8 text-emerald-600" />
            <p className="font-medium text-foreground">Queue is clear</p>
            <p className="mt-1 text-sm text-muted-foreground">
              No reports match “{MODERATION_FILTER_LABELS[filter]}”.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSelectedItem(item)}
              className={`w-full rounded-xl border bg-card p-4 text-left shadow-sm transition-colors hover:bg-muted/50 ${
                item.queueReason === 'pii' ? 'border-destructive/40' : 'border-border'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={item.queueReason === 'pii' ? 'destructive' : 'secondary'}>
                      {MODERATION_REASON_LABELS[item.queueReason]}
                    </Badge>
                    <VerificationBadge status={item.verificationStatus} />
                    {item.containsPii ? <Badge variant="destructive">PII</Badge> : null}
                    {item.incorrectCount > 0 ? (
                      <Badge variant="secondary">
                        {item.incorrectCount} incorrect ({item.incorrectWeight}w)
                      </Badge>
                    ) : null}
                    {item.appealReason ? <Badge variant="secondary">Appealed</Badge> : null}
                  </div>
                  <p className="font-semibold text-foreground">
                    {formatCategoryLabel(item.category)}
                    {item.summary ? ` — ${item.summary}` : ''}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {item.wardName ?? 'No ward'} · {item.departmentName ?? 'Unrouted'} ·{' '}
                    {formatRelativeAge(item.createdAt)}
                  </p>
                </div>
                <span className="text-xs font-medium text-primary">Review →</span>
              </div>
            </button>
          ))}

          <div className="flex items-center justify-between pt-2 text-xs text-muted-foreground">
            <span>
              Showing {items.length} report{items.length === 1 ? '' : 's'}
            </span>
            {nextCursor ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void loadQueue(nextCursor, true)}
                disabled={loadingMore}
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </Button>
            ) : (
              <Badge variant="secondary">End of queue</Badge>
            )}
          </div>
        </div>
      )}

      <ModerationReviewDrawer
        item={selectedItem}
        accessToken={accessToken}
        onClose={() => setSelectedItem(null)}
        onDecisionApplied={(updated, action) => {
          setNotice(`Moderation action “${action}” recorded.`);
          setReloadNonce((n) => n + 1);
          if (action === 'recategorise') {
            setSelectedItem(updated);
          } else {
            setSelectedItem(null);
          }
        }}
      />
    </div>
  );
}
