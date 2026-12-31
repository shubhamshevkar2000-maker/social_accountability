import type { Category, NearbySort } from '@civicpulse/shared';

export interface NearbyQueryKeyParams {
  lat: number;
  lng: number;
  radiusM?: number;
  category?: Category;
  sort?: NearbySort;
}

/**
 * Centralized TanStack Query cache keys shared across TASK-016, TASK-017, and TASK-018.
 */
export const queryKeys = {
  issues: {
    all: ['issues'] as const,
    nearby: (params?: NearbyQueryKeyParams) =>
      params ? (['issues', 'nearby', params] as const) : (['issues', 'nearby'] as const),
    mine: () => ['issues', 'mine'] as const,
    detail: (id: string) => ['issues', 'detail', id] as const,
    timeline: (id: string) => ['issues', 'timeline', id] as const,
  },
  wards: {
    locate: (lat: number, lng: number) =>
      ['wards', 'locate', lat.toFixed(4), lng.toFixed(4)] as const,
  },
} as const;
