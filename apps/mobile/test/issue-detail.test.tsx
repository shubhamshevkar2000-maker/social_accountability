import type { IssueDetail, TimelineEntry } from '@civicpulse/shared';
import type { Session } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import IssueDetailScreen from '../app/issues/[id]';
import { ApiClientError } from '../src/lib/api';
import { queryKeys } from '../src/lib/queryKeys';
import { mobileApi, useAuthStore } from '../src/stores/auth';

const ISSUE_ID = '88888888-8888-4888-8888-888888888888';

const MOCK_SESSION = {
  access_token: 'mock-access-token',
  refresh_token: 'mock-refresh-token',
  expires_in: 3600,
  token_type: 'bearer',
  user: { id: '11111111-1111-4111-8111-111111111111' },
} as unknown as Session;

function makeDetail(overrides: Partial<IssueDetail> = {}): IssueDetail {
  return {
    id: ISSUE_ID,
    category: 'pothole',
    summary: 'Deep pothole near bus stop',
    thumbnailUrl: 'http://10.29.182.203:54321/storage/v1/object/public/p.jpg',
    location: { lat: 19.07712, lng: 72.99834 },
    distanceM: 210,
    verificationStatus: 'needs_community_verification',
    status: 'open',
    severity: 3,
    confirmationCount: 2,
    affectedCount: 1,
    fromGallery: true,
    createdAt: '2026-12-31T04:00:00.000Z',
    description: 'Large crater blocking the left lane.',
    reporterName: 'Asha',
    isMine: false,
    myReactions: [],
    rejectionReason: null,
    appealedAt: null,
    appealReason: null,
    canAppeal: false,
    departmentName: 'Roads',
    media: [
      {
        url: null,
        kind: 'original',
        blurred: false,
        placeholder: 'pending',
      },
      {
        url: 'http://10.29.182.203:54321/storage/v1/object/public/after.jpg',
        kind: 'after',
        blurred: true,
        placeholder: null,
      },
    ],
    ...overrides,
  };
}

const MOCK_TIMELINE: TimelineEntry[] = [
  {
    toStatus: 'open',
    actorType: 'citizen',
    publicNote: 'Issue reported',
    createdAt: '2026-12-31T04:00:00.000Z',
  },
  {
    toStatus: 'needs_community_verification',
    actorType: 'ai',
    publicNote: 'Awaiting resident confirmation',
    createdAt: '2026-12-31T04:01:00.000Z',
  },
];

const activeClients: QueryClient[] = [];

function createTestQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  activeClients.push(client);
  return client;
}

