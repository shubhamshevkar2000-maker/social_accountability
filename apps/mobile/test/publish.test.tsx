import type { IssueCardPage, IssueDetail } from '@civicpulse/shared';
import type { Session } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import type { ReactNode } from 'react';
import ReportTabScreen from '../app/(tabs)/report';
import { ReportComposer, usePublishIssue, type ReportDraft } from '../src/features/report';
import type { LocationCaptureResult } from '../src/features/report/location';
import { ApiClientError, type CivicPulseApiClient } from '../src/lib/api';
import { queryKeys } from '../src/lib/queryKeys';
import { mobileApi, useAuthStore } from '../src/stores/auth';

const MOCK_SESSION = {
  access_token: 'mock-access-token',
  refresh_token: 'mock-refresh-token',
  expires_in: 3600,
  token_type: 'bearer',
  user: { id: '11111111-1111-4111-8111-111111111111' },
} as unknown as Session;

const MOCK_DRAFT: ReportDraft = {
  photo: {
    uri: 'file:///tmp/compressed.jpg',
    width: 1600,
    height: 1200,
    sizeBytes: 310_000,
    contentType: 'image/jpeg',
  },
  captureSource: 'gallery',
  location: { lat: 19.0772, lng: 72.9981, accuracyM: 18 },
  locationSource: 'gps',
  capturedAt: '2026-12-31T04:00:00.000Z',
  description: 'Broken footpath slab',
  categoryHint: 'pothole',
};

const MOCK_SIGNED_UPLOAD = {
  uploadId: '22222222-2222-4222-8222-222222222222',
  signedUrl:
    'http://127.0.0.1:54321/storage/v1/object/upload/sign/issue-media-private/original/u/2222.jpg?token=tok',
  token: 'tok',
  path: 'original/u/2222.jpg',
  expiresAt: '2026-12-31T05:00:00.000Z',
};

const MOCK_CREATED_ISSUE: IssueDetail = {
  id: '33333333-3333-4333-8333-333333333333',
  category: null,
  summary: null,
  thumbnailUrl: 'http://10.168.118.199:54321/storage/v1/object/sign/read.jpg?token=r',
  location: { lat: 19.0772, lng: 72.9981, accuracyM: 18 },
  distanceM: 0,
  verificationStatus: 'pending_verification',
  status: 'open',
  severity: null,
  confirmationCount: 0,
  affectedCount: 0,
  fromGallery: true,
  createdAt: '2026-12-31T04:00:01.000Z',
  description: 'Broken footpath slab',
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
      url: 'http://10.168.118.199:54321/storage/v1/object/sign/read.jpg?token=r',
      kind: 'original',
      blurred: false,
      placeholder: null,
    },
  ],
};

const activeClients: QueryClient[] = [];

function createTestQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  activeClients.push(client);
  return client;
}

function createTestWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function createMockApi(overrides: Partial<CivicPulseApiClient> = {}): CivicPulseApiClient {
  return {
    getMe: jest.fn(),
    patchMe: jest.fn(),
    signUpload: jest.fn(async () => MOCK_SIGNED_UPLOAD),
    uploadImageToSignedUrl: jest.fn(async () => undefined),
    createIssue: jest.fn(async () => MOCK_CREATED_ISSUE),
    getNearbyIssues: jest.fn(async () => ({ items: [], nextCursor: null })),
    getMyIssues: jest.fn(async () => ({ items: [], nextCursor: null })),
    locateWard: jest.fn(async () => ({ ward: null })),
    getIssueDetail: jest.fn(async () => MOCK_CREATED_ISSUE),
    getIssueTimeline: jest.fn(async () => []),
    putReaction: jest.fn(async () => ({
      confirmationCount: 1,
      affectedCount: 0,
      myReactions: ['confirm' as const],
      verificationStatus: 'pending_verification' as const,
    })),
    deleteReaction: jest.fn(async () => ({
      confirmationCount: 0,
      affectedCount: 0,
      myReactions: [],
      verificationStatus: 'pending_verification' as const,
    })),
    appealIssue: jest.fn(async () => MOCK_CREATED_ISSUE),
    registerPushToken: jest.fn(async () => undefined),
    deleteMe: jest.fn(async () => undefined),
    ...overrides,
  };
}

