import {
  AdminRoutingConfigRes,
  AdminStaffItem,
  AdminStaffPage,
  AnalyticsHeatmapRes,
  AnalyticsSummaryRes,
  ApiError,
  MeRes,
  ModerationQueueItem,
  ModerationQueuePage,
  OfficerIssueDetail,
  OfficerQueuePage,
  OfficerRoutingOptionsRes,
  RoutingRuleItem,
  SignUploadRes,
  TimelineEntry,
  type AcknowledgeReq,
  type AnalyticsQuery,
  type AssignReq,
  type Category,
  type DecisionReq,
  type InviteStaffReq,
  type IssueStatus,
  type ModerationQueueFilter,
  type OfficerAgeFilter,
  type ResolutionReq,
  type SignUploadReq,
  type StatusReq,
  type UpdateStaffReq,
  type UpsertRoutingRuleReq,
} from '@civicpulse/shared';
import { getPublicEnv } from '@/lib/env';

export const DEFAULT_API_TIMEOUT_MS = 10_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 30_000;

interface SafeParser<T> {
  safeParse(input: unknown): { success: true; data: T } | { success: false };
}

const TimelineResponse: SafeParser<{ items: TimelineEntry[] }> = {
  safeParse(input: unknown) {
    if (typeof input !== 'object' || input === null || !('items' in input)) {
      return { success: false };
    }
    const rawItems = (input as { items: unknown }).items;
    if (!Array.isArray(rawItems)) {
      return { success: false };
    }
    const items: TimelineEntry[] = [];
    for (const item of rawItems) {
      const parsed = TimelineEntry.safeParse(item);
      if (!parsed.success) {
        return { success: false };
      }
      items.push(parsed.data);
    }
    return { success: true, data: { items } };
  },
};

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | undefined;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export interface ApiFetchOptions {
  readonly baseUrl?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface OfficerQueueFilterParams {
  readonly status?: IssueStatus;
  readonly category?: Category;
  readonly wardId?: string;
  readonly departmentId?: string;
  readonly age?: OfficerAgeFilter;
  readonly unrouted?: boolean;
  readonly cursor?: string;
  readonly limit?: number;
}

interface RequestOptions extends ApiFetchOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
  readonly body?: unknown;
}

