import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import OnboardingScreen from '../app/onboarding';
import FeedTabScreen from '../app/(tabs)/index';
import MyReportsTabScreen from '../app/(tabs)/mine';
import ReportTabScreen from '../app/(tabs)/report';
import { useAuthStore } from '../src/stores/auth';

describe('Onboarding & signed-out browsing mode', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.setState({
      session: null,
      profile: null,
      hasSeenOnboarding: false,
      isHydrated: true,
      isLoading: false,
      error: null,
    });
  });

  it('renders independent-platform notice, 112 warning, and gates Sign In on consent', async () => {
    await render(<OnboardingScreen />);

    expect(screen.getByText(/independent civic platform/i)).toBeTruthy();
    expect(screen.getByText(/dial 112 for emergencies/i)).toBeTruthy();

    const signInBtn = screen.getByTestId('onboarding-signin-button');
    await fireEvent.press(signInBtn);
    expect(router.push).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('consent-checkbox'));
    await fireEvent.press(signInBtn);

    await waitFor(() => {
      expect(router.push).toHaveBeenCalledWith({
        pathname: '/auth',
        params: { consented: '1' },
      });
    });
    expect(useAuthStore.getState().hasSeenOnboarding).toBe(true);
  });

  it('allows browsing nearby without signing in while protected tabs prompt login', async () => {
    await render(<OnboardingScreen />);

    await fireEvent.press(screen.getByTestId('onboarding-browse-button'));
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith('/(tabs)');
    });
    expect(useAuthStore.getState().hasSeenOnboarding).toBe(true);

    // Feed renders without forcing login
    const feed = await render(<FeedTabScreen />);
    expect(feed.getByText('Nearby Feed')).toBeTruthy();

    // Protected tabs prompt sign-in when signed out
    const report = await render(<ReportTabScreen />);
    expect(report.getByText('Sign in to report an issue')).toBeTruthy();

    const mine = await render(<MyReportsTabScreen />);
    expect(mine.getByText('Sign in to view your reports')).toBeTruthy();
  });
});
