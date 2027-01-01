'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  BarChart3,
  Inbox,
  LogOut,
  Menu,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatRoleLabel } from '@/lib/auth';
import { getNavItemsForProfile, type NavIconKey } from '@/lib/nav';
import { cn } from '@/lib/utils';

function NavIcon({ icon, className }: { readonly icon: NavIconKey; readonly className?: string }) {
  switch (icon) {
    case 'inbox':
      return <Inbox className={className} />;
    case 'chart':
      return <BarChart3 className={className} />;
    case 'shield':
      return <ShieldCheck className={className} />;
    case 'settings':
      return <Settings className={className} />;
  }
}

export function PortalShell({ children }: { readonly children: React.ReactNode }) {
  const { profile, signOut } = useStaffAuth();
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

  const navItems = React.useMemo(() => getNavItemsForProfile(profile), [profile]);
  const roleLabel = formatRoleLabel(profile.role, profile.isModerator);
  const displayName = profile.displayName?.trim() || 'CivicPulse Staff';

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-20 hidden w-64 flex-col border-r border-border bg-card lg:flex">
        <div className="flex h-16 items-center gap-2.5 border-b border-border px-6">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-xs font-bold text-primary-foreground">
            CP
          </div>
          <div>
            <p className="text-sm font-semibold leading-tight">CivicPulse</p>
            <p className="text-xs text-muted-foreground">Officer Portal</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-4" aria-label="Portal navigation">
          {navItems.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <Link
                key={item.href}
                href={item.href}
                className={cn(
                  'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                  active
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <NavIcon icon={item.icon} className="h-4 w-4" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-border p-4">
          <div className="mb-3 space-y-1">
            <p className="truncate text-sm font-medium text-foreground">{displayName}</p>
            <Badge variant="secondary">{roleLabel}</Badge>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-start"
            onClick={() => void signOut()}
          >
            <LogOut className="h-4 w-4" />
            Sign out
          </Button>
        </div>
      </aside>

      {/* Mobile header */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between border-b border-border bg-card px-4 lg:hidden">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-xs font-bold text-primary-foreground">
            CP
          </div>
          <span className="text-sm font-semibold">CivicPulse Portal</span>
        </div>
        <button
          type="button"
          aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
          onClick={() => setMobileMenuOpen((prev) => !prev)}
          className="rounded-md p-2 text-foreground hover:bg-muted"
        >
          {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </header>

      {mobileMenuOpen ? (
        <div className="border-b border-border bg-card px-4 py-3 lg:hidden">
          <nav className="space-y-1" aria-label="Mobile portal navigation">
            {navItems.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  className={cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium',
                    active
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  <NavIcon icon={item.icon} className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
          <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
            <div>
              <p className="text-sm font-medium">{displayName}</p>
              <p className="text-xs text-muted-foreground">{roleLabel}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void signOut()}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
          </div>
        </div>
      ) : null}

      <div className="lg:pl-64">
        <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
