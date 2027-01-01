export const WEB_APP_NAME = '@civicpulse/web' as const;
export {
  canAccessAdmin,
  canAccessAnalytics,
  canAccessModeration,
  canAccessOfficerQueue,
  evaluatePortalAccess,
  formatRoleLabel,
} from './auth.js';
export { getNavItemsForProfile, type NavItem } from './nav.js';
export { ApiClientError, fetchMe } from './api.js';
