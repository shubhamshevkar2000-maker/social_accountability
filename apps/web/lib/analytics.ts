import type { AgeingBuckets, HeatmapPoint } from '@civicpulse/shared';

export interface ChartBarItem {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  readonly widthPct: number;
  readonly sharePct: number;
}

export interface HeatmapBounds {
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLng: number;
  readonly maxLng: number;
}

export interface HeatmapCell {
  readonly row: number;
  readonly col: number;
  readonly count: number;
  readonly totalWeight: number;
  readonly intensity: number;
  readonly centerLat: number;
  readonly centerLng: number;
}

/** Default Vashi pilot bounds (docs/03 §1) used when dataset is empty or single-point. */
export const DEFAULT_PILOT_BOUNDS: HeatmapBounds = {
  minLat: 19.06,
  maxLat: 19.095,
  minLng: 72.985,
  maxLng: 73.015,
};

/** Formats median acknowledgement time safely without ever producing NaN/Infinity. */
export function formatMedianAckHours(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours) || hours < 0) {
    return '—';
  }
  if (hours < 1) {
    const minutes = Math.max(1, Math.round(hours * 60));
    return `${minutes} min`;
  }
  return `${hours.toFixed(1)} hrs`;
}

/** Formats resolution rate safely (returns '—' when denominator is zero). */
export function formatResolutionRate(resolvedCount: number, totalIssues: number): string {
  if (!Number.isFinite(totalIssues) || totalIssues <= 0) {
    return '—';
  }
  const pct = Math.min(100, Math.max(0, (resolvedCount / totalIssues) * 100));
  return `${Math.round(pct)}%`;
}

/** Sums all unresolved ageing bucket counts. */
export function computeAgeingTotal(ageing: AgeingBuckets): number {
  return ageing.lt24h + ageing.d1to3 + ageing.d3to7 + ageing.gt7d;
}

/** Converts a keyed count record into sorted horizontal bar items (zero-division safe). */
export function computeBarItems<K extends string>(
  counts: Record<K, number>,
  labelFn: (key: K) => string,
  options: { readonly includeZero?: boolean } = {},
): ChartBarItem[] {
  const entries = Object.entries(counts) as [K, number][];
  const filtered = options.includeZero ? entries : entries.filter(([, count]) => count > 0);
  const total = filtered.reduce((acc, [, count]) => acc + count, 0);
  const max = filtered.reduce((acc, [, count]) => Math.max(acc, count), 0);

  return filtered
    .map(([key, count]) => ({
      key,
      label: labelFn(key),
      count,
      widthPct: max > 0 ? Math.round((count / max) * 1000) / 10 : 0,
      sharePct: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Computes padded geographic bounds for heatmap rendering. */
export function computeHeatmapBounds(points: readonly HeatmapPoint[]): HeatmapBounds {
  if (points.length === 0) {
    return DEFAULT_PILOT_BOUNDS;
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const [lat, lng] of points) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  const latSpan = maxLat - minLat;
  const lngSpan = maxLng - minLng;
  const padLat = latSpan < 0.005 ? 0.01 : latSpan * 0.12;
  const padLng = lngSpan < 0.005 ? 0.01 : lngSpan * 0.12;

  return {
    minLat: minLat - padLat,
    maxLat: maxLat + padLat,
    minLng: minLng - padLng,
    maxLng: maxLng + padLng,
  };
}

/** Aggregates weighted `[lat, lng, weight]` points into a normalized density grid. */
export function buildHeatmapGrid(
  points: readonly HeatmapPoint[],
  gridSize = 10,
): { readonly bounds: HeatmapBounds; readonly cells: HeatmapCell[]; readonly maxWeight: number } {
  const bounds = computeHeatmapBounds(points);
  if (points.length === 0 || gridSize <= 0) {
    return { bounds, cells: [], maxWeight: 0 };
  }

  const latRange = bounds.maxLat - bounds.minLat;
  const lngRange = bounds.maxLng - bounds.minLng;
  const bucketMap = new Map<string, { row: number; col: number; count: number; totalWeight: number }>();

  for (const [lat, lng, weight] of points) {
    const normY = Math.min(0.9999, Math.max(0, (lat - bounds.minLat) / latRange));
    const normX = Math.min(0.9999, Math.max(0, (lng - bounds.minLng) / lngRange));
    // Invert row so north (higher lat) sits at the top.
    const row = gridSize - 1 - Math.floor(normY * gridSize);
    const col = Math.floor(normX * gridSize);
    const key = `${row}:${col}`;
    const existing = bucketMap.get(key);
    if (existing) {
      existing.count += 1;
      existing.totalWeight += weight;
    } else {
      bucketMap.set(key, { row, col, count: 1, totalWeight: weight });
    }
  }

  let maxWeight = 0;
  for (const cell of bucketMap.values()) {
    if (cell.totalWeight > maxWeight) maxWeight = cell.totalWeight;
  }

  const cells: HeatmapCell[] = Array.from(bucketMap.values()).map((c) => {
    const latStep = latRange / gridSize;
    const lngStep = lngRange / gridSize;
    const northIdx = gridSize - 1 - c.row;
    return {
      row: c.row,
      col: c.col,
      count: c.count,
      totalWeight: c.totalWeight,
      intensity: maxWeight > 0 ? c.totalWeight / maxWeight : 0,
      centerLat: Math.round((bounds.minLat + (northIdx + 0.5) * latStep) * 1e5) / 1e5,
      centerLng: Math.round((bounds.minLng + (c.col + 0.5) * lngStep) * 1e5) / 1e5,
    };
  });

  return { bounds, cells, maxWeight };
}
