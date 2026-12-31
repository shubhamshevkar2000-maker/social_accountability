import { Category, type NearbySort } from '@civicpulse/shared';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { CATEGORY_LABELS } from '../report/types';
import { FEED_RADIUS_OPTIONS, type FeedRadiusM } from './useFeedLocation';

export interface FeedControlsProps {
  wardLabel: string;
  usingFallback: boolean;
  onRetryLocation: () => void;
  sort: NearbySort;
  onChangeSort: (sort: NearbySort) => void;
  radiusM: FeedRadiusM;
  onChangeRadius: (radiusM: FeedRadiusM) => void;
  category: Category | undefined;
  onChangeCategory: (category: Category | undefined) => void;
  compact?: boolean;
}

const SORT_OPTIONS: Array<{ value: NearbySort; label: string }> = [
  { value: 'recent', label: 'Recent' },
  { value: 'nearby', label: 'Nearby' },
  { value: 'priority', label: 'Priority' },
];

export function FeedControls({
  wardLabel,
  usingFallback,
  onRetryLocation,
  sort,
  onChangeSort,
  radiusM,
  onChangeRadius,
  category,
  onChangeCategory,
  compact = false,
}: FeedControlsProps) {
  return (
    <View className="gap-2.5 pb-2">
      <View className="flex-row items-center justify-between">
        <View
          testID="feed-ward-badge"
          className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1"
        >
          <Text className="text-xs font-semibold text-emerald-900">{wardLabel}</Text>
        </View>
        <Pressable accessibilityRole="button" onPress={onRetryLocation}>
          <Text className="text-xs font-medium text-emerald-700">Use My Location</Text>
        </Pressable>
      </View>

      {usingFallback ? (
        <View
          testID="feed-location-fallback-banner"
          className="flex-row items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2"
        >
          <Text className="flex-1 text-xs leading-4 text-amber-900">
            Showing Vashi pilot area — enable location for issues near you
          </Text>
          <Pressable
            accessibilityRole="button"
            testID="feed-location-retry-button"
            onPress={onRetryLocation}
            className="rounded-lg bg-amber-700 px-2.5 py-1"
          >
            <Text className="text-[11px] font-semibold text-white">Retry</Text>
          </Pressable>
        </View>
      ) : null}

      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row gap-1.5">
          {SORT_OPTIONS.map((option) => {
            const active = sort === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                testID={`feed-sort-${option.value}`}
                onPress={() => onChangeSort(option.value)}
                className={`rounded-lg border px-2.5 py-1.5 ${
                  active ? 'border-slate-900 bg-slate-900' : 'border-slate-300 bg-white'
                }`}
              >
                <Text className={`text-xs font-medium ${active ? 'text-white' : 'text-slate-700'}`}>
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View className="flex-row gap-1">
          {FEED_RADIUS_OPTIONS.map((radius) => {
            const active = radiusM === radius;
            return (
              <Pressable
                key={radius}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                testID={`feed-radius-${radius}`}
                onPress={() => onChangeRadius(radius)}
                className={`rounded-lg border px-2 py-1.5 ${
                  active ? 'border-emerald-700 bg-emerald-700' : 'border-slate-300 bg-white'
                }`}
              >
                <Text className={`text-[11px] font-medium ${active ? 'text-white' : 'text-slate-700'}`}>
                  {radius / 1000} km
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {!compact ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="gap-1.5 pr-2"
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: category === undefined }}
            testID="feed-category-all"
            onPress={() => onChangeCategory(undefined)}
            className={`rounded-full border px-3 py-1 ${
              category === undefined
                ? 'border-emerald-700 bg-emerald-700'
                : 'border-slate-300 bg-white'
            }`}
          >
            <Text
              className={`text-xs font-medium ${
                category === undefined ? 'text-white' : 'text-slate-700'
              }`}
            >
              All
            </Text>
          </Pressable>
          {Category.options.map((cat) => {
            const active = category === cat;
            return (
              <Pressable
                key={cat}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                testID={`feed-category-${cat}`}
                onPress={() => onChangeCategory(active ? undefined : cat)}
                className={`rounded-full border px-3 py-1 ${
                  active ? 'border-emerald-700 bg-emerald-700' : 'border-slate-300 bg-white'
                }`}
              >
                <Text
                  className={`text-xs font-medium ${active ? 'text-white' : 'text-slate-700'}`}
                >
                  {CATEGORY_LABELS[cat]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );
}
