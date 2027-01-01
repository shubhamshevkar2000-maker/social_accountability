import type { Category, IssueStatus, VerificationStatus } from '@civicpulse/shared';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

const CATEGORY_LABELS: Record<Category, string> = {
  pothole: 'Pothole',
  garbage: 'Garbage',
  open_manhole: 'Open Manhole',
  exposed_wire: 'Exposed Wire',
  streetlight: 'Streetlight',
  water_leak: 'Water Leak',
  drainage: 'Drainage',
  fallen_tree: 'Fallen Tree',
  encroachment: 'Encroachment',
  other: 'Other',
};

const STATUS_LABELS: Record<IssueStatus, string> = {
  open: 'Open',
  acknowledged: 'Acknowledged',
  assigned: 'Assigned',
  in_progress: 'In Progress',
  resolved_pending_verification: 'Pending Check',
  resolved: 'Resolved',
  closed: 'Closed',
  reopened: 'Reopened',
  merged: 'Merged',
};

const VERIFICATION_LABELS: Record<VerificationStatus, string> = {
  pending_verification: 'Checking',
  ai_verified: 'AI Verified',
  needs_community_verification: 'Needs Community',
  community_verified: 'Community Verified',
  moderator_verified: 'Moderator Verified',
  flagged: 'Flagged',
  rejected: 'Rejected',
  manual_review: 'Manual Review',
};

export function formatCategoryLabel(category: Category | null): string {
  return category ? CATEGORY_LABELS[category] : 'Uncategorized';
}

export function formatStatusLabel(status: IssueStatus): string {
  return STATUS_LABELS[status];
}

export function formatVerificationLabel(status: VerificationStatus): string {
  return VERIFICATION_LABELS[status];
}

export function formatRelativeAge(isoDate: string, nowMs: number = Date.now()): string {
  const diffMs = Math.max(0, nowMs - new Date(isoDate).getTime());
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function SeverityBadge({ severity }: { readonly severity: number | null }) {
  if (severity === null) {
    return <Badge variant="secondary">—</Badge>;
  }
  if (severity >= 4) {
    return (
      <Badge variant="destructive" className="gap-1">
        <AlertTriangle className="h-3 w-3" />
        S{severity} Hazard
      </Badge>
    );
  }
  return <Badge variant="secondary">S{severity}</Badge>;
}

export function StatusBadge({ status }: { readonly status: IssueStatus }) {
  return <Badge variant={status === 'open' ? 'default' : 'secondary'}>{STATUS_LABELS[status]}</Badge>;
}

export function VerificationBadge({ status }: { readonly status: VerificationStatus }) {
  return (
    <Badge
      variant={
        status === 'rejected' || status === 'flagged' ? 'destructive' : 'secondary'
      }
    >
      {VERIFICATION_LABELS[status]}
    </Badge>
  );
}

export function AiGeneratedBadge() {
  return (
    <Badge variant="default" className="gap-1">
      <Sparkles className="h-3 w-3" />
      AI-generated
    </Badge>
  );
}
