import { z } from 'zod';

/** Geographic coordinate in WGS84 (docs/03 §3). */
export const Geo = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().nonnegative().optional(),
});
export type Geo = z.infer<typeof Geo>;

/** Standard API error detail body (docs/03 §2). */
export const ApiErrorBody = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
  requestId: z.string(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;

/** Standard API error envelope (docs/03 §2). */
export const ApiError = z.object({
  error: ApiErrorBody,
});
export type ApiError = z.infer<typeof ApiError>;

/** Standard cursor pagination query parameters (docs/03 §2). */
export const CursorQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type CursorQuery = z.infer<typeof CursorQuery>;

/** Decoded cursor payload shapes for API-007 feed sorts (docs/03 §6). */
export const RecentCursorPayload = z.object({
  sort: z.literal('recent'),
  createdAt: z.iso.datetime(),
  id: z.uuid(),
});
export type RecentCursorPayload = z.infer<typeof RecentCursorPayload>;

export const NearbyCursorPayload = z.object({
  sort: z.literal('nearby'),
  originLat: z.number().min(-90).max(90),
  originLng: z.number().min(-180).max(180),
  distanceM: z.number().nonnegative(),
  id: z.uuid(),
});
export type NearbyCursorPayload = z.infer<typeof NearbyCursorPayload>;

export const PriorityCursorPayload = z.object({
  sort: z.literal('priority'),
  asOf: z.iso.datetime(),
  score: z.number(),
  id: z.uuid(),
});
export type PriorityCursorPayload = z.infer<typeof PriorityCursorPayload>;

export const OfficerQueueCursorPayload = z.object({
  sort: z.literal('officer_queue'),
  isHazard: z.boolean(),
  createdAt: z.iso.datetime(),
  id: z.uuid(),
});
export type OfficerQueueCursorPayload = z.infer<typeof OfficerQueueCursorPayload>;

export const ModerationQueueCursorPayload = z.object({
  sort: z.literal('moderation_queue'),
  priority: z.number().int().min(1).max(10),
  createdAt: z.iso.datetime(),
  id: z.uuid(),
});
export type ModerationQueueCursorPayload = z.infer<typeof ModerationQueueCursorPayload>;

export const AdminStaffCursorPayload = z.object({
  sort: z.literal('admin_staff'),
  createdAt: z.iso.datetime(),
  id: z.uuid(),
});
export type AdminStaffCursorPayload = z.infer<typeof AdminStaffCursorPayload>;

export const CursorPayload = z.discriminatedUnion('sort', [
  RecentCursorPayload,
  NearbyCursorPayload,
  PriorityCursorPayload,
  OfficerQueueCursorPayload,
  ModerationQueueCursorPayload,
  AdminStaffCursorPayload,
]);
export type CursorPayload = z.infer<typeof CursorPayload>;

/** Factory for cursor-paginated list response envelopes (docs/03 §2). */
export function createPageSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
  });
}
