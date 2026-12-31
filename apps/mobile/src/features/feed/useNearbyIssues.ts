import type { Category, IssueCard, IssueCardPage, NearbySort } from '@civicpulse/shared';
import { type InfiniteData, useInfiniteQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { CivicPulseApiClient } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { mobileApi, useAuthStore } from '../../stores/auth';

export interface UseNearbyIssuesParams {
  lat: number;
  lng: number;
  radiusM: number;
  sort: NearbySort;
  category?: Category;
  limit?: number;
  enabled?: boolean;
  api?: CivicPulseApiClient;
}

/** Deduplicates cursor-paginated pages by issue ID while preserving server order. */
export function flattenUniqueIssuePages(
  data: InfiniteData<IssueCardPage> | undefined,
): IssueCard[] {
  if (!data) {
    return [];
  }
  const seen = new Set<string>();
  const items: IssueCard[] = [];
  for (const page of data.pages) {
    for (const item of page.items) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  }
  return items;
}

/**
 * Shared nearby-issues `useInfiniteQuery` using `queryKeys.issues.nearby(...)` so Feed and Map
 * share cache and TASK-016 optimistic inserts appear immediately.
 */
export function useNearbyIssues(params: UseNearbyIssuesParams) {
  const api = params.api ?? mobileApi;
  const accessToken = useAuthStore((s) => s.session?.access_token ?? null);
  const limit = params.limit ?? 20;

  const queryKey = queryKeys.issues.nearby({
    lat: Number(params.lat.toFixed(4)),
    lng: Number(params.lng.toFixed(4)),
    radiusM: params.radiusM,
    sort: params.sort,
    ...(params.category ? { category: params.category } : {}),
  });

  const query = useInfiniteQuery<
    IssueCardPage,
    Error,
    InfiniteData<IssueCardPage>,
    typeof queryKey,
    string | undefined
  >({
    queryKey,
    initialPageParam: undefined,
    enabled: params.enabled ?? true,
    queryFn: ({ pageParam }) =>
      api.getNearbyIssues(
        {
          lat: params.lat,
          lng: params.lng,
          radiusM: params.radiusM,
          sort: params.sort,
          limit,
          ...(params.category ? { category: params.category } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        accessToken,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const items = useMemo(() => flattenUniqueIssuePages(query.data), [query.data]);

  return {
    ...query,
    items,
  };
}
