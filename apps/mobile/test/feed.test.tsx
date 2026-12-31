import type { IssueCard, IssueCardPage } from '@civicpulse/shared';
import type { Session } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Location from 'expo-location';
import FeedTabScreen from '../app/(tabs)/index';
import MyReportsTabScreen from '../app/(tabs)/mine';
import { IssueCardItem, IssuesMapView, useFeedFiltersStore } from '../src/features/feed';
import { mobileApi, useAuthStore } from '../src/stores/auth';

const MOCK_SESSION = {
  access_token: 'mock-access-token',
  refresh_token: 'mock-refresh-token',
  expires_in: 3600,
  token_type: 'bearer',
  user: { id: '11111111-1111-4111-8111-111111111111' },
} as unknown as Session;

function makeCard(overrides: Partial<IssueCard> & { id: string }): IssueCard {
  return {
    category: 'pothole',
    summary: 'Deep pothole near bus stop',
    thumbnailUrl: 'http://10.29.182.203:54321/storage/v1/object/public/p.jpg',
    location: { lat: 19.077, lng: 72.998 },
    distanceM: 320,
    verificationStatus: 'ai_verified',
    status: 'open',
    severity: 3,
    confirmationCount: 2,
    affectedCount: 1,
    fromGallery: false,
    createdAt: '2026-12-31T04:00:00.000Z',
    ...overrides,
  };
}

const activeClients: QueryClient[] = [];

function createTestQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
    },
  });
  activeClients.push(client);
  return client;
}

