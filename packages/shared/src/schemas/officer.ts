import { z } from 'zod';
import {
  Category,
  LocationSource,
  ModerationAction,
  OfficerStatusTarget,
} from '../enums/index.js';
import { Geo } from './common.js';

/** Request body for API-023 POST /officer/issues/:id/resolution (docs/03 §3). */
export const ResolutionReq = z
  .object({
    uploadId: z.uuid(),
    note: z.string().trim().min(5).max(500),
    location: Geo,
    locationSource: LocationSource,
    capturedAt: z.iso.datetime(),
  })
  .refine((v) => v.locationSource === 'gps' || v.note.length >= 10, {
    error: 'Mandatory note (min 10 chars) required when locationSource is manual',
    path: ['note'],
  });
export type ResolutionReq = z.infer<typeof ResolutionReq>;

/** Request body for API-022 POST /officer/issues/:id/status (docs/03 §3). */
export const StatusReq = z.object({
  to: OfficerStatusTarget,
  note: z.string().max(500).optional(),
});
export type StatusReq = z.infer<typeof StatusReq>;

/** Request body for API-021 POST /officer/issues/:id/assign (docs/03 §3). */
export const AssignReq = z
  .object({
    assigneeId: z.uuid().optional(),
    departmentId: z.uuid().optional(),
    reason: z.string().max(300).optional(),
  })
  .refine((v) => Boolean(v.assigneeId || v.departmentId), {
    error: 'Either assigneeId or departmentId must be provided',
  });
export type AssignReq = z.infer<typeof AssignReq>;

/** Request body for API-028 POST /moderation/issues/:id/decision (docs/03 §3). */
export const DecisionReq = z.object({
  action: ModerationAction,
  reason: z.string().max(300).optional(),
  category: Category.optional(),
});
export type DecisionReq = z.infer<typeof DecisionReq>;
