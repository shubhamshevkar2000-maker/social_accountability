import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';
import { useAuthStore } from '../../src/stores/auth';

export default function ProfileTabScreen() {
  const session = useAuthStore((s) => s.session);
  const profile = useAuthStore((s) => s.profile);
  const signOut = useAuthStore((s) => s.signOut);

  if (!session) {
    return (
      <View className="flex-1 items-center justify-center bg-slate-50 px-6">
        <View className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6">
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
      </View>
    );
  }

  return (
    <View className="flex-1 bg-slate-50 px-6 py-6">
      <View className="rounded-2xl border border-slate-200 bg-white p-6">
        <Text className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          Account
        </Text>
        <Text className="mt-1 text-xl font-bold text-slate-900">
          {profile?.displayName ?? 'Resident'}
        </Text>

        <View className="mt-5 gap-3 border-t border-slate-100 pt-4">
          <View className="flex-row justify-between">
            <Text className="text-sm text-slate-500">Role</Text>
            <Text className="text-sm font-medium text-slate-900">
              {profile?.role ?? 'citizen'}
            </Text>
          </View>
          <View className="flex-row justify-between">
            <Text className="text-sm text-slate-500">18+ &amp; Privacy Consent</Text>
            <Text className="text-sm font-medium text-slate-900">
              {profile?.consentAcceptedAt
                ? `Accepted (${profile.consentVersion ?? 'v1.0'})`
                : 'Pending'}
            </Text>
          </View>
        </View>

        <Pressable
          accessibilityRole="button"
          testID="profile-signout-button"
          onPress={() => void signOut()}
          className="mt-6 items-center rounded-xl border border-rose-300 bg-rose-50 px-4 py-3"
        >
          <Text className="text-sm font-semibold text-rose-700">Sign Out</Text>
        </Pressable>
      </View>
    </View>
  );
}
