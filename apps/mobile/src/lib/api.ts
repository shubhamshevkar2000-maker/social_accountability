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

export interface ApiClientOptions {
  baseUrl?: string;
  getAccessToken: () => Promise<string | null> | string | null;
  fetchImpl?: typeof fetch;
}

export interface CivicPulseApiClient {
  getMe(): Promise<MeRes>;
  patchMe(payload: PatchMeReq): Promise<MeRes>;
}

/** Creates a typed HTTP client talking exclusively to `${EXPO_PUBLIC_API_URL}/api/v1`. */
export function createApiClient(options: ApiClientOptions): CivicPulseApiClient {
  const fetchFn = options.fetchImpl ?? fetch;

  async function request<T>(
    path: string,
    init: RequestInit,
    parse: (json: unknown) => T,
  ): Promise<T> {
    const baseUrl = normalizeApiBaseUrl(options.baseUrl ?? getPublicConfig().apiUrl);
    const token = await options.getAccessToken();
    const headers = new Headers(init.headers);

    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const response = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers,
    });

    let body: unknown = null;
    const text = await response.text();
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
    getMe(): Promise<MeRes> {
      return request('/me', { method: 'GET' }, (json) => MeRes.parse(json));
    },

    patchMe(payload: PatchMeReq): Promise<MeRes> {
      const validated = PatchMeReq.parse(payload);
      return request(
        '/me',
        {
          method: 'PATCH',
          body: JSON.stringify(validated),
        },
        (json) => MeRes.parse(json),
      );
    },
  };
}
