import type { UserRole } from '@civicpulse/shared';
import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { AuthContext, AuthUser } from './auth.js';
import { AppError } from './errorHandler.js';

/** Minimal issue fields required to enforce jurisdiction and ownership scope. */
export interface ScopedIssue {
  readonly wardId: string | null;
  readonly departmentId: string | null;
  readonly assignedTo?: string | null;
}

export interface IssueScopeOptions {
  /** Whether `dept_head` may access unrouted (`departmentId === null`) issues (default: true). */
  allowUnrouted?: boolean;
  /** Whether `field_staff` may access an issue assigned to them (default: true). */
  allowAssigned?: boolean;
}

function getAuthenticatedUser(request: FastifyRequest): AuthUser {
  const user = request.authUser;
  if (!user) {
    throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
  }
  if (user.isSuspended) {
    throw AppError.forbidden('Account is suspended', 'ACCOUNT_SUSPENDED');
  }
  return user;
}

/**
 * Checks whether `user` is authorised to access `issue` under docs/02 §7 RBAC rules:
 * - `super_admin`: all issues (including unrouted).
 * - `ward_officer`: matching `wardId` AND (`assignment.departmentId === null` or matching `departmentId`). Cannot access unrouted issues.
 * - `dept_head`: matching `departmentId` (within assigned `wardId`, or all wards if `assignment.wardId === null`),
 *   plus unrouted issues (`issue.departmentId === null`) within their ward scope when `allowUnrouted !== false`.
 * - `field_staff`: only issues assigned to `user.id` when `allowAssigned !== false`. Cannot access unrouted issues.
 * - `citizen`: never in staff scope.
 */
export function isIssueInScope(
  user: AuthUser,
  issue: ScopedIssue,
  options: IssueScopeOptions = {},
): boolean {
  if (user.isSuspended) {
    return false;
  }

  const allowUnrouted = options.allowUnrouted ?? true;
  const allowAssigned = options.allowAssigned ?? true;

  if (user.role === 'super_admin') {
    return true;
  }

  if (user.role === 'field_staff') {
    if (!allowAssigned || issue.departmentId === null) {
      return false;
    }
    return issue.assignedTo !== null && issue.assignedTo !== undefined && issue.assignedTo === user.id;
  }

  if (user.role === 'ward_officer') {
    if (issue.wardId === null || issue.departmentId === null) {
      return false;
    }
    return user.scopes.some(
      (scope) =>
        scope.wardId === issue.wardId &&
        (scope.departmentId === null || scope.departmentId === issue.departmentId),
    );
  }

  if (user.role === 'dept_head') {
    if (issue.departmentId === null) {
      if (!allowUnrouted) {
        return false;
      }
      return user.scopes.some(
        (scope) =>
          scope.wardId === null || (issue.wardId !== null && scope.wardId === issue.wardId),
      );
    }

    return user.scopes.some(
      (scope) =>
        (scope.wardId === null || scope.wardId === issue.wardId) &&
        (scope.departmentId === null || scope.departmentId === issue.departmentId),
    );
  }

  return false;
}

/**
 * Throws 404 (NOT 403) when an issue is outside the staff user's scope to prevent
 * resource enumeration (docs/02 §7).
 */
export function assertIssueInScope(
  user: AuthUser,
  issue: ScopedIssue,
  options: IssueScopeOptions = {},
): void {
  if (!isIssueInScope(user, issue, options)) {
    throw AppError.notFound('Issue not found', 'NOT_FOUND');
  }
}

/** Creates reusable Fastify `preHandler` guards wired to the server's AuthContext. */
export function createRbacGuards(auth: AuthContext) {
  const requireAuth: preHandlerHookHandler = async (request) => {
    await auth.authenticateRequired(request);
  };

  const optionalAuth: preHandlerHookHandler = async (request) => {
    await auth.authenticateOptional(request);
  };

  const requireRole = (...roles: readonly UserRole[]): preHandlerHookHandler => {
    const allowed = new Set<UserRole>(roles);
    return async (request) => {
      await auth.authenticateRequired(request);
      const user = getAuthenticatedUser(request);
      if (!allowed.has(user.role)) {
        throw AppError.forbidden('Insufficient role permissions', 'FORBIDDEN');
      }
    };
  };

  const requireModerator: preHandlerHookHandler = async (request) => {
    await auth.authenticateRequired(request);
    const user = getAuthenticatedUser(request);
    if (!user.isModerator && user.role !== 'super_admin') {
      throw AppError.forbidden('Moderator permissions required', 'FORBIDDEN');
    }
  };

  const requireConsent: preHandlerHookHandler = async (request) => {
    await auth.authenticateRequired(request);
    const user = getAuthenticatedUser(request);
    if (user.consentAcceptedAt === null) {
      throw AppError.unprocessable(
        'Consent must be accepted before performing this action',
        'CONSENT_REQUIRED',
      );
    }
  };

  return {
    requireAuth,
    optionalAuth,
    requireRole,
    requireModerator,
    requireConsent,
  };
}

export type RbacGuards = ReturnType<typeof createRbacGuards>;
