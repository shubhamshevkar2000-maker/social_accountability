import type { Category, NearbySort } from '@civicpulse/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { create } from 'zustand';
import { type CivicPulseApiClient, type WardLocateRes } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { mobileApi } from '../../stores/auth';
import { VASHI_DEFAULT_COORDS, captureGpsLocation, type LocationCaptureResult } from '../report';

export const FEED_RADIUS_OPTIONS = [1000, 3000, 5000] as const;
export type FeedRadiusM = (typeof FEED_RADIUS_OPTIONS)[number];

export interface FeedFiltersState {
  radiusM: FeedRadiusM;
  sort: NearbySort;
  category: Category | undefined;
  lat: number;
  lng: number;
  hasResolvedLocation: boolean;
  usingFallback: boolean;
  locationLoading: boolean;
  setRadiusM: (radiusM: FeedRadiusM) => void;
  setSort: (sort: NearbySort) => void;
  setCategory: (category: Category | undefined) => void;
  setLocationResult: (lat: number, lng: number, usingFallback: boolean) => void;
  setLocationLoading: (loading: boolean) => void;
}

/**
 * Shared filter + location state so switching between Feed and Map tabs reuses exact query cache.
 */
export const useFeedFiltersStore = create<FeedFiltersState>((set) => ({
  radiusM: 3000,
  sort: 'recent',
  category: undefined,
  lat: VASHI_DEFAULT_COORDS.lat,
  lng: VASHI_DEFAULT_COORDS.lng,
  hasResolvedLocation: false,
  usingFallback: false,
  locationLoading: false,
  setRadiusM: (radiusM) => set({ radiusM }),
  setSort: (sort) => set({ sort }),
  setCategory: (category) => set({ category }),
  setLocationResult: (lat, lng, usingFallback) =>
    set({ lat, lng, usingFallback, hasResolvedLocation: true, locationLoading: false }),
  setLocationLoading: (locationLoading) => set({ locationLoading }),
}));

export interface UseFeedLocationOptions {
  api?: CivicPulseApiClient;
  captureLocation?: () => Promise<LocationCaptureResult>;
  autoRequest?: boolean;
}

export interface FeedLocationResult {
  lat: number;
  lng: number;
  usingFallback: boolean;
  isLoading: boolean;
  ward: WardLocateRes['ward'];
  wardLabel: string;
  requestLocation: () => Promise<void>;
}

/**
 * Resolves foreground location when opening Feed/Map (never during onboarding).
 * Falls back cleanly to Vashi, Navi Mumbai (`19.0770, 72.9980`) when denied or unavailable.
 */
export function useFeedLocation(options: UseFeedLocationOptions = {}): FeedLocationResult {
  const api = options.api ?? mobileApi;
  const captureLocation = options.captureLocation ?? captureGpsLocation;
  const autoRequest = options.autoRequest ?? true;

  const lat = useFeedFiltersStore((s) => s.lat);
  const lng = useFeedFiltersStore((s) => s.lng);
  const hasResolvedLocation = useFeedFiltersStore((s) => s.hasResolvedLocation);
  const usingFallback = useFeedFiltersStore((s) => s.usingFallback);
  const isLoading = useFeedFiltersStore((s) => s.locationLoading);
  const setLocationResult = useFeedFiltersStore((s) => s.setLocationResult);
  const setLocationLoading = useFeedFiltersStore((s) => s.setLocationLoading);

  const requestLocation = useCallback(async () => {
    setLocationLoading(true);
    try {
      const result = await captureLocation();
      if (result.status === 'ok') {
        setLocationResult(result.location.lat, result.location.lng, false);
      } else {
        setLocationResult(VASHI_DEFAULT_COORDS.lat, VASHI_DEFAULT_COORDS.lng, true);
      }
    } catch {
      setLocationResult(VASHI_DEFAULT_COORDS.lat, VASHI_DEFAULT_COORDS.lng, true);
    }
  }, [captureLocation, setLocationLoading, setLocationResult]);

  useEffect(() => {
    if (autoRequest && !hasResolvedLocation && !isLoading) {
      void requestLocation();
    }
  }, [autoRequest, hasResolvedLocation, isLoading, requestLocation]);

  const wardQuery = useQuery({
    queryKey: queryKeys.wards.locate(lat, lng),
    queryFn: () => api.locateWard(lat, lng),
    staleTime: 5 * 60 * 1000,
    enabled: hasResolvedLocation || !autoRequest,
  });

  const ward = wardQuery.data?.ward ?? null;
  const wardLabel = ward
    ? ward.name
    : wardQuery.isLoading
      ? 'Locating ward…'
      : 'Outside pilot ward';

  return {
    lat,
    lng,
    usingFallback,
    isLoading,
    ward,
    wardLabel,
    requestLocation,
  };
}
