import type { IssueCardPage } from '@civicpulse/shared';
import { type InfiniteData, useInfiniteQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  Text,
  View,
} from 'react-native';
import { SignInPrompt } from '../../src/components/SignInPrompt';
import { IssueCardItem, flattenUniqueIssuePages } from '../../src/features/feed';
import { queryKeys } from '../../src/lib/queryKeys';
import { mobileApi, useAuthStore } from '../../src/stores/auth';

function SignedInMyReports() {
  const accessToken = useAuthStore((s) => s.session?.access_token ?? null);
  const [detailNotice, setDetailNotice] = useState<string | null>(null);

  const query = useInfiniteQuery<
    IssueCardPage,
    Error,
    InfiniteData<IssueCardPage>,
    ReturnType<typeof queryKeys.issues.mine>,
    string | undefined
  >({
    queryKey: queryKeys.issues.mine(),
    initialPageParam: undefined,
    enabled: Boolean(accessToken),
    queryFn: ({ pageParam }) =>
      mobileApi.getMyIssues(
        { limit: 20, ...(pageParam ? { cursor: pageParam } : {}) },
        accessToken,
      ),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const items = useMemo(() => flattenUniqueIssuePages(query.data), [query.data]);

  const handleLoadMore = () => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  };

  return (
    <View className="flex-1 bg-slate-50">
      <FlatList
        testID="my-reports-list"
        data={items}
        keyExtractor={(item) => item.id}
        contentContainerClassName="px-4 py-4 gap-3"
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching && !query.isFetchingNextPage}
            onRefresh={() => void query.refetch()}
            tintColor="#047857"
          />
        }
        onEndReachedThreshold={0.4}
        onEndReached={handleLoadMore}
        ListHeaderComponent={
          <View className="gap-1 pb-1">
            <Text className="text-xl font-bold text-slate-900">My Reports</Text>
            <Text className="text-xs text-slate-600">
              Track verification status, appeals, and progress on issues you submitted.
            </Text>
            {detailNotice ? (
              <View className="mt-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                <Text className="text-xs text-slate-700">{detailNotice}</Text>
              </View>
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <IssueCardItem
            issue={item}
            showAppealHint
            onPress={() =>
              setDetailNotice('Issue detail view and one-time appeal submission arrive in TASK-018.')
            }
          />
        )}
        ListEmptyComponent={
          query.isLoading ? (
            <View testID="mine-loading" className="items-center py-12">
              <ActivityIndicator color="#047857" />
              <Text className="mt-2 text-xs text-slate-600">Loading your reports…</Text>
            </View>
          ) : query.isError ? (
            <View
              testID="mine-error"
              className="items-center rounded-2xl border border-rose-200 bg-rose-50 p-6"
            >
              <Text className="text-sm font-semibold text-rose-800">
                Could not load your reports
              </Text>
              <Text className="mt-1 text-center text-xs text-rose-700">{query.error.message}</Text>
              <Pressable
                accessibilityRole="button"
                testID="mine-retry-button"
                onPress={() => void query.refetch()}
                className="mt-3 rounded-lg bg-rose-700 px-4 py-2"
              >
                <Text className="text-xs font-semibold text-white">Retry</Text>
              </Pressable>
            </View>
          ) : (
            <View
              testID="mine-empty"
              className="items-center rounded-2xl border border-slate-200 bg-white p-6"
            >
              <Text className="text-sm font-semibold text-slate-900">No reports submitted yet</Text>
              <Text className="mt-1 text-center text-xs leading-4 text-slate-600">
                Spot a civic hazard near you? Capture a photo to report it in seconds.
              </Text>
              <Pressable
                accessibilityRole="button"
                testID="mine-report-cta"
                onPress={() => router.push('/(tabs)/report')}
                className="mt-4 rounded-xl bg-emerald-700 px-4 py-2.5"
              >
                <Text className="text-xs font-semibold text-white">Report an Issue</Text>
              </Pressable>
            </View>
          )
        }
        ListFooterComponent={
          query.hasNextPage ? (
            <Pressable
              accessibilityRole="button"
              testID="mine-load-more-button"
              disabled={query.isFetchingNextPage}
              onPress={handleLoadMore}
              className="my-2 items-center rounded-xl border border-slate-300 bg-white px-4 py-3"
            >
              {query.isFetchingNextPage ? (
                <ActivityIndicator size="small" color="#047857" />
              ) : (
                <Text className="text-xs font-semibold text-slate-800">Load More</Text>
              )}
            </Pressable>
          ) : undefined
        }
      />
    </View>
  );
}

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

  return <SignedInMyReports />;
}
