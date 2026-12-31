import type { CaptureSource, Category, Geo, LocationSource } from '@civicpulse/shared';

export interface CompressedPhoto {
  uri: string;
  width: number;
  height: number;
  sizeBytes: number;
  contentType: 'image/jpeg';
}

export interface CapturedLocation extends Geo {
  locationSource: LocationSource;
  capturedAt: string;
}

export interface ReportDraft {
  photo: CompressedPhoto;
  captureSource: CaptureSource;
  location: Geo;
  locationSource: LocationSource;
  capturedAt: string;
  description?: string;
  categoryHint?: Category;
}

export const CATEGORY_LABELS: Record<Category, string> = {
  pothole: 'Pothole',
  garbage: 'Garbage',
  open_manhole: 'Open manhole',
  exposed_wire: 'Exposed wire',
  streetlight: 'Streetlight',
  water_leak: 'Water leak',
  drainage: 'Drainage',
  fallen_tree: 'Fallen tree',
  encroachment: 'Encroachment',
  other: 'Other',
};
