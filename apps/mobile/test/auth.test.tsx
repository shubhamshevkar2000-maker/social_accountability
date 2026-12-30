import type { MeRes } from '@civicpulse/shared';
import type { Session } from '@supabase/supabase-js';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import AuthScreen from '../app/auth';
import { ApiClientError } from '../src/lib/api';
import * as supabaseMod from '../src/lib/supabase';
import { mobileApi, useAuthStore } from '../src/stores/auth';

const MOCK_SESSION = {
  access_token: 'mock-access-token',
  refresh_token: 'mock-refresh-token',
  expires_in: 3600,
  token_type: 'bearer',
  user: { id: '11111111-1111-4111-8111-111111111111' },
} as unknown as Session;

const PROFILE_NO_CONSENT: MeRes = {
  id: '11111111-1111-4111-8111-111111111111',
  displayName: null,
  role: 'citizen',
  isModerator: false,
  locale: 'en',
  consentAcceptedAt: null,
  consentVersion: null,
  scopes: [],
};

const PROFILE_WITH_CONSENT: MeRes = {
  ...PROFILE_NO_CONSENT,
  consentAcceptedAt: '2026-12-30T07:00:00.000Z',
  consentVersion: 'v1.0',
};

describe('Email OTP sign-in & consent persistence', () => {
  const signInWithOtp = jest.fn();
  const verifyOtp = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.setState({
      session: null,
      profile: null,
      hasSeenOnboarding: true,
      isHydrated: true,
      isLoading: false,
      error: null,
    });

    jest.spyOn(supabaseMod, 'getSupabaseClient').mockReturnValue({
      auth: {
        signInWithOtp,
        verifyOtp,
        signInWithOAuth: jest.fn(),
        exchangeCodeForSession: jest.fn(),
        signOut: jest.fn(async () => ({ error: null })),
        getSession: jest.fn(async () => ({ data: { session: null }, error: null })),
        onAuthStateChange: jest.fn(() => ({ data: { subscription: { unsubscribe: jest.fn() } } })),
      },
    } as unknown as ReturnType<typeof supabaseMod.getSupabaseClient>);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('requests OTP, verifies OTP, fetches GET /me, and persists missing consent via PATCH /me', async () => {
    signInWithOtp.mockResolvedValueOnce({ error: null });
    verifyOtp.mockResolvedValueOnce({ data: { session: MOCK_SESSION }, error: null });
    const getMeSpy = jest.spyOn(mobileApi, 'getMe').mockResolvedValueOnce(PROFILE_NO_CONSENT);
    const patchMeSpy = jest.spyOn(mobileApi, 'patchMe').mockResolvedValueOnce(PROFILE_WITH_CONSENT);

    await render(<AuthScreen />);

    await fireEvent.changeText(screen.getByTestId('auth-email-input'), 'citizen@example.com');
    await fireEvent.press(screen.getByTestId('auth-send-otp-button'));

    await waitFor(() => {
      expect(signInWithOtp).toHaveBeenCalledWith({ email: 'citizen@example.com' });
      expect(screen.getByTestId('auth-otp-input')).toBeTruthy();
    });

    await fireEvent.changeText(screen.getByTestId('auth-otp-input'), '123456');
    await fireEvent.press(screen.getByTestId('auth-verify-otp-button'));

    await waitFor(() => {
      expect(verifyOtp).toHaveBeenCalledWith({
        email: 'citizen@example.com',
        token: '123456',
        type: 'email',
      });
      expect(getMeSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('auth-consent-checkbox')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('auth-consent-checkbox'));
    await fireEvent.press(screen.getByTestId('auth-save-consent-button'));

    await waitFor(() => {
      expect(patchMeSpy).toHaveBeenCalledWith({ consentVersion: 'v1.0' }, MOCK_SESSION.access_token);
      expect(router.replace).toHaveBeenCalledWith('/(tabs)');
    });
    expect(useAuthStore.getState().profile?.consentAcceptedAt).toBe(
      PROFILE_WITH_CONSENT.consentAcceptedAt,
    );
  });

  it('recovers cleanly on API timeout and never deadlocks when onAuthStateChange fires during verifyOtp', async () => {
    const getSessionSpy = jest.fn(async () => {
      throw new Error('getSession must not be called during verifyOtp flow');
    });
    let authListener: ((event: string, session: Session | null) => void) | null = null;

    jest.spyOn(supabaseMod, 'getSupabaseClient').mockReturnValue({
      auth: {
        signInWithOtp,
        verifyOtp,
        signInWithOAuth: jest.fn(),
        exchangeCodeForSession: jest.fn(),
        signOut: jest.fn(async () => ({ error: null })),
        getSession: getSessionSpy,
        onAuthStateChange: jest.fn((cb: (event: string, session: Session | null) => void) => {
          authListener = cb;
          return { data: { subscription: { unsubscribe: jest.fn() } } };
        }),
      },
    } as unknown as ReturnType<typeof supabaseMod.getSupabaseClient>);

    signInWithOtp.mockResolvedValueOnce({ error: null });
    verifyOtp.mockImplementationOnce(async () => {
      // Simulate supabase-js emitting SIGNED_IN synchronously before verifyOtp returns.
      if (authListener) {
        authListener('SIGNED_IN', MOCK_SESSION);
      }
      return { data: { session: MOCK_SESSION }, error: null };
    });

    const getMeSpy = jest
      .spyOn(mobileApi, 'getMe')
      .mockRejectedValueOnce(
        new ApiClientError(
          0,
          'TIMEOUT',
          'Request to http://10.168.118.199:3001/api/v1/me timed out after 10000ms.',
          null,
        ),
      );

    await render(<AuthScreen />);

    await fireEvent.changeText(screen.getByTestId('auth-email-input'), 'citizen@example.com');
    await fireEvent.press(screen.getByTestId('auth-send-otp-button'));

    await waitFor(() => {
      expect(screen.getByTestId('auth-otp-input')).toBeTruthy();
    });

    await fireEvent.changeText(screen.getByTestId('auth-otp-input'), '123456');
    await fireEvent.press(screen.getByTestId('auth-verify-otp-button'));

    await waitFor(() => {
      expect(getMeSpy).toHaveBeenCalledWith(MOCK_SESSION.access_token);
      expect(
        screen.getByText(
          'Request to http://10.168.118.199:3001/api/v1/me timed out after 10000ms.',
        ),
      ).toBeTruthy();
      expect(screen.getByTestId('auth-verify-otp-button').props.accessibilityState?.disabled).toBe(
        false,
      );
    });
    expect(getSessionSpy).not.toHaveBeenCalled();
  });
});
