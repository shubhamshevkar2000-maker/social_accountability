'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { MeRes } from '@civicpulse/shared';
import { ApiClientError, fetchMe } from '@/lib/api';
import { evaluatePortalAccess } from '@/lib/auth';
import { getSupabaseBrowserClient } from '@/lib/supabase';

interface StaffAuthContextValue {
  readonly profile: MeRes;
  readonly signOut: () => Promise<void>;
}

const StaffAuthContext = React.createContext<StaffAuthContextValue | null>(null);

export function useStaffAuth(): StaffAuthContextValue {
  const ctx = React.useContext(StaffAuthContext);
  if (!ctx) {
    throw new Error('useStaffAuth must be used inside StaffAuthProvider');
  }
  return ctx;
}

/**
 * Authoritative client-side session loader backed by `API-002 GET /api/v1/me`.
 * Immediately signs out and redirects citizen / non-staff accounts back to `/login`.
 */
export function StaffAuthProvider({ children }: { readonly children: React.ReactNode }) {
  const router = useRouter();
  const [profile, setProfile] = React.useState<MeRes | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const handleSignOut = React.useCallback(async () => {
    try {
      const supabase = getSupabaseBrowserClient();
      await supabase.auth.signOut();
    } catch {
      // Clear local redirect even if Supabase client is unreachable.
    }
    router.replace('/login');
  }, [router]);

  React.useEffect(() => {
    let active = true;

    async function load() {
      try {
        const supabase = getSupabaseBrowserClient();
        const {
          data: { session },
        } = await supabase.auth.getSession();

        if (!session?.access_token) {
          if (active) {
            router.replace('/login');
          }
          return;
        }

        const me = await fetchMe(session.access_token);
        const decision = evaluatePortalAccess(me);
        if (!decision.allowed) {
          await supabase.auth.signOut();
          if (active) {
            router.replace(`/login?denied=${encodeURIComponent(decision.reason)}`);
          }
          return;
        }

        if (active) {
          setProfile(me);
        }
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
          try {
            await getSupabaseBrowserClient().auth.signOut();
          } catch {
            // ignore
          }
          router.replace(err.status === 403 ? '/login?denied=suspended' : '/login');
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to verify your staff session. Please try again.',
        );
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [router]);

  if (error) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center px-6 text-center">
        <h1 className="text-lg font-semibold text-foreground">Unable to verify session</h1>
        <p className="mt-2 text-sm text-muted-foreground">{error}</p>
        <button
          type="button"
          onClick={() => void handleSignOut()}
          className="mt-5 rounded-md border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-muted"
        >
          Back to sign in
        </button>
      </main>
    );
  }

  if (!profile) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-3">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-border border-t-primary" />
          <p className="text-sm text-muted-foreground">Verifying staff access…</p>
        </div>
      </main>
    );
  }

  return (
    <StaffAuthContext.Provider value={{ profile, signOut: handleSignOut }}>
      {children}
    </StaffAuthContext.Provider>
  );
}
