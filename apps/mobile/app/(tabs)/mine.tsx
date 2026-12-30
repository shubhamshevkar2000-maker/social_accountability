import { Text, View } from 'react-native';
import { SignInPrompt } from '../../src/components/SignInPrompt';
import { useAuthStore } from '../../src/stores/auth';

export default function MyReportsTabScreen() {
  const session = useAuthStore((s) => s.session);

  if (!session) {
    return (
      <SignInPrompt
        title="Sign in to view your reports"
        description="Sign in to track verification status, appeals, and department progress on your submitted issues."
      />
    );
  }

  return (
    <View className="flex-1 items-center justify-center bg-slate-50 px-6">
      <Text className="text-xl font-bold text-slate-900">My Reports</Text>
      <Text className="mt-2 text-center text-sm text-slate-600">
        Your submitted issues list and one-time appeal flow arrive in TASK-018.
      </Text>
    </View>
  );
}
