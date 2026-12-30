import type { UserRole } from '@civicpulse/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import type { DatabaseClient } from '../db/index.js';
import { staffAssignments, users } from '../db/schema.js';
import { AppError } from './errorHandler.js';

/** Ward/department scope row loaded strictly from `staff_assignments` (DB-005). */
export interface StaffScope {
  readonly wardId: string | null;
  readonly departmentId: string | null;
}

/** Authenticated user loaded from Postgres on every request (never from JWT claims). */
export interface AuthUser {
  readonly id: string;
  readonly displayName: string | null;
  readonly role: UserRole;
  readonly isModerator: boolean;
  readonly isSuspended: boolean;
  readonly consentAcceptedAt: Date | null;
  readonly consentVersion: string | null;
  readonly locale: string;
  readonly createdAt: Date;
  readonly scopes: readonly StaffScope[];
}

export interface VerifiedJwtIdentity {
  readonly sub: string;
}

export type TokenVerifier = (token: string) => Promise<VerifiedJwtIdentity>;
export type AuthUserLoader = (userId: string) => Promise<AuthUser | null>;

export interface AuthPluginOptions {
  supabaseUrl?: string;
  db?: DatabaseClient;
  verifyToken?: TokenVerifier;
  loadUser?: AuthUserLoader;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

const UuidSchema = z.uuid();

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Extracts Bearer token from Authorization header. Returns null if header absent. */
export function extractBearerToken(header: string | undefined): string | null {
  if (header === undefined) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match || !match[1]) {
    throw AppError.unauthorized('Invalid authorization header', 'INVALID_TOKEN');
  }
  return match[1];
}

/**
 * Verifies Supabase JWTs against `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`.
 * Only the `sub` claim is returned; role and jurisdiction claims are ignored (AGENTS.md §4.4).
 */
export function createSupabaseJwtVerifier(supabaseUrl: string): TokenVerifier {
  const baseUrl = normalizeBaseUrl(supabaseUrl);
  const jwks = createRemoteJWKSet(new URL(`${baseUrl}/auth/v1/.well-known/jwks.json`));
  const issuer = `${baseUrl}/auth/v1`;

  return async (token: string): Promise<VerifiedJwtIdentity> => {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience: 'authenticated',
      });
      const sub = UuidSchema.safeParse(payload.sub);
      if (!sub.success) {
        throw AppError.unauthorized('Invalid token subject', 'INVALID_TOKEN');
      }
      return { sub: sub.data };
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      throw AppError.unauthorized('Invalid or expired token', 'INVALID_TOKEN');
    }
  };
}

/** Loads authoritative user profile, role, moderator flag, consent, and scopes from Postgres. */
export function createDbAuthUserLoader(db: DatabaseClient): AuthUserLoader {
  return async (userId: string): Promise<AuthUser | null> => {
    const [userRow] = await db.db
      .select({
        id: users.id,
        displayName: users.displayName,
        role: users.role,
        isModerator: users.isModerator,
        isSuspended: users.isSuspended,
        consentAcceptedAt: users.consentAcceptedAt,
        consentVersion: users.consentVersion,
        locale: users.locale,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!userRow) {
      return null;
    }

    const assignmentRows = await db.db
      .select({
        wardId: staffAssignments.wardId,
        departmentId: staffAssignments.departmentId,
      })
      .from(staffAssignments)
      .where(eq(staffAssignments.userId, userId));

    return {
      id: userRow.id,
      displayName: userRow.displayName,
      role: userRow.role,
      isModerator: userRow.isModerator,
      isSuspended: userRow.isSuspended,
      consentAcceptedAt: userRow.consentAcceptedAt,
      consentVersion: userRow.consentVersion,
      locale: userRow.locale,
      createdAt: userRow.createdAt,
      scopes: assignmentRows,
    };
  };
}

const AUTH_CHECKED = Symbol('civicpulse.authChecked');

type AuthenticatedRequest = FastifyRequest & {
  [AUTH_CHECKED]?: boolean;
};

/** Resolves and attaches `request.authUser` once per request. */
export interface AuthContext {
  authenticateOptional(request: FastifyRequest): Promise<void>;
  authenticateRequired(request: FastifyRequest): Promise<void>;
}

/** Registers Fastify auth decoration and returns reusable auth preHandler helpers. */
export function registerAuth(app: FastifyInstance, options: AuthPluginOptions): AuthContext {
  app.decorateRequest('authUser', null);

  const verifyToken =
    options.verifyToken ??
    (options.supabaseUrl ? createSupabaseJwtVerifier(options.supabaseUrl) : null);
  const loadUser =
    options.loadUser ?? (options.db ? createDbAuthUserLoader(options.db) : null);

  async function resolveAuth(request: FastifyRequest, required: boolean): Promise<void> {
    const authReq = request as AuthenticatedRequest;
    const token = extractBearerToken(request.headers.authorization);

    if (token === null) {
      request.authUser = null;
      authReq[AUTH_CHECKED] = true;
      if (required) {
        throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
      }
      return;
    }

    if (authReq[AUTH_CHECKED] && request.authUser !== null) {
      return;
    }

    if (!verifyToken || !loadUser) {
      throw AppError.serviceUnavailable('Authentication service not configured', 'AUTH_UNAVAILABLE');
    }

    const identity = await verifyToken(token);
    const subResult = UuidSchema.safeParse(identity.sub);
    if (!subResult.success) {
      throw AppError.unauthorized('Invalid token subject', 'INVALID_TOKEN');
    }

    const user = await loadUser(subResult.data);
    if (!user) {
      throw AppError.unauthorized('User account not found', 'INVALID_TOKEN');
    }

    if (user.isSuspended) {
      throw AppError.forbidden('Account is suspended', 'ACCOUNT_SUSPENDED');
    }

    request.authUser = user;
    authReq[AUTH_CHECKED] = true;
  }

  return {
    authenticateOptional: (request: FastifyRequest) => resolveAuth(request, false),
    authenticateRequired: (request: FastifyRequest) => resolveAuth(request, true),
  };
}