async function requestJson<T>(
  path: string,
  accessToken: string,
  schema: SafeParser<T>,
  options: RequestOptions = {},
): Promise<T> {
  const baseUrl = (options.baseUrl ?? getPublicEnv().apiUrl).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;
  const method = options.method ?? 'GET';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };
  let encodedBody: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    encodedBody = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}${path}`, {
      method,
      headers,
      body: encodedBody,
      cache: 'no-store',
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError(
        0,
        'TIMEOUT',
        `Request to ${baseUrl}${path} timed out after ${timeoutMs}ms`,
      );
    }
    const reason = err instanceof Error ? err.message : 'Network error';
    throw new ApiClientError(0, 'NETWORK_ERROR', `Unable to reach API at ${baseUrl}: ${reason}`);
  } finally {
    clearTimeout(timer);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const parsedErr = ApiError.safeParse(body);
    if (parsedErr.success) {
      throw new ApiClientError(
        response.status,
        parsedErr.data.error.code,
        parsedErr.data.error.message,
        parsedErr.data.error.requestId,
      );
    }
    throw new ApiClientError(
      response.status,
      `HTTP_${response.status}`,
      `API request failed with status ${response.status}`,
    );
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiClientError(
      502,
      'INVALID_RESPONSE',
      `API returned an invalid response payload for ${path}.`,
    );
  }

  return parsed.data;
}

/** Calls `API-002 GET /api/v1/me`. */
export function fetchMe(accessToken: string, options: ApiFetchOptions = {}): Promise<MeRes> {
  return requestJson('/me', accessToken, MeRes, options);
}

/** Builds URL query string for `API-019 GET /api/v1/officer/issues`. */
export function buildOfficerQueueQueryString(params: OfficerQueueFilterParams): string {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.category) qs.set('category', params.category);
  if (params.wardId?.trim()) qs.set('wardId', params.wardId.trim());
  if (params.departmentId?.trim()) qs.set('departmentId', params.departmentId.trim());
  if (params.age && params.age !== 'all') qs.set('age', params.age);
  if (params.unrouted) qs.set('unrouted', 'true');
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.limit) qs.set('limit', String(params.limit));
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

/** Calls `API-019 GET /api/v1/officer/issues`. */
export function fetchOfficerIssues(
  params: OfficerQueueFilterParams,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<OfficerQueuePage> {
  return requestJson(
    `/officer/issues${buildOfficerQueueQueryString(params)}`,
    accessToken,
    OfficerQueuePage,
    options,
  );
}

/** Calls `API-035 GET /api/v1/officer/issues/:id` (404 when out of scope). */
export function fetchOfficerIssueDetail(
  issueId: string,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<OfficerIssueDetail> {
  return requestJson(
    `/officer/issues/${encodeURIComponent(issueId)}`,
    accessToken,
    OfficerIssueDetail,
    options,
  );
}

/** Calls `API-009 GET /api/v1/issues/:id/timeline`. */
export async function fetchIssueTimeline(
  issueId: string,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<TimelineEntry[]> {
  const res = await requestJson(
    `/issues/${encodeURIComponent(issueId)}/timeline`,
    accessToken,
    TimelineResponse,
    options,
  );
  return res.items;
}

/** Calls `API-036 GET /api/v1/officer/issues/:id/routing-options`. */
export function fetchRoutingOptions(
  issueId: string,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<OfficerRoutingOptionsRes> {
  return requestJson(
    `/officer/issues/${encodeURIComponent(issueId)}/routing-options`,
    accessToken,
    OfficerRoutingOptionsRes,
    options,
  );
}

/** Calls `API-020 POST /api/v1/officer/issues/:id/acknowledge`. */
export function acknowledgeIssue(
  issueId: string,
  body: AcknowledgeReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<OfficerIssueDetail> {
  return requestJson(
    `/officer/issues/${encodeURIComponent(issueId)}/acknowledge`,
    accessToken,
    OfficerIssueDetail,
    { ...options, method: 'POST', body },
  );
}

/** Calls `API-021 POST /api/v1/officer/issues/:id/assign`. */
export function assignOrRerouteIssue(
  issueId: string,
  body: AssignReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<OfficerIssueDetail> {
  return requestJson(
    `/officer/issues/${encodeURIComponent(issueId)}/assign`,
    accessToken,
    OfficerIssueDetail,
    { ...options, method: 'POST', body },
  );
}

/** Calls `API-022 POST /api/v1/officer/issues/:id/status`. */
export function updateIssueStatus(
  issueId: string,
  body: StatusReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<OfficerIssueDetail> {
  return requestJson(
    `/officer/issues/${encodeURIComponent(issueId)}/status`,
    accessToken,
    OfficerIssueDetail,
    { ...options, method: 'POST', body },
  );
}

/** Calls `API-005 POST /api/v1/uploads/sign` for staff `after` resolution photos. */
export function signAfterUpload(
  body: SignUploadReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<SignUploadRes> {
  return requestJson('/uploads/sign', accessToken, SignUploadRes, {
    ...options,
    method: 'POST',
    body,
  });
}

/** Uploads a validated JPEG file directly to the signed Supabase Storage URL. */
export async function uploadAfterPhotoToSignedUrl(
  signedUrl: string,
  file: Blob,
  options: Pick<ApiFetchOptions, 'timeoutMs' | 'fetchImpl'> = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(signedUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'image/jpeg',
      },
      body: file,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError(0, 'TIMEOUT', `Photo upload timed out after ${timeoutMs}ms`);
    }
    const reason = err instanceof Error ? err.message : 'Network error';
    throw new ApiClientError(0, 'UPLOAD_NETWORK_ERROR', `Photo upload failed: ${reason}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new ApiClientError(
      response.status,
      'UPLOAD_FAILED',
      `Photo upload failed with status ${response.status}.`,
    );
  }
}

