import type { IssueCard, IssueStatus, MediaPlaceholder, VerificationStatus } from '@civicpulse/shared';
import { Image, Pressable, Text, View } from 'react-native';
import { CATEGORY_LABELS } from '../report/types';

export interface IssueCardItemProps {
  issue: IssueCard;
  blurred?: boolean;
  placeholder?: MediaPlaceholder | null;
  showAppealHint?: boolean;
  onPress?: (issue: IssueCard) => void;
  testID?: string;
}

export const VERIFICATION_LABELS: Record<
  VerificationStatus,
  { label: string; bg: string; text: string }
> = {
  pending_verification: { label: 'AI Checking', bg: 'bg-amber-100', text: 'text-amber-900' },
  needs_community_verification: {
    label: 'Needs verification',
    bg: 'bg-sky-100',
    text: 'text-sky-900',
  },
  ai_verified: { label: 'AI Verified', bg: 'bg-emerald-100', text: 'text-emerald-900' },
  community_verified: {
    label: 'Community Verified',
    bg: 'bg-emerald-100',
    text: 'text-emerald-900',
  },
  moderator_verified: { label: 'Verified', bg: 'bg-emerald-100', text: 'text-emerald-900' },
  flagged: { label: 'Under review', bg: 'bg-orange-100', text: 'text-orange-900' },
  rejected: { label: 'Rejected', bg: 'bg-rose-100', text: 'text-rose-900' },
  manual_review: { label: 'Manual review', bg: 'bg-orange-100', text: 'text-orange-900' },
};

export const STATUS_LABELS: Record<IssueStatus, { label: string; bg: string; text: string }> = {
  open: { label: 'Open', bg: 'bg-slate-100', text: 'text-slate-700' },
  acknowledged: { label: 'Acknowledged', bg: 'bg-blue-100', text: 'text-blue-900' },
  assigned: { label: 'Assigned', bg: 'bg-indigo-100', text: 'text-indigo-900' },
  in_progress: { label: 'In progress', bg: 'bg-blue-100', text: 'text-blue-900' },
  resolved_pending_verification: {
    label: 'Pending closure',
    bg: 'bg-teal-100',
    text: 'text-teal-900',
  },
  resolved: { label: 'Resolved', bg: 'bg-emerald-100', text: 'text-emerald-900' },
  closed: { label: 'Closed', bg: 'bg-slate-200', text: 'text-slate-800' },
  reopened: { label: 'Reopened', bg: 'bg-amber-100', text: 'text-amber-900' },
  merged: { label: 'Merged', bg: 'bg-slate-200', text: 'text-slate-700' },
};

export const PLACEHOLDER_LABELS: Record<MediaPlaceholder, string> = {
  pending: 'Photo pending verification',
  pii: 'Hidden for privacy',
  hidden: 'Unavailable',
};

export function formatDistance(distanceM: number | null): string | null {
  if (distanceM === null || !Number.isFinite(distanceM)) {
    return null;
  }
  if (distanceM < 1000) {
    return `${Math.round(distanceM)} m`;
  }
  return `${(distanceM / 1000).toFixed(1)} km`;
}

