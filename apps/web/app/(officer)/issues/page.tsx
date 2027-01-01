'use client';

import { AccessDenied } from '@/components/access-denied';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { canAccessOfficerQueue, formatRoleLabel } from '@/lib/auth';

export default function IssuesPage() {
  const { profile } = useStaffAuth();

  if (!canAccessOfficerQueue(profile)) {
    return (
      <AccessDenied
        message="Your account does not have access to the Officer Issue Queue."
        actionHref="/moderation"
        actionLabel="Go to Moderation"
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Issue Queue</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Prioritized issues assigned to your ward and department scope.
        </p>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle className="text-lg">Staff session verified</CardTitle>
            <Badge>{formatRoleLabel(profile.role, profile.isModerator)}</Badge>
          </div>
          <CardDescription>
            Assigned jurisdiction scopes: {profile.scopes.length}
            {profile.role === 'super_admin' ? ' (global access)' : ''}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            The interactive issue queue table and detail drawer will be wired in{' '}
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">TASK-027</code>.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
