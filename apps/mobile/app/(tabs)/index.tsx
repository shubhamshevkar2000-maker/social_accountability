import { useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  Text,
  View,
} from 'react-native';
import {
  FeedControls,
  IssueCardItem,
  useFeedFiltersStore,
  useFeedLocation,
  useNearbyIssues,
} from '../../src/features/feed';

export default function FeedTabScreen() {
  const [detailNotice, setDetailNotice] = useState<string | null>(null);
  const sort = useFeedFiltersStore((s) => s.sort);
  const radiusM = useFeedFiltersStore((s) => s.radiusM);
  const category = useFeedFiltersStore((s) => s.category);
  const setSort = useFeedFiltersStore((s) => s.setSort);
  const setRadiusM = useFeedFiltersStore((s) => s.setRadiusM);
  const setCategory = useFeedFiltersStore((s) => s.setCategory);

  const location = useFeedLocation();
  const feed = useNearbyIssues({
    lat: location.lat,
    lng: location.lng,
    radiusM,
    sort,
    category,
  });

  const handleLoadMore = () => {
    if (feed.hasNextPage && !feed.isFetchingNextPage) {
      void feed.fetchNextPage();
    }
  };

  return (
    <View className="flex-1 bg-slate-50">
      <FlatList
        testID="nearby-feed-list"
        data={feed.items}
        keyExtractor={(item) => item.id}
        contentContainerClassName="px-4 py-4 gap-3"
        refreshControl={
          <RefreshControl
            refreshing={feed.isRefetching && !feed.isFetchingNextPage}
            onRefresh={() => void feed.refetch()}
            tintColor="#047857"
          />
        }
        onEndReachedThreshold={0.4}
        onEndReached={handleLoadMore}
        ListHeaderComponent={
          <View className="gap-2 pb-1">
            <Text className="text-xl font-bold text-slate-900">Nearby Feed</Text>
            <FeedControls
              wardLabel={location.wardLabel}
              usingFallback={location.usingFallback}
              onRetryLocation={() => void location.requestLocation()}
              sort={sort}
              onChangeSort={setSort}
              radiusM={radiusM}
              onChangeRadius={setRadiusM}
              category={category}
              onChangeCategory={setCategory}
            />
            {detailNotice ? (
              <View className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                <Text className="text-xs text-slate-700">{detailNotice}</Text>
              </View>
            ) : null}
          </View>
        }
        renderItem={({ item }) => (
          <IssueCardItem
            issue={item}
            onPress={() =>
              setDetailNotice('Issue detail view, reactions, and timeline arrive in TASK-018.')
            }
          />
        )}
        ListEmptyComponent={
          feed.isLoading ? (
            <View testID="feed-loading" className="items-center py-12">
              <ActivityIndicator color="#047857" />
              <Text className="mt-2 text-xs text-slate-600">Loading nearby issues…</Text>
            </View>
          ) : feed.isError ? (
            <View
              testID="feed-error"
              className="items-center rounded-2xl border border-rose-200 bg-rose-50 p-6"
            >
              <Text className="text-sm font-semibold text-rose-800">Could not load feed</Text>
              <Text className="mt-1 text-center text-xs text-rose-700">{feed.error.message}</Text>
              <Pressable
                accessibilityRole="button"
                testID="feed-retry-button"
                onPress={() => void feed.refetch()}
                className="mt-3 rounded-lg bg-rose-700 px-4 py-2"
              >
                <Text className="text-xs font-semibold text-white">Retry</Text>
              </Pressable>
            </View>
          ) : (
            <View
              testID="feed-empty"
              className="items-center rounded-2xl border border-slate-200 bg-white p-6"
            >
              <Text className="text-sm font-semibold text-slate-900">No nearby issues yet</Text>
              <Text className="mt-1 text-center text-xs leading-4 text-slate-600">
                Try increasing the search radius or clearing the category filter.
              </Text>
            </View>
          )
        }
        ListFooterComponent={
          feed.hasNextPage ? (
            <Pressable
              accessibilityRole="button"
              testID="feed-load-more-button"
              disabled={feed.isFetchingNextPage}
              onPress={handleLoadMore}
              className="my-2 items-center rounded-xl border border-slate-300 bg-white px-4 py-3"
            >
              {feed.isFetchingNextPage ? (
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
