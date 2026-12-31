import { router } from 'expo-router';
import { View } from 'react-native';
import {
  FeedControls,
  IssuesMapView,
  useFeedFiltersStore,
  useFeedLocation,
  useNearbyIssues,
} from '../../src/features/feed';

export default function MapTabScreen() {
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

  return (
    <View className="flex-1 bg-slate-50">
      <View className="border-b border-slate-200 bg-white px-4 pt-3">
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
          compact
        />
      </View>

      <IssuesMapView
        centerLat={location.lat}
        centerLng={location.lng}
        radiusM={radiusM}
        issues={feed.items}
        isLoading={feed.isLoading}
        onPressIssue={(issue) =>
          router.push({ pathname: '/issues/[id]', params: { id: issue.id } })
        }
      />
    </View>
  );
}
