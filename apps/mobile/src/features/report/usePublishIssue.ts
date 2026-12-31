import type {
  CreateIssueReq,
  IssueCard,
  IssueCardPage,
  IssueDetail,
} from '@civicpulse/shared';
import { type InfiniteData, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { ApiClientError, type CivicPulseApiClient } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { generateUuidV4 } from '../../lib/uuid';
import { mobileApi, useAuthStore } from '../../stores/auth';
import type { ReportDraft } from './types';

export type PublishStatus =
  | 'idle'
  | 'signing'
  | 'uploading'
  | 'creating'
  | 'succeeded'
  | 'failed';

export const PUBLISH_STATUS_LABELS: Record<
  Exclude<PublishStatus, 'idle' | 'succeeded' | 'failed'>,
  string
> = {
  signing: 'Preparing upload...',
  uploading: 'Uploading photo...',
  creating: 'Publishing report...',
};

export interface SignedUploadState {
  uploadId: string;
  signedUrl: string;
}

export interface UsePublishIssueOptions {
  api?: CivicPulseApiClient;
  getAccessToken?: () => string | null;
  makeUuid?: () => string;
}

export interface PublishIssueResult {
  status: PublishStatus;
  error: string | null;
  isRateLimited: boolean;
  retryAfterSeconds: number | null;
  createdIssue: IssueDetail | null;
  lastDraft: ReportDraft | null;
  publish: (draft: ReportDraft) => Promise<IssueDetail | null>;
  retry: () => Promise<IssueDetail | null>;
  reset: () => void;
}

type IssueCacheSnapshot = Array<[QueryKey, unknown]>;

function isIssueCardPage(value: unknown): value is IssueCardPage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'items' in value &&
    Array.isArray((value as { items: unknown }).items)
  );
}

function isInfiniteIssuePage(value: unknown): value is InfiniteData<IssueCardPage> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'pages' in value &&
    Array.isArray((value as { pages: unknown }).pages)
  );
}

/** Projects a full IssueDetail response into a feed/my-reports IssueCard. */
export function issueDetailToCard(issue: IssueDetail): IssueCard {
  return {
    id: issue.id,
    category: issue.category,
    summary: issue.summary,
    thumbnailUrl: issue.thumbnailUrl,
    location: issue.location,
    distanceM: issue.distanceM,
    verificationStatus: issue.verificationStatus,
    status: issue.status,
    severity: issue.severity,
    confirmationCount: issue.confirmationCount,
    affectedCount: issue.affectedCount,
    fromGallery: issue.fromGallery,
    createdAt: issue.createdAt,
  };
}

/** Builds an optimistic pending IssueCard before POST /api/v1/issues resolves. */
export function buildOptimisticCard(draft: ReportDraft, optimisticId: string): IssueCard {
  return {
    id: optimisticId,
    category: draft.categoryHint ?? null,
    summary: draft.description ? draft.description.slice(0, 120) : null,
    thumbnailUrl: draft.photo.uri,
    location: draft.location,
    distanceM: 0,
    verificationStatus: 'pending_verification',
    status: 'open',
    severity: null,
    confirmationCount: 0,
    affectedCount: 0,
    fromGallery: draft.captureSource === 'gallery',
    createdAt: draft.capturedAt,
  };
}

function prependCardToCacheData(existing: unknown, card: IssueCard): unknown {
  if (isInfiniteIssuePage(existing)) {
    const firstPage = existing.pages[0];
    if (!firstPage) {
      return existing;
    }
    const deduped = firstPage.items.filter((item) => item.id !== card.id);
    return {
      ...existing,
      pages: [{ ...firstPage, items: [card, ...deduped] }, ...existing.pages.slice(1)],
    };
  }
  if (isIssueCardPage(existing)) {
    const deduped = existing.items.filter((item) => item.id !== card.id);
    return {
      ...existing,
      items: [card, ...deduped],
    };
  }
  return existing;
}

