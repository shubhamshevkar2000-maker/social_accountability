import {
  ApiError,
  AppealReq,
  CreateIssueReq,
  IssueCardPage,
  IssueDetail,
  MeRes,
  NearbyQuery,
  PatchMeReq,
  PushTokenReq,
  ReactionBody,
  ReactionCountsRes,
  ReactionType,
  SignUploadReq,
  SignUploadRes,
  TimelineEntry,
} from '@civicpulse/shared';
import { File } from 'expo-file-system';
import { getPublicConfig, normalizeApiBaseUrl } from './env';

/** Response shape for API-018 GET /api/v1/wards/locate. */
export interface WardLocateRes {
  ward: {
    id: string;
    name: string;
  } | null;
}

function parseWardLocateRes(json: unknown): WardLocateRes {
  if (typeof json !== 'object' || json === null || !('ward' in json)) {
    throw new Error('Invalid ward locate response');
  }
  const ward = (json as { ward: unknown }).ward;
  if (ward === null) {
    return { ward: null };
  }
  if (
    typeof ward === 'object' &&
    'id' in ward &&
    'name' in ward &&
    typeof (ward as { id: unknown }).id === 'string' &&
    typeof (ward as { name: unknown }).name === 'string'
  ) {
    return {
      ward: {
        id: (ward as { id: string }).id,
        name: (ward as { name: string }).name,
      },
    };
  }
  throw new Error('Invalid ward object in locate response');
}

/** Typed error thrown when the CivicPulse API or signed upload fails. */
export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly requestId: string | null;
  public readonly details?: unknown;
  public readonly retryAfterSeconds: number | null;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId: string | null,
    details?: unknown,
    retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const DEFAULT_API_TIMEOUT_MS = 10_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 30_000;

export interface ApiClientOptions {
  baseUrl?: string;
  supabaseUrl?: string;
  getAccessToken: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
  readFileBytes?: (fileUri: string) => Promise<ArrayBuffer>;
  timeoutMs?: number;
  uploadTimeoutMs?: number;
  isDev?: boolean;
}

export interface UploadImageOptions {
  timeoutMs?: number;
}

export interface MyIssuesParams {
  cursor?: string;
  limit?: number;
}

export interface CivicPulseApiClient {
  getMe(accessToken?: string | null): Promise<MeRes>;
  patchMe(payload: PatchMeReq, accessToken?: string | null): Promise<MeRes>;
  signUpload(payload: SignUploadReq, accessToken?: string | null): Promise<SignUploadRes>;
  uploadImageToSignedUrl(
    signedUrl: string,
    fileUri: string,
    contentType: 'image/jpeg',
    options?: UploadImageOptions,
  ): Promise<void>;
  createIssue(
    payload: CreateIssueReq,
    idempotencyKey: string,
    accessToken?: string | null,
  ): Promise<IssueDetail>;
  getNearbyIssues(query: NearbyQuery, accessToken?: string | null): Promise<IssueCardPage>;
  getMyIssues(params?: MyIssuesParams, accessToken?: string | null): Promise<IssueCardPage>;
  locateWard(lat: number, lng: number): Promise<WardLocateRes>;
  getIssueDetail(id: string, accessToken?: string | null): Promise<IssueDetail>;
  getIssueTimeline(id: string, accessToken?: string | null): Promise<TimelineEntry[]>;
  putReaction(
    id: string,
    type: ReactionType,
    body: ReactionBody,
    accessToken?: string | null,
  ): Promise<ReactionCountsRes>;
  deleteReaction(
    id: string,
    type: ReactionType,
    accessToken?: string | null,
  ): Promise<ReactionCountsRes>;
  appealIssue(id: string, body: AppealReq, accessToken?: string | null): Promise<IssueDetail>;
  registerPushToken(payload: PushTokenReq, accessToken?: string | null): Promise<void>;
  deleteMe(accessToken?: string | null): Promise<void>;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
}

function parseRetryAfterSeconds(headerValue: string | null): number | null {
  if (!headerValue) {
    return null;
  }
  const numeric = Number(headerValue.trim());
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.ceil(numeric);
  }
  const dateMs = Date.parse(headerValue);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  }
  return null;
}

