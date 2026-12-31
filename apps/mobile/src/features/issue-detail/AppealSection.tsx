import { AppealReq, type IssueDetail } from '@civicpulse/shared';
import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';

export interface AppealSectionProps {
  issue: IssueDetail;
  isPending: boolean;
  errorMessage: string | null;
  onSubmitAppeal: (body: AppealReq) => void | Promise<void>;
}

export function AppealSection({
  issue,
  isPending,
  errorMessage,
  onSubmitAppeal,
}: AppealSectionProps) {
  const [showForm, setShowForm] = useState(false);
  const [reason, setReason] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  if (!issue.rejectionReason && !issue.canAppeal && !issue.appealedAt) {
    return null;
  }

  const handleSubmit = async () => {
    const parsed = AppealReq.safeParse({ reason: reason.trim() });
    if (!parsed.success) {
      setValidationError('Please explain why this report should be reviewed (5–300 characters).');
      return;
    }
    setValidationError(null);
    await onSubmitAppeal(parsed.data);
    setReason('');
    setShowForm(false);
  };

  return (
    <View className="gap-3">
      {issue.rejectionReason ? (
        <View
          testID="detail-rejection-reason"
          className="rounded-2xl border border-rose-200 bg-rose-50 p-4"
        >
          <Text className="text-xs font-semibold text-rose-900">Rejection reason</Text>
          <Text className="mt-1 text-sm leading-5 text-rose-800">{issue.rejectionReason}</Text>
        </View>
      ) : null}

      {issue.appealedAt ? (
        <View
          testID="detail-appeal-submitted-banner"
          className="rounded-2xl border border-amber-200 bg-amber-50 p-4"
        >
          <Text className="text-xs font-semibold text-amber-900">
            Appeal submitted for moderator review
          </Text>
          {issue.appealReason ? (
            <Text className="mt-1 text-xs leading-4 text-amber-800">{issue.appealReason}</Text>
          ) : null}
        </View>
      ) : null}

      {issue.canAppeal ? (
        <View className="gap-2 rounded-2xl border border-slate-200 bg-white p-4">
          {!showForm ? (
            <Pressable
              accessibilityRole="button"
              testID="detail-appeal-open-button"
              onPress={() => setShowForm(true)}
              className="items-center rounded-xl border border-rose-300 bg-rose-50 px-4 py-3"
            >
              <Text className="text-sm font-semibold text-rose-800">Appeal Rejection</Text>
            </Pressable>
          ) : (
            <View testID="detail-appeal-form" className="gap-2.5">
              <Text className="text-sm font-semibold text-slate-900">Appeal Rejection</Text>
              <Text className="text-xs text-slate-600">
                You can appeal a rejected report once. A moderator will review your explanation.
              </Text>
              <TextInput
                testID="detail-appeal-reason-input"
                value={reason}
                onChangeText={setReason}
                maxLength={300}
                multiline
                placeholder="Explain clearly why this photo shows a real civic issue (5–300 chars)"
                className="min-h-[80px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                textAlignVertical="top"
              />
              {validationError ? (
                <Text testID="detail-appeal-validation" className="text-xs text-rose-700">
                  {validationError}
                </Text>
              ) : null}
              <View className="flex-row gap-2">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    setShowForm(false);
                    setValidationError(null);
                  }}
                  className="flex-1 items-center rounded-xl border border-slate-300 bg-white py-2.5"
                >
                  <Text className="text-xs font-semibold text-slate-700">Cancel</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  testID="detail-appeal-submit-button"
                  disabled={isPending}
                  onPress={() => void handleSubmit()}
                  className="flex-1 items-center rounded-xl bg-emerald-700 py-2.5"
                >
                  {isPending ? (
                    <ActivityIndicator size="small" color="#ffffff" />
                  ) : (
                    <Text className="text-xs font-semibold text-white">Submit Appeal</Text>
                  )}
                </Pressable>
              </View>
            </View>
          )}
        </View>
      ) : null}

      {errorMessage ? (
        <View
          testID="detail-appeal-error"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2"
        >
          <Text className="text-xs text-rose-700">{errorMessage}</Text>
        </View>
      ) : null}
    </View>
  );
}
