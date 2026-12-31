import type { TimelineEntry } from '@civicpulse/shared';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

export interface TimelineSectionProps {
  entries: TimelineEntry[];
  isLoading: boolean;
  isError: boolean;
  errorMessage?: string;
  onRetry: () => void;
}

function formatStatusName(raw: string): string {
  return raw
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatActorLabel(actorType: string): string {
  if (actorType === 'system') return 'System';
  if (actorType === 'ai') return 'AI check';
  if (actorType === 'citizen') return 'Resident';
  if (actorType === 'moderator') return 'Moderator';
  if (actorType === 'officer') return 'Officer';
  return formatStatusName(actorType);
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString();
}

export function TimelineSection({
  entries,
  isLoading,
  isError,
  errorMessage,
  onRetry,
}: TimelineSectionProps) {
  return (
    <View
      testID="detail-timeline-section"
      className="gap-3 rounded-2xl border border-slate-200 bg-white p-4"
    >
      <Text className="text-sm font-semibold text-slate-900">Status Timeline</Text>

      {isLoading ? (
        <View className="flex-row items-center gap-2 py-2">
          <ActivityIndicator size="small" color="#047857" />
          <Text className="text-xs text-slate-600">Loading timeline…</Text>
        </View>
      ) : isError ? (
        <View className="gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3">
          <Text className="text-xs text-rose-700">
            {errorMessage ?? 'Could not load timeline.'}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={onRetry}
            className="self-start rounded-lg bg-rose-700 px-3 py-1.5"
          >
            <Text className="text-xs font-semibold text-white">Retry</Text>
          </Pressable>
        </View>
      ) : entries.length === 0 ? (
        <Text className="text-xs text-slate-500">No status updates recorded yet.</Text>
      ) : (
        <View className="gap-3">
          {entries.map((entry, index) => (
            <View
              key={`${entry.createdAt}-${entry.toStatus}-${index}`}
              testID={`timeline-entry-${index}`}
              className="flex-row gap-3"
            >
              <View className="items-center pt-1">
                <View className="h-2.5 w-2.5 rounded-full bg-emerald-700" />
                {index < entries.length - 1 ? (
                  <View className="mt-1 w-px flex-1 bg-slate-200" />
                ) : null}
              </View>
              <View className="flex-1 pb-1">
                <View className="flex-row flex-wrap items-center gap-1.5">
                  <Text className="text-xs font-semibold text-slate-900">
                    {formatStatusName(entry.toStatus)}
                  </Text>
                  <Text className="text-[11px] text-slate-500">
                    · {formatActorLabel(entry.actorType)}
                  </Text>
                </View>
                {entry.publicNote ? (
                  <Text className="mt-0.5 text-xs leading-4 text-slate-600">
                    {entry.publicNote}
                  </Text>
                ) : null}
                <Text className="mt-0.5 text-[10px] text-slate-400">
                  {formatTimestamp(entry.createdAt)}
                </Text>
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}
