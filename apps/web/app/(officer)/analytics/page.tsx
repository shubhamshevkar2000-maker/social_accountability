'use client';

import { AccessDenied } from '@/components/access-denied';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { canAccessAnalytics } from '@/lib/auth';

export default function AnalyticsPage() {
  const { profile } = useStaffAuth();

  if (!canAccessAnalytics(profile)) {
    return (
      <AccessDenied
        message="Your account does not have access to Analytics."
        actionHref="/moderation"
        actionLabel="Go to Moderation"
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Analytics</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Ward and department operational metrics and spatial heatmap.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Coming in TASK-029</CardTitle>
          <CardDescription>
            Status counts, median acknowledgement time, ageing buckets, and heatmap.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Your role is authorized to access analytics once enabled.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
