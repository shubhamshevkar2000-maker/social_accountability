import { ReactionBody, type IssueDetail, type ReactionType } from '@civicpulse/shared';
import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';

export interface ReactionBarProps {
  issue: IssueDetail;
  isSignedIn: boolean;
  isPending: boolean;
  errorMessage: string | null;
  onRequireSignIn: () => void;
  onToggleReaction: (action: 'put' | 'delete', type: ReactionType, body?: ReactionBody) => void;
}

export function ReactionBar({
  issue,
  isSignedIn,
  isPending,
  errorMessage,
  onRequireSignIn,
  onToggleReaction,
}: ReactionBarProps) {
  const [showIncorrectForm, setShowIncorrectForm] = useState(false);
  const [reason, setReason] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);

  const hasConfirm = issue.myReactions.includes('confirm');
  const hasAffected = issue.myReactions.includes('im_affected');
  const hasIncorrect = issue.myReactions.includes('report_incorrect');

  const handleConfirmPress = () => {
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    if (issue.isMine) {
      return;
    }
    onToggleReaction(hasConfirm ? 'delete' : 'put', 'confirm');
  };

  const handleAffectedPress = () => {
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    onToggleReaction(hasAffected ? 'delete' : 'put', 'im_affected');
  };

  const handleIncorrectPress = () => {
    if (!isSignedIn) {
      onRequireSignIn();
      return;
    }
    if (hasIncorrect) {
      onToggleReaction('delete', 'report_incorrect');
      setShowIncorrectForm(false);
      return;
    }
    setValidationError(null);
    setShowIncorrectForm((prev) => !prev);
  };

  const handleSubmitIncorrect = () => {
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setValidationError('Please enter a reason (3–300 characters).');
      return;
    }
    const parsed = ReactionBody.safeParse({ reason: trimmed });
    if (!parsed.success) {
      setValidationError('Reason must be between 3 and 300 characters.');
      return;
    }
    setValidationError(null);
    onToggleReaction('put', 'report_incorrect', parsed.data);
    setReason('');
    setShowIncorrectForm(false);
  };

  return (
    <View className="gap-3 rounded-2xl border border-slate-200 bg-white p-4">
      <Text className="text-sm font-semibold text-slate-900">Community Actions</Text>

      <View className="flex-row flex-wrap gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: issue.isMine || isPending, selected: hasConfirm }}
          testID="reaction-confirm-button"
          disabled={issue.isMine || isPending}
          onPress={handleConfirmPress}
          className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 ${
            issue.isMine
              ? 'border-slate-200 bg-slate-100'
              : hasConfirm
                ? 'border-emerald-700 bg-emerald-700'
                : 'border-slate-300 bg-white'
          }`}
        >
          <Text
            className={`text-xs font-semibold ${
              issue.isMine ? 'text-slate-400' : hasConfirm ? 'text-white' : 'text-slate-800'
            }`}
          >
            Confirm ({issue.confirmationCount})
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: isPending, selected: hasAffected }}
          testID="reaction-affected-button"
          disabled={isPending}
          onPress={handleAffectedPress}
          className={`flex-1 flex-row items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 ${
            hasAffected ? 'border-sky-700 bg-sky-700' : 'border-slate-300 bg-white'
          }`}
        >
          <Text className={`text-xs font-semibold ${hasAffected ? 'text-white' : 'text-slate-800'}`}>
            I&apos;m Affected ({issue.affectedCount})
          </Text>
        </Pressable>
      </View>

      {issue.isMine ? (
        <Text testID="self-confirm-hint" className="text-xs text-slate-500">
          You can&apos;t confirm your own report
        </Text>
      ) : null}

      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: isPending, selected: hasIncorrect }}
        testID="reaction-incorrect-button"
        disabled={isPending}
        onPress={handleIncorrectPress}
        className={`items-center rounded-xl border px-3 py-2 ${
          hasIncorrect ? 'border-rose-700 bg-rose-50' : 'border-slate-200 bg-slate-50'
        }`}
      >
        <Text className={`text-xs font-medium ${hasIncorrect ? 'text-rose-800' : 'text-slate-600'}`}>
          {hasIncorrect ? 'Withdraw Incorrect Report' : 'Report Incorrect'}
        </Text>
      </Pressable>

      {showIncorrectForm ? (
        <View
          testID="reaction-incorrect-form"
          className="gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3"
        >
          <Text className="text-xs font-medium text-slate-700">
            Why is this report incorrect? (3–300 chars)
          </Text>
          <TextInput
            testID="reaction-incorrect-reason-input"
            value={reason}
            onChangeText={setReason}
            maxLength={300}
            multiline
            placeholder="e.g. Already fixed or wrong location"
            className="min-h-[68px] rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
            textAlignVertical="top"
          />
          {validationError ? (
            <Text testID="reaction-incorrect-validation" className="text-xs text-rose-700">
              {validationError}
            </Text>
          ) : null}
          <View className="flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              testID="reaction-incorrect-cancel"
              onPress={() => {
                setShowIncorrectForm(false);
                setValidationError(null);
              }}
              className="flex-1 items-center rounded-lg border border-slate-300 bg-white py-2"
            >
              <Text className="text-xs font-medium text-slate-700">Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              testID="reaction-incorrect-submit"
              disabled={isPending}
              onPress={handleSubmitIncorrect}
              className="flex-1 items-center rounded-lg bg-rose-700 py-2"
            >
              {isPending ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Text className="text-xs font-semibold text-white">Submit Flag</Text>
              )}
            </Pressable>
          </View>
        </View>
      ) : null}

      {errorMessage ? (
        <View
          testID="reaction-error"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2"
        >
          <Text className="text-xs text-rose-700">{errorMessage}</Text>
        </View>
      ) : null}
    </View>
  );
}
