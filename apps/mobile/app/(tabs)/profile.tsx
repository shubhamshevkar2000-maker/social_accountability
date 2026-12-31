import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import {
  registerForPushNotificationsAsync,
  resetPushRegistrationCache,
  type PushRegistrationResult,
} from '../../src/features/notifications';
import { DeleteAccountSection, EditProfileSection } from '../../src/features/profile';
import { useAuthStore } from '../../src/stores/auth';

function formatPushStatus(result: PushRegistrationResult | null): {
  label: string;
  detail: string | null;
  tone: string;
} {
  if (!result) {
    return { label: 'Not enabled', detail: null, tone: 'text-slate-600' };
  }
  if (result.status === 'registered' || result.status === 'already_registered') {
    return {
      label: 'Enabled',
      detail: 'You will receive alerts when verification or department status changes.',
      tone: 'text-emerald-700',
    };
  }
  if (result.status === 'denied') {
    return {
      label: 'Not enabled',
      detail: 'Notification permission is denied. Enable it in Android Settings to get alerts.',
      tone: 'text-amber-800',
    };
  }
  if (result.status === 'unsupported_in_expo_go') {
    return {
      label: 'Requires dev build',
      detail: result.reason,
      tone: 'text-amber-800',
    };
  }
  return {
    label: 'Error',
    detail: result.message,
    tone: 'text-rose-700',
  };
}

function PlatformNotices() {
  return (
    <View className="gap-2 rounded-2xl border border-slate-200 bg-white p-5">
      <Text className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        About CivicPulse
      </Text>
      <Text className="text-xs leading-5 text-slate-600">
        CivicPulse is an independent civic reporting platform (not an official municipal portal).
      </Text>
      <Text className="text-xs font-semibold leading-5 text-rose-700">
        Not an emergency service — dial 112 for emergencies.
      </Text>
      <Text className="text-[11px] leading-4 text-slate-500">
        Privacy &amp; Terms: Public issue cards show your display name (default &quot;Resident&quot;)
        and rounded coordinates only. Your email and account ID are never shown publicly.
      </Text>
    </View>
  );
}

export default function ProfileTabScreen() {
  const queryClient = useQueryClient();
  const session = useAuthStore((s) => s.session);
  const profile = useAuthStore((s) => s.profile);
  const signOut = useAuthStore((s) => s.signOut);

  const [pushBusy, setPushBusy] = useState(false);
  const [pushResult, setPushResult] = useState<PushRegistrationResult | null>(null);

  const handleEnablePush = async () => {
    const token = session?.access_token;
    if (!token) {
      return;
    }
    setPushBusy(true);
    try {
      const result = await registerForPushNotificationsAsync(token);
      setPushResult(result);
    } finally {
      setPushBusy(false);
    }
  };

  const handleSignOut = async () => {
    resetPushRegistrationCache();
    queryClient.clear();
    await signOut();
  };

  if (!session) {
    return (
      <ScrollView contentContainerClassName="flex-grow justify-center bg-slate-50 px-5 py-6 gap-4">
        <View className="rounded-2xl border border-slate-200 bg-white p-6">
          <Text className="text-xl font-bold text-slate-900">Browsing Signed Out</Text>
          <Text className="mt-2 text-sm leading-5 text-slate-600">
            Sign in with Email OTP or Google to report civic issues, confirm nearby problems, and
            track updates.
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/auth')}
            className="mt-5 items-center rounded-xl bg-emerald-700 px-4 py-3.5"
          >
            <Text className="text-sm font-semibold text-white">Sign In / Create Account</Text>
          </Pressable>
        </View>
        <PlatformNotices />
      </ScrollView>
    );
  }

  const pushDisplay = formatPushStatus(pushResult);

  return (
    <ScrollView className="flex-1 bg-slate-50" contentContainerClassName="px-5 py-6 gap-4 pb-10">
      <View className="rounded-2xl border border-slate-200 bg-white p-5">
        <Text className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Account
        </Text>
        <Text testID="profile-heading-name" className="mt-1 text-xl font-bold text-slate-900">
          {profile?.displayName ?? 'Resident'}
        </Text>

        <View className="mt-4 gap-2.5 border-t border-slate-100 pt-3.5">
          <View className="flex-row justify-between">
            <Text className="text-xs text-slate-500">Role</Text>
            <Text className="text-xs font-medium text-slate-900">
              {profile?.role ?? 'citizen'}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text className="text-xs text-slate-500">18+ &amp; Privacy Consent</Text>
            <Text className="text-xs font-medium text-slate-900">
              {profile?.consentAcceptedAt
                ? `Accepted (${profile.consentVersion ?? 'v1.0'})`
                : 'Pending'}
            </Text>
          </View>
        </View>
      </View>

      <EditProfileSection />

      <View className="gap-3 rounded-2xl border border-slate-200 bg-white p-5">
        <View className="flex-row items-center justify-between">
          <Text className="text-sm font-semibold text-slate-900">Status Notifications</Text>
          <Text testID="profile-push-status" className={`text-xs font-semibold ${pushDisplay.tone}`}>
            {pushDisplay.label}
          </Text>
        </View>
        {pushDisplay.detail ? (
          <Text className="text-xs leading-4 text-slate-600">{pushDisplay.detail}</Text>
        ) : (
          <Text className="text-xs leading-4 text-slate-600">
            Opt in to receive push alerts when your report is verified or updated by the ward.
          </Text>
        )}
        <Pressable
          accessibilityRole="button"
          testID="profile-enable-push-button"
          disabled={pushBusy}
          onPress={() => void handleEnablePush()}
          className="items-center rounded-xl border border-emerald-700 bg-emerald-50 px-4 py-3"
        >
          {pushBusy ? (
            <ActivityIndicator size="small" color="#047857" />
          ) : (
            <Text className="text-xs font-semibold text-emerald-800">
              Enable / Refresh Push Alerts
            </Text>
          )}
        </Pressable>
      </View>

      <PlatformNotices />

      <Pressable
        accessibilityRole="button"
        testID="profile-signout-button"
        onPress={() => void handleSignOut()}
        className="items-center rounded-xl border border-slate-300 bg-white px-4 py-3.5"
      >
        <Text className="text-sm font-semibold text-slate-800">Sign Out</Text>
      </Pressable>

      <DeleteAccountSection />
    </ScrollView>
  );
}
