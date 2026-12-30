import { randomUUID } from 'node:crypto';
import { SignUploadReq, type SignUploadRes } from '@civicpulse/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { DatabaseClient } from '../db/index.js';
import { issues, uploadIntents } from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { assertIssueInScope, type RbacGuards, type ScopedIssue } from '../plugins/rbac.js';
import { buildUploadObjectPath, type StorageClient } from '../services/storage.js';

export interface UploadService {
  signUpload(user: AuthUser, req: SignUploadReq): Promise<SignUploadRes>;
}

export interface UploadRouteDeps {
  guards: RbacGuards;
  service: UploadService;
}

export interface UploadServiceDeps {
  db: DatabaseClient;
  storage: StorageClient;
  findIssueById?: (issueId: string) => Promise<ScopedIssue | null>;
}

/**
 * Enforces API-005 purpose rules (docs/02 §7, docs/03 §4):
 * - `citizen`: `original` only in v1.0-MVP (`evidence` is v1.1-Pilot; `after` always forbidden).
 * - Staff (`field_staff`, `ward_officer`, `dept_head`, `super_admin`): `after` only with in-scope `issueId`.
 */
export function assertUploadPurposeAllowed(user: AuthUser, req: SignUploadReq): void {
  if (user.role === 'citizen') {
    if (req.purpose !== 'original') {
      throw AppError.forbidden(
        req.purpose === 'evidence'
          ? 'Community evidence uploads are not enabled in v1.0-MVP'
          : 'Citizens cannot sign resolution photos',
        'FORBIDDEN',
      );
    }
    return;
  }

  if (req.purpose !== 'after') {
    throw AppError.forbidden('Staff accounts may only sign after photos', 'FORBIDDEN');
  }
  if (!req.issueId) {
    throw AppError.badRequest('issueId is required when signing an after photo', undefined, 'MISSING_ISSUE_ID');
  }
}

/** Creates the DB + Supabase Storage implementation for API-005. */
export function createUploadService(deps: UploadServiceDeps): UploadService {
  const findIssueById =
    deps.findIssueById ??
    (async (issueId: string): Promise<ScopedIssue | null> => {
      const [row] = await deps.db.db
        .select({
          wardId: issues.wardId,
          departmentId: issues.departmentId,
          assignedTo: issues.assignedTo,
        })
        .from(issues)
        .where(eq(issues.id, issueId))
        .limit(1);
      return row ?? null;
    });

  return {
    async signUpload(user: AuthUser, req: SignUploadReq): Promise<SignUploadRes> {
      assertUploadPurposeAllowed(user, req);

      let scopedIssueId: string | null = null;
      if (req.purpose === 'after') {
        if (!req.issueId) {
          throw AppError.badRequest('issueId is required when signing an after photo', undefined, 'MISSING_ISSUE_ID');
        }
        const issue = await findIssueById(req.issueId);
        if (!issue) {
          throw AppError.notFound('Issue not found', 'NOT_FOUND');
        }
        assertIssueInScope(user, issue, { allowUnrouted: false, allowAssigned: true });
        scopedIssueId = req.issueId;
      }

      const uploadId = randomUUID();
      const objectPath = buildUploadObjectPath(req.purpose, user.id, uploadId);
      const signed = await deps.storage.createSignedUploadUrl(objectPath);

      await deps.db.db.insert(uploadIntents).values({
        id: uploadId,
        userId: user.id,
        issueId: scopedIssueId,
        objectPath: signed.path,
        purpose: req.purpose,
        expectedSizeBytes: req.sizeBytes,
        expiresAt: new Date(signed.expiresAt),
      });

      return {
        uploadId,
        signedUrl: signed.signedUrl,
        token: signed.token,
        path: signed.path,
        expiresAt: signed.expiresAt,
      };
    },
  };
}

/** Registers API-005: POST /api/v1/uploads/sign. */
export function registerUploadRoutes(app: FastifyInstance, deps: UploadRouteDeps): void {
  app.post('/uploads/sign', { preHandler: [deps.guards.requireAuth] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const body = SignUploadReq.parse(request.body ?? {});
    return deps.service.signUpload(user, body);
  });
}
