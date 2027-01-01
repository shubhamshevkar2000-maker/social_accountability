import { MAX_UPLOAD_SIZE_BYTES, type EvidenceKind } from '@civicpulse/shared';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DatabaseClient } from '../db/index.js';
import { uploadIntents } from '../db/schema.js';
import { AppError } from '../plugins/errorHandler.js';

/** Canonical private bucket for raw `object_path` and `blur_path` (docs/03 §1). */
export const PRIVATE_MEDIA_BUCKET = 'issue-media-private';

/** Canonical public bucket for approved stripped `public_path` (docs/03 §1). */
export const PUBLIC_MEDIA_BUCKET = 'issue-media-public';

/** Upload intents expire after 15 minutes. */
export const UPLOAD_INTENT_TTL_MS = 15 * 60 * 1000;

export interface SignedUploadResult {
  readonly signedUrl: string;
  readonly token: string;
  readonly path: string;
  readonly expiresAt: string;
}

export interface VerifiedObjectInfo {
  readonly sizeBytes: number;
  readonly contentType: string;
}

export interface StorageClient {
  createSignedUploadUrl(objectPath: string): Promise<SignedUploadResult>;
  createSignedReadUrl(
    bucket: string,
    objectPath: string,
    expiresInSeconds?: number,
  ): Promise<string>;
  getPublicUrl(bucket: string, objectPath: string): string;
  verifyUploadedObject(
    objectPath: string,
    expectedSizeBytes: number,
    expectedContentType?: string,
  ): Promise<VerifiedObjectInfo>;
  deleteObject?(objectPath: string): Promise<void>;
  deletePublicObject?(objectPath: string): Promise<void>;
}

export interface SupabaseStorageOptions {
  supabaseUrl: string;
  serviceRoleKey: string;
  fetchImpl?: typeof fetch;
}

export interface ClaimUploadIntentInput {
  readonly uploadId: string;
  readonly userId: string;
  readonly purpose: EvidenceKind;
  readonly issueId?: string;
}

export type ClaimedUploadIntent = typeof uploadIntents.$inferSelect;
export type DbOrTx = Pick<DatabaseClient['db'], 'select' | 'update'>;

const SignResponseSchema = z.object({
  url: z.string().min(1),
});

const SignReadResponseSchema = z.object({
  signedURL: z.string().min(1),
});

function normalizeSignedStorageUrl(baseUrl: string, rawUrl: string): string {
  if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
    return rawUrl;
  }
  if (rawUrl.startsWith('/storage/v1/')) {
    return `${baseUrl}${rawUrl}`;
  }
  if (rawUrl.startsWith('/')) {
    return `${baseUrl}/storage/v1${rawUrl}`;
  }
  return `${baseUrl}/storage/v1/${rawUrl}`;
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function encodeObjectPath(objectPath: string): string {
  return objectPath.split('/').map(encodeURIComponent).join('/');
}

/** Builds a safe, client-independent object key inside `issue-media-private`. */
export function buildUploadObjectPath(
  purpose: EvidenceKind,
  userId: string,
  uploadId: string,
): string {
  return `${purpose}/${userId}/${uploadId}.jpg`;
}

/**
 * Server-only Supabase Storage REST client targeting `issue-media-private`.
 * Never expose `serviceRoleKey` to clients or logs.
 */
