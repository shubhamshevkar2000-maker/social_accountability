import {
  ApiError,
  MeRes,
  OfficerIssueDetail,
  OfficerQueuePage,
  TimelineEntry,
  type Category,
  type IssueStatus,
  type OfficerAgeFilter,
} from '@civicpulse/shared';
import { getPublicEnv } from '@/lib/env';

export const DEFAULT_API_TIMEOUT_MS = 10_000;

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

async function requestJson<T>(
  path: string,
  accessToken: string,
  schema: SafeParser<T>,
  options: ApiFetchOptions = {},
): Promise<T> {
  const baseUrl = (options.baseUrl ?? getPublicEnv().apiUrl).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}${path}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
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
