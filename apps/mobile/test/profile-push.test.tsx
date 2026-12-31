import type { MeRes } from '@civicpulse/shared';
import type { Session } from '@supabase/supabase-js';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { Platform } from 'react-native';
import RootLayout from '../app/_layout';
import ProfileTabScreen from '../app/(tabs)/profile';
import {
  extractIssueIdFromNotificationData,
  registerForPushNotificationsAsync,
  resetPushRegistrationCache,
} from '../src/features/notifications';
import { ApiClientError } from '../src/lib/api';
import { queryKeys } from '../src/lib/queryKeys';
import * as supabaseMod from '../src/lib/supabase';
import { mobileApi, useAuthStore } from '../src/stores/auth';

const MOCK_SESSION = {
  access_token: 'mock-access-token',
  refresh_token: 'mock-refresh-token',
  expires_in: 3600,
  token_type: 'bearer',
  user: { id: '11111111-1111-4111-8111-111111111111' },
} as unknown as Session;

const MOCK_PROFILE: MeRes = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: 'Asha',
  role: 'citizen',
  isModerator: false,
  locale: 'en',
  consentAcceptedAt: '2026-12-30T07:00:00.000Z',
  consentVersion: 'v1.0',
  scopes: [],
};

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

describe('Profile editing, push notifications, deep links, and account deletion (TASK-019)', () => {
  const signOutLocal = jest.fn(async () => ({ error: null }));

  beforeEach(() => {
    jest.clearAllMocks();
    resetPushRegistrationCache();
    useAuthStore.setState({
      session: MOCK_SESSION,
      profile: MOCK_PROFILE,
      hasSeenOnboarding: true,
      isHydrated: true,
      isLoading: false,
      error: null,
    });
    jest.spyOn(supabaseMod, 'getSupabaseClient').mockReturnValue({
      auth: {
        getSession: jest.fn(async () => ({ data: { session: MOCK_SESSION }, error: null })),
        onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
        signOut: signOutLocal,
      },
    } as unknown as ReturnType<typeof supabaseMod.getSupabaseClient>);
  });

  afterEach(() => {
    for (const client of activeClients) {
      client.clear();
    }
    activeClients.length = 0;
    jest.restoreAllMocks();
  });

  it('validates displayName and updates displayName + locale via PATCH /api/v1/me', async () => {
    const patchSpy = jest.spyOn(mobileApi, 'patchMe').mockResolvedValueOnce({
      ...MOCK_PROFILE,
      displayName: 'Asha Patil',
      locale: 'mr',
    });

    const queryClient = createTestQueryClient();
    const view = await render(
      <QueryClientProvider client={queryClient}>
        <ProfileTabScreen />
      </QueryClientProvider>,
    );

    // Empty display name rejected client-side
    await fireEvent.changeText(screen.getByTestId('profile-display-name-input'), '   ');
    await fireEvent.press(screen.getByTestId('profile-save-button'));
    expect(screen.getByTestId('profile-edit-error')).toBeTruthy();
    expect(patchSpy).not.toHaveBeenCalled();

    // > 40 chars rejected client-side
    await fireEvent.changeText(screen.getByTestId('profile-display-name-input'), 'a'.repeat(45));
    await fireEvent.press(screen.getByTestId('profile-save-button'));
    expect(screen.getByText(/40 characters or fewer/i)).toBeTruthy();
    expect(patchSpy).not.toHaveBeenCalled();

    // Valid name + locale update succeeds and updates store/UI
    await fireEvent.changeText(screen.getByTestId('profile-display-name-input'), 'Asha Patil');
    await fireEvent.press(screen.getByTestId('profile-locale-mr'));
    await fireEvent.press(screen.getByTestId('profile-save-button'));

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledWith(
        { displayName: 'Asha Patil', locale: 'mr' },
        MOCK_SESSION.access_token,
      );
      expect(screen.getByTestId('profile-edit-success')).toBeTruthy();
      expect(screen.getByTestId('profile-heading-name').props.children).toBe('Asha Patil');
    });
    expect(useAuthStore.getState().profile?.locale).toBe('mr');
    await view.unmount();
  });

  it('registers valid push token, skips API on denied permission, and handles Expo Go gracefully', async () => {
    const registerSpy = jest.spyOn(mobileApi, 'registerPushToken').mockResolvedValue(undefined);

    // 1. Denied permission -> never calls API
    const denied = await registerForPushNotificationsAsync('tok-1', {
      api: mobileApi,
      platform: 'android',
      isExpoGo: false,
      setupAndroidChannelAsync: async () => undefined,
      getPermissionsAsync: async () => ({ status: 'denied', canAskAgain: false }),
      requestPermissionsAsync: async () => ({ status: 'denied', canAskAgain: false }),
      getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[should-not-call]' }),
    });
    expect(denied.status).toBe('denied');
    expect(registerSpy).not.toHaveBeenCalled();

    // 2. Expo Go -> returns unsupported_in_expo_go BEFORE calling setNotificationChannelAsync or API
    const expoGoChannelSpy = jest.fn(async () => undefined);
    const expoGo = await registerForPushNotificationsAsync('tok-1', {
      api: mobileApi,
      platform: 'android',
      isExpoGo: true,
      setupAndroidChannelAsync: expoGoChannelSpy,
      getPermissionsAsync: async () => ({ status: 'granted' }),
      getExpoPushTokenAsync: async () => {
        throw new Error('Remote notifications not supported in Expo Go');
      },
    });
    expect(expoGo.status).toBe('unsupported_in_expo_go');
    expect(expoGoChannelSpy).not.toHaveBeenCalled();
    expect(registerSpy).not.toHaveBeenCalled();

    // 2b. Native channel NPE -> sanitized to unsupported_in_expo_go, never leaks java.lang
    const npeResult = await registerForPushNotificationsAsync('tok-1', {
      api: mobileApi,
      platform: 'android',
      isExpoGo: false,
      setupAndroidChannelAsync: async () => {
        throw new Error(
          "Call to function 'ExpoNotificationChannelManager.setNotificationChannelAsync' has been rejected. Caused by: java.lang.NullPointerException: Attempt to invoke virtual method 'java.lang.Class java.lang.Object.getClass()' on a null object reference",
        );
      },
    });
    expect(npeResult.status).toBe('unsupported_in_expo_go');
    expect(JSON.stringify(npeResult)).not.toMatch(/java\.lang/i);
    expect(registerSpy).not.toHaveBeenCalled();

    // 3. Granted + valid token -> calls API once, deduplicates repeat call
    const ok = await registerForPushNotificationsAsync('tok-1', {
      api: mobileApi,
      platform: 'android',
      isExpoGo: false,
      projectId: 'proj-123',
      setupAndroidChannelAsync: async () => undefined,
      getPermissionsAsync: async () => ({ status: 'granted' }),
      getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[valid-token-12345]' }),
    });
    expect(ok).toEqual({
      status: 'registered',
      token: 'ExponentPushToken[valid-token-12345]',
      platform: 'android',
    });
    expect(registerSpy).toHaveBeenCalledTimes(1);
    expect(registerSpy).toHaveBeenCalledWith(
      { token: 'ExponentPushToken[valid-token-12345]', platform: 'android' },
      'tok-1',
    );

    const repeat = await registerForPushNotificationsAsync('tok-1', {
      api: mobileApi,
      platform: 'android',
      isExpoGo: false,
      projectId: 'proj-123',
      setupAndroidChannelAsync: async () => undefined,
      getPermissionsAsync: async () => ({ status: 'granted' }),
      getExpoPushTokenAsync: async () => ({ data: 'ExponentPushToken[valid-token-12345]' }),
    });
    expect(repeat.status).toBe('already_registered');
    expect(registerSpy).toHaveBeenCalledTimes(1);
  });

  it('deep-links to /issues/[id] on notification tap with valid UUID and ignores invalid data', async () => {
    const validId = '99999999-9999-4999-8999-999999999999';
    expect(extractIssueIdFromNotificationData({ issueId: validId })).toBe(validId);
    expect(extractIssueIdFromNotificationData({ issueId: 'not-a-uuid' })).toBeNull();
    expect(extractIssueIdFromNotificationData(null)).toBeNull();

    const captured: {
      handler: ((response: Notifications.NotificationResponse) => void) | null;
    } = { handler: null };
    jest
      .mocked(Notifications.addNotificationResponseReceivedListener)
      .mockImplementationOnce((cb) => {
        captured.handler = cb;
        return { remove: jest.fn() };
      });
    jest.spyOn(mobileApi, 'getMe').mockResolvedValue(MOCK_PROFILE);

    const view = await render(<RootLayout />);

    await waitFor(() => {
      expect(Notifications.addNotificationResponseReceivedListener).toHaveBeenCalledTimes(1);
    });

    // Invalid payload ignored
    captured.handler?.({
      notification: { request: { content: { data: { issueId: 'bad-id' } } } },
    } as unknown as Notifications.NotificationResponse);
    expect(router.push).not.toHaveBeenCalled();

    // Valid payload deep-links cleanly
    captured.handler?.({
      notification: { request: { content: { data: { issueId: validId } } } },
    } as unknown as Notifications.NotificationResponse);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/issues/[id]',
      params: { id: validId },
    });

    await view.unmount();
  });

  it('requires DELETE confirmation, clears caches/session on success, and preserves state on error', async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(queryKeys.issues.mine(), { items: [], nextCursor: null });

    const deleteSpy = jest
      .spyOn(mobileApi, 'deleteMe')
      .mockRejectedValueOnce(new ApiClientError(500, 'SERVER_ERROR', 'Temporary error', 'req-1'))
      .mockResolvedValueOnce(undefined);

    const view = await render(
      <QueryClientProvider client={queryClient}>
        <ProfileTabScreen />
      </QueryClientProvider>,
    );

    await fireEvent.press(screen.getByTestId('profile-delete-open-button'));
    expect(screen.getByTestId('profile-delete-confirm-panel')).toBeTruthy();

    // Button disabled until exact DELETE entered
    expect(
      screen.getByTestId('profile-delete-confirm-button').props.accessibilityState?.disabled,
    ).toBe(true);

    await fireEvent.changeText(screen.getByTestId('profile-delete-confirm-input'), 'DELETE');
    await fireEvent.press(screen.getByTestId('profile-delete-confirm-button'));

    // First attempt fails -> state preserved & error shown
    await waitFor(() => {
      expect(screen.getByTestId('profile-delete-error')).toBeTruthy();
      expect(screen.getByText('Temporary error')).toBeTruthy();
    });
    expect(useAuthStore.getState().session).not.toBeNull();
    expect(queryClient.getQueryData(queryKeys.issues.mine())).toBeDefined();

    // Second attempt succeeds -> local sign-out, cache cleared, redirected to /onboarding
    await fireEvent.press(screen.getByTestId('profile-delete-confirm-button'));
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledTimes(2);
      expect(signOutLocal).toHaveBeenCalledWith({ scope: 'local' });
      expect(useAuthStore.getState().session).toBeNull();
      expect(queryClient.getQueryData(queryKeys.issues.mine())).toBeUndefined();
      expect(router.replace).toHaveBeenCalledWith('/onboarding');
    });
    await view.unmount();
  });

  it('never displays raw java.lang errors in Profile UI when channel setup throws NPE', async () => {
    const originalOs = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    jest
      .mocked(Notifications.setNotificationChannelAsync)
      .mockRejectedValueOnce(
        new Error(
          "Call to function 'ExpoNotificationChannelManager.setNotificationChannelAsync' has been rejected. Caused by: java.lang.NullPointerException",
        ),
      );

    try {
      const queryClient = createTestQueryClient();
      const view = await render(
        <QueryClientProvider client={queryClient}>
          <ProfileTabScreen />
        </QueryClientProvider>,
      );

      await fireEvent.press(screen.getByTestId('profile-enable-push-button'));
      await waitFor(() => {
        expect(screen.getByTestId('profile-push-status').props.children).toBe('Requires dev build');
        expect(screen.queryByText(/java\.lang/i)).toBeNull();
      });
      await view.unmount();
    } finally {
      Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
    }
  });
});
