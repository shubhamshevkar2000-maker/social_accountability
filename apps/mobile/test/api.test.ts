import { ApiClientError, createApiClient } from '../src/lib/api';
import { normalizeApiBaseUrl } from '../src/lib/env';

const VALID_ME = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Asha',
  role: 'citizen',
  isModerator: false,
  locale: 'en',
  consentAcceptedAt: '2026-12-30T06:00:00.000Z',
  consentVersion: 'v1.0',
  scopes: [],
};

describe('mobile API client', () => {
  it('normalizes EXPO_PUBLIC_API_URL without duplicating /api/v1', () => {
    expect(normalizeApiBaseUrl('http://10.0.2.2:3001')).toBe('http://10.0.2.2:3001/api/v1');
    expect(normalizeApiBaseUrl('http://10.0.2.2:3001/')).toBe('http://10.0.2.2:3001/api/v1');
    expect(normalizeApiBaseUrl('http://10.0.2.2:3001/api/v1')).toBe('http://10.0.2.2:3001/api/v1');
    expect(normalizeApiBaseUrl('http://10.0.2.2:3001/api/v1/')).toBe('http://10.0.2.2:3001/api/v1');
  });

  it('attaches Bearer token and parses MeRes for GET /me and PATCH /me', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(VALID_ME), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(VALID_ME), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:3001/api/v1',
      getAccessToken: () => 'jwt-access-token',
      fetchImpl: fetchMock,
    });

    const me = await client.getMe();
    expect(me.id).toBe(VALID_ME.id);
    const getCall = fetchMock.mock.calls[0];
    expect(getCall?.[0]).toBe('http://localhost:3001/api/v1/me');
    const getHeaders = new Headers(getCall?.[1]?.headers);
    expect(getHeaders.get('Authorization')).toBe('Bearer jwt-access-token');

    await client.patchMe({ consentVersion: 'v1.0' });
    const patchCall = fetchMock.mock.calls[1];
    expect(patchCall?.[0]).toBe('http://localhost:3001/api/v1/me');
    expect(patchCall?.[1]?.method).toBe('PATCH');
    expect(patchCall?.[1]?.body).toBe(JSON.stringify({ consentVersion: 'v1.0' }));
  });

  it('parses structured ApiError responses into ApiClientError', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'CONSENT_REQUIRED',
              message: 'Consent must be accepted before performing this action',
              requestId: 'req-abc',
            },
          }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        ),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:3001',
      getAccessToken: () => 'jwt-access-token',
      fetchImpl: fetchMock,
    });

    await expect(client.getMe()).rejects.toMatchObject({
      name: ApiClientError.name,
      status: 422,
      code: 'CONSENT_REQUIRED',
      requestId: 'req-abc',
    });
  });

  it('uses an explicit access token directly without calling getAccessToken', async () => {
    const getAccessToken = jest.fn(() => 'store-token');
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(VALID_ME), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://localhost:3001/api/v1',
      getAccessToken,
      fetchImpl: fetchMock,
    });

    await client.getMe('explicit-jwt-token');
    expect(getAccessToken).not.toHaveBeenCalled();
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Authorization')).toBe('Bearer explicit-jwt-token');
  });

  it('aborts hanging requests after timeoutMs and surfaces the target URL', async () => {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted.');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    );

    const client = createApiClient({
      baseUrl: 'http://10.0.0.5:3001',
      getAccessToken: () => 'jwt-access-token',
      fetchImpl: fetchMock,
      timeoutMs: 30,
    });

    await expect(client.getMe()).rejects.toMatchObject({
      name: ApiClientError.name,
      status: 0,
      code: 'TIMEOUT',
      message: expect.stringContaining('http://10.0.0.5:3001/api/v1/me'),
    });
  });

  it('wraps network errors with NETWORK_ERROR and the target URL', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockRejectedValueOnce(new TypeError('Network request failed'));

    const client = createApiClient({
      baseUrl: 'http://10.0.0.5:3001/api/v1',
      getAccessToken: () => 'jwt-access-token',
      fetchImpl: fetchMock,
    });

    await expect(client.getMe()).rejects.toMatchObject({
      name: ApiClientError.name,
      status: 0,
      code: 'NETWORK_ERROR',
      message: expect.stringContaining('http://10.0.0.5:3001/api/v1/me'),
    });
  });
});
