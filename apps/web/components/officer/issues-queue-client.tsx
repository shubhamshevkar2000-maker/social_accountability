'use client';

import * as React from 'react';
import {
  Category,
  IssueStatus,
  OfficerAgeFilter,
  type OfficerQueueItem,
} from '@civicpulse/shared';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from '@tanstack/react-table';
import { AlertCircle, Filter, RefreshCw } from 'lucide-react';
import { AccessDenied } from '@/components/access-denied';
import {
  formatCategoryLabel,
  formatRelativeAge,
  formatStatusLabel,
  SeverityBadge,
  StatusBadge,
  VerificationBadge,
} from '@/components/officer/issue-badges';
import { IssueDetailDrawer } from '@/components/officer/issue-detail-drawer';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ApiClientError, fetchOfficerIssues } from '@/lib/api';
import { canAccessOfficerQueue } from '@/lib/auth';
import { getSupabaseBrowserClient } from '@/lib/supabase';

const AGE_LABELS: Record<OfficerAgeFilter, string> = {
  all: 'Any age',
  lt24h: '< 24 hours',
  '1to3d': '1–3 days',
  '3to7d': '3–7 days',
  gt7d: '> 7 days',
};

const columnHelper = createColumnHelper<OfficerQueueItem>();

export function IssuesQueueClient() {
  const { profile } = useStaffAuth();
  const canViewUnrouted = profile.role === 'dept_head' || profile.role === 'super_admin';

  const [accessToken, setAccessToken] = React.useState<string>('');
  const [tab, setTab] = React.useState<'queue' | 'unrouted'>('queue');
  const [statusFilter, setStatusFilter] = React.useState<IssueStatus | ''>('');
  const [categoryFilter, setCategoryFilter] = React.useState<Category | ''>('');
  const [ageFilter, setAgeFilter] = React.useState<OfficerAgeFilter>('all');
  const [wardFilter, setWardFilter] = React.useState('');
  const [deptFilter, setDeptFilter] = React.useState('');

  const [items, setItems] = React.useState<OfficerQueueItem[]>([]);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [selectedIssueId, setSelectedIssueId] = React.useState<string | null>(null);
  const [queueNotice, setQueueNotice] = React.useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = React.useState(0);

  const loadPage = React.useCallback(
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

        const page = await fetchOfficerIssues(
          {
            status: statusFilter || undefined,
            category: categoryFilter || undefined,
            age: ageFilter,
            wardId: wardFilter.trim() || undefined,
            departmentId: tab === 'unrouted' ? undefined : deptFilter.trim() || undefined,
            unrouted: tab === 'unrouted',
            cursor,
            limit: 20,
          },
          token,
        );
        setItems((prev) => (append ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Unable to load the officer queue. Please try again.';
        setError(msg);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [tab, statusFilter, categoryFilter, ageFilter, wardFilter, deptFilter],
  );

  React.useEffect(() => {
    void loadPage(undefined, false);
  }, [loadPage, reloadNonce]);

  const columns = React.useMemo(
    () => [
      columnHelper.accessor('severity', {
        header: 'Severity',
        cell: (info) => <SeverityBadge severity={info.getValue()} />,
      }),
      columnHelper.accessor('category', {
        header: 'Issue',
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="min-w-[180px]">
              <p className="font-medium text-foreground">{formatCategoryLabel(info.getValue())}</p>
              <p className="line-clamp-1 text-xs text-muted-foreground">
                {row.summary ?? 'Summary pending'}
              </p>
            </div>
          );
        },
      }),
      columnHelper.display({
        id: 'scope',
        header: 'Ward / Dept',
        cell: (info) => {
          const row = info.row.original;
          return (
            <div className="text-xs">
              <p className="font-medium text-foreground">{row.wardName ?? 'No ward'}</p>
              <p className="text-muted-foreground">{row.departmentName ?? 'Unrouted'}</p>
            </div>
          );
        },
      }),
      columnHelper.accessor('status', {
        header: 'Status',
        cell: (info) => <StatusBadge status={info.getValue()} />,
      }),
      columnHelper.accessor('verificationStatus', {
        header: 'Verification',
        cell: (info) => <VerificationBadge status={info.getValue()} />,
      }),
      columnHelper.accessor('createdAt', {
        header: 'Age',
        cell: (info) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {formatRelativeAge(info.getValue())}
          </span>
        ),
      }),
      columnHelper.accessor('confirmationCount', {
        header: 'Signals',
        cell: (info) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground">
            {info.getValue()}c / {info.row.original.affectedCount}a
          </span>
        ),
      }),
    ],
    [],
  );

  const table = useReactTable({
    data: items,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  if (!canAccessOfficerQueue(profile)) {
    return (
      <AccessDenied
        message="Your account does not have access to the Officer Issue Queue."
        actionHref="/moderation"
        actionLabel="Go to Moderation"
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Issue Queue</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Safety hazards (severity 4–5) are pinned to the top, followed by oldest issues first.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setReloadNonce((n) => n + 1)}
          disabled={loading}
        >
          <RefreshCw className="h-4 w-4" />
          Refresh
        </Button>
      </div>

      {/* Tabs: Queue vs Unrouted (dept_head / super_admin only) */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2">
        <button
          type="button"
          onClick={() => setTab('queue')}
          className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            tab === 'queue'
              ? 'bg-primary text-primary-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground'
          }`}
        >
          Routed Queue
        </button>
        {canViewUnrouted ? (
          <button
            type="button"
            onClick={() => setTab('unrouted')}
            className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
              tab === 'unrouted'
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}
          >
            Unrouted
          </button>
        ) : null}
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="mb-3 flex items-center gap-2 text-xs font-medium text-muted-foreground">
            <Filter className="h-3.5 w-3.5" />
            Filters (server-side jurisdiction scope always enforced)
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as IssueStatus | '')}
              className="h-10 rounded-md border border-border bg-background px-3 text-sm"
            >
              <option value="">All statuses</option>
              {IssueStatus.options.map((st) => (
                <option key={st} value={st}>
                  {formatStatusLabel(st)}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as Category | '')}
              className="h-10 rounded-md border border-border bg-background px-3 text-sm"
            >
              <option value="">All categories</option>
              {Category.options.map((cat) => (
                <option key={cat} value={cat}>
                  {formatCategoryLabel(cat)}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by age"
              value={ageFilter}
              onChange={(e) => setAgeFilter(e.target.value as OfficerAgeFilter)}
              className="h-10 rounded-md border border-border bg-background px-3 text-sm"
            >
              {OfficerAgeFilter.options.map((age) => (
                <option key={age} value={age}>
                  {AGE_LABELS[age]}
                </option>
              ))}
            </select>

            <Input
              aria-label="Filter by ward UUID"
              placeholder="Ward ID (optional)"
              value={wardFilter}
              onChange={(e) => setWardFilter(e.target.value)}
            />

            <Input
              aria-label="Filter by department UUID"
              placeholder="Dept ID (optional)"
              value={deptFilter}
              disabled={tab === 'unrouted'}
              onChange={(e) => setDeptFilter(e.target.value)}
            />
          </div>
          {(statusFilter || categoryFilter || ageFilter !== 'all' || wardFilter || deptFilter) ? (
            <div className="mt-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStatusFilter('');
                  setCategoryFilter('');
                  setAgeFilter('all');
                  setWardFilter('');
                  setDeptFilter('');
                }}
              >
                Clear filters
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Queue states */}
      {error ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <Button variant="outline" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
            Retry
          </Button>
        </div>
      ) : loading ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-sm text-muted-foreground">
            <div className="mb-3 h-7 w-7 animate-spin rounded-full border-2 border-border border-t-primary" />
            Loading queue…
          </CardContent>
        </Card>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="py-16 text-center">
            <p className="font-medium text-foreground">No matching issues</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {tab === 'unrouted'
                ? 'No unrouted verified issues are waiting in your scope.'
                : 'Try adjusting your filters or check back later.'}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-xl border border-border bg-card shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <th key={header.id} className="px-4 py-3 font-medium">
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-border">
                {table.getRowModel().rows.map((row) => (
                  <tr
                    key={row.id}
                    onClick={() => setSelectedIssueId(row.original.id)}
                    className={`cursor-pointer transition-colors hover:bg-muted/60 ${
                      row.original.isSafetyHazard ? 'bg-destructive/5' : ''
                    }`}
                  >
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="px-4 py-3 align-middle">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Showing {items.length} issue{items.length === 1 ? '' : 's'}
              {tab === 'unrouted' ? ' · unrouted' : ''}
            </span>
            {nextCursor ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void loadPage(nextCursor, true)}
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

      {queueNotice ? (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          <span>{queueNotice}</span>
          <Button variant="ghost" size="sm" onClick={() => setQueueNotice(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      <IssueDetailDrawer
        issueId={selectedIssueId}
        accessToken={accessToken}
        onClose={() => setSelectedIssueId(null)}
        onIssueUpdated={(updated, meta) => {
          setReloadNonce((n) => n + 1);
          if (meta.rerouted) {
            setQueueNotice(meta.message);
            const stillInDeptScope =
              profile.role === 'super_admin' ||
              profile.scopes.some(
                (s) => s.departmentId === null || s.departmentId === updated.departmentId,
              );
            if (!stillInDeptScope) {
              setSelectedIssueId(null);
            }
          }
        }}
      />
    </div>
  );
}