function replaceCardInCacheData(
  existing: unknown,
  optimisticId: string,
  replacement: IssueCard,
): unknown {
  if (isInfiniteIssuePage(existing)) {
    return {
      ...existing,
      pages: existing.pages.map((page, index) => {
        const filtered = page.items.filter(
          (item) => item.id !== optimisticId && item.id !== replacement.id,
        );
        if (index === 0) {
          return { ...page, items: [replacement, ...filtered] };
        }
        return { ...page, items: filtered };
      }),
    };
  }
  if (isIssueCardPage(existing)) {
    const filtered = existing.items.filter(
      (item) => item.id !== optimisticId && item.id !== replacement.id,
    );
    return { ...existing, items: [replacement, ...filtered] };
  }
  return existing;
}

function formatPublishError(err: unknown): {
  message: string;
  isRateLimited: boolean;
  retryAfterSeconds: number | null;
} {
  if (err instanceof ApiClientError) {
    if (err.status === 429 || err.code === 'RATE_LIMITED') {
      const waitHint =
        err.retryAfterSeconds !== null && err.retryAfterSeconds > 0
          ? ` Please try again in about ${err.retryAfterSeconds}s.`
          : ' Please wait before submitting another report.';
      return {
        message: `You have reached the reporting limit.${waitHint} Your draft is saved here.`,
        isRateLimited: true,
        retryAfterSeconds: err.retryAfterSeconds,
      };
    }
    return {
      message: err.message,
      isRateLimited: false,
      retryAfterSeconds: err.retryAfterSeconds,
    };
  }
  return {
    message: err instanceof Error ? err.message : 'Unable to publish report. Please retry.',
    isRateLimited: false,
    retryAfterSeconds: null,
  };
}

/**
 * 3-step retry-safe publish state machine (`signing` -> `uploading` -> `creating`).
 * Reuses the exact same `idempotencyKey` and `uploadId` across retries after Step 2 completes.
 */
