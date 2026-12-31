import { router, useLocalSearchParams } from 'expo-router';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { STATUS_LABELS, VERIFICATION_LABELS } from '../../src/features/feed';
import {
  AppealSection,
  MediaGallery,
  ReactionBar,
  TimelineSection,
  formatApiActionError,
  useAppealMutation,
  useIssueDetailQuery,
  useIssueTimelineQuery,
  useReactionMutation,
} from '../../src/features/issue-detail';
import { CATEGORY_LABELS } from '../../src/features/report';
import { ApiClientError } from '../../src/lib/api';
import { useAuthStore } from '../../src/stores/auth';

export default function IssueDetailScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const issueId = typeof params.id === 'string' ? params.id : '';
  const session = useAuthStore((s) => s.session);

  const detailQuery = useIssueDetailQuery(issueId);
  const timelineQuery = useIssueTimelineQuery(issueId, Boolean(detailQuery.data));
  const reactionMutation = useReactionMutation(issueId);
  const appealMutation = useAppealMutation(issueId);

  if (detailQuery.isLoading) {
    return (
      <View testID="detail-loading" className="flex-1 items-center justify-center bg-slate-50 px-6">
        <ActivityIndicator color="#047857" />
        <Text className="mt-2 text-xs text-slate-600">Loading issue details…</Text>
      </View>
    );
  }

  if (detailQuery.isError) {
    const isNotFound =
      detailQuery.error instanceof ApiClientError && detailQuery.error.status === 404;

    return (
      <View
        testID={isNotFound ? 'detail-not-found' : 'detail-error'}
        className="flex-1 items-center justify-center bg-slate-50 px-6"
      >
        <View className="w-full items-center rounded-2xl border border-slate-200 bg-white p-6">
          <Text className="text-lg font-bold text-slate-900">
            {isNotFound ? 'Issue not found or unavailable' : 'Could not load issue'}
          </Text>
          <Text className="mt-2 text-center text-xs leading-5 text-slate-600">
            {isNotFound
              ? 'This report may have been removed, hidden, or restricted.'
              : detailQuery.error.message}
          </Text>
          <View className="mt-5 flex-row gap-3">
            {!isNotFound ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void detailQuery.refetch()}
                className="rounded-xl bg-emerald-700 px-4 py-2.5"
              >
                <Text className="text-xs font-semibold text-white">Retry</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              testID="detail-back-button"
              onPress={() => router.back()}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2.5"
            >
              <Text className="text-xs font-semibold text-slate-800">Back</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  const issue = detailQuery.data;
  if (!issue) {
    return null;
  }

  const verification = VERIFICATION_LABELS[issue.verificationStatus];
  const status = STATUS_LABELS[issue.status];
  const categoryLabel = issue.category ? CATEGORY_LABELS[issue.category] : 'Civic issue';

  const reactionErrorMessage = reactionMutation.isError
    ? formatApiActionError(reactionMutation.error, 'Could not update reaction.')
    : null;
  const appealErrorMessage = appealMutation.isError
    ? formatApiActionError(appealMutation.error, 'Could not submit appeal.')
    : null;

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-slate-50"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerClassName="px-4 py-4 gap-4 pb-10"
        refreshControl={
          <RefreshControl
            refreshing={detailQuery.isRefetching || timelineQuery.isRefetching}
            onRefresh={() => {
              void detailQuery.refetch();
              void timelineQuery.refetch();
            }}
            tintColor="#047857"
          />
        }
      >
        <MediaGallery media={issue.media} fromGallery={issue.fromGallery} />

        <View className="gap-2 rounded-2xl border border-slate-200 bg-white p-4">
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="text-lg font-bold text-slate-900">{categoryLabel}</Text>
            <View className={`rounded-full px-2.5 py-0.5 ${verification.bg}`}>
              <Text className={`text-[11px] font-semibold ${verification.text}`}>
                {verification.label}
              </Text>
            </View>
            <View className={`rounded-full px-2.5 py-0.5 ${status.bg}`}>
              <Text className={`text-[11px] font-semibold ${status.text}`}>{status.label}</Text>
            </View>
          </View>

          {issue.description ? (
            <Text className="text-sm leading-5 text-slate-700">{issue.description}</Text>
          ) : issue.summary ? (
            <Text className="text-sm leading-5 text-slate-700">{issue.summary}</Text>
          ) : null}

          <View className="mt-1 gap-1 border-t border-slate-100 pt-2.5">
            <Text className="text-xs text-slate-600">
              Department:{' '}
              <Text className="font-semibold text-slate-800">
                {issue.departmentName ?? 'Pending routing'}
              </Text>
            </Text>
            <Text className="text-xs text-slate-600">
              Reported by:{' '}
              <Text className="font-semibold text-slate-800">{issue.reporterName}</Text>
            </Text>
            <Text className="text-xs text-slate-600">
              Location: {issue.location.lat.toFixed(5)}, {issue.location.lng.toFixed(5)}
            </Text>
            <Text className="text-[11px] text-slate-400">
              Reported {new Date(issue.createdAt).toLocaleString()}
            </Text>
          </View>
        </View>

        <AppealSection
          issue={issue}
          isPending={appealMutation.isPending}
          errorMessage={appealErrorMessage}
          onSubmitAppeal={async (body) => {
            await appealMutation.mutateAsync(body).catch(() => undefined);
          }}
        />

        <ReactionBar
          issue={issue}
          isSignedIn={Boolean(session)}
          isPending={reactionMutation.isPending}
          errorMessage={reactionErrorMessage}
          onRequireSignIn={() => router.push('/auth')}
          onToggleReaction={(action, type, body) => {
            reactionMutation.mutate({ action, type, body });
          }}
        />

        <TimelineSection
          entries={timelineQuery.data ?? []}
          isLoading={timelineQuery.isLoading}
          isError={timelineQuery.isError}
          errorMessage={timelineQuery.error?.message}
          onRetry={() => void timelineQuery.refetch()}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
