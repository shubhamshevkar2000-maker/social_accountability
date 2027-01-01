import { Category, IssueStatus, type AnalyticsSummaryRes } from '@civicpulse/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  buildHeatmapGrid,
  computeAgeingTotal,
  computeBarItems,
  DEFAULT_PILOT_BOUNDS,
  formatMedianAckHours,
  formatResolutionRate,
} from '@/lib/analytics';
import {
  buildAnalyticsQueryString,
  fetchAnalyticsHeatmap,
  fetchAnalyticsSummary,
} from '@/lib/api';

const UUID_1 = '11111111-1111-4111-8111-111111111111';

function makeEmptySummary(): AnalyticsSummaryRes {
  const byStatus = Object.fromEntries(IssueStatus.options.map((s) => [s, 0])) as Record<
    IssueStatus,
    number
  >;
  const byCategory = Object.fromEntries(Category.options.map((c) => [c, 0])) as Record<
    Category,
    number
  >;
  return {
    totalIssues: 0,
    byStatus,
    byCategory,
    medianAckHours: null,
    ageing: { lt24h: 0, d1to3: 0, d3to7: 0, gt7d: 0 },
  };
}

describe('analytics helpers (TASK-029)', () => {
  it('formats median ack hours and resolution rate safely on empty/invalid inputs', () => {
    expect(formatMedianAckHours(null)).toBe('—');
    expect(formatMedianAckHours(Number.NaN)).toBe('—');
    expect(formatMedianAckHours(-1)).toBe('—');
    expect(formatMedianAckHours(0.5)).toBe('30 min');
    expect(formatMedianAckHours(3.25)).toBe('3.3 hrs');

    expect(formatResolutionRate(0, 0)).toBe('—');
    expect(formatResolutionRate(3, 4)).toBe('75%');
    expect(formatResolutionRate(5, 4)).toBe('100%');
  });

  it('computes ageing total and sorted bar items without zero division', () => {
    expect(computeAgeingTotal({ lt24h: 2, d1to3: 3, d3to7: 1, gt7d: 4 })).toBe(10);

    const bars = computeBarItems(
      { open: 2, resolved: 5, closed: 0 },
      (k) => k.toUpperCase(),
    );
    expect(bars.map((b) => b.key)).toEqual(['resolved', 'open']);
    expect(bars[0]?.widthPct).toBe(100);
    expect(bars[1]?.widthPct).toBe(40);
    expect(bars[0]?.sharePct).toBeCloseTo(71.4, 1);

    const emptyBars = computeBarItems({ open: 0, resolved: 0 }, (k) => k, { includeZero: true });
    expect(emptyBars.every((b) => b.widthPct === 0 && b.sharePct === 0)).toBe(true);
  });

  it('builds normalized heatmap density grid with north-up orientation', () => {
    const emptyGrid = buildHeatmapGrid([]);
    expect(emptyGrid.cells).toEqual([]);
    expect(emptyGrid.bounds).toEqual(DEFAULT_PILOT_BOUNDS);

    const grid = buildHeatmapGrid(
      [
        [19.07, 72.99, 2],
        [19.07, 72.99, 4],
        [19.09, 73.01, 3],
      ],
      10,
    );
    expect(grid.maxWeight).toBe(6);
    expect(grid.cells).toHaveLength(2);
    const northCell = grid.cells.reduce((best, c) => (c.row < best.row ? c : best));
    const southCell = grid.cells.reduce((best, c) => (c.row > best.row ? c : best));
    expect(northCell.centerLat).toBeGreaterThan(southCell.centerLat);
  });
});

describe('analytics API client (TASK-029)', () => {
  const opts = { baseUrl: 'http://127.0.0.1:3001/api/v1' };

  it('builds query strings and parses summary/heatmap responses', async () => {
    expect(buildAnalyticsQueryString({})).toBe('');
    expect(
      buildAnalyticsQueryString({
        from: '2026-12-01',
        to: '2026-12-31',
        wardId: UUID_1,
      }),
    ).toBe(`?from=2026-12-01&to=2026-12-31&wardId=${UUID_1}`);

    const summary = makeEmptySummary();
    summary.totalIssues = 4;
    summary.byStatus.open = 4;

    const summaryFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(summary), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(
      (await fetchAnalyticsSummary({ from: '2026-12-01' }, 'tok', { ...opts, fetchImpl: summaryFetch }))
        .totalIssues,
    ).toBe(4);

    const hmFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ points: [[19.077, 72.998, 5]] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(
      (await fetchAnalyticsHeatmap({}, 'tok', { ...opts, fetchImpl: hmFetch })).points,
    ).toEqual([[19.077, 72.998, 5]]);

    const forbiddenFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'FORBIDDEN',
            message: 'Outside assigned scope',
            requestId: 'req-1',
          },
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
    );
    await expect(
      fetchAnalyticsSummary({ wardId: UUID_1 }, 'tok', { ...opts, fetchImpl: forbiddenFetch }),
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });
});
