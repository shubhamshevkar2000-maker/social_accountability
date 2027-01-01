import { ApiError, MeRes } from '@civicpulse/shared';
import { getPublicEnv } from '@/lib/env';

export const DEFAULT_API_TIMEOUT_MS = 10_000;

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

/** Calls `API-002 GET /api/v1/me` and strictly validates the response with `@civicpulse/shared`. */
export async function fetchMe(
  accessToken: string,
  options: ApiFetchOptions = {},
): Promise<MeRes> {
  const baseUrl = (options.baseUrl ?? getPublicEnv().apiUrl).replace(/\/+$/, '');
  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetchFn(`${baseUrl}/me`, {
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
      throw new ApiClientError(0, 'TIMEOUT', `Request to ${baseUrl}/me timed out after ${timeoutMs}ms`);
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

  const parsed = MeRes.safeParse(body);
  if (!parsed.success) {
    throw new ApiClientError(
      502,
      'INVALID_RESPONSE',
      'API returned an invalid /me profile payload.',
    );
  }

  return parsed.data;
}