/** Calls `API-023 POST /api/v1/officer/issues/:id/resolution`. */
export function resolveIssue(
  issueId: string,
  body: ResolutionReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<OfficerIssueDetail> {
  return requestJson(
    `/officer/issues/${encodeURIComponent(issueId)}/resolution`,
    accessToken,
    OfficerIssueDetail,
    { ...options, method: 'POST', body },
  );
}

/** Builds URL query string for `API-024` and `API-025` analytics endpoints. */
export function buildAnalyticsQueryString(params: AnalyticsQuery): string {
  const qs = new URLSearchParams();
  if (params.from?.trim()) qs.set('from', params.from.trim());
  if (params.to?.trim()) qs.set('to', params.to.trim());
  if (params.wardId?.trim()) qs.set('wardId', params.wardId.trim());
  if (params.departmentId?.trim()) qs.set('departmentId', params.departmentId.trim());
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

/** Calls `API-024 GET /api/v1/officer/analytics/summary`. */
export function fetchAnalyticsSummary(
  params: AnalyticsQuery,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<AnalyticsSummaryRes> {
  return requestJson(
    `/officer/analytics/summary${buildAnalyticsQueryString(params)}`,
    accessToken,
    AnalyticsSummaryRes,
    options,
  );
}

/** Calls `API-025 GET /api/v1/officer/analytics/heatmap`. */
export function fetchAnalyticsHeatmap(
  params: AnalyticsQuery,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<AnalyticsHeatmapRes> {
  return requestJson(
    `/officer/analytics/heatmap${buildAnalyticsQueryString(params)}`,
    accessToken,
    AnalyticsHeatmapRes,
    options,
  );
}

export interface ModerationQueueFilterParams {
  readonly filter?: ModerationQueueFilter;
  readonly cursor?: string;
  readonly limit?: number;
}

/** Builds URL query string for `API-027 GET /api/v1/moderation/queue`. */
export function buildModerationQueueQueryString(params: ModerationQueueFilterParams): string {
  const qs = new URLSearchParams();
  if (params.filter && params.filter !== 'all') qs.set('filter', params.filter);
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.limit) qs.set('limit', String(params.limit));
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

/** Calls `API-027 GET /api/v1/moderation/queue`. */
export function fetchModerationQueue(
  params: ModerationQueueFilterParams,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<ModerationQueuePage> {
  return requestJson(
    `/moderation/queue${buildModerationQueueQueryString(params)}`,
    accessToken,
    ModerationQueuePage,
    options,
  );
}

/** Calls `API-028 POST /api/v1/moderation/issues/:id/decision`. */
export function submitModerationDecision(
  issueId: string,
  body: DecisionReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<ModerationQueueItem> {
  return requestJson(
    `/moderation/issues/${encodeURIComponent(issueId)}/decision`,
    accessToken,
    ModerationQueueItem,
    { ...options, method: 'POST', body },
  );
}

/** Calls `API-033 GET /api/v1/admin/staff`. */
export function fetchAdminStaff(
  params: { readonly cursor?: string; readonly limit?: number },
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<AdminStaffPage> {
  const qs = new URLSearchParams();
  if (params.cursor) qs.set('cursor', params.cursor);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestJson(`/admin/staff${suffix}`, accessToken, AdminStaffPage, options);
}

/** Calls `API-029 POST /api/v1/admin/staff`. */
export function inviteAdminStaff(
  body: InviteStaffReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<AdminStaffItem> {
  return requestJson('/admin/staff', accessToken, AdminStaffItem, {
    ...options,
    method: 'POST',
    body,
  });
}

/** Calls `API-034 PATCH /api/v1/admin/staff/:id`. */
export function updateAdminStaff(
  userId: string,
  body: UpdateStaffReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<AdminStaffItem> {
  return requestJson(`/admin/staff/${encodeURIComponent(userId)}`, accessToken, AdminStaffItem, {
    ...options,
    method: 'PATCH',
    body,
  });
}

/** Calls `API-037 GET /api/v1/admin/routing-rules`. */
export function fetchAdminRoutingConfig(
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<AdminRoutingConfigRes> {
  return requestJson('/admin/routing-rules', accessToken, AdminRoutingConfigRes, options);
}

/** Calls `API-030 PUT /api/v1/admin/routing-rules`. */
export function upsertAdminRoutingRule(
  body: UpsertRoutingRuleReq,
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<RoutingRuleItem> {
  return requestJson('/admin/routing-rules', accessToken, RoutingRuleItem, {
    ...options,
    method: 'PUT',
    body,
  });
}
