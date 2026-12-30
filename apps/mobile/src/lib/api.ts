import { ApiError, MeRes, PatchMeReq } from '@civicpulse/shared';
import { getPublicConfig, normalizeApiBaseUrl } from './env';

/** Typed error thrown when the CivicPulse API returns a non-2xx response. */
export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly requestId: string | null;
  public readonly details?: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId: string | null,
    details?: unknown,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export const DEFAULT_API_TIMEOUT_MS = 10_000;

export interface ApiClientOptions {
  baseUrl?: string;
  getAccessToken: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface CivicPulseApiClient {
  getMe(accessToken?: string | null): Promise<MeRes>;
  patchMe(payload: PatchMeReq, accessToken?: string | null): Promise<MeRes>;
}

/** Creates a typed HTTP client talking exclusively to `${EXPO_PUBLIC_API_URL}/api/v1`. */
export function createApiClient(options: ApiClientOptions): CivicPulseApiClient {
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;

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
      throw new ApiClientError(
        0,
        'NETWORK_ERROR',
        `Could not reach ${url}: ${reason}`,
        null,
      );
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
      const parsedError = ApiError.safeParse(body);
      if (parsedError.success) {
        throw new ApiClientError(
          response.status,
          parsedError.data.error.code,
          parsedError.data.error.message,
          parsedError.data.error.requestId,
          parsedError.data.error.details,
        );
      }
      throw new ApiClientError(
        response.status,
        'REQUEST_FAILED',
        `Request failed with status ${response.status}`,
        response.headers.get('x-request-id'),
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
  };
}
