'use client';

import { AccessDenied } from '@/components/access-denied';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { canAccessAdmin, canAccessOfficerQueue } from '@/lib/auth';

export default function AdminPage() {
  const { profile } = useStaffAuth();

  if (!canAccessAdmin(profile)) {
    return (
      <AccessDenied
        message="Super Admin privileges are required to access the Admin Console."
        actionHref={canAccessOfficerQueue(profile) ? '/issues' : '/moderation'}
        actionLabel={canAccessOfficerQueue(profile) ? 'Go to Issue Queue' : 'Go to Moderation'}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Admin Console</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Staff provisioning, jurisdiction assignments, and category routing rules.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Coming in TASK-031</CardTitle>
          <CardDescription>
            Invite, update, and suspend staff accounts, and manage ward routing rules.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Super Admin access verified via server-side profile.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
