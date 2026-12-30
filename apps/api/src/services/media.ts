import type { EvidenceKind, IssueMedia, VerificationStatus } from '@civicpulse/shared';
import {
  PRIVATE_MEDIA_BUCKET,
  PUBLIC_MEDIA_BUCKET,
  type StorageClient,
} from './storage.js';

export const PUBLIC_MEDIA_SIGNED_TTL_SECONDS = 300;

const PUBLIC_VISIBLE_VERIFICATION_STATUSES = new Set<VerificationStatus>([
  'ai_verified',
  'needs_community_verification',
  'community_verified',
  'moderator_verified',
]);

export interface MediaEvidenceRow {
  readonly kind: EvidenceKind;
  readonly objectPath: string;
  readonly blurPath: string | null;
  readonly publicPath: string | null;
  readonly containsPii: boolean | null;
}

export interface MediaVisibilityContext {
  readonly verificationStatus: VerificationStatus;
  readonly isHidden: boolean;
  /** True only when caller is the reporter, moderator, or in-scope staff on detail/mine routes. */
  readonly canViewPrivateOriginal: boolean;
}

/**
 * Resolves safe media URLs/placeholders strictly following docs/03 §1 Media path contract:
 * - Authorized private viewers (reporter, moderator, in-scope staff): signed URL for `object_path`.
 * - Other viewers: NEVER receive `object_path`. They receive `public_path` (only when non-PII,
 *   not hidden, and verification_status is public-visible), a short-lived signed `blur_path`,
 *   or `{ url: null, blurred: true, placeholder: 'pending' | 'pii' | 'hidden' }`.
 */
export async function resolveEvidenceMedia(
  storage: StorageClient,
  evidence: MediaEvidenceRow,
  context: MediaVisibilityContext,
): Promise<IssueMedia> {
  if (context.canViewPrivateOriginal) {
    const url = await storage.createSignedReadUrl(
      PRIVATE_MEDIA_BUCKET,
      evidence.objectPath,
      PUBLIC_MEDIA_SIGNED_TTL_SECONDS,
    );
    return {
      url,
      kind: evidence.kind,
      blurred: false,
      placeholder: null,
    };
  }

  if (context.isHidden) {
    return {
      url: null,
      kind: evidence.kind,
      blurred: true,
      placeholder: 'hidden',
    };
  }

  if (evidence.containsPii === true) {
    if (evidence.blurPath) {
      const url = await storage.createSignedReadUrl(
        PRIVATE_MEDIA_BUCKET,
        evidence.blurPath,
        PUBLIC_MEDIA_SIGNED_TTL_SECONDS,
      );
      return {
        url,
        kind: evidence.kind,
        blurred: true,
        placeholder: null,
      };
    }
    return {
      url: null,
      kind: evidence.kind,
      blurred: true,
      placeholder: 'pii',
    };
  }

  if (
    evidence.publicPath &&
    PUBLIC_VISIBLE_VERIFICATION_STATUSES.has(context.verificationStatus)
  ) {
    return {
      url: storage.getPublicUrl(PUBLIC_MEDIA_BUCKET, evidence.publicPath),
      kind: evidence.kind,
      blurred: false,
      placeholder: null,
    };
  }

  if (evidence.blurPath) {
    const url = await storage.createSignedReadUrl(
      PRIVATE_MEDIA_BUCKET,
      evidence.blurPath,
      PUBLIC_MEDIA_SIGNED_TTL_SECONDS,
    );
    return {
      url,
      kind: evidence.kind,
      blurred: true,
      placeholder: null,
    };
  }

  return {
    url: null,
    kind: evidence.kind,
    blurred: true,
    placeholder: 'pending',
  };
}
