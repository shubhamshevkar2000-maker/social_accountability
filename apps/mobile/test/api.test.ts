import {
  ApiClientError,
  createApiClient,
  rewriteLocalDevMediaUrl,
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

  it('fetches nearby issues, my issues, ward locate, and rewrites loopback media URLs in __DEV__', async () => {
    const rawThumb =
      'http://127.0.0.1:54321/storage/v1/object/sign/issue-media-private/blur/a.jpg?token=rtok';
    const cardPage = {
      items: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          category: 'pothole',
          summary: 'Deep pothole near bus stop',
          thumbnailUrl: rawThumb,
          location: { lat: 19.077, lng: 72.998 },
          distanceM: 250,
          verificationStatus: 'ai_verified',
          status: 'open',
          severity: 3,
          confirmationCount: 2,
          affectedCount: 1,
          fromGallery: false,
          createdAt: '2026-12-31T04:00:00.000Z',
        },
      ],
      nextCursor: 'cursor-page-2',
    };

    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(cardPage), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(cardPage), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(cardPage), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ward: { id: 'w-1', name: 'VASHI-PILOT' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://10.29.182.203:3001/api/v1',
      supabaseUrl: 'http://10.29.182.203:54321',
      getAccessToken: () => null,
      fetchImpl: fetchMock,
      isDev: true,
    });

    // Signed-out nearby call (no Authorization header)
    const nearbyAnon = await client.getNearbyIssues(
      { lat: 19.077, lng: 72.998, radiusM: 3000, sort: 'priority', category: 'pothole', limit: 20 },
      null,
    );
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://10.29.182.203:3001/api/v1/issues/nearby?lat=19.077&lng=72.998&radiusM=3000&sort=priority&limit=20&category=pothole',
    );
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBeNull();
    expect(nearbyAnon.items[0]?.thumbnailUrl).toBe(
      'http://10.29.182.203:54321/storage/v1/object/sign/issue-media-private/blur/a.jpg?token=rtok',
    );

    // Signed-in nearby call attaches Bearer token
    await client.getNearbyIssues(
      { lat: 19.077, lng: 72.998, radiusM: 3000, sort: 'recent', limit: 20, cursor: 'cursor-page-2' },
      'user-jwt',
    );
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer user-jwt',
    );
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('cursor=cursor-page-2');

    // My reports call
    const mine = await client.getMyIssues({ cursor: 'c1', limit: 10 }, 'user-jwt');
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      'http://10.29.182.203:3001/api/v1/me/issues?cursor=c1&limit=10',
    );
    expect(mine.items[0]?.thumbnailUrl).toBe(
      'http://10.29.182.203:54321/storage/v1/object/sign/issue-media-private/blur/a.jpg?token=rtok',
    );

    // Ward locate call
    const located = await client.locateWard(19.077, 72.998);
    expect(located.ward).toEqual({ id: 'w-1', name: 'VASHI-PILOT' });
    expect(fetchMock.mock.calls[3]?.[0]).toBe(
      'http://10.29.182.203:3001/api/v1/wards/locate?lat=19.077&lng=72.998',
    );

    // Production URLs are untouched even in __DEV__, and loopback is untouched when isDev=false.
    const prodUrl = 'https://proj.supabase.co/storage/v1/object/public/issue-media-public/a.jpg';
    expect(rewriteLocalDevMediaUrl(prodUrl, 'http://10.29.182.203:54321', true)).toBe(prodUrl);
    expect(rewriteLocalDevMediaUrl(rawThumb, 'http://10.29.182.203:54321', false)).toBe(rawThumb);
  });

  it('fetches issue detail (rewriting dev media URLs), timeline, reactions, and appeal', async () => {
    const issueId = '77777777-7777-4777-8777-777777777777';
    const loopbackMedia =
      'http://127.0.0.1:54321/storage/v1/object/sign/issue-media-private/orig.jpg?token=rt';
    const rewrittenMedia =
      'http://10.29.182.203:54321/storage/v1/object/sign/issue-media-private/orig.jpg?token=rt';

    const detail = {
      id: issueId,
      category: 'pothole',
      summary: 'Deep pothole',
      thumbnailUrl: loopbackMedia,
      location: { lat: 19.077, lng: 72.998 },
      distanceM: 120,
      verificationStatus: 'rejected',
      status: 'open',
      severity: 3,
      confirmationCount: 1,
      affectedCount: 0,
      fromGallery: false,
      createdAt: '2026-12-31T04:00:00.000Z',
      description: 'Deep pothole near signal',
      reporterName: 'Asha',
      isMine: true,
      myReactions: [],
      rejectionReason: 'Photo appears blurry',
      appealedAt: null,
      appealReason: null,
      canAppeal: true,
      departmentName: null,
      media: [{ url: loopbackMedia, kind: 'original', blurred: false, placeholder: null }],
    };

    const timeline = {
      items: [
        {
          toStatus: 'open',
          actorType: 'citizen',
          publicNote: 'Issue reported',
          createdAt: '2026-12-31T04:00:00.000Z',
        },
      ],
    };

    const reactionRes = {
      confirmationCount: 2,
      affectedCount: 0,
      myReactions: ['confirm'],
      verificationStatus: 'ai_verified',
    };

    const appealedDetail = {
      ...detail,
      verificationStatus: 'manual_review',
      canAppeal: false,
      appealedAt: '2026-12-31T05:00:00.000Z',
      appealReason: 'Clear pothole in daylight',
    };

    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify(detail), { status: 200, headers: { 'content-type': 'application/json' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(timeline), { status: 200, headers: { 'content-type': 'application/json' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(reactionRes), { status: 200, headers: { 'content-type': 'application/json' } }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...reactionRes, confirmationCount: 1, myReactions: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(appealedDetail), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );

    const client = createApiClient({
      baseUrl: 'http://10.29.182.203:3001/api/v1',
      supabaseUrl: 'http://10.29.182.203:54321',
      getAccessToken: () => 'jwt-token',
      fetchImpl: fetchMock,
      isDev: true,
    });

    const fetchedDetail = await client.getIssueDetail(issueId, 'jwt-token');
    expect(fetchedDetail.thumbnailUrl).toBe(rewrittenMedia);
    expect(fetchedDetail.media[0]?.url).toBe(rewrittenMedia);

    const fetchedTimeline = await client.getIssueTimeline(issueId, 'jwt-token');
    expect(fetchedTimeline).toHaveLength(1);
    expect(fetchedTimeline[0]?.publicNote).toBe('Issue reported');

    const putRes = await client.putReaction(issueId, 'confirm', {}, 'jwt-token');
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      `http://10.29.182.203:3001/api/v1/issues/${issueId}/reactions/confirm`,
    );
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe('PUT');
    expect(putRes.confirmationCount).toBe(2);

    const delRes = await client.deleteReaction(issueId, 'confirm', 'jwt-token');
    expect(fetchMock.mock.calls[3]?.[1]?.method).toBe('DELETE');
    expect(delRes.myReactions).toEqual([]);

    const appealed = await client.appealIssue(
      issueId,
      { reason: 'Clear pothole in daylight' },
      'jwt-token',
    );
    expect(fetchMock.mock.calls[4]?.[0]).toBe(
      `http://10.29.182.203:3001/api/v1/issues/${issueId}/appeal`,
    );
    expect(appealed.verificationStatus).toBe('manual_review');
    expect(appealed.canAppeal).toBe(false);
    expect(appealed.media[0]?.url).toBe(rewrittenMedia);
  });

  it('registers push token (204) and deletes account (204)', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 'DELETE_FAILED',
              message: 'Could not delete auth account',
              requestId: 'req-del',
            },
          }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        ),
      );

    const client = createApiClient({
      baseUrl: 'http://10.29.182.203:3001/api/v1',
      getAccessToken: () => 'jwt-token',
      fetchImpl: fetchMock,
    });

    await expect(
      client.registerPushToken(
        { token: 'ExponentPushToken[abcdef123456]', platform: 'android' },
        'explicit-token',
      ),
    ).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://10.29.182.203:3001/api/v1/push-tokens');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(
      JSON.stringify({ token: 'ExponentPushToken[abcdef123456]', platform: 'android' }),
    );

    await expect(client.deleteMe('explicit-token')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[1]?.[0]).toBe('http://10.29.182.203:3001/api/v1/me');
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('DELETE');

    await expect(client.deleteMe('explicit-token')).rejects.toMatchObject({
      name: ApiClientError.name,
      status: 500,
      code: 'DELETE_FAILED',
      requestId: 'req-del',
    });
  });
});
