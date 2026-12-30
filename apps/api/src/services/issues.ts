import { createHash } from 'node:crypto';
import type { CreateIssueReq, IssueDetail } from '@civicpulse/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { DatabaseClient } from '../db/index.js';
import {
  departments,
  issueEvidence,
  issues,
  issueStatusLogs,
  jobOutbox,
  uploadIntents,
} from '../db/schema.js';
import type { AuthUser } from '../plugins/auth.js';
import { AppError } from '../plugins/errorHandler.js';
import { assertReportRateLimit } from '../plugins/ratelimit.js';
import {
  claimUploadIntent,
  PRIVATE_MEDIA_BUCKET,
  type StorageClient,
} from './storage.js';

export interface CreateIssueResult {
  readonly created: boolean;
  readonly issue: IssueDetail;
}

export interface IssueService {
  createIssue(
    user: AuthUser,
    idempotencyKey: string,
    req: CreateIssueReq,
    requestId: string,
  ): Promise<CreateIssueResult>;
}

export interface IssueServiceDeps {
  db: DatabaseClient;
  storage: StorageClient;
}

const SIGNED_READ_TTL_SECONDS = 300;

function roundCoord5(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}

/** Deterministic SHA-256 hash over normalized CreateIssueReq fields (FR-008). */
export function computeIssueRequestHash(req: CreateIssueReq): string {
  const normalized = JSON.stringify({
    uploadId: req.uploadId,
    description: req.description ?? null,
    categoryHint: req.categoryHint ?? null,
    location: {
      lat: req.location.lat,
      lng: req.location.lng,
      accuracyM: req.location.accuracyM ?? null,
    },
    locationSource: req.locationSource,
    capturedAt: new Date(req.capturedAt).toISOString(),
    captureSource: req.captureSource,
  });
  return createHash('sha256').update(normalized).digest('hex');
}

interface TxIssuePayload {
  readonly created: boolean;
  readonly id: string;
  readonly category: IssueDetail['category'];
  readonly summary: string | null;
  readonly description: string | null;
  readonly lat: number;
  readonly lng: number;
  readonly accuracyM: number | null;
  readonly verificationStatus: IssueDetail['verificationStatus'];
  readonly status: IssueDetail['status'];
  readonly severity: number | null;
  readonly confirmationCount: number;
  readonly affectedCount: number;
  readonly fromGallery: boolean;
  readonly rejectionReason: string | null;
  readonly appealedAt: Date | null;
  readonly appealReason: string | null;
  readonly departmentName: string | null;
  readonly createdAt: Date;
  readonly objectPath: string | null;
}

