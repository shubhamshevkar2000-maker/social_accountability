import {
  ApiClientError,
  createApiClient,
  rewriteLocalDevUploadUrl,
} from '../src/lib/api';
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

  it('signs uploads, rewrites local loopback origin in __DEV__, and PUTs raw JPEG bytes', async () => {
    const signRes = {
      uploadId: '22222222-2222-4222-8222-222222222222',
      signedUrl:
        'http://127.0.0.1:54321/storage/v1/object/upload/sign/issue-media-private/original/u/f.jpg?token=tok_1',
      token: 'tok_1',
      path: 'original/u/f.jpg',
      expiresAt: '2026-12-31T10:00:00.000Z',
    };
    const rawBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]).buffer;
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(signRes), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    const readFileBytes = jest.fn(async () => rawBytes);

    const client = createApiClient({
      baseUrl: 'http://10.168.118.199:3001/api/v1',
      supabaseUrl: 'http://10.168.118.199:54321',
      getAccessToken: () => 'jwt-token',
      fetchImpl: fetchMock,
      readFileBytes,
      isDev: true,
    });

    const signed = await client.signUpload(
      { purpose: 'original', contentType: 'image/jpeg', sizeBytes: 312_000 },
      'explicit-token',
    );
    expect(signed.uploadId).toBe(signRes.uploadId);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://10.168.118.199:3001/api/v1/uploads/sign');

    await client.uploadImageToSignedUrl(
      signed.signedUrl,
      'file:///tmp/photo.jpg',
      'image/jpeg',
    );

    expect(readFileBytes).toHaveBeenCalledWith('file:///tmp/photo.jpg');
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'http://10.168.118.199:54321/storage/v1/object/upload/sign/issue-media-private/original/u/f.jpg?token=tok_1',
    );
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('PUT');
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get('Content-Type')).toBe(
      'image/jpeg',
    );
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(rawBytes);

    // Production / non-dev or non-loopback URLs must never be rewritten.
    const prodUrl =
      'https://abc.supabase.co/storage/v1/object/upload/sign/issue-media-private/a.jpg?token=t';
    expect(rewriteLocalDevUploadUrl(prodUrl, 'http://10.168.118.199:54321', true)).toBe(prodUrl);
    expect(
      rewriteLocalDevUploadUrl(signRes.signedUrl, 'http://10.168.118.199:54321', false),
    ).toBe(signRes.signedUrl);
  });

  it('sends Idempotency-Key on createIssue and parses Retry-After on 429 RATE_LIMITED', async () => {
    const issueDetail = {
      id: '33333333-3333-4333-8333-333333333333',
      category: null,
      summary: null,
      thumbnailUrl: 'http://10.168.118.199:54321/storage/v1/object/sign/x.jpg?token=r',
      location: { lat: 19.077, lng: 72.998, accuracyM: 12 },
      distanceM: 0,
      verificationStatus: 'pending_verification',
      status: 'open',
      severity: null,
      confirmationCount: 0,
      affectedCount: 0,
      fromGallery: false,
      createdAt: '2026-12-31T04:00:00.000Z',
      description: 'Large pothole near gate',
      reporterName: 'Asha',
      isMine: true,
      myReactions: [],
      rejectionReason: null,
      appealedAt: null,
      appealReason: null,
      canAppeal: false,
      departmentName: null,
      media: [
        {
          url: 'http://10.168.118.199:54321/storage/v1/object/sign/x.jpg?token=r',
          kind: 'original',
          blurred: false,
          placeholder: null,
        },
      ],
    };

    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(issueDetail), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'RATE_LIMITED',
              message: 'Too many reports submitted',
              requestId: 'req-429',
            },
          }),
          {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'retry-after': '120',
            },
          },
        ),
      );

    const client = createApiClient({
      baseUrl: 'http://10.168.118.199:3001/api/v1',
      getAccessToken: () => 'jwt-token',
      fetchImpl: fetchMock,
    });

    const req = {
      uploadId: '22222222-2222-4222-8222-222222222222',
      location: { lat: 19.077, lng: 72.998, accuracyM: 12 },
      locationSource: 'gps' as const,
      capturedAt: '2026-12-31T04:00:00.000Z',
      captureSource: 'camera' as const,
      description: 'Large pothole near gate',
    };

    const created = await client.createIssue(
      req,
      '44444444-4444-4444-8444-444444444444',
      'explicit-token',
    );
    expect(created.id).toBe(issueDetail.id);
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get('Idempotency-Key')).toBe('44444444-4444-4444-8444-444444444444');
    expect(headers.get('Authorization')).toBe('Bearer explicit-token');

    await expect(
      client.createIssue(req, '55555555-5555-4555-8555-555555555555', 'explicit-token'),
    ).rejects.toMatchObject({
      name: ApiClientError.name,
      status: 429,
      code: 'RATE_LIMITED',
      retryAfterSeconds: 120,
    });
  });
});