describe('IssueDetailScreen (TASK-018)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(useLocalSearchParams).mockReturnValue({ id: ISSUE_ID });
    useAuthStore.setState({
      session: MOCK_SESSION,
      profile: null,
      hasSeenOnboarding: true,
      isHydrated: true,
      isLoading: false,
      error: null,
    });
    jest.spyOn(mobileApi, 'getIssueTimeline').mockResolvedValue(MOCK_TIMELINE);
  });

  afterEach(() => {
    for (const client of activeClients) {
      client.clear();
    }
    activeClients.length = 0;
    jest.restoreAllMocks();
  });

  it('renders issue detail, media placeholders/badges, and chronological timeline', async () => {
    jest.spyOn(mobileApi, 'getIssueDetail').mockResolvedValueOnce(makeDetail());

    const queryClient = createTestQueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <IssueDetailScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Large crater blocking the left lane.')).toBeTruthy();
      expect(screen.getByText('Photo pending verification')).toBeTruthy();
      expect(screen.getByText('Blurred for privacy')).toBeTruthy();
      expect(screen.getByText('From gallery')).toBeTruthy();
      expect(screen.getByText('After Resolution')).toBeTruthy();
      expect(screen.getByText('Issue reported')).toBeTruthy();
      expect(screen.getByText('Awaiting resident confirmation')).toBeTruthy();
    });
    await view.unmount();
  });

  it('redirects signed-out users to /auth when tapping Confirm instead of calling API', async () => {
    useAuthStore.setState({ session: null });
    jest.spyOn(mobileApi, 'getIssueDetail').mockResolvedValueOnce(makeDetail());
    const putSpy = jest.spyOn(mobileApi, 'putReaction');

    const queryClient = createTestQueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <IssueDetailScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('reaction-confirm-button')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('reaction-confirm-button'));

    expect(router.push).toHaveBeenCalledWith('/auth');
    expect(putSpy).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('disables Confirm for the reporter with self-confirm hint', async () => {
    jest.spyOn(mobileApi, 'getIssueDetail').mockResolvedValueOnce(makeDetail({ isMine: true }));

    const queryClient = createTestQueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <IssueDetailScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('self-confirm-hint')).toBeTruthy();
      expect(screen.getByText("You can't confirm your own report")).toBeTruthy();
      expect(screen.getByTestId('reaction-confirm-button').props.accessibilityState?.disabled).toBe(
        true,
      );
    });
    await view.unmount();
  });

  it('toggles Confirm and I am Affected optimistically, syncs caches, and rolls back on 429', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.issues.nearby({ lat: 19.077, lng: 72.998 }), {
      items: [
        {
          id: ISSUE_ID,
          category: 'pothole',
          summary: 'Deep pothole near bus stop',
          thumbnailUrl: null,
          location: { lat: 19.07712, lng: 72.99834 },
          distanceM: 210,
          verificationStatus: 'needs_community_verification',
          status: 'open',
          severity: 3,
          confirmationCount: 2,
          affectedCount: 1,
          fromGallery: true,
          createdAt: '2026-12-31T04:00:00.000Z',
        },
      ],
      nextCursor: null,
    });

    jest.spyOn(mobileApi, 'getIssueDetail').mockResolvedValueOnce(makeDetail());
    const putSpy = jest
      .spyOn(mobileApi, 'putReaction')
      .mockResolvedValueOnce({
        confirmationCount: 3,
        affectedCount: 1,
        myReactions: ['confirm'],
        verificationStatus: 'community_verified',
      })
      .mockRejectedValueOnce(
        new ApiClientError(429, 'RATE_LIMITED', 'Rate limit hit', 'req-429', undefined, 45),
      );
    const deleteSpy = jest.spyOn(mobileApi, 'deleteReaction').mockResolvedValueOnce({
      confirmationCount: 2,
      affectedCount: 1,
      myReactions: [],
      verificationStatus: 'community_verified',
    });

    const view = await render(
      <QueryClientProvider client={queryClient}>
        <IssueDetailScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('Confirm (2)')).toBeTruthy());

    // PUT confirm -> 3 & community_verified synced to nearby cache.
    await fireEvent.press(screen.getByTestId('reaction-confirm-button'));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(ISSUE_ID, 'confirm', {}, 'mock-access-token');
      expect(screen.getByText('Confirm (3)')).toBeTruthy();
    });

    // DELETE confirm -> 2.
    await fireEvent.press(screen.getByTestId('reaction-confirm-button'));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith(ISSUE_ID, 'confirm', 'mock-access-token');
      expect(screen.getByText('Confirm (2)')).toBeTruthy();
    });

    // PUT im_affected -> fails with 429, rolls back to (1), displays Retry-After message.
    await fireEvent.press(screen.getByTestId('reaction-affected-button'));
    await waitFor(() => {
      expect(screen.getByTestId('reaction-error')).toBeTruthy();
      expect(screen.getByText(/45s/)).toBeTruthy();
      expect(screen.getByText("I'm Affected (1)")).toBeTruthy();
    });
    await view.unmount();
  });

  it('requires reason >= 3 chars before submitting Report Incorrect', async () => {
    jest.spyOn(mobileApi, 'getIssueDetail').mockResolvedValueOnce(makeDetail());
    const putSpy = jest.spyOn(mobileApi, 'putReaction').mockResolvedValueOnce({
      confirmationCount: 2,
      affectedCount: 1,
      myReactions: ['report_incorrect'],
      verificationStatus: 'needs_community_verification',
    });

    const queryClient = createTestQueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <IssueDetailScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('reaction-incorrect-button')).toBeTruthy());
    await fireEvent.press(screen.getByTestId('reaction-incorrect-button'));
    await fireEvent.changeText(screen.getByTestId('reaction-incorrect-reason-input'), 'no');
    await fireEvent.press(screen.getByTestId('reaction-incorrect-submit'));

    expect(screen.getByTestId('reaction-incorrect-validation')).toBeTruthy();
    expect(putSpy).not.toHaveBeenCalled();

    await fireEvent.changeText(
      screen.getByTestId('reaction-incorrect-reason-input'),
      'Already repaired yesterday',
    );
    await fireEvent.press(screen.getByTestId('reaction-incorrect-submit'));

    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        ISSUE_ID,
        'report_incorrect',
        { reason: 'Already repaired yesterday' },
        'mock-access-token',
      );
    });
    await view.unmount();
  });

  it('displays rejection reason, submits one-time appeal, moves to manual_review, and hides appeal button', async () => {
    const rejected = makeDetail({
      isMine: true,
      verificationStatus: 'rejected',
      rejectionReason: 'Image too blurry to verify hazard',
      canAppeal: true,
      appealedAt: null,
      appealReason: null,
    });
    const appealed: IssueDetail = {
      ...rejected,
      verificationStatus: 'manual_review',
      canAppeal: false,
      appealedAt: '2026-12-31T05:00:00.000Z',
      appealReason: 'Retook closer view showing broken manhole cover',
    };

    jest.spyOn(mobileApi, 'getIssueDetail').mockResolvedValueOnce(rejected);
    const appealSpy = jest.spyOn(mobileApi, 'appealIssue').mockResolvedValueOnce(appealed);

    const queryClient = createTestQueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <IssueDetailScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Image too blurry to verify hazard')).toBeTruthy();
      expect(screen.getByTestId('detail-appeal-open-button')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('detail-appeal-open-button'));
    await fireEvent.changeText(
      screen.getByTestId('detail-appeal-reason-input'),
      'Retook closer view showing broken manhole cover',
    );
    await fireEvent.press(screen.getByTestId('detail-appeal-submit-button'));

    await waitFor(() => {
      expect(appealSpy).toHaveBeenCalledWith(
        ISSUE_ID,
        { reason: 'Retook closer view showing broken manhole cover' },
        'mock-access-token',
      );
      expect(screen.getByTestId('detail-appeal-submitted-banner')).toBeTruthy();
      expect(screen.queryByTestId('detail-appeal-open-button')).toBeNull();
    });
    await view.unmount();
  });

  it('renders clean not-found fallback on 404', async () => {
    jest
      .spyOn(mobileApi, 'getIssueDetail')
      .mockRejectedValueOnce(new ApiClientError(404, 'NOT_FOUND', 'Issue not found', 'req-404'));

    const queryClient = createTestQueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <IssueDetailScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('detail-not-found')).toBeTruthy();
      expect(screen.getByText('Issue not found or unavailable')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('detail-back-button'));
    expect(router.back).toHaveBeenCalledTimes(1);
    await view.unmount();
  });
});
