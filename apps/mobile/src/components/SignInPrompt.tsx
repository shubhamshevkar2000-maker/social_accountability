import { router } from 'expo-router';
import { Pressable, Text, View } from 'react-native';

export interface SignInPromptProps {
  title: string;
  description: string;
}

/** Shown on protected citizen tabs when browsing in signed-out mode (FR-001). */
export function SignInPrompt({ title, description }: SignInPromptProps) {
  return (
    <View className="flex-1 items-center justify-center bg-slate-50 px-6">
      <View className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6">
        <Text className="text-xl font-bold text-slate-900">{title}</Text>
        <Text className="mt-2 text-sm leading-5 text-slate-600">{description}</Text>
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
