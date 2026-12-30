import { Redirect, Tabs } from 'expo-router';
import { useAuthStore } from '../../src/stores/auth';

export default function TabsLayout() {
  const isHydrated = useAuthStore((s) => s.isHydrated);
  const hasSeenOnboarding = useAuthStore((s) => s.hasSeenOnboarding);
  const session = useAuthStore((s) => s.session);

  if (isHydrated && !hasSeenOnboarding && !session) {
    return <Redirect href="/onboarding" />;
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: true,
        tabBarActiveTintColor: '#047857',
        tabBarInactiveTintColor: '#64748b',
      }}
    >
      <Tabs.Screen name="index" options={{ title: 'Feed' }} />
      <Tabs.Screen name="map" options={{ title: 'Map' }} />
      <Tabs.Screen name="report" options={{ title: 'Report' }} />
      <Tabs.Screen name="mine" options={{ title: 'My Reports' }} />
      <Tabs.Screen name="profile" options={{ title: 'Profile' }} />
    </Tabs>
  );
}