export function usePublishIssue(options: UsePublishIssueOptions = {}): PublishIssueResult {
  const queryClient = useQueryClient();
  const api = options.api ?? mobileApi;
  const getAccessToken =
    options.getAccessToken ?? (() => useAuthStore.getState().session?.access_token ?? null);
  const makeUuid = options.makeUuid ?? generateUuidV4;

  const [status, setStatus] = useState<PublishStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [isRateLimited, setIsRateLimited] = useState(false);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null);
  const [createdIssue, setCreatedIssue] = useState<IssueDetail | null>(null);
  const [lastDraft, setLastDraft] = useState<ReportDraft | null>(null);

  const inFlightRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const signedUploadRef = useRef<SignedUploadState | null>(null);
  const uploadedRef = useRef(false);
  const optimisticIdRef = useRef<string | null>(null);
  const currentDraftRef = useRef<ReportDraft | null>(null);

  const reset = useCallback(() => {
    inFlightRef.current = false;
    idempotencyKeyRef.current = null;
    signedUploadRef.current = null;
    uploadedRef.current = false;
    optimisticIdRef.current = null;
    currentDraftRef.current = null;
    setStatus('idle');
    setError(null);
    setIsRateLimited(false);
    setRetryAfterSeconds(null);
    setCreatedIssue(null);
    setLastDraft(null);
  }, []);

  const restoreSnapshots = useCallback(
    (snapshots: IssueCacheSnapshot) => {
      for (const [key, data] of snapshots) {
        queryClient.setQueryData(key, data);
      }
    },
    [queryClient],
  );

  const runPublish = useCallback(
    async (draft: ReportDraft): Promise<IssueDetail | null> => {
      if (inFlightRef.current) {
        return null;
      }

      const accessToken = getAccessToken();
      if (!accessToken) {
        setStatus('failed');
        setError('Your session has expired. Please sign in again to publish.');
        setIsRateLimited(false);
        setRetryAfterSeconds(null);
        return null;
      }

      inFlightRef.current = true;
      currentDraftRef.current = draft;
      setLastDraft(draft);
      setError(null);
      setIsRateLimited(false);
      setRetryAfterSeconds(null);

      if (!idempotencyKeyRef.current) {
        idempotencyKeyRef.current = makeUuid();
      }
      const idempotencyKey = idempotencyKeyRef.current;

      const snapshots: IssueCacheSnapshot = [];

      try {
        // Step 1: Sign upload (skip if already signed for this draft).
        if (!signedUploadRef.current) {
          setStatus('signing');
          const signed = await api.signUpload(
            {
              purpose: 'original',
              contentType: 'image/jpeg',
              sizeBytes: draft.photo.sizeBytes,
            },
            accessToken,
          );
          signedUploadRef.current = {
            uploadId: signed.uploadId,
            signedUrl: signed.signedUrl,
          };
        }

        const signedUpload = signedUploadRef.current;

        // Step 2: PUT compressed JPEG bytes directly to private bucket (skip if already uploaded).
        if (!uploadedRef.current) {
          setStatus('uploading');
          try {
            await api.uploadImageToSignedUrl(
              signedUpload.signedUrl,
              draft.photo.uri,
              'image/jpeg',
            );
            uploadedRef.current = true;
          } catch (uploadErr) {
            if (
              uploadErr instanceof ApiClientError &&
              (uploadErr.status === 401 || uploadErr.status === 403)
            ) {
              // Signed URL expired — next retry should request a fresh signed upload.
              signedUploadRef.current = null;
            }
            throw uploadErr;
          }
        }

        // Step 3: Insert optimistic card and call POST /api/v1/issues with stable Idempotency-Key.
        setStatus('creating');
        const optimisticId = optimisticIdRef.current ?? `optimistic-${idempotencyKey}`;
        optimisticIdRef.current = optimisticId;
        const optimisticCard = buildOptimisticCard(draft, optimisticId);

        const mineQueries = queryClient.getQueriesData({ queryKey: queryKeys.issues.mine() });
        const nearbyQueries = queryClient.getQueriesData({ queryKey: queryKeys.issues.nearby() });
        snapshots.push(...mineQueries, ...nearbyQueries);

        queryClient.setQueriesData({ queryKey: queryKeys.issues.mine() }, (existing) =>
          prependCardToCacheData(existing, optimisticCard),
        );
        queryClient.setQueriesData({ queryKey: queryKeys.issues.nearby() }, (existing) =>
          prependCardToCacheData(existing, optimisticCard),
        );

        const payload: CreateIssueReq = {
          uploadId: signedUpload.uploadId,
          location: draft.location,
          locationSource: draft.locationSource,
          capturedAt: draft.capturedAt,
          captureSource: draft.captureSource,
          ...(draft.description ? { description: draft.description } : {}),
          ...(draft.categoryHint ? { categoryHint: draft.categoryHint } : {}),
        };

        const issue = await api.createIssue(payload, idempotencyKey, accessToken);
        const authoritativeCard = issueDetailToCard(issue);

        queryClient.setQueriesData({ queryKey: queryKeys.issues.mine() }, (existing) =>
          replaceCardInCacheData(existing, optimisticId, authoritativeCard),
        );
        queryClient.setQueriesData({ queryKey: queryKeys.issues.nearby() }, (existing) =>
          replaceCardInCacheData(existing, optimisticId, authoritativeCard),
        );
        queryClient.setQueryData(queryKeys.issues.detail(issue.id), issue);
        void queryClient.invalidateQueries({ queryKey: queryKeys.issues.mine() });
        void queryClient.invalidateQueries({ queryKey: queryKeys.issues.nearby() });

        setCreatedIssue(issue);
        setStatus('succeeded');
        return issue;
      } catch (err) {
        restoreSnapshots(snapshots);
        const formatted = formatPublishError(err);
        setStatus('failed');
        setError(formatted.message);
        setIsRateLimited(formatted.isRateLimited);
        setRetryAfterSeconds(formatted.retryAfterSeconds);
        return null;
      } finally {
        inFlightRef.current = false;
      }
    },
    [api, getAccessToken, makeUuid, queryClient, restoreSnapshots],
  );

  const retry = useCallback(async (): Promise<IssueDetail | null> => {
    const draft = currentDraftRef.current;
    if (!draft) {
      return null;
    }
    return runPublish(draft);
  }, [runPublish]);

  return {
    status,
    error,
    isRateLimited,
    retryAfterSeconds,
    createdIssue,
    lastDraft,
    publish: runPublish,
    retry,
    reset,
  };
}
