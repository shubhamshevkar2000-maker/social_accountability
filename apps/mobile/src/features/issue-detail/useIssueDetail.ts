import type {
  AppealReq,
  IssueCard,
  IssueCardPage,
  IssueDetail,
  ReactionBody,
  ReactionCountsRes,
  ReactionType,
} from '@civicpulse/shared';
import {
  type InfiniteData,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { ApiClientError, type CivicPulseApiClient } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { mobileApi, useAuthStore } from '../../stores/auth';

export interface IssueDetailHookOptions {
  api?: CivicPulseApiClient;
  getAccessToken?: () => string | null;
}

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

function patchIssueInCacheData(
  existing: unknown,
  issueId: string,
  patch: Partial<IssueCard>,
): unknown {
  if (isInfiniteIssuePage(existing)) {
    return {
      ...existing,
      pages: existing.pages.map((page) => ({
        ...page,
        items: page.items.map((item) => (item.id === issueId ? { ...item, ...patch } : item)),
      })),
    };
  }
  if (isIssueCardPage(existing)) {
    return {
      ...existing,
      items: existing.items.map((item) => (item.id === issueId ? { ...item, ...patch } : item)),
    };
  }
  return existing;
}

function syncIssueCardAcrossCaches(
  queryClient: QueryClient,
  issueId: string,
  patch: Partial<IssueCard>,
): void {
  queryClient.setQueriesData({ queryKey: queryKeys.issues.nearby() }, (existing) =>
    patchIssueInCacheData(existing, issueId, patch),
  );
  queryClient.setQueriesData({ queryKey: queryKeys.issues.mine() }, (existing) =>
    patchIssueInCacheData(existing, issueId, patch),
  );
}

export function formatApiActionError(err: unknown, fallback: string): string {
  if (err instanceof ApiClientError) {
    if (err.status === 429 || err.code === 'RATE_LIMITED') {
      const waitHint =
        err.retryAfterSeconds !== null && err.retryAfterSeconds > 0
          ? ` Please try again in about ${err.retryAfterSeconds}s.`
          : ' Please wait before trying again.';
      return `Too many actions right now.${waitHint}`;
    }
    if (err.status === 409 && err.code === 'ALREADY_APPEALED') {
      return 'An appeal has already been submitted for this report.';
    }
    return err.message;
  }
  return err instanceof Error ? err.message : fallback;
}

/** Fetches API-008 GET /api/v1/issues/:id (works signed-out or signed-in). */
export function useIssueDetailQuery(issueId: string, options: IssueDetailHookOptions = {}) {
  const api = options.api ?? mobileApi;
  const accessToken = useAuthStore((s) => s.session?.access_token ?? null);

  return useQuery({
    queryKey: queryKeys.issues.detail(issueId),
    enabled: Boolean(issueId),
    queryFn: () => api.getIssueDetail(issueId, accessToken),
  });
}

/** Fetches API-009 GET /api/v1/issues/:id/timeline. */
export function useIssueTimelineQuery(
  issueId: string,
  enabled: boolean,
  options: IssueDetailHookOptions = {},
) {
  const api = options.api ?? mobileApi;
  const accessToken = useAuthStore((s) => s.session?.access_token ?? null);

  return useQuery({
    queryKey: queryKeys.issues.timeline(issueId),
    enabled: Boolean(issueId) && enabled,
    queryFn: () => api.getIssueTimeline(issueId, accessToken),
  });
}

export interface ToggleReactionVariables {
  action: 'put' | 'delete';
  type: ReactionType;
  body?: ReactionBody;
}

/**
 * Optimistic reaction mutation (`API-011` PUT / `API-012` DELETE) with rollback on error
 * and cross-cache sync to `issues.nearby` / `issues.mine`.
 */
export function useReactionMutation(issueId: string, options: IssueDetailHookOptions = {}) {
  const queryClient = useQueryClient();
  const api = options.api ?? mobileApi;
  const getAccessToken =
    options.getAccessToken ?? (() => useAuthStore.getState().session?.access_token ?? null);

  return useMutation<
    ReactionCountsRes,
    Error,
    ToggleReactionVariables,
    { previousDetail: IssueDetail | undefined; previousVerificationStatus?: IssueDetail['verificationStatus'] }
  >({
    mutationFn: async (vars) => {
      const token = getAccessToken();
      if (!token) {
        throw new ApiClientError(401, 'UNAUTHORIZED', 'Sign in required to react.', null);
      }
      if (vars.action === 'put') {
        return api.putReaction(issueId, vars.type, vars.body ?? {}, token);
      }
      return api.deleteReaction(issueId, vars.type, token);
    },
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.issues.detail(issueId) });
      const previousDetail = queryClient.getQueryData<IssueDetail>(queryKeys.issues.detail(issueId));

      if (previousDetail) {
        const hasReaction = previousDetail.myReactions.includes(vars.type);
        let nextMyReactions = previousDetail.myReactions;
        let nextConfirm = previousDetail.confirmationCount;
        let nextAffected = previousDetail.affectedCount;

        if (vars.action === 'put' && !hasReaction) {
          nextMyReactions = [...previousDetail.myReactions, vars.type];
          if (vars.type === 'confirm') {
            nextConfirm += 1;
          } else if (vars.type === 'im_affected') {
            nextAffected += 1;
          }
        } else if (vars.action === 'delete' && hasReaction) {
          nextMyReactions = previousDetail.myReactions.filter((r) => r !== vars.type);
          if (vars.type === 'confirm') {
            nextConfirm = Math.max(0, nextConfirm - 1);
          } else if (vars.type === 'im_affected') {
            nextAffected = Math.max(0, nextAffected - 1);
          }
        }

        queryClient.setQueryData<IssueDetail>(queryKeys.issues.detail(issueId), {
          ...previousDetail,
          myReactions: nextMyReactions,
          confirmationCount: nextConfirm,
          affectedCount: nextAffected,
        });
      }

      return {
        previousDetail,
        previousVerificationStatus: previousDetail?.verificationStatus,
      };
    },
    onError: (_err, _vars, context) => {
      if (context?.previousDetail) {
        queryClient.setQueryData(queryKeys.issues.detail(issueId), context.previousDetail);
      }
    },
    onSuccess: (updated, _vars, context) => {
      const current = queryClient.getQueryData<IssueDetail>(queryKeys.issues.detail(issueId));
      if (current) {
        queryClient.setQueryData<IssueDetail>(queryKeys.issues.detail(issueId), {
          ...current,
          confirmationCount: updated.confirmationCount,
          affectedCount: updated.affectedCount,
          myReactions: updated.myReactions,
          verificationStatus: updated.verificationStatus,
        });
      }
      syncIssueCardAcrossCaches(queryClient, issueId, {
        confirmationCount: updated.confirmationCount,
        affectedCount: updated.affectedCount,
        verificationStatus: updated.verificationStatus,
      });

      if (
        updated.verificationStatus === 'community_verified' &&
        context?.previousVerificationStatus !== 'community_verified'
      ) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.issues.timeline(issueId) });
      }
    },
  });
}

/** One-time rejection appeal mutation (`API-032` POST /api/v1/issues/:id/appeal). */
export function useAppealMutation(issueId: string, options: IssueDetailHookOptions = {}) {
  const queryClient = useQueryClient();
  const api = options.api ?? mobileApi;
  const getAccessToken =
    options.getAccessToken ?? (() => useAuthStore.getState().session?.access_token ?? null);

  return useMutation<IssueDetail, Error, AppealReq>({
    mutationFn: async (body) => {
      const token = getAccessToken();
      if (!token) {
        throw new ApiClientError(401, 'UNAUTHORIZED', 'Sign in required to appeal.', null);
      }
      return api.appealIssue(issueId, body, token);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<IssueDetail>(queryKeys.issues.detail(issueId), updated);
      syncIssueCardAcrossCaches(queryClient, issueId, {
        verificationStatus: updated.verificationStatus,
        status: updated.status,
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.issues.timeline(issueId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.issues.mine() });
    },
  });
}