/**
 * Local Wi-Fi/hotspot dev safeguard: when running in `__DEV__`, if a Supabase Storage URL points
 * at `127.0.0.1`/`localhost` while `EXPO_PUBLIC_SUPABASE_URL` uses a LAN/hotspot IP, rewrite
 * only the origin so direct phone uploads and thumbnails work without altering production URLs.
 */
export function rewriteLocalDevMediaUrl(
  url: string,
  publicSupabaseUrl: string,
  isDev: boolean = typeof __DEV__ !== 'undefined' && __DEV__,
): string {
  if (!isDev || !publicSupabaseUrl) {
    return url;
  }
  try {
    const target = new URL(url);
    const configured = new URL(publicSupabaseUrl);
    if (isLoopbackHost(target.hostname) && !isLoopbackHost(configured.hostname)) {
      target.protocol = configured.protocol;
      target.hostname = configured.hostname;
      target.port = configured.port;
      return target.toString();
    }
    return url;
  } catch {
    return url;
  }
}

/** Backwards-compatible alias for `rewriteLocalDevMediaUrl`. */
export const rewriteLocalDevUploadUrl = rewriteLocalDevMediaUrl;

function rewriteIssuePageMediaUrls(
  page: IssueCardPage,
  publicSupabaseUrl: string,
  isDev?: boolean,
): IssueCardPage {
  return {
    ...page,
    items: page.items.map((item) => ({
      ...item,
      thumbnailUrl: item.thumbnailUrl
        ? rewriteLocalDevMediaUrl(item.thumbnailUrl, publicSupabaseUrl, isDev)
        : null,
    })),
  };
}

function rewriteIssueDetailMediaUrls(
  issue: IssueDetail,
  publicSupabaseUrl: string,
  isDev?: boolean,
): IssueDetail {
  return {
    ...issue,
    thumbnailUrl: issue.thumbnailUrl
      ? rewriteLocalDevMediaUrl(issue.thumbnailUrl, publicSupabaseUrl, isDev)
      : null,
    media: issue.media.map((m) => ({
      ...m,
      url: m.url ? rewriteLocalDevMediaUrl(m.url, publicSupabaseUrl, isDev) : null,
    })),
  };
}

async function defaultReadFileBytes(fileUri: string): Promise<ArrayBuffer> {
  return new File(fileUri).arrayBuffer();
}

