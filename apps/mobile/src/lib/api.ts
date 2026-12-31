import {
  ApiError,
  CreateIssueReq,
  IssueDetail,
  MeRes,
  PatchMeReq,
  SignUploadReq,
  SignUploadRes,
} from '@civicpulse/shared';
import { File } from 'expo-file-system';
import { getPublicConfig, normalizeApiBaseUrl } from './env';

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
 * Local Wi-Fi dev safeguard: when running in `__DEV__`, if Supabase returns a signed URL pointing
 * at `127.0.0.1`/`localhost` while `EXPO_PUBLIC_SUPABASE_URL` uses a LAN IP (e.g. `10.x.x.x`),
 * rewrite only the origin so direct phone uploads succeed without touching production URLs.
 */
export function rewriteLocalDevUploadUrl(
  signedUrl: string,
  publicSupabaseUrl: string,
  isDev: boolean = typeof __DEV__ !== 'undefined' && __DEV__,
): string {
  if (!isDev || !publicSupabaseUrl) {
    return signedUrl;
  }
  try {
    const target = new URL(signedUrl);
    const configured = new URL(publicSupabaseUrl);
    if (isLoopbackHost(target.hostname) && !isLoopbackHost(configured.hostname)) {
      target.protocol = configured.protocol;
      target.hostname = configured.hostname;
      target.port = configured.port;
      return target.toString();
    }
    return signedUrl;
  } catch {
    return signedUrl;
  }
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
      const supabaseUrl = options.supabaseUrl ?? getPublicConfig().supabaseUrl;
      const targetUrl = rewriteLocalDevUploadUrl(signedUrl, supabaseUrl, options.isDev);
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

    createIssue(
      payload: CreateIssueReq,
      idempotencyKey: string,
      accessToken?: string | null,
    ): Promise<IssueDetail> {
      const validated = CreateIssueReq.parse(payload);
      return request(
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
    },
  };
}
