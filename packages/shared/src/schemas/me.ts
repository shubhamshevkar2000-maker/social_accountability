import { z } from 'zod';
import { UserRole } from '../enums/index.js';

/** Ward/department scope returned inside MeRes (docs/03 DB-005, API-002). */
export const StaffScopeRes = z.object({
  wardId: z.uuid().nullable(),
  departmentId: z.uuid().nullable(),
});
export type StaffScopeRes = z.infer<typeof StaffScopeRes>;

/** Response payload for API-002 GET /me and API-003 PATCH /me (docs/03 §4). */
export const MeRes = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  role: UserRole,
  isModerator: z.boolean(),
  locale: z.string(),
  consentAcceptedAt: z.iso.datetime().nullable(),
  consentVersion: z.string().nullable(),
  scopes: z.array(StaffScopeRes),
});
export type MeRes = z.infer<typeof MeRes>;

/** Request payload for API-003 PATCH /me (docs/03 §4; sets consent_accepted_at server-side). */
export const PatchMeReq = z
  .object({
    displayName: z.string().trim().min(1).max(40).optional(),
    locale: z.string().trim().min(2).max(16).optional(),
    consentVersion: z.string().trim().min(1).max(32).optional(),
  })
  .refine(
    (v) =>
      v.displayName !== undefined ||
      v.locale !== undefined ||
      v.consentVersion !== undefined,
    { error: 'At least one field must be provided' },
  );
export type PatchMeReq = z.infer<typeof PatchMeReq>;
