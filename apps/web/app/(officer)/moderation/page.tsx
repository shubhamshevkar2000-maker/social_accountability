'use client';

import { AccessDenied } from '@/components/access-denied';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { canAccessModeration, canAccessOfficerQueue } from '@/lib/auth';

export default function ModerationPage() {
  const { profile } = useStaffAuth();

  if (!canAccessModeration(profile)) {
    return (
      <AccessDenied
        message="Moderator privileges are required to view the Moderation Queue."
        actionHref={canAccessOfficerQueue(profile) ? '/issues' : '/login'}
        actionLabel={canAccessOfficerQueue(profile) ? 'Go to Issue Queue' : 'Back to sign in'}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Moderation Queue</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Flagged reports, privacy reviews, weighted incorrect reports, and appealed rejections.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Coming in TASK-030</CardTitle>
          <CardDescription>
            Audited approve, reject, recategorise, hide, and restore actions.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Your account is authorized for moderation access.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
