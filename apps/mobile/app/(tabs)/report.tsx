import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SignInPrompt } from '../../src/components/SignInPrompt';
import {
  registerForPushNotificationsAsync,
  type PushRegistrationResult,
} from '../../src/features/notifications';
import { ReportComposer, usePublishIssue } from '../../src/features/report';
import { useAuthStore } from '../../src/stores/auth';

function SignedInReportTab() {
  const publisher = usePublishIssue();
  const accessToken = useAuthStore((s) => s.session?.access_token ?? null);
  const [alertResult, setAlertResult] = useState<PushRegistrationResult | null>(null);
  const [enablingAlerts, setEnablingAlerts] = useState(false);

  const handleEnableAlerts = async () => {
    if (!accessToken) {
      return;
    }
    setEnablingAlerts(true);
    try {
      const result = await registerForPushNotificationsAsync(accessToken);
      setAlertResult(result);
    } finally {
      setEnablingAlerts(false);
    }
  };

  if (publisher.status === 'succeeded' && publisher.createdIssue) {
    const issue = publisher.createdIssue;
    return (
      <View className="flex-1 justify-center bg-slate-50 px-6">
        <View
          testID="report-published-card"
          className="rounded-2xl border border-emerald-200 bg-white p-6"
        >
          <View className="self-start rounded-full bg-amber-100 px-3 py-1">
            <Text className="text-xs font-semibold text-amber-900">Pending verification</Text>
          </View>
          <Text className="mt-3 text-xl font-bold text-slate-900">Report Submitted</Text>
          <Text className="mt-2 text-sm leading-5 text-slate-600">
            Your report is saved and queued for AI Checking. You can track verification progress in
            My Reports.
          </Text>
          <View className="mt-4 gap-1 rounded-xl bg-slate-50 p-3">
            <Text className="text-xs font-medium text-slate-700">Issue ID</Text>
            <Text testID="report-published-issue-id" className="text-xs text-slate-600">
              {issue.id}
            </Text>
            {issue.fromGallery ? (
              <Text className="mt-1 text-xs font-medium text-amber-800">From gallery</Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            testID="report-view-detail-button"
            onPress={() =>
              router.push({ pathname: '/issues/[id]', params: { id: issue.id } })
            }
            className="mt-5 w-full items-center justify-center rounded-xl bg-emerald-700 px-5 py-3.5"
          >
            <Text numberOfLines={1} className="text-center text-sm font-semibold text-white">
              View Report
            </Text>
          </Pressable>
          {alertResult?.status === 'registered' || alertResult?.status === 'already_registered' ? (
            <Text className="mt-3 text-center text-xs font-medium text-emerald-700">
              Status alerts enabled for this device.
            </Text>
          ) : alertResult ? (
            <Text className="mt-3 text-center text-xs text-slate-600">
              {alertResult.status === 'unsupported_in_expo_go'
                ? 'Status alerts require a dev build (not Expo Go).'
                : alertResult.status === 'denied'
                  ? 'Notification permission denied.'
                  : alertResult.message}
            </Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              testID="report-enable-alerts-button"
              disabled={enablingAlerts}
              onPress={() => void handleEnableAlerts()}
              className="mt-2.5 w-full items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-3"
            >
              <Text
                numberOfLines={1}
                className="text-center text-xs font-semibold text-emerald-800"
              >
                {enablingAlerts ? 'Enabling Alerts…' : 'Enable Status Alerts'}
              </Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            testID="report-another-button"
            onPress={() => {
              setAlertResult(null);
              publisher.reset();
            }}
            className="mt-2.5 w-full items-center justify-center rounded-xl border border-slate-300 bg-white px-5 py-3.5"
          >
            <Text numberOfLines={1} className="text-center text-sm font-semibold text-slate-800">
              Report Another Issue
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <ReportComposer
      publishStatus={publisher.status}
      publishError={publisher.error}
      onSubmitDraft={async (draft) => {
        await publisher.publish(draft);
      }}
      onRetryPublish={async () => {
        await publisher.retry();
      }}
      onRetake={publisher.reset}
    />
  );
}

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

  return <SignedInReportTab />;
}
