'use client';

import * as React from 'react';
import Link from 'next/link';
import { ShieldAlert } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

export function AccessDenied({
  title = 'Access restricted',
  message,
  actionHref,
  actionLabel = 'Return to portal',
}: {
  readonly title?: string;
  readonly message: string;
  readonly actionHref?: string;
  readonly actionLabel?: string;
}) {
  return (
    <Card className="mx-auto mt-10 max-w-lg border-destructive/30">
      <CardHeader>
        <div className="mb-2 inline-flex h-10 w-10 items-center justify-center rounded-lg bg-destructive/10 text-destructive">
          <ShieldAlert className="h-5 w-5" />
        </div>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{message}</CardDescription>
      </CardHeader>
      {actionHref ? (
        <CardContent>
          <Link href={actionHref}>
            <Button variant="outline">{actionLabel}</Button>
          </Link>
        </CardContent>
      ) : null}
    </Card>
  );
}
