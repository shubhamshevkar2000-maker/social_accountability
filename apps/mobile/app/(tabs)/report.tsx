import { Text, View } from 'react-native';
import { SignInPrompt } from '../../src/components/SignInPrompt';
import { useAuthStore } from '../../src/stores/auth';

export default function ReportTabScreen() {
  const session = useAuthStore((s) => s.session);

  if (!session) {
    return (
      <SignInPrompt
        title="Sign in to report an issue"
        description="You can browse nearby issues signed out, but submitting a new report requires a verified account and 18+ consent."
      />
    );
  }

  return (
    <View className="flex-1 items-center justify-center bg-slate-50 px-6">
      <Text className="text-xl font-bold text-slate-900">Report an Issue</Text>
      <Text className="mt-2 text-center text-sm text-slate-600">
        Camera capture, GPS location, and compression arrive in TASK-015.
      </Text>
    </View>
  );
}