describe('Nearby Feed, Map View, and My Reports (TASK-017)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useFeedFiltersStore.setState({
      radiusM: 3000,
      sort: 'recent',
      category: undefined,
      lat: 19.077,
      lng: 72.998,
      hasResolvedLocation: true,
      usingFallback: false,
      locationLoading: false,
    });
    useAuthStore.setState({
      session: null,
      profile: null,
      hasSeenOnboarding: true,
      isHydrated: true,
      isLoading: false,
      error: null,
    });
    jest.spyOn(mobileApi, 'locateWard').mockResolvedValue({
      ward: { id: 'w-vashi', name: 'Vashi (Pilot Placeholder)' },
    });
  });

  afterEach(() => {
    for (const client of activeClients) {
      client.clear();
    }
    activeClients.length = 0;
    jest.restoreAllMocks();
  });

  it('loads page 1, switches sort to priority, filters category, and paginates without duplicates', async () => {
    const issue1 = makeCard({
      id: '11111111-1111-4111-8111-111111111101',
      summary: 'Page 1 pothole',
    });
    const issue2 = makeCard({
      id: '11111111-1111-4111-8111-111111111102',
      summary: 'Page 2 garbage pile',
      category: 'garbage',
    });

    const getNearbySpy = jest
      .spyOn(mobileApi, 'getNearbyIssues')
      .mockImplementation(async (query) => {
        if (query.cursor === 'cursor-2') {
          const page2: IssueCardPage = {
            items: [issue1, issue2], // duplicate issue1 must be deduplicated cleanly
            nextCursor: null,
          };
          return page2;
        }
        return {
          items: [issue1],
          nextCursor: 'cursor-2',
        };
      });

    const queryClient = createTestQueryClient();
    await render(
      <QueryClientProvider client={queryClient}>
        <FeedTabScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Page 1 pothole')).toBeTruthy();
      expect(screen.getByTestId('feed-load-more-button')).toBeTruthy();
    });

    // Load page 2 via cursor and confirm zero duplicates.
    await fireEvent.press(screen.getByTestId('feed-load-more-button'));
    await waitFor(() => {
      expect(screen.getByText('Page 2 garbage pile')).toBeTruthy();
    });
    expect(screen.getAllByText('Page 1 pothole')).toHaveLength(1);

    // Switch sort to priority.
    await fireEvent.press(screen.getByTestId('feed-sort-priority'));
    await waitFor(() => {
      expect(getNearbySpy).toHaveBeenCalledWith(
        expect.objectContaining({ sort: 'priority' }),
        null,
      );
    });

    // Filter by category.
    await fireEvent.press(screen.getByTestId('feed-category-garbage'));
    await waitFor(() => {
      expect(getNearbySpy).toHaveBeenCalledWith(
        expect.objectContaining({ sort: 'priority', category: 'garbage' }),
        null,
      );
    });
  });

  it('renders privacy placeholders, blurred badge, and gallery badge safely', async () => {
    const pendingCard = makeCard({
      id: '22222222-2222-4222-8222-222222222201',
      thumbnailUrl: null,
      verificationStatus: 'pending_verification',
    });
    const piiCard = makeCard({
      id: '22222222-2222-4222-8222-222222222202',
      thumbnailUrl: null,
    });
    const blurredGalleryCard = makeCard({
      id: '22222222-2222-4222-8222-222222222203',
      fromGallery: true,
    });

    await render(
      <>
        <IssueCardItem issue={pendingCard} placeholder="pending" />
        <IssueCardItem issue={piiCard} placeholder="pii" />
        <IssueCardItem issue={blurredGalleryCard} blurred />
      </>,
    );

    expect(screen.getByText('Photo pending verification')).toBeTruthy();
    expect(screen.getByText('Hidden for privacy')).toBeTruthy();
    expect(screen.getByText('Blurred for privacy')).toBeTruthy();
    expect(screen.getByText('From gallery')).toBeTruthy();
  });

  it('falls back to Vashi coordinates and shows banner when location permission is denied', async () => {
    useFeedFiltersStore.setState({
      hasResolvedLocation: false,
      usingFallback: false,
      lat: 0,
      lng: 0,
    });
    jest.mocked(Location.requestForegroundPermissionsAsync).mockResolvedValueOnce({
      status: Location.PermissionStatus.DENIED,
      granted: false,
      expires: 'never',
      canAskAgain: false,
    });
    const getNearbySpy = jest
      .spyOn(mobileApi, 'getNearbyIssues')
      .mockResolvedValue({ items: [], nextCursor: null });

    const queryClient = createTestQueryClient();
    await render(
      <QueryClientProvider client={queryClient}>
        <FeedTabScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('feed-location-fallback-banner')).toBeTruthy();
      expect(getNearbySpy).toHaveBeenCalledWith(
        expect.objectContaining({ lat: 19.077, lng: 72.998 }),
        null,
      );
    });
  });

  it('renders map pins and displays bottom preview card when a pin is selected', async () => {
    const issue = makeCard({
      id: '33333333-3333-4333-8333-333333333301',
      category: 'open_manhole',
      severity: 5,
      summary: 'Open manhole on Palm Beach Road',
    });

    await render(
      <IssuesMapView
        centerLat={19.077}
        centerLng={72.998}
        radiusM={3000}
        issues={[issue]}
        isLoading={false}
      />,
    );

    await fireEvent.press(screen.getByTestId(`map-pin-${issue.id}`));
    await waitFor(() => {
      expect(screen.getByTestId('map-preview-card')).toBeTruthy();
      expect(screen.getByText('Open manhole on Palm Beach Road')).toBeTruthy();
    });
  });

  it('prompts sign-in on My Reports when signed out and paginates user reports when signed in', async () => {
    const queryClient = createTestQueryClient();
    const { unmount } = await render(
      <QueryClientProvider client={queryClient}>
        <MyReportsTabScreen />
      </QueryClientProvider>,
    );
    expect(screen.getByText('Sign in to view your reports')).toBeTruthy();
    unmount();

    useAuthStore.setState({ session: MOCK_SESSION });
    const pendingMine = makeCard({
      id: '44444444-4444-4444-8444-444444444401',
      verificationStatus: 'pending_verification',
      summary: 'My pending report',
    });
    const rejectedMine = makeCard({
      id: '44444444-4444-4444-8444-444444444402',
      verificationStatus: 'rejected',
      summary: 'My rejected report',
    });

    jest.spyOn(mobileApi, 'getMyIssues').mockImplementation(async (params) => {
      if (params?.cursor === 'mine-2') {
        return { items: [rejectedMine], nextCursor: null };
      }
      return { items: [pendingMine], nextCursor: 'mine-2' };
    });

    await render(
      <QueryClientProvider client={queryClient}>
        <MyReportsTabScreen />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('My pending report')).toBeTruthy();
      expect(screen.getByText('AI Checking')).toBeTruthy();
      expect(screen.getByTestId('mine-load-more-button')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('mine-load-more-button'));
    await waitFor(() => {
      expect(screen.getByText('My rejected report')).toBeTruthy();
      expect(screen.getByTestId(`issue-appeal-hint-${rejectedMine.id}`)).toBeTruthy();
    });
  });
});
