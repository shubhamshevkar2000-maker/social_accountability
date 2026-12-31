import type { IssueMedia } from '@civicpulse/shared';
import { Image, ScrollView, Text, View } from 'react-native';
import { PLACEHOLDER_LABELS } from '../feed';

export interface MediaGalleryProps {
  media: IssueMedia[];
  fromGallery: boolean;
}

export function MediaGallery({ media, fromGallery }: MediaGalleryProps) {
  const hasAfter = media.some((item) => item.kind === 'after');

  if (media.length === 0) {
    return (
      <View
        testID="detail-media-empty"
        className="h-56 w-full items-center justify-center rounded-2xl border border-slate-200 bg-slate-100 px-4"
      >
        <Text className="text-sm font-medium text-slate-500">No photos available</Text>
      </View>
    );
  }

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-3"
    >
      {media.map((item, index) => {
        const kindLabel =
          item.kind === 'after'
            ? 'After Resolution'
            : hasAfter && item.kind === 'original'
              ? 'Before'
              : null;

        return (
          <View
            key={`${item.kind}-${index}`}
            testID={`detail-media-item-${index}`}
            className="w-80 overflow-hidden rounded-2xl border border-slate-200 bg-slate-100"
          >
            {item.url && !item.placeholder ? (
              <View className="h-60 w-full">
                <Image
                  source={{ uri: item.url }}
                  className="h-full w-full"
                  resizeMode="cover"
                />
                {item.blurred ? (
                  <View
                    testID={`detail-media-blurred-${index}`}
                    className="absolute inset-x-0 bottom-0 bg-slate-900/80 px-3 py-1.5"
                  >
                    <Text className="text-center text-xs font-semibold text-white">
                      Blurred for privacy
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : (
              <View
                testID={`detail-media-placeholder-${index}`}
                className="h-60 w-full items-center justify-center bg-slate-100 px-6"
              >
                <Text className="text-center text-sm font-medium text-slate-600">
                  {PLACEHOLDER_LABELS[item.placeholder ?? 'hidden']}
                </Text>
              </View>
            )}

            {kindLabel || (fromGallery && item.kind === 'original') ? (
              <View className="flex-row items-center gap-2 bg-white px-3 py-2">
                {kindLabel ? (
                  <View className="rounded-full bg-slate-100 px-2.5 py-0.5">
                    <Text className="text-[11px] font-semibold text-slate-800">{kindLabel}</Text>
                  </View>
                ) : null}
                {fromGallery && item.kind === 'original' ? (
                  <View className="rounded-full bg-amber-100 px-2.5 py-0.5">
                    <Text className="text-[11px] font-semibold text-amber-900">From gallery</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </ScrollView>
  );
}
