import type { MeRes } from '@civicpulse/shared';
import {
  canAccessAdmin,
  canAccessAnalytics,
  canAccessModeration,
  canAccessOfficerQueue,
} from '@/lib/auth';

export type NavIconKey = 'inbox' | 'chart' | 'shield' | 'settings';

export interface NavItem {
  readonly href: '/issues' | '/analytics' | '/moderation' | '/admin';
  readonly label: string;
  readonly icon: NavIconKey;
}

/** Returns role-aware navigation links matching the RBAC matrix in docs/02 §7. */
export function getNavItemsForProfile(profile: MeRes): NavItem[] {
  const items: NavItem[] = [];
  if (canAccessOfficerQueue(profile)) {
    items.push({ href: '/issues', label: 'Issue Queue', icon: 'inbox' });
  }
  if (canAccessAnalytics(profile)) {
    items.push({ href: '/analytics', label: 'Analytics', icon: 'chart' });
  }
  if (canAccessModeration(profile)) {
    items.push({ href: '/moderation', label: 'Moderation', icon: 'shield' });
  }
  if (canAccessAdmin(profile)) {
    items.push({ href: '/admin', label: 'Admin', icon: 'settings' });
  }
  return items;
}
