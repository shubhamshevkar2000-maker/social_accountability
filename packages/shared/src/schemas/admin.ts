import { z } from 'zod';
import { UserRole } from '../enums/index.js';

/** Ward/department scope pair for staff assignments (docs/03 DB-005, §3). */
export const StaffAssignmentInput = z
  .object({
    wardId: z.uuid().nullable(),
    departmentId: z.uuid().nullable(),
  })
  .refine((v) => v.wardId !== null || v.departmentId !== null, {
    error: 'At least one of wardId or departmentId must be provided',
  });
export type StaffAssignmentInput = z.infer<typeof StaffAssignmentInput>;

/** Request body for API-034 PATCH /admin/staff/:id (docs/03 §3). */
export const UpdateStaffReq = z.object({
  role: UserRole.optional(),
  isModerator: z.boolean().optional(),
  isSuspended: z.boolean().optional(),
  assignments: z.array(StaffAssignmentInput).optional(),
});
export type UpdateStaffReq = z.infer<typeof UpdateStaffReq>;