export function formatRelativeAge(isoDate: string): string {
  const diffMs = Date.now() - Date.parse(isoDate);
  if (!Number.isFinite(diffMs) || diffMs < 60_000) {
    return 'Just now';
  }
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function resolveEffectivePlaceholder(
  issue: IssueCard,
  explicitPlaceholder?: MediaPlaceholder | null,
): MediaPlaceholder | null {
  if (explicitPlaceholder) {
    return explicitPlaceholder;
  }
  if (issue.thumbnailUrl) {
    return null;
  }
  if (
    issue.verificationStatus === 'pending_verification' ||
    issue.verificationStatus === 'needs_community_verification' ||
    issue.verificationStatus === 'manual_review'
  ) {
    return 'pending';
  }
  return 'hidden';
}

export function IssueCardItem({
  issue,
  blurred = false,
  placeholder = null,
  showAppealHint = false,
  onPress,
  testID,
}: IssueCardItemProps) {
  const verification = VERIFICATION_LABELS[issue.verificationStatus];
  const status = STATUS_LABELS[issue.status];
  const categoryLabel = issue.category ? CATEGORY_LABELS[issue.category] : 'Civic issue';
  const distanceLabel = formatDistance(issue.distanceM);
  const ageLabel = formatRelativeAge(issue.createdAt);
  const effectivePlaceholder = resolveEffectivePlaceholder(issue, placeholder);
  const showImage = Boolean(issue.thumbnailUrl) && !placeholder;

  return (
    <Pressable
      accessibilityRole={onPress ? 'button' : undefined}
      testID={testID ?? `issue-card-${issue.id}`}
      onPress={onPress ? () => onPress(issue) : undefined}
      className="flex-row gap-3 rounded-2xl border border-slate-200 bg-white p-3"
    >
      <View className="h-24 w-24 overflow-hidden rounded-xl bg-slate-100">
        {showImage && issue.thumbnailUrl ? (
          <View className="h-full w-full">
            <Image
              source={{ uri: issue.thumbnailUrl }}
              className="h-full w-full"
              resizeMode="cover"
            />
            {blurred ? (
              <View
                testID={`issue-blurred-badge-${issue.id}`}
                className="absolute inset-x-0 bottom-0 bg-slate-900/80 px-1 py-0.5"
              >
                <Text className="text-center text-[9px] font-semibold text-white">
                  Blurred for privacy
                </Text>
              </View>
            ) : null}
          </View>
        ) : (
          <View
            testID={`issue-placeholder-${issue.id}`}
            className="h-full w-full items-center justify-center bg-slate-100 px-1.5"
          >
            <Text className="text-center text-[10px] font-medium leading-3 text-slate-500">
              {PLACEHOLDER_LABELS[effectivePlaceholder ?? 'hidden']}
            </Text>
          </View>
        )}
      </View>

      <View className="flex-1 justify-between gap-1.5">
        <View>
          <View className="flex-row flex-wrap items-center gap-1.5">
            <Text className="text-sm font-bold text-slate-900">{categoryLabel}</Text>
            <View className={`rounded-full px-2 py-0.5 ${verification.bg}`}>
              <Text className={`text-[10px] font-semibold ${verification.text}`}>
                {verification.label}
              </Text>
            </View>
            <View className={`rounded-full px-2 py-0.5 ${status.bg}`}>
              <Text className={`text-[10px] font-semibold ${status.text}`}>{status.label}</Text>
            </View>
          </View>

          {issue.summary ? (
            <Text className="mt-1 text-xs leading-4 text-slate-600" numberOfLines={2}>
              {issue.summary}
            </Text>
          ) : null}

          <View className="mt-1 flex-row flex-wrap items-center gap-1.5">
            {issue.fromGallery ? (
              <View className="rounded-full bg-amber-100 px-2 py-0.5">
                <Text className="text-[10px] font-semibold text-amber-900">From gallery</Text>
              </View>
            ) : null}
            {showAppealHint && issue.verificationStatus === 'rejected' ? (
              <View
                testID={`issue-appeal-hint-${issue.id}`}
                className="rounded-full bg-rose-50 px-2 py-0.5"
              >
                <Text className="text-[10px] font-semibold text-rose-700">Appeal available</Text>
              </View>
            ) : null}
          </View>
        </View>

        <View className="flex-row items-center justify-between">
          <Text className="text-[11px] text-slate-500">
            {[distanceLabel, ageLabel].filter(Boolean).join(' · ')}
          </Text>
          <Text className="text-[11px] font-medium text-slate-600">
            {issue.confirmationCount} confirm · {issue.affectedCount} affected
          </Text>
        </View>
      </View>
    </Pressable>
  );
}
