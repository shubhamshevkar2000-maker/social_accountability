import type {
  AdminDepartmentOption,
  AdminWardOption,
  InviteStaffReq,
  UserRole,
} from '@civicpulse/shared';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type InviteValidationResult =
  | { readonly ok: true; readonly payload: InviteStaffReq }
  | { readonly ok: false; readonly error: string };

/** Client-side validator matching API-029 `InviteStaffReq`. */
export function validateInviteStaffDraft(input: {
  readonly email: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly isModerator: boolean;
  readonly wardId: string;
  readonly departmentId: string;
}): InviteValidationResult {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return { ok: false, error: 'Enter a valid email address for the staff invitation.' };
  }

  const displayName = input.displayName.trim();
  if (displayName.length > 40) {
    return { ok: false, error: 'Display name must be 40 characters or fewer.' };
  }

  if (input.role === 'citizen' && !input.isModerator) {
    return {
      ok: false,
      error: 'Select a staff role or enable Moderator access before inviting.',
    };
  }

  const wardId = input.wardId.trim() || null;
  const departmentId = input.departmentId.trim() || null;
  const assignments = wardId !== null || departmentId !== null ? [{ wardId, departmentId }] : [];

  return {
    ok: true,
    payload: {
      email,
      ...(displayName ? { displayName } : {}),
      role: input.role,
      isModerator: input.isModerator,
      assignments,
    },
  };
}

/** Formats a `(wardId, departmentId)` scope pair using read-only catalog labels. */
export function formatScopeSummary(
  assignment: { readonly wardId: string | null; readonly departmentId: string | null },
  wards: readonly AdminWardOption[],
  departments: readonly AdminDepartmentOption[],
): string {
  const wardLabel = assignment.wardId
    ? (wards.find((w) => w.id === assignment.wardId)?.name ?? assignment.wardId.slice(0, 8))
    : 'All wards';
  const deptLabel = assignment.departmentId
    ? (departments.find((d) => d.id === assignment.departmentId)?.name ??
      assignment.departmentId.slice(0, 8))
    : 'All departments';
  return `${wardLabel} · ${deptLabel}`;
}