/** Creates a typed HTTP client talking exclusively to `${EXPO_PUBLIC_API_URL}/api/v1`. */
export function createApiClient(options: ApiClientOptions): CivicPulseApiClient {
  const fetchFn = options.fetchImpl ?? fetch;
  const readFileBytes = options.readFileBytes ?? defaultReadFileBytes;
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const defaultUploadTimeoutMs = options.uploadTimeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS;

  function resolveSupabaseUrl(): string {
    return options.supabaseUrl ?? getPublicConfig().supabaseUrl;
  }

  async function request<T>(
    path: string,
    init: RequestInit,
    parse: (json: unknown) => T,
    explicitToken?: string | null,
  ): Promise<T> {
    const baseUrl = normalizeApiBaseUrl(options.baseUrl ?? getPublicConfig().apiUrl);
    const url = `${baseUrl}${path}`;
    const token = explicitToken !== undefined ? explicitToken : await options.getAccessToken();
    const headers = new Headers(init.headers);

    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    let response: Response;
    let text: string;
    try {
      response = await fetchFn(url, {
        ...init,
        headers,
        signal: controller.signal,
      });
      text = await response.text();
    } catch (err) {
      if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
        throw new ApiClientError(
          0,
          'TIMEOUT',
          `Request to ${url} timed out after ${timeoutMs}ms. Check that the API server is running and reachable from this device.`,
          null,
        );
      }
      const reason = err instanceof Error ? err.message : String(err);
      throw new ApiClientError(0, 'NETWORK_ERROR', `Could not reach ${url}: ${reason}`, null);
    } finally {
      clearTimeout(timeoutId);
    }

    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }

    if (!response.ok) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('retry-after'));
      const parsedError = ApiError.safeParse(body);
      if (parsedError.success) {
        throw new ApiClientError(
          response.status,
          parsedError.data.error.code,
          parsedError.data.error.message,
          parsedError.data.error.requestId,
          parsedError.data.error.details,
          retryAfterSeconds,
        );
      }
      throw new ApiClientError(
        response.status,
        response.status === 429 ? 'RATE_LIMITED' : 'REQUEST_FAILED',
        `Request failed with status ${response.status}`,
        response.headers.get('x-request-id'),
        undefined,
        retryAfterSeconds,
      );
    }

    return parse(body);
  }

  return {
    getMe(accessToken?: string | null): Promise<MeRes> {
      return request('/me', { method: 'GET' }, (json) => MeRes.parse(json), accessToken);
    },

    patchMe(payload: PatchMeReq, accessToken?: string | null): Promise<MeRes> {
      const validated = PatchMeReq.parse(payload);
      return request(
        '/me',
        {
          method: 'PATCH',
          body: JSON.stringify(validated),
        },
        (json) => MeRes.parse(json),
        accessToken,
      );
    },

    signUpload(payload: SignUploadReq, accessToken?: string | null): Promise<SignUploadRes> {
      const validated = SignUploadReq.parse(payload);
      return request(
        '/uploads/sign',
        {
          method: 'POST',
          body: JSON.stringify(validated),
        },
        (json) => SignUploadRes.parse(json),
        accessToken,
      );
    },

    async uploadImageToSignedUrl(
      signedUrl: string,
      fileUri: string,
      contentType: 'image/jpeg',
      uploadOptions?: UploadImageOptions,
    ): Promise<void> {
      const targetUrl = rewriteLocalDevMediaUrl(signedUrl, resolveSupabaseUrl(), options.isDev);
      const effectiveTimeoutMs = uploadOptions?.timeoutMs ?? defaultUploadTimeoutMs;
      const bytes = await readFileBytes(fileUri);

      const controller = new AbortController();
      let timedOut = false;
      const timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, effectiveTimeoutMs);

      let response: Response;
      try {
        response = await fetchFn(targetUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': contentType,
          },
          body: bytes,
          signal: controller.signal,
        });
      } catch (err) {
        if (timedOut || (err instanceof Error && err.name === 'AbortError')) {
          throw new ApiClientError(
            0,
            'TIMEOUT',
            `Photo upload to ${targetUrl} timed out after ${effectiveTimeoutMs}ms.`,
            null,
          );
        }
        const reason = err instanceof Error ? err.message : String(err);
        throw new ApiClientError(
          0,
          'NETWORK_ERROR',
          `Could not upload photo to ${targetUrl}: ${reason}`,
          null,
        );
      } finally {
        clearTimeout(timeoutId);
      }

      if (!response.ok) {
        const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('retry-after'));
        throw new ApiClientError(
          response.status,
          'UPLOAD_FAILED',
          `Photo upload failed with status ${response.status}.`,
          response.headers.get('x-request-id'),
          undefined,
          retryAfterSeconds,
        );
      }
    },

    async createIssue(
      payload: CreateIssueReq,
      idempotencyKey: string,
      accessToken?: string | null,
    ): Promise<IssueDetail> {
      const validated = CreateIssueReq.parse(payload);
      const issue = await request(
        '/issues',
        {
          method: 'POST',
          headers: {
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify(validated),
        },
        (json) => IssueDetail.parse(json),
        accessToken,
      );
      return rewriteIssueDetailMediaUrls(issue, resolveSupabaseUrl(), options.isDev);
    },

    async getNearbyIssues(
      query: NearbyQuery,
      accessToken?: string | null,
    ): Promise<IssueCardPage> {
      const validated = NearbyQuery.parse(query);
      const params = new URLSearchParams({
        lat: String(validated.lat),
        lng: String(validated.lng),
        radiusM: String(validated.radiusM),
        sort: validated.sort,
        limit: String(validated.limit),
      });
      if (validated.category) {
        params.set('category', validated.category);
      }
      if (validated.cursor) {
        params.set('cursor', validated.cursor);
      }
      const page = await request(
        `/issues/nearby?${params.toString()}`,
        { method: 'GET' },
        (json) => IssueCardPage.parse(json),
        accessToken,
      );
      return rewriteIssuePageMediaUrls(page, resolveSupabaseUrl(), options.isDev);
    },

    async getMyIssues(
      params: MyIssuesParams = {},
      accessToken?: string | null,
    ): Promise<IssueCardPage> {
      const qs = new URLSearchParams();
      if (params.cursor) {
        qs.set('cursor', params.cursor);
      }
      if (params.limit !== undefined) {
        qs.set('limit', String(params.limit));
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      const page = await request(
        `/me/issues${suffix}`,
        { method: 'GET' },
        (json) => IssueCardPage.parse(json),
        accessToken,
      );
      return rewriteIssuePageMediaUrls(page, resolveSupabaseUrl(), options.isDev);
    },

    locateWard(lat: number, lng: number): Promise<WardLocateRes> {
      const qs = new URLSearchParams({
        lat: String(lat),
        lng: String(lng),
      });
      return request(
        `/wards/locate?${qs.toString()}`,
        { method: 'GET' },
        parseWardLocateRes,
        null,
      );
    },

    async getIssueDetail(id: string, accessToken?: string | null): Promise<IssueDetail> {
      const detail = await request(
        `/issues/${encodeURIComponent(id)}`,
        { method: 'GET' },
        (json) => IssueDetail.parse(json),
        accessToken,
      );
      return rewriteIssueDetailMediaUrls(detail, resolveSupabaseUrl(), options.isDev);
    },

    getIssueTimeline(id: string, accessToken?: string | null): Promise<TimelineEntry[]> {
      return request(
        `/issues/${encodeURIComponent(id)}/timeline`,
        { method: 'GET' },
        (json) => {
          if (typeof json !== 'object' || json === null || !('items' in json)) {
            throw new Error('Invalid timeline response');
          }
          const rawItems = (json as { items: unknown }).items;
          if (!Array.isArray(rawItems)) {
            throw new Error('Invalid timeline items array');
          }
          return rawItems.map((entry) => TimelineEntry.parse(entry));
        },
        accessToken,
      );
    },

    putReaction(
      id: string,
      type: ReactionType,
      body: ReactionBody,
      accessToken?: string | null,
    ): Promise<ReactionCountsRes> {
      const validatedType = ReactionType.parse(type);
      const validatedBody = ReactionBody.parse(body);
      return request(
        `/issues/${encodeURIComponent(id)}/reactions/${validatedType}`,
        {
          method: 'PUT',
          body: JSON.stringify(validatedBody),
        },
        (json) => ReactionCountsRes.parse(json),
        accessToken,
      );
    },

    deleteReaction(
      id: string,
      type: ReactionType,
      accessToken?: string | null,
    ): Promise<ReactionCountsRes> {
      const validatedType = ReactionType.parse(type);
      return request(
        `/issues/${encodeURIComponent(id)}/reactions/${validatedType}`,
        { method: 'DELETE' },
        (json) => ReactionCountsRes.parse(json),
        accessToken,
      );
    },

    async appealIssue(
      id: string,
      body: AppealReq,
      accessToken?: string | null,
    ): Promise<IssueDetail> {
      const validatedBody = AppealReq.parse(body);
      const detail = await request(
        `/issues/${encodeURIComponent(id)}/appeal`,
        {
          method: 'POST',
          body: JSON.stringify(validatedBody),
        },
        (json) => IssueDetail.parse(json),
        accessToken,
      );
      return rewriteIssueDetailMediaUrls(detail, resolveSupabaseUrl(), options.isDev);
    },

    registerPushToken(payload: PushTokenReq, accessToken?: string | null): Promise<void> {
      const validated = PushTokenReq.parse(payload);
      return request(
        '/push-tokens',
        {
          method: 'POST',
          body: JSON.stringify(validated),
        },
        () => undefined,
        accessToken,
      );
    },

    deleteMe(accessToken?: string | null): Promise<void> {
      return request('/me', { method: 'DELETE' }, () => undefined, accessToken);
    },
  };
}
