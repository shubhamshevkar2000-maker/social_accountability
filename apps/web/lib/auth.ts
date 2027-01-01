import type { MeRes, UserRole } from '@civicpulse/shared';

const OFFICER_ROLES: ReadonlySet<UserRole> = new Set<UserRole>([
  'ward_officer',
  'dept_head',
  'super_admin',
]);

export type PortalDenialReason = 'citizen_refused' | 'field_staff_v1_1';

export type PortalAccessResult =
  | { readonly allowed: true; readonly defaultRoute: '/issues' | '/moderation' }
  | { readonly allowed: false; readonly reason: PortalDenialReason; readonly message: string };

/** True for ward officers, department heads, and super admins (docs/02 §7). */
export function canAccessOfficerQueue(profile: MeRes): boolean {
  return OFFICER_ROLES.has(profile.role);
}

/** True for ward officers, department heads, and super admins (docs/02 §7). */
export function canAccessAnalytics(profile: MeRes): boolean {
  return OFFICER_ROLES.has(profile.role);
}

/** True for any user with `isModerator = true` or `super_admin` (docs/02 §7). */
export function canAccessModeration(profile: MeRes): boolean {
  return profile.isModerator || profile.role === 'super_admin';
}

/** True for `super_admin` only (docs/02 §7, API-029/030/033/034). */
export function canAccessAdmin(profile: MeRes): boolean {
  return profile.role === 'super_admin';
}

/**
 * Authoritative access check for the Officer Web Portal (FR-019).
 * Refuses standard `citizen` accounts (non-moderators) and `field_staff` (Field PWA is v1.1-Pilot).
 */
export function evaluatePortalAccess(profile: MeRes): PortalAccessResult {
  if (canAccessOfficerQueue(profile)) {
    return { allowed: true, defaultRoute: '/issues' };
  }
  if (canAccessModeration(profile)) {
    return { allowed: true, defaultRoute: '/moderation' };
  }
  if (profile.role === 'field_staff') {
    return {
      allowed: false,
      reason: 'field_staff_v1_1',
      message:
        'Field worker web access is planned for v1.1-Pilot. Contact your ward officer or administrator for assistance.',
    };
  }
  return {
    allowed: false,
    reason: 'citizen_refused',
    message:
      'Access denied. This portal is restricted to authorized CivicPulse staff accounts. Please use the CivicPulse mobile app to report or track civic issues.',
  };
}

export function formatRoleLabel(role: UserRole, isModerator: boolean): string {
  const base: Record<UserRole, string> = {
    citizen: 'Citizen',
    field_staff: 'Field Staff',
    ward_officer: 'Ward Officer',
    dept_head: 'Department Head',
    super_admin: 'Super Admin',
  };
  return isModerator && role !== 'super_admin' ? `${base[role]} · Moderator` : base[role];
}