export function createSupabaseStorageClient(options: SupabaseStorageOptions): StorageClient {
  const baseUrl = normalizeBaseUrl(options.supabaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const authHeaders = {
    apikey: options.serviceRoleKey,
    Authorization: `Bearer ${options.serviceRoleKey}`,
  };

  return {
    async createSignedUploadUrl(objectPath: string): Promise<SignedUploadResult> {
      const encodedPath = encodeObjectPath(objectPath);
      const endpoint = `${baseUrl}/storage/v1/object/upload/sign/${PRIVATE_MEDIA_BUCKET}/${encodedPath}`;
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),
      });

      if (!response.ok) {
        throw AppError.serviceUnavailable('Failed to create signed upload URL', 'STORAGE_ERROR');
      }

      const parsed = SignResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw AppError.serviceUnavailable('Invalid storage sign response', 'STORAGE_ERROR');
      }

      const signedUrl = normalizeSignedStorageUrl(baseUrl, parsed.data.url);

      const token = new URL(signedUrl).searchParams.get('token');
      if (!token) {
        throw AppError.serviceUnavailable('Storage sign response missing token', 'STORAGE_ERROR');
      }

      return {
        signedUrl,
        token,
        path: objectPath,
        expiresAt: new Date(Date.now() + UPLOAD_INTENT_TTL_MS).toISOString(),
      };
    },

    async createSignedReadUrl(
      bucket: string,
      objectPath: string,
      expiresInSeconds = 300,
    ): Promise<string> {
      const encodedPath = encodeObjectPath(objectPath);
      const endpoint = `${baseUrl}/storage/v1/object/sign/${encodeURIComponent(bucket)}/${encodedPath}`;
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expiresIn: expiresInSeconds }),
      });

      if (!response.ok) {
        throw AppError.serviceUnavailable('Failed to create signed read URL', 'STORAGE_ERROR');
      }

      const parsed = SignReadResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw AppError.serviceUnavailable('Invalid storage sign read response', 'STORAGE_ERROR');
      }

      return normalizeSignedStorageUrl(baseUrl, parsed.data.signedURL);
    },

    getPublicUrl(bucket: string, objectPath: string): string {
      const encodedPath = encodeObjectPath(objectPath);
      return `${baseUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/${encodedPath}`;
    },

    async verifyUploadedObject(
      objectPath: string,
      expectedSizeBytes: number,
      expectedContentType = 'image/jpeg',
    ): Promise<VerifiedObjectInfo> {
      const encodedPath = encodeObjectPath(objectPath);
      const endpoint = `${baseUrl}/storage/v1/object/${PRIVATE_MEDIA_BUCKET}/${encodedPath}`;
      const response = await fetchFn(endpoint, {
        method: 'HEAD',
        headers: authHeaders,
      });

      if (response.status === 404 || response.status === 400) {
        throw AppError.unprocessable('Uploaded object not found', 'UPLOAD_MISSING');
      }
      if (!response.ok) {
        throw AppError.serviceUnavailable('Failed to verify uploaded object', 'STORAGE_ERROR');
      }

      const rawContentType = response.headers.get('content-type') ?? '';
      const contentType = rawContentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (contentType !== expectedContentType.toLowerCase()) {
        throw AppError.unprocessable(
          `Invalid uploaded content type (expected ${expectedContentType})`,
          'INVALID_UPLOAD_TYPE',
        );
      }

      const rawLength = response.headers.get('content-length');
      const sizeBytes = rawLength !== null ? Number(rawLength) : Number.NaN;
      if (
        !Number.isInteger(sizeBytes) ||
        sizeBytes <= 0 ||
        sizeBytes > MAX_UPLOAD_SIZE_BYTES ||
        sizeBytes > expectedSizeBytes
      ) {
        throw AppError.unprocessable('Uploaded object exceeds allowed size', 'INVALID_UPLOAD_SIZE');
      }

      return { sizeBytes, contentType };
    },

    async deleteObject(objectPath: string): Promise<void> {
      const encodedPath = encodeObjectPath(objectPath);
      const endpoint = `${baseUrl}/storage/v1/object/${PRIVATE_MEDIA_BUCKET}/${encodedPath}`;
      const response = await fetchFn(endpoint, {
        method: 'DELETE',
        headers: authHeaders,
      });
      if (!response.ok && response.status !== 404) {
        throw AppError.serviceUnavailable('Failed to delete uploaded object', 'STORAGE_ERROR');
      }
    },

    async deletePublicObject(objectPath: string): Promise<void> {
      const encodedPath = encodeObjectPath(objectPath);
      const endpoint = `${baseUrl}/storage/v1/object/${PUBLIC_MEDIA_BUCKET}/${encodedPath}`;
      const response = await fetchFn(endpoint, {
        method: 'DELETE',
        headers: authHeaders,
      });
      if (!response.ok && response.status !== 404) {
        throw AppError.serviceUnavailable('Failed to delete public media object', 'STORAGE_ERROR');
      }
    },
  };
}

/**
 * Atomically claims an unconsumed, non-expired `upload_intents` row belonging to `userId`.
 * Reusable across POST /issues (TASK-010) and POST /officer/issues/:id/resolution (TASK-028).
 */
export async function claimUploadIntent(
  executor: DbOrTx,
  input: ClaimUploadIntentInput,
): Promise<ClaimedUploadIntent> {
  const [intent] = await executor
    .select()
    .from(uploadIntents)
    .where(eq(uploadIntents.id, input.uploadId))
    .limit(1);

  if (!intent) {
    throw AppError.notFound('Upload intent not found', 'UPLOAD_INTENT_NOT_FOUND');
  }
  if (intent.userId !== input.userId) {
    throw AppError.forbidden('Upload intent belongs to another user', 'FORBIDDEN');
  }
  if (intent.purpose !== input.purpose) {
    throw AppError.unprocessable('Upload intent purpose mismatch', 'INVALID_UPLOAD_PURPOSE');
  }
  if (input.issueId !== undefined && intent.issueId !== input.issueId) {
    throw AppError.unprocessable('Upload intent does not match issue', 'INVALID_UPLOAD_ISSUE');
  }
  if (intent.consumedAt !== null) {
    throw AppError.conflict('Upload intent already consumed', 'UPLOAD_INTENT_CONSUMED');
  }
  if (intent.expiresAt.getTime() <= Date.now()) {
    throw AppError.unprocessable('Upload intent expired', 'UPLOAD_INTENT_EXPIRED');
  }

  const [claimed] = await executor
    .update(uploadIntents)
    .set({ consumedAt: sql`now()` })
    .where(
      and(
        eq(uploadIntents.id, input.uploadId),
        eq(uploadIntents.userId, input.userId),
        eq(uploadIntents.purpose, input.purpose),
        isNull(uploadIntents.consumedAt),
        gt(uploadIntents.expiresAt, sql`now()`),
      ),
    )
    .returning();

  if (!claimed) {
    throw AppError.conflict('Upload intent already consumed', 'UPLOAD_INTENT_CONSUMED');
  }

  return claimed;
}
