import { Redirect, Tabs } from 'expo-router';
import { type ColorValue, View } from 'react-native';
import { useAuthStore } from '../../src/stores/auth';

function FeedIcon({ color }: { color: ColorValue }) {
  return (
    <View className="h-5 w-5 justify-center gap-1">
      <View style={{ backgroundColor: color }} className="h-0.5 w-5 rounded-full" />
      <View style={{ backgroundColor: color }} className="h-0.5 w-4 rounded-full" />
      <View style={{ backgroundColor: color }} className="h-0.5 w-5 rounded-full" />
    </View>
  );
}

function MapIcon({ color }: { color: ColorValue }) {
  return (
    <View className="h-5 w-5 items-center justify-center">
      <View
        style={{ borderColor: color }}
        className="h-3.5 w-3.5 items-center justify-center rounded-full border-2"
      >
        <View style={{ backgroundColor: color }} className="h-1 w-1 rounded-full" />
      </View>
      <View style={{ backgroundColor: color }} className="h-1.5 w-0.5 rounded-full" />
    </View>
  );
}

function ReportIcon({ color }: { color: ColorValue }) {
  return (
    <View
      style={{ borderColor: color }}
      className="h-5 w-5 items-center justify-center rounded-full border-2"
    >
      <View style={{ backgroundColor: color }} className="h-0.5 w-2.5 rounded-full" />
      <View style={{ backgroundColor: color }} className="absolute h-2.5 w-0.5 rounded-full" />
    </View>
  );
}

function MyReportsIcon({ color }: { color: ColorValue }) {
  return (
    <View
      style={{ borderColor: color }}
      className="h-5 w-4 items-center justify-center gap-0.5 rounded border-2 px-0.5"
    >
      <View style={{ backgroundColor: color }} className="h-0.5 w-2 rounded-full" />
      <View style={{ backgroundColor: color }} className="h-0.5 w-2 rounded-full" />
    </View>
  );
}

function ProfileIcon({ color }: { color: ColorValue }) {
  return (
    <View className="h-5 w-5 items-center justify-center gap-0.5">
      <View style={{ backgroundColor: color }} className="h-2 w-2 rounded-full" />
      <View
        style={{ borderColor: color }}
        className="h-2 w-4 rounded-t-full border-2 border-b-0"
      />
    </View>
  );
}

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
      <Tabs.Screen
        name="index"
        options={{
          title: 'Feed',
          tabBarIcon: ({ color }) => <FeedIcon color={color} />,
        }}
      />
      <Tabs.Screen
        name="map"
        options={{
          title: 'Map',
          tabBarIcon: ({ color }) => <MapIcon color={color} />,
        }}
      />
      <Tabs.Screen
        name="report"
        options={{
          title: 'Report',
          tabBarIcon: ({ color }) => <ReportIcon color={color} />,
        }}
      />
      <Tabs.Screen
        name="mine"
        options={{
          title: 'My Reports',
          tabBarIcon: ({ color }) => <MyReportsIcon color={color} />,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Profile',
          tabBarIcon: ({ color }) => <ProfileIcon color={color} />,
        }}
      />
    </Tabs>
  );
}
