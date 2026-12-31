import { Geo } from '@civicpulse/shared';
import * as Location from 'expo-location';
import type { CapturedLocation } from './types';

/** Default manual pin coordinate in Vashi, Navi Mumbai (pilot ward). */
export const VASHI_DEFAULT_COORDS = {
  lat: 19.077,
  lng: 72.998,
} as const;

/** GPS accuracy above this threshold triggers a retry prompt (FR-004). */
export const MAX_PREFERRED_ACCURACY_M = 100;

export type LocationCaptureResult =
  | { status: 'ok'; location: CapturedLocation; lowAccuracy: boolean }
  | { status: 'permission_denied'; canAskAgain: boolean }
  | { status: 'error'; message: string };

export interface LocationDeps {
  requestPermission: () => Promise<{ status: string; canAskAgain?: boolean }>;
  getCurrentPosition: () => Promise<{
    coords: { latitude: number; longitude: number; accuracy: number | null };
    timestamp: number;
  }>;
}

const defaultLocationDeps: LocationDeps = {
  requestPermission: () => Location.requestForegroundPermissionsAsync(),
  getCurrentPosition: () =>
    Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.High,
    }),
};

/**
 * Captures explicit GPS coordinates and capture time from the device (never from EXIF).
 */
export async function captureGpsLocation(
  deps: LocationDeps = defaultLocationDeps,
): Promise<LocationCaptureResult> {
  try {
    const permission = await deps.requestPermission();
    if (permission.status !== 'granted') {
      return {
        status: 'permission_denied',
        canAskAgain: permission.canAskAgain ?? false,
      };
    }

    const position = await deps.getCurrentPosition();
    const rawAccuracy = position.coords.accuracy;
    const accuracyM =
      typeof rawAccuracy === 'number' && Number.isFinite(rawAccuracy) && rawAccuracy >= 0
        ? Math.round(rawAccuracy)
        : undefined;

    const validatedGeo = Geo.parse({
      lat: position.coords.latitude,
      lng: position.coords.longitude,
      ...(accuracyM !== undefined ? { accuracyM } : {}),
    });

    const capturedAt = new Date(
      Number.isFinite(position.timestamp) ? position.timestamp : Date.now(),
    ).toISOString();

    return {
      status: 'ok',
      location: {
        ...validatedGeo,
        locationSource: 'gps',
        capturedAt,
      },
      lowAccuracy: accuracyM !== undefined && accuracyM > MAX_PREFERRED_ACCURACY_M,
    };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Unable to determine your GPS location.',
    };
  }
}

/** Validates and builds a manual pin location (`locationSource: 'manual'`). */
export function buildManualLocation(
  lat: number,
  lng: number,
  capturedAt = new Date().toISOString(),
): CapturedLocation {
  const validated = Geo.parse({ lat, lng });
  return {
    ...validated,
    locationSource: 'manual',
    capturedAt,
  };
}

/** Parses decimal lat/lng strings and validates them against shared `Geo`. */
export function parseCoordinateInput(
  latText: string,
  lngText: string,
): { ok: true; lat: number; lng: number } | { ok: false; message: string } {
  const lat = Number(latText.trim());
  const lng = Number(lngText.trim());
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { ok: false, message: 'Enter valid numeric latitude and longitude.' };
  }
  const parsed = Geo.safeParse({ lat, lng });
  if (!parsed.success) {
    return { ok: false, message: 'Latitude must be -90 to 90 and longitude -180 to 180.' };
  }
  return { ok: true, lat: parsed.data.lat, lng: parsed.data.lng };
}
