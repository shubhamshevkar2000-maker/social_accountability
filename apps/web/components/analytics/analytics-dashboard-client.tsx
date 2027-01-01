'use client';

import * as React from 'react';
import type { AnalyticsHeatmapRes, AnalyticsSummaryRes } from '@civicpulse/shared';
import { AlertCircle, Clock, Flame, RefreshCw, TrendingUp } from 'lucide-react';
import { AccessDenied } from '@/components/access-denied';
import {
  HorizontalBarChart,
  SpatialHeatmapPanel,
} from '@/components/analytics/analytics-charts';
import { formatCategoryLabel, formatStatusLabel } from '@/components/officer/issue-badges';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  computeAgeingTotal,
  computeBarItems,
  formatMedianAckHours,
  formatResolutionRate,
} from '@/lib/analytics';
import { ApiClientError, fetchAnalyticsHeatmap, fetchAnalyticsSummary } from '@/lib/api';
import { canAccessAnalytics } from '@/lib/auth';
import { getSupabaseBrowserClient } from '@/lib/supabase';

function daysAgoDate(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function AnalyticsDashboardClient() {
  const { profile } = useStaffAuth();
  const canFilterGlobalWard =
    profile.role === 'super_admin' || profile.scopes.some((s) => s.wardId === null);
  const canFilterGlobalDept =
    profile.role === 'super_admin' || profile.scopes.some((s) => s.departmentId === null);

  const [fromDate, setFromDate] = React.useState('');
  const [toDate, setToDate] = React.useState('');
  const [wardId, setWardId] = React.useState('');
  const [departmentId, setDepartmentId] = React.useState('');
  const [reloadNonce, setReloadNonce] = React.useState(0);

  const [summary, setSummary] = React.useState<AnalyticsSummaryRes | null>(null);
  const [heatmap, setHeatmap] = React.useState<AnalyticsHeatmapRes | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadAnalytics = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const {
        data: { session },
      } = await getSupabaseBrowserClient().auth.getSession();
      const token = session?.access_token ?? '';
      if (!token) {
        setError('Your session expired. Please sign in again.');
        return;
      }

      const query = {
        ...(fromDate.trim() ? { from: fromDate.trim() } : {}),
        ...(toDate.trim() ? { to: toDate.trim() } : {}),
        ...(wardId.trim() ? { wardId: wardId.trim() } : {}),
        ...(departmentId.trim() ? { departmentId: departmentId.trim() } : {}),
      };

      const [summaryRes, heatmapRes] = await Promise.all([
        fetchAnalyticsSummary(query, token),
        fetchAnalyticsHeatmap(query, token),
      ]);
      setSummary(summaryRes);
      setHeatmap(heatmapRes);
    } catch (err) {
      const msg =
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load analytics right now. Please try again.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [fromDate, toDate, wardId, departmentId]);

  React.useEffect(() => {
    if (!canAccessAnalytics(profile)) return;
    void loadAnalytics();
  }, [profile, loadAnalytics, reloadNonce]);

  if (!canAccessAnalytics(profile)) {
    return (
      <AccessDenied
        message="Your account does not have access to Analytics."
        actionHref="/moderation"
        actionLabel="Go to Moderation"
      />
    );
  }

  const activeBacklog = summary ? computeAgeingTotal(summary.ageing) : 0;
  const resolvedCount = summary ? summary.byStatus.resolved + summary.byStatus.closed : 0;
  const statusBars = summary
    ? computeBarItems(summary.byStatus, (s) => formatStatusLabel(s))
    : [];
  const categoryBars = summary
    ? computeBarItems(summary.byCategory, (c) => formatCategoryLabel(c))
    : [];
  const ageingBars = summary
    ? computeBarItems(
        summary.ageing,
        (bucket) => {
          const labels = {
            lt24h: '< 24 hours',
            d1to3: '1–3 days',
            d3to7: '3–7 days',
            gt7d: '> 7 days',
          };
          return labels[bucket];
        },
        { includeZero: true },
      )
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Analytics</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Scoped operational metrics, ageing buckets, and spatial density heatmap.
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

      {/* Filters */}
      <Card>
        <CardContent className="pt-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="analytics-from" className="mb-1 block text-xs font-medium text-muted-foreground">
                From date
              </label>
              <Input
                id="analytics-from"
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="analytics-to" className="mb-1 block text-xs font-medium text-muted-foreground">
                To date
              </label>
              <Input
                id="analytics-to"
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
              />
            </div>
            {canFilterGlobalWard ? (
              <div>
                <label htmlFor="analytics-ward" className="mb-1 block text-xs font-medium text-muted-foreground">
                  Ward ID (optional)
                </label>
                <Input
                  id="analytics-ward"
                  placeholder="All assigned wards"
                  value={wardId}
                  onChange={(e) => setWardId(e.target.value)}
                />
              </div>
            ) : null}
            {canFilterGlobalDept ? (
              <div>
                <label htmlFor="analytics-dept" className="mb-1 block text-xs font-medium text-muted-foreground">
                  Department ID (optional)
                </label>
                <Input
                  id="analytics-dept"
                  placeholder="All assigned depts"
                  value={departmentId}
                  onChange={(e) => setDepartmentId(e.target.value)}
                />
              </div>
            ) : null}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setFromDate(daysAgoDate(7));
                setToDate(todayDate());
              }}
            >
              Last 7 days
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setFromDate(daysAgoDate(30));
                setToDate(todayDate());
              }}
            >
              Last 30 days
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setFromDate('');
                setToDate('');
                setWardId('');
                setDepartmentId('');
              }}
            >
              Clear filters
            </Button>
          </div>
        </CardContent>
      </Card>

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
      ) : loading && !summary ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-sm text-muted-foreground">
            <div className="mb-3 h-7 w-7 animate-spin rounded-full border-2 border-border border-t-primary" />
            Loading analytics…
          </CardContent>
        </Card>
      ) : summary ? (
        <div className="space-y-6">
          {/* KPI Row */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription>Total Verified Issues</CardDescription>
                <CardTitle className="text-3xl tabular-nums">{summary.totalIssues}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Excludes hidden, merged, and unverified reports.
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="inline-flex items-center gap-1">
                  <Flame className="h-3.5 w-3.5 text-amber-500" />
                  Active Backlog
                </CardDescription>
                <CardTitle className="text-3xl tabular-nums">{activeBacklog}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Unresolved issues ({summary.ageing.gt7d} older than 7 days).
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="inline-flex items-center gap-1">
                  <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                  Resolved / Closed
                </CardDescription>
                <CardTitle className="text-3xl tabular-nums">{resolvedCount}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Resolution rate: {formatResolutionRate(resolvedCount, summary.totalIssues)}
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-primary" />
                  Median Acknowledge Time
                </CardDescription>
                <CardTitle className="text-3xl tabular-nums">
                  {formatMedianAckHours(summary.medianAckHours)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Based on first staff acknowledgement timestamp.
              </CardContent>
            </Card>
          </div>

          {/* Breakdown Charts */}
          <div className="grid gap-4 lg:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">By Status</CardTitle>
                <CardDescription>Distribution across lifecycle states</CardDescription>
              </CardHeader>
              <CardContent>
                <HorizontalBarChart
                  items={statusBars}
                  emptyMessage="No verified issues in this range."
                  barClassName="bg-primary"
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">By Category</CardTitle>
                <CardDescription>Volume by civic issue category</CardDescription>
              </CardHeader>
              <CardContent>
                <HorizontalBarChart
                  items={categoryBars}
                  emptyMessage="No verified issues in this range."
                  barClassName="bg-sky-600"
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Active Ageing Buckets</CardTitle>
                <CardDescription>Time open for unresolved issues</CardDescription>
              </CardHeader>
              <CardContent>
                <HorizontalBarChart
                  items={ageingBars}
                  emptyMessage="No unresolved issues."
                  barClassName="bg-amber-500"
                />
              </CardContent>
            </Card>
          </div>

          {/* Spatial Heatmap */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Spatial Issue Density Heatmap</CardTitle>
              <CardDescription>
                Weighted by severity across coordinates rounded to 5 decimal places (no PII).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <SpatialHeatmapPanel points={heatmap?.points ?? []} />
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
