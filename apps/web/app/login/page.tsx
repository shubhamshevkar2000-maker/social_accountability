'use client';

import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle, Shield } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiClientError, fetchMe } from '@/lib/api';
import { evaluatePortalAccess } from '@/lib/auth';
import { getSupabaseBrowserClient } from '@/lib/supabase';

const DENIED_MESSAGES: Record<string, string> = {
  citizen_refused:
    'Access denied. This portal is restricted to authorized CivicPulse staff accounts. Citizens should use the CivicPulse mobile app.',
  field_staff_v1_1:
    'Field worker web access is planned for v1.1-Pilot. Contact your ward officer or administrator.',
  suspended: 'This account is suspended. Contact a CivicPulse administrator.',
};

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const deniedParam = searchParams.get('denied');

  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(
    deniedParam ? (DENIED_MESSAGES[deniedParam] ?? DENIED_MESSAGES.citizen_refused ?? null) : null,
  );

  React.useEffect(() => {
    let active = true;
    async function checkExistingSession() {
      try {
        const supabase = getSupabaseBrowserClient();
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session?.access_token) return;
        const me = await fetchMe(session.access_token);
        const decision = evaluatePortalAccess(me);
        if (!active) return;
        if (decision.allowed) {
          router.replace(decision.defaultRoute);
        } else {
          await supabase.auth.signOut();
          setError(decision.message);
        }
      } catch {
        // Stay on login screen if session check fails.
      }
    }
    void checkExistingSession();
    return () => {
      active = false;
    };
  }, [router]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setError('Enter both your staff email address and password.');
      return;
    }

    setSubmitting(true);
    try {
      const supabase = getSupabaseBrowserClient();
      const { data, error: authError } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password,
      });

      if (authError || !data.session?.access_token) {
        setError(authError?.message || 'Invalid email or password.');
        return;
      }

      const me = await fetchMe(data.session.access_token);
      const decision = evaluatePortalAccess(me);
      if (!decision.allowed) {
        await supabase.auth.signOut();
        setError(decision.message);
        return;
      }

      router.replace(decision.defaultRoute);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        try {
          await getSupabaseBrowserClient().auth.signOut();
        } catch {
          // ignore
        }
        setError(DENIED_MESSAGES.suspended ?? 'Account suspended.');
        return;
      }
      setError(
        err instanceof Error ? err.message : 'Unable to sign in right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-12">
      <div className="w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
            <Shield className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            CivicPulse Officer Portal
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Authorized staff sign-in · Independent civic platform
          </p>
        </div>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Sign in</CardTitle>
            <CardDescription>
              Staff accounts are provisioned by an administrator. Public signup is disabled.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {error ? (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            ) : null}

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="staff-email">Email</Label>
                <Input
                  id="staff-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="officer@municipality.gov.in"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={submitting}
                  required
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="staff-password">Password</Label>
                <Input
                  id="staff-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={submitting}
                  required
                />
              </div>

              <Button type="submit" className="w-full" disabled={submitting}>
                {submitting ? 'Signing in…' : 'Sign in to Portal'}
              </Button>
            </form>
          </CardContent>
        </Card>

        <p className="text-center text-xs text-muted-foreground">
          Not an emergency service — dial 112 for emergencies. Citizens should use the CivicPulse
          mobile app.
        </p>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <React.Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-background">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-border border-t-primary" />
        </main>
      }
    >
      <LoginForm />
    </React.Suspense>
  );
}
