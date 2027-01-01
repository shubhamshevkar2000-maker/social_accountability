import { z } from 'zod';
import { Category, UserRole } from '../enums/index.js';
import { createPageSchema } from './common.js';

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

/** Request body for API-029 POST /admin/staff (docs/03 §4, FR-024). */
export const InviteStaffReq = z
  .object({
    email: z.email(),
    displayName: z.string().trim().min(1).max(40).optional(),
    role: UserRole,
    isModerator: z.boolean().default(false),
    assignments: z.array(StaffAssignmentInput).default([]),
  })
  .refine((v) => v.role !== 'citizen' || v.isModerator, {
    error: 'Invited account must have a staff role or moderator flag enabled',
    path: ['role'],
  });
export type InviteStaffReq = z.infer<typeof InviteStaffReq>;

/** Staff row returned by API-029, API-033, and API-034 (no email/phone). */
export const AdminStaffItem = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  role: UserRole,
  isModerator: z.boolean(),
  isSuspended: z.boolean(),
  assignments: z.array(
    z.object({
      wardId: z.uuid().nullable(),
      departmentId: z.uuid().nullable(),
    }),
  ),
  createdAt: z.iso.datetime(),
});
export type AdminStaffItem = z.infer<typeof AdminStaffItem>;

/** Cursor-paginated response for API-033 GET /admin/staff. */
export const AdminStaffPage = createPageSchema(AdminStaffItem);
export type AdminStaffPage = z.infer<typeof AdminStaffPage>;

/** Request body for API-034 PATCH /admin/staff/:id (docs/03 §3). */
export const UpdateStaffReq = z.object({
  role: UserRole.optional(),
  isModerator: z.boolean().optional(),
  isSuspended: z.boolean().optional(),
  assignments: z.array(StaffAssignmentInput).optional(),
});
export type UpdateStaffReq = z.infer<typeof UpdateStaffReq>;

/** Request body for API-030 PUT /admin/routing-rules (docs/03 §4). */
export const UpsertRoutingRuleReq = z.object({
  wardId: z.uuid(),
  category: Category,
  departmentId: z.uuid(),
});
export type UpsertRoutingRuleReq = z.infer<typeof UpsertRoutingRuleReq>;

/** Read-only ward summary returned by API-037 (wards are migration-managed in v1.0). */
export const AdminWardOption = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  isPlaceholder: z.boolean(),
});
export type AdminWardOption = z.infer<typeof AdminWardOption>;

/** Read-only department summary returned by API-037 (departments are migration-managed in v1.0). */
export const AdminDepartmentOption = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  isActive: z.boolean(),
});
export type AdminDepartmentOption = z.infer<typeof AdminDepartmentOption>;

/** Routing rule row returned by API-030 and API-037. */
export const RoutingRuleItem = z.object({
  wardId: z.uuid(),
  wardName: z.string(),
  category: Category,
  departmentId: z.uuid(),
  departmentCode: z.string(),
  departmentName: z.string(),
});
export type RoutingRuleItem = z.infer<typeof RoutingRuleItem>;

/** Response payload for API-037 GET /admin/routing-rules. */
export const AdminRoutingConfigRes = z.object({
  wards: z.array(AdminWardOption),
  departments: z.array(AdminDepartmentOption),
  rules: z.array(RoutingRuleItem),
});
export type AdminRoutingConfigRes = z.infer<typeof AdminRoutingConfigRes>;
