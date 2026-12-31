import '../global.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { extractIssueIdFromNotificationData } from '../src/features/notifications';
import { getSupabaseClient } from '../src/lib/supabase';
import { useAuthStore } from '../src/stores/auth';

export default function RootLayout() {
  const [queryClient] = useState(() => new QueryClient());
  const hydrate = useAuthStore((s) => s.hydrate);
  const setSession = useAuthStore((s) => s.setSession);

  useEffect(() => {
    void hydrate();

    const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
    const {
      data: { subscription },
    } = getSupabaseClient().auth.onAuthStateChange((_event, nextSession) => {
      // Defer out of supabase-js's auth lock callback so async profile fetches cannot deadlock.
      const timer = setTimeout(() => {
        pendingTimers.delete(timer);
        void setSession(nextSession);
      }, 0);
      pendingTimers.add(timer);
    });

    const handleNotificationResponse = (response: Notifications.NotificationResponse | null) => {
      const issueId = extractIssueIdFromNotificationData(
        response?.notification?.request?.content?.data,
      );
      if (issueId) {
        router.push({ pathname: '/issues/[id]', params: { id: issueId } });
      }
    };

    const notifSubscription = Notifications.addNotificationResponseReceivedListener(
      handleNotificationResponse,
    );
    void Notifications.getLastNotificationResponseAsync()
      .then(handleNotificationResponse)
      .catch(() => undefined);

    return () => {
      for (const timer of pendingTimers) {
        clearTimeout(timer);
      }
      pendingTimers.clear();
      subscription.unsubscribe();
      notifSubscription.remove();
    };
  }, [hydrate, setSession]);

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <StatusBar style="dark" />
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="onboarding" />
          <Stack.Screen name="auth" />
          <Stack.Screen name="(tabs)" />
          <Stack.Screen
            name="issues/[id]"
            options={{
              headerShown: true,
              title: 'Issue Details',
              headerBackTitle: 'Back',
            }}
          />
        </Stack>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