/** Creates the Postgres + Storage implementation for API-006 (zero Redis / AI dependency). */
export function createIssueService(deps: IssueServiceDeps): IssueService {
  return {
    async createIssue(
      user: AuthUser,
      idempotencyKey: string,
      req: CreateIssueReq,
      requestId: string,
    ): Promise<CreateIssueResult> {
      const requestHash = computeIssueRequestHash(req);
      const lockKey = `${user.id}:${idempotencyKey}`;

      const txResult = await deps.db.db.transaction(async (tx): Promise<TxIssuePayload> => {
        // Serialize concurrent retries with the same (reporter_id, idempotency_key).
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

        const [existing] = await tx
          .select({
            id: issues.id,
            requestHash: issues.requestHash,
            category: issues.category,
            summary: issues.summary,
            description: issues.description,
            lat: sql<number>`ST_Y(${issues.location}::geometry)`,
            lng: sql<number>`ST_X(${issues.location}::geometry)`,
            gpsAccuracyM: issues.gpsAccuracyM,
            verificationStatus: issues.verificationStatus,
            status: issues.status,
            severity: issues.severity,
            confirmationCount: issues.confirmationCount,
            affectedCount: issues.affectedCount,
            rejectionReason: issues.rejectionReason,
            appealedAt: issues.appealedAt,
            appealReason: issues.appealReason,
            departmentId: issues.departmentId,
            createdAt: issues.createdAt,
          })
          .from(issues)
          .where(
            and(
              eq(issues.reporterId, user.id),
              eq(issues.idempotencyKey, idempotencyKey),
            ),
          )
          .limit(1);

        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw AppError.conflict(
              'Idempotency-Key already used with a different request payload',
              'IDEMPOTENCY_CONFLICT',
            );
          }

          const [evidence] = await tx
            .select({
              objectPath: issueEvidence.objectPath,
              captureSource: issueEvidence.captureSource,
            })
            .from(issueEvidence)
            .where(
              and(
                eq(issueEvidence.issueId, existing.id),
                eq(issueEvidence.kind, 'original'),
              ),
            )
            .limit(1);

          let departmentName: string | null = null;
          if (existing.departmentId) {
            const [dept] = await tx
              .select({ name: departments.name })
              .from(departments)
              .where(eq(departments.id, existing.departmentId))
              .limit(1);
            departmentName = dept?.name ?? null;
          }

          return {
            created: false,
            id: existing.id,
            category: existing.category,
            summary: existing.summary,
            description: existing.description,
            lat: Number(existing.lat),
            lng: Number(existing.lng),
            accuracyM: existing.gpsAccuracyM,
            verificationStatus: existing.verificationStatus,
            status: existing.status,
            severity: existing.severity,
            confirmationCount: existing.confirmationCount,
            affectedCount: existing.affectedCount,
            fromGallery: evidence?.captureSource === 'gallery',
            rejectionReason: existing.rejectionReason,
            appealedAt: existing.appealedAt,
            appealReason: existing.appealReason,
            departmentName,
            createdAt: existing.createdAt,
            objectPath: evidence?.objectPath ?? null,
          };
        }

        // Enforce report quotas only for new issues (after idempotency replay check).
        await assertReportRateLimit(tx, user);

        // Pre-check upload intent before calling Storage HEAD (avoid consuming on failed upload check).
        const [intent] = await tx
          .select()
          .from(uploadIntents)
          .where(eq(uploadIntents.id, req.uploadId))
          .limit(1);

        if (!intent) {
          throw AppError.notFound('Upload intent not found', 'UPLOAD_INTENT_NOT_FOUND');
        }
        if (intent.userId !== user.id) {
          throw AppError.forbidden('Upload intent belongs to another user', 'FORBIDDEN');
        }
        if (intent.purpose !== 'original') {
          throw AppError.unprocessable('Upload intent purpose mismatch', 'INVALID_UPLOAD_PURPOSE');
        }
        if (intent.consumedAt !== null) {
          throw AppError.conflict('Upload intent already consumed', 'UPLOAD_INTENT_CONSUMED');
        }
        if (intent.expiresAt.getTime() <= Date.now()) {
          throw AppError.unprocessable('Upload intent expired', 'UPLOAD_INTENT_EXPIRED');
        }

        await deps.storage.verifyUploadedObject(
          intent.objectPath,
          intent.expectedSizeBytes,
          'image/jpeg',
        );

        const claimed = await claimUploadIntent(tx, {
          uploadId: req.uploadId,
          userId: user.id,
          purpose: 'original',
        });

        // Synchronous PostGIS ward lookup (lng, lat order).
        const wardLookup = await tx.execute<{ id: string }>(sql`
          SELECT id
          FROM wards
          WHERE ST_Covers(
            boundary,
            ST_SetSRID(ST_MakePoint(${req.location.lng}, ${req.location.lat}), 4326)::geography
          )
          LIMIT 1
        `);
        const wardRow = Array.isArray(wardLookup) ? wardLookup[0] : undefined;
        const wardId = wardRow?.id ?? null;

        const pointExpr = sql`ST_SetSRID(ST_MakePoint(${req.location.lng}, ${req.location.lat}), 4326)::geography`;
        const capturedAt = new Date(req.capturedAt);

        const [insertedIssue] = await tx
          .insert(issues)
          .values({
            reporterId: user.id,
            idempotencyKey,
            requestHash,
            description: req.description ?? null,
            categoryHint: req.categoryHint ?? null,
            location: pointExpr,
            gpsAccuracyM: req.location.accuracyM ?? null,
            locationSource: req.locationSource,
            capturedAt,
            wardId,
            verificationStatus: 'pending_verification',
            status: 'open',
          })
          .returning({
            id: issues.id,
            category: issues.category,
            summary: issues.summary,
            description: issues.description,
            gpsAccuracyM: issues.gpsAccuracyM,
            verificationStatus: issues.verificationStatus,
            status: issues.status,
            severity: issues.severity,
            confirmationCount: issues.confirmationCount,
            affectedCount: issues.affectedCount,
            rejectionReason: issues.rejectionReason,
            appealedAt: issues.appealedAt,
            appealReason: issues.appealReason,
            createdAt: issues.createdAt,
          });

        if (!insertedIssue) {
          throw AppError.serviceUnavailable('Failed to create issue', 'ISSUE_CREATE_FAILED');
        }

        const [insertedEvidence] = await tx
          .insert(issueEvidence)
          .values({
            issueId: insertedIssue.id,
            uploaderId: user.id,
            kind: 'original',
            objectPath: claimed.objectPath,
            captureSource: req.captureSource,
            location: pointExpr,
            locationSource: req.locationSource,
            capturedAt,
          })
          .returning({ id: issueEvidence.id });

        if (!insertedEvidence) {
          throw AppError.serviceUnavailable('Failed to record issue evidence', 'ISSUE_CREATE_FAILED');
        }

        await tx.insert(issueStatusLogs).values({
          issueId: insertedIssue.id,
          actorId: user.id,
          actorType: 'citizen',
          fromStatus: null,
          toStatus: 'open',
          publicNote: 'Issue reported',
        });

        await tx.insert(jobOutbox).values({
          jobType: 'analyze_issue',
          payload: {
            issueId: insertedIssue.id,
            evidenceId: insertedEvidence.id,
            requestId,
          },
          status: 'pending',
        });

        return {
          created: true,
          id: insertedIssue.id,
          category: insertedIssue.category,
          summary: insertedIssue.summary,
          description: insertedIssue.description,
          lat: req.location.lat,
          lng: req.location.lng,
          accuracyM: insertedIssue.gpsAccuracyM,
          verificationStatus: insertedIssue.verificationStatus,
          status: insertedIssue.status,
          severity: insertedIssue.severity,
          confirmationCount: insertedIssue.confirmationCount,
          affectedCount: insertedIssue.affectedCount,
          fromGallery: req.captureSource === 'gallery',
          rejectionReason: insertedIssue.rejectionReason,
          appealedAt: insertedIssue.appealedAt,
          appealReason: insertedIssue.appealReason,
          departmentName: null,
          createdAt: insertedIssue.createdAt,
          objectPath: claimed.objectPath,
        };
      });

      // Sign reporter's private original URL outside the DB transaction / advisory lock.
      const mediaUrl = txResult.objectPath
        ? await deps.storage.createSignedReadUrl(
            PRIVATE_MEDIA_BUCKET,
            txResult.objectPath,
            SIGNED_READ_TTL_SECONDS,
          )
        : null;

      const issue: IssueDetail = {
        id: txResult.id,
        category: txResult.category,
        summary: txResult.summary,
        thumbnailUrl: mediaUrl,
        location: {
          lat: roundCoord5(txResult.lat),
          lng: roundCoord5(txResult.lng),
          ...(txResult.accuracyM !== null ? { accuracyM: txResult.accuracyM } : {}),
        },
        distanceM: null,
        verificationStatus: txResult.verificationStatus,
        status: txResult.status,
        severity: txResult.severity,
        confirmationCount: txResult.confirmationCount,
        affectedCount: txResult.affectedCount,
        fromGallery: txResult.fromGallery,
        createdAt: txResult.createdAt.toISOString(),
        description: txResult.description,
        reporterName: user.displayName ?? 'Resident',
        isMine: true,
        myReactions: [],
        rejectionReason: txResult.rejectionReason,
        appealedAt: txResult.appealedAt ? txResult.appealedAt.toISOString() : null,
        appealReason: txResult.appealReason,
        canAppeal: false,
        departmentName: txResult.departmentName,
        media: mediaUrl
          ? [
              {
                url: mediaUrl,
                kind: 'original',
                blurred: false,
                placeholder: null,
              },
            ]
          : [],
      };

      return { created: txResult.created, issue };
    },
  };
}
