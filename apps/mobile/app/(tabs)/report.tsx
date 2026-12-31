import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SignInPrompt } from '../../src/components/SignInPrompt';
import { CATEGORY_LABELS, ReportComposer, type ReportDraft } from '../../src/features/report';
import { useAuthStore } from '../../src/stores/auth';

export default function ReportTabScreen() {
  const session = useAuthStore((s) => s.session);
  const [stagedDraft, setStagedDraft] = useState<ReportDraft | null>(null);

  if (!session) {
    return (
      <SignInPrompt
        title="Sign in to report an issue"
        description="You can browse nearby issues signed out, but submitting a new report requires a verified account and 18+ consent."
      />
    );
  }

  if (stagedDraft) {
    return (
      <View className="flex-1 justify-center bg-slate-50 px-6">
        <View className="rounded-2xl border border-emerald-200 bg-white p-6">
          <Text className="text-lg font-bold text-slate-900">Draft Ready</Text>
          <Text className="mt-2 text-sm leading-5 text-slate-600">
            Upload and publishing connect to the API in TASK-016. Your compressed photo and
            location were validated cleanly:
          </Text>
          <View className="mt-4 gap-1 rounded-xl bg-slate-50 p-3">
            <Text className="text-xs text-slate-700">
              Source: {stagedDraft.captureSource} ({Math.round(stagedDraft.photo.sizeBytes / 1024)}{' '}
              KB JPEG)
            </Text>
            <Text className="text-xs text-slate-700">
              Location ({stagedDraft.locationSource}): {stagedDraft.location.lat.toFixed(5)},{' '}
              {stagedDraft.location.lng.toFixed(5)}
              {stagedDraft.location.accuracyM !== undefined
                ? ` (±${stagedDraft.location.accuracyM}m)`
                : ''}
            </Text>
            {stagedDraft.categoryHint ? (
              <Text className="text-xs text-slate-700">
                Category hint: {CATEGORY_LABELS[stagedDraft.categoryHint]}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            onPress={() => setStagedDraft(null)}
            className="mt-5 items-center rounded-xl bg-emerald-700 px-4 py-3"
          >
            <Text className="text-sm font-semibold text-white">Create Another Draft</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return <ReportComposer onSubmitDraft={(draft) => setStagedDraft(draft)} />;
}