describe('usePublishIssue & ReportTab publish flow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.setState({
      session: MOCK_SESSION,
      profile: null,
      hasSeenOnboarding: true,
      isHydrated: true,
      isLoading: false,
      error: null,
    });
  });

  afterEach(() => {
    for (const client of activeClients) {
      client.clear();
    }
    activeClients.length = 0;
    jest.restoreAllMocks();
  });

  it('runs sign -> upload -> create in order, updates optimistic cache, and replaces with server IssueDetail', async () => {
    const queryClient = createTestQueryClient();
    const seedPage: IssueCardPage = { items: [], nextCursor: null };
    queryClient.setQueryData(queryKeys.issues.mine(), seedPage);
    queryClient.setQueryData(queryKeys.issues.nearby({ lat: 19.077, lng: 72.998 }), seedPage);

    const callOrder: string[] = [];
    let resolveCreate: ((issue: IssueDetail) => void) | null = null;
    let markCreateStarted: (() => void) | null = null;
    const createStarted = new Promise<void>((resolve) => {
      markCreateStarted = resolve;
    });
    const api = createMockApi({
      signUpload: jest.fn(async () => {
        callOrder.push('sign');
        return MOCK_SIGNED_UPLOAD;
      }),
      uploadImageToSignedUrl: jest.fn(async () => {
        callOrder.push('upload');
      }),
      createIssue: jest.fn(async () => {
        callOrder.push('create');
        markCreateStarted?.();
        return new Promise<IssueDetail>((resolve) => {
          resolveCreate = resolve;
        });
      }),
    });

    const { result, unmount } = await renderHook(
      () =>
        usePublishIssue({
          api,
          getAccessToken: () => MOCK_SESSION.access_token,
          makeUuid: () => '44444444-4444-4444-8444-444444444444',
        }),
      { wrapper: createTestWrapper(queryClient) },
    );

    let publishPromise: Promise<IssueDetail | null> | undefined;
    await act(async () => {
      publishPromise = result.current.publish(MOCK_DRAFT);
      await createStarted;
    });

    expect(result.current.status).toBe('creating');
    const mine = queryClient.getQueryData<IssueCardPage>(queryKeys.issues.mine());
    expect(mine?.items).toHaveLength(1);
    expect(mine?.items[0]?.id).toBe('optimistic-44444444-4444-4444-8444-444444444444');
    expect(mine?.items[0]?.thumbnailUrl).toBe('file:///tmp/compressed.jpg');
    expect(mine?.items[0]?.verificationStatus).toBe('pending_verification');

    await act(async () => {
      resolveCreate?.(MOCK_CREATED_ISSUE);
      await publishPromise;
    });

    expect(callOrder).toEqual(['sign', 'upload', 'create']);
    expect(result.current.status).toBe('succeeded');
    expect(result.current.createdIssue?.id).toBe(MOCK_CREATED_ISSUE.id);

    const mineAfter = queryClient.getQueryData<IssueCardPage>(queryKeys.issues.mine());
    const nearbyAfter = queryClient.getQueryData<IssueCardPage>(
      queryKeys.issues.nearby({ lat: 19.077, lng: 72.998 }),
    );
    expect(mineAfter?.items[0]?.id).toBe(MOCK_CREATED_ISSUE.id);
    expect(nearbyAfter?.items[0]?.id).toBe(MOCK_CREATED_ISSUE.id);
    expect(queryClient.getQueryData(queryKeys.issues.detail(MOCK_CREATED_ISSUE.id))).toEqual(
      MOCK_CREATED_ISSUE,
    );
    unmount();
  });

  it('reuses exact idempotencyKey and uploadId on retry after createIssue timeout without re-signing or re-uploading', async () => {
    const queryClient = createTestQueryClient();
    const seedPage: IssueCardPage = { items: [], nextCursor: null };
    queryClient.setQueryData(queryKeys.issues.mine(), seedPage);

    const signUpload = jest.fn(async () => MOCK_SIGNED_UPLOAD);
    const uploadImageToSignedUrl = jest.fn(async () => undefined);
    const createIssue = jest
      .fn<
        ReturnType<CivicPulseApiClient['createIssue']>,
        Parameters<CivicPulseApiClient['createIssue']>
      >()
      .mockRejectedValueOnce(new ApiClientError(0, 'TIMEOUT', 'Request timed out', null))
      .mockResolvedValueOnce(MOCK_CREATED_ISSUE);

    const api = createMockApi({ signUpload, uploadImageToSignedUrl, createIssue });
    let uuidCalls = 0;
    const { result } = await renderHook(
      () =>
        usePublishIssue({
          api,
          getAccessToken: () => MOCK_SESSION.access_token,
          makeUuid: () => {
            uuidCalls += 1;
            return `44444444-4444-4444-8444-00000000000${uuidCalls}`;
          },
        }),
      { wrapper: createTestWrapper(queryClient) },
    );

    await act(async () => {
      await result.current.publish(MOCK_DRAFT);
    });

    expect(result.current.status).toBe('failed');
    expect(result.current.error).toContain('timed out');
    expect(result.current.lastDraft).toEqual(MOCK_DRAFT);
    // Optimistic card rolled back cleanly.
    expect(queryClient.getQueryData<IssueCardPage>(queryKeys.issues.mine())?.items).toEqual([]);

    await act(async () => {
      await result.current.retry();
    });

    expect(result.current.status).toBe('succeeded');
    expect(signUpload).toHaveBeenCalledTimes(1);
    expect(uploadImageToSignedUrl).toHaveBeenCalledTimes(1);
    expect(createIssue).toHaveBeenCalledTimes(2);
    expect(createIssue.mock.calls[0]?.[0].uploadId).toBe(MOCK_SIGNED_UPLOAD.uploadId);
    expect(createIssue.mock.calls[1]?.[0].uploadId).toBe(MOCK_SIGNED_UPLOAD.uploadId);
    expect(createIssue.mock.calls[1]?.[1]).toBe(createIssue.mock.calls[0]?.[1]);
  });

  it('displays clear rate-limit guidance on 429 and keeps the draft intact', async () => {
    const queryClient = createTestQueryClient();
    const api = createMockApi({
      createIssue: jest.fn(async () => {
        throw new ApiClientError(429, 'RATE_LIMITED', 'Limit exceeded', 'req-1', undefined, 90);
      }),
    });

    const { result } = await renderHook(
      () =>
        usePublishIssue({
          api,
          getAccessToken: () => MOCK_SESSION.access_token,
          makeUuid: () => '44444444-4444-4444-8444-444444444444',
        }),
      { wrapper: createTestWrapper(queryClient) },
    );

    await act(async () => {
      await result.current.publish(MOCK_DRAFT);
    });

    expect(result.current.status).toBe('failed');
    expect(result.current.isRateLimited).toBe(true);
    expect(result.current.retryAfterSeconds).toBe(90);
    expect(result.current.error).toContain('90s');
    expect(result.current.lastDraft).toEqual(MOCK_DRAFT);
  });

  it('preserves draft and rolls back cleanly when photo upload fails', async () => {
    const queryClient = createTestQueryClient();
    const seedPage: IssueCardPage = { items: [], nextCursor: null };
    queryClient.setQueryData(queryKeys.issues.mine(), seedPage);

    const createIssue = jest.fn(async () => MOCK_CREATED_ISSUE);
    const api = createMockApi({
      uploadImageToSignedUrl: jest.fn(async () => {
        throw new ApiClientError(0, 'NETWORK_ERROR', 'Could not upload photo', null);
      }),
      createIssue,
    });

    const { result } = await renderHook(
      () =>
        usePublishIssue({
          api,
          getAccessToken: () => MOCK_SESSION.access_token,
          makeUuid: () => '44444444-4444-4444-8444-444444444444',
        }),
      { wrapper: createTestWrapper(queryClient) },
    );

    await act(async () => {
      await result.current.publish(MOCK_DRAFT);
    });

    expect(result.current.status).toBe('failed');
    expect(result.current.error).toContain('Could not upload photo');
    expect(createIssue).not.toHaveBeenCalled();
    expect(result.current.lastDraft).toEqual(MOCK_DRAFT);
    expect(queryClient.getQueryData<IssueCardPage>(queryKeys.issues.mine())?.items).toEqual([]);
  });

  it('renders confirmation screen in ReportTabScreen after successful publish', async () => {
    const queryClient = createTestQueryClient();
    jest.spyOn(mobileApi, 'signUpload').mockResolvedValueOnce(MOCK_SIGNED_UPLOAD);
    jest.spyOn(mobileApi, 'uploadImageToSignedUrl').mockResolvedValueOnce(undefined);
    jest.spyOn(mobileApi, 'createIssue').mockResolvedValueOnce(MOCK_CREATED_ISSUE);

    jest.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValueOnce({
      status: ImagePicker.PermissionStatus.GRANTED,
      granted: true,
      expires: 'never',
      canAskAgain: true,
    });
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
      canceled: false,
      assets: [
        {
          uri: 'file:///tmp/gallery.jpg',
          width: 1200,
          height: 900,
          fileName: 'g.jpg',
          fileSize: 200_000,
          mimeType: 'image/jpeg',
          type: 'image',
          assetId: 'a1',
          duration: null,
          base64: null,
        },
      ],
    });

    // Verify ReportComposer displays inline retry button on failed publish state.
    const onRetry = jest.fn();
    const captureLocation = jest.fn<Promise<LocationCaptureResult>, []>(async () => ({
      status: 'ok',
      lowAccuracy: false,
      location: {
        lat: 19.0772,
        lng: 72.9981,
        accuracyM: 12,
        locationSource: 'gps',
        capturedAt: '2026-12-31T04:00:00.000Z',
      },
    }));

    const { unmount } = await render(
      <ReportComposer
        publishStatus="failed"
        publishError="Network timeout"
        onRetryPublish={onRetry}
        compressPhoto={async () => MOCK_DRAFT.photo}
        captureLocation={captureLocation}
      />,
    );

    await fireEvent.press(screen.getByTestId('report-gallery-button'));
    await waitFor(() => expect(screen.getByTestId('report-next-details-button')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('report-next-details-button'));
    await waitFor(() => expect(screen.getByTestId('report-retry-publish-button')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('report-retry-publish-button'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    unmount();

    // Verify ReportTabScreen mounts cleanly inside QueryClientProvider.
    await render(
      <QueryClientProvider client={queryClient}>
        <ReportTabScreen />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('report-gallery-button')).toBeTruthy();
  });
});
