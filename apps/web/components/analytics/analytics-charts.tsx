'use client';

import * as React from 'react';
import type { HeatmapPoint } from '@civicpulse/shared';
import { buildHeatmapGrid, type ChartBarItem, type HeatmapCell } from '@/lib/analytics';

export interface HorizontalBarChartProps {
  readonly items: readonly ChartBarItem[];
  readonly emptyMessage: string;
  readonly barClassName?: string;
}

export function HorizontalBarChart({
  items,
  emptyMessage,
  barClassName = 'bg-primary',
}: HorizontalBarChartProps) {
  if (items.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">{emptyMessage}</p>
    );
  }

  return (
    <ul className="space-y-3" aria-label="Breakdown chart">
      {items.map((item) => (
        <li key={item.key} className="space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">{item.label}</span>
            <span className="tabular-nums text-muted-foreground">
              {item.count} ({item.sharePct.toFixed(1)}%)
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full rounded-full transition-all ${barClassName}`}
              style={{ width: `${Math.max(item.count > 0 ? 4 : 0, item.widthPct)}%` }}
              role="img"
              aria-label={`${item.label}: ${item.count}`}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function cellFillColor(intensity: number): string {
  if (intensity >= 0.75) return 'rgba(220, 38, 38, 0.78)';
  if (intensity >= 0.5) return 'rgba(234, 88, 12, 0.68)';
  if (intensity >= 0.25) return 'rgba(245, 158, 11, 0.55)';
  return 'rgba(59, 130, 246, 0.35)';
}

export interface SpatialHeatmapPanelProps {
  readonly points: readonly HeatmapPoint[];
}

export function SpatialHeatmapPanel({ points }: SpatialHeatmapPanelProps) {
  const gridSize = 10;
  const width = 560;
  const height = 300;
  const cellW = width / gridSize;
  const cellH = height / gridSize;

  const { bounds, cells } = React.useMemo(
    () => buildHeatmapGrid(points, gridSize),
    [points],
  );
  const [hoveredCell, setHoveredCell] = React.useState<HeatmapCell | null>(null);

  if (points.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        No verified issues match the selected filters for the spatial heatmap.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-lg border border-border bg-slate-50 dark:bg-slate-900/40">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full"
          role="img"
          aria-label={`Spatial issue density heatmap showing ${points.length} verified issues`}
        >
          {/* Coordinate grid lines */}
          {Array.from({ length: gridSize + 1 }).map((_, idx) => (
            <g key={`grid-${idx}`}>
              <line
                x1={idx * cellW}
                y1={0}
                x2={idx * cellW}
                y2={height}
                stroke="currentColor"
                strokeOpacity={0.08}
              />
              <line
                x1={0}
                y1={idx * cellH}
                x2={width}
                y2={idx * cellH}
                stroke="currentColor"
                strokeOpacity={0.08}
              />
            </g>
          ))}

          {/* Density cells */}
          {cells.map((cell) => (
            <rect
              key={`${cell.row}-${cell.col}`}
              x={cell.col * cellW + 1}
              y={cell.row * cellH + 1}
              width={cellW - 2}
              height={cellH - 2}
              rx={4}
              fill={cellFillColor(cell.intensity)}
              stroke={hoveredCell === cell ? '#0f172a' : 'transparent'}
              strokeWidth={hoveredCell === cell ? 2 : 0}
              className="cursor-pointer transition-opacity"
              onMouseEnter={() => setHoveredCell(cell)}
              onMouseLeave={() => setHoveredCell(null)}
              onFocus={() => setHoveredCell(cell)}
              tabIndex={0}
              aria-label={`${cell.count} issues near ${cell.centerLat.toFixed(4)}, ${cell.centerLng.toFixed(4)}`}
            />
          ))}

          {/* Individual rounded issue markers */}
          {points.map(([lat, lng, weight], idx) => {
            const latRange = bounds.maxLat - bounds.minLat;
            const lngRange = bounds.maxLng - bounds.minLng;
            const x = ((lng - bounds.minLng) / lngRange) * width;
            const y = (1 - (lat - bounds.minLat) / latRange) * height;
            const r = Math.min(7, 2.5 + weight * 0.7);
            return (
              <circle
                key={`pt-${idx}`}
                cx={x}
                cy={y}
                r={r}
                fill="#0f172a"
                fillOpacity={0.35}
                pointerEvents="none"
              />
            );
          })}
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Bounds: {bounds.minLat.toFixed(3)}–{bounds.maxLat.toFixed(3)}°N,{' '}
            {bounds.minLng.toFixed(3)}–{bounds.maxLng.toFixed(3)}°E
          </span>
          {hoveredCell ? (
            <span className="rounded bg-muted px-2 py-0.5 font-medium text-foreground">
              {hoveredCell.count} issue{hoveredCell.count === 1 ? '' : 's'} · weight{' '}
              {hoveredCell.totalWeight} · ({hoveredCell.centerLat.toFixed(4)},{' '}
              {hoveredCell.centerLng.toFixed(4)})
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5" aria-label="Heatmap intensity legend">
          <span>Low</span>
          <span className="h-2.5 w-4 rounded-sm" style={{ backgroundColor: cellFillColor(0.1) }} />
          <span className="h-2.5 w-4 rounded-sm" style={{ backgroundColor: cellFillColor(0.35) }} />
          <span className="h-2.5 w-4 rounded-sm" style={{ backgroundColor: cellFillColor(0.6) }} />
          <span className="h-2.5 w-4 rounded-sm" style={{ backgroundColor: cellFillColor(0.9) }} />
          <span>High</span>
        </div>
      </div>
    </div>
  );
}
