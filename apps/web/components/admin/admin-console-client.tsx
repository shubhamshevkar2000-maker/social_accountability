'use client';

import * as React from 'react';
import {
  Category,
  UserRole,
  type AdminRoutingConfigRes,
  type AdminStaffItem,
} from '@civicpulse/shared';
import { AlertCircle, Plus, RefreshCw, Route, ShieldAlert, Trash2, UserPlus, Users } from 'lucide-react';
import { AccessDenied } from '@/components/access-denied';
import { formatCategoryLabel } from '@/components/officer/issue-badges';
import { useStaffAuth } from '@/components/staff-auth-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { formatScopeSummary, validateInviteStaffDraft } from '@/lib/admin';
import {
  ApiClientError,
  fetchAdminRoutingConfig,
  fetchAdminStaff,
  inviteAdminStaff,
  updateAdminStaff,
  upsertAdminRoutingRule,
} from '@/lib/api';
import { canAccessAdmin, canAccessOfficerQueue, formatRoleLabel } from '@/lib/auth';
import { getSupabaseBrowserClient } from '@/lib/supabase';

export function AdminConsoleClient() {
  const { profile } = useStaffAuth();
  const [tab, setTab] = React.useState<'staff' | 'routing'>('staff');
  const [accessToken, setAccessToken] = React.useState('');

  const [staff, setStaff] = React.useState<AdminStaffItem[]>([]);
  const [staffCursor, setStaffCursor] = React.useState<string | null>(null);
  const [routing, setRouting] = React.useState<AdminRoutingConfigRes | null>(null);
  const [selectedWardId, setSelectedWardId] = React.useState('');
  const [draftRuleDepts, setDraftRuleDepts] = React.useState<Record<string, string>>({});

  const [loading, setLoading] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = React.useState(0);

  // Invite form state
  const [inviteEmail, setInviteEmail] = React.useState('');
  const [inviteName, setInviteName] = React.useState('');
  const [inviteRole, setInviteRole] = React.useState<UserRole>('ward_officer');
  const [inviteModerator, setInviteModerator] = React.useState(false);
  const [inviteWardId, setInviteWardId] = React.useState('');
  const [inviteDeptId, setInviteDeptId] = React.useState('');

  // Assignment add state per staff user
  const [editingStaffId, setEditingStaffId] = React.useState<string | null>(null);
  const [newAssignWardId, setNewAssignWardId] = React.useState('');
  const [newAssignDeptId, setNewAssignDeptId] = React.useState('');

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const {
        data: { session },
      } = await getSupabaseBrowserClient().auth.getSession();
      const token = session?.access_token ?? '';
      if (!token) {
        setError('Your session expired. Please sign in again.');
        return;
      }
      setAccessToken(token);

      const [staffPage, routingConfig] = await Promise.all([
        fetchAdminStaff({ limit: 20 }, token),
        fetchAdminRoutingConfig(token),
      ]);
      setStaff(staffPage.items);
      setStaffCursor(staffPage.nextCursor);
      setRouting(routingConfig);
      setSelectedWardId((prev) => prev || routingConfig.wards[0]?.id || '');

      const nextDraft: Record<string, string> = {};
      for (const r of routingConfig.rules) {
        nextDraft[`${r.wardId}:${r.category}`] = r.departmentId;
      }
      setDraftRuleDepts(nextDraft);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to load admin console data. Please try again.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (!canAccessAdmin(profile)) return;
    void loadAll();
  }, [profile, loadAll, reloadNonce]);

  if (!canAccessAdmin(profile)) {
    return (
      <AccessDenied
        message="Super Admin privileges are required to access the Admin Console."
        actionHref={canAccessOfficerQueue(profile) ? '/issues' : '/moderation'}
        actionLabel={canAccessOfficerQueue(profile) ? 'Go to Issue Queue' : 'Go to Moderation'}
      />
    );
  }

  async function handleLoadMoreStaff() {
    if (!staffCursor || !accessToken) return;
    setLoadingMore(true);
    try {
      const page = await fetchAdminStaff({ cursor: staffCursor, limit: 20 }, accessToken);
      setStaff((prev) => [...prev, ...page.items]);
      setStaffCursor(page.nextCursor);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load more staff.');
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const check = validateInviteStaffDraft({
      email: inviteEmail,
      displayName: inviteName,
      role: inviteRole,
      isModerator: inviteModerator,
      wardId: inviteWardId,
      departmentId: inviteDeptId,
    });
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setBusyKey('invite');
    try {
      const created = await inviteAdminStaff(check.payload, accessToken);
      setInviteEmail('');
      setInviteName('');
      setInviteModerator(false);
      setInviteWardId('');
      setInviteDeptId('');
      setStaff((prev) => [...prev, created]);
      setNotice(`Invitation sent and staff profile configured (${formatRoleLabel(created.role, created.isModerator)}).`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to invite staff account.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUpdateStaff(
    target: AdminStaffItem,
    patch: {
      role?: UserRole;
      isModerator?: boolean;
      isSuspended?: boolean;
      assignments?: { wardId: string | null; departmentId: string | null }[];
    },
    confirmMessage?: string,
  ) {
    if (confirmMessage && typeof window !== 'undefined' && !window.confirm(confirmMessage)) {
      return;
    }
    setBusyKey(target.id);
    setError(null);
    setNotice(null);
    try {
      const updated = await updateAdminStaff(target.id, patch, accessToken);
      setStaff((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setNotice(`Updated ${updated.displayName ?? 'staff account'}.`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to update staff account.');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveRule(wardId: string, category: Category) {
    const departmentId = draftRuleDepts[`${wardId}:${category}`];
    if (!departmentId) {
      setError('Select a department before saving the routing rule.');
      return;
    }
    const deptName = routing?.departments.find((d) => d.id === departmentId)?.name ?? 'selected department';
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`Update routing for ${formatCategoryLabel(category)} to ${deptName}?`)
    ) {
      return;
    }

    setBusyKey(`rule:${wardId}:${category}`);
    setError(null);
    setNotice(null);
    try {
      const saved = await upsertAdminRoutingRule(
        { wardId, category, departmentId },
        accessToken,
      );
      setRouting((prev) => {
        if (!prev) return prev;
        const filtered = prev.rules.filter(
          (r) => !(r.wardId === saved.wardId && r.category === saved.category),
        );
        return { ...prev, rules: [...filtered, saved] };
      });
      setNotice(`Routing saved: ${formatCategoryLabel(category)} → ${saved.departmentName}.`);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to save routing rule.');
    } finally {
      setBusyKey(null);
    }
  }

  const activeDepartments = (routing?.departments ?? []).filter((d) => d.isActive);
  const wards = routing?.wards ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Admin Console</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Provision staff accounts, manage jurisdiction assignments, and update category routing rules.
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setReloadNonce((n) => n + 1)}
          disabled={loading}
        >
          <RefreshCw className={`mr-1.5 h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Admin sections">
        <Button
          role="tab"
          aria-selected={tab === 'staff'}
          variant={tab === 'staff' ? 'default' : 'outline'}
          size="sm"
          onClick={() => setTab('staff')}
        >
          <Users className="mr-1.5 h-4 w-4" />
          Staff & Assignments
        </Button>
        <Button
          role="tab"
          aria-selected={tab === 'routing'}
          variant={tab === 'routing' ? 'default' : 'outline'}
          size="sm"
          onClick={() => setTab('routing')}
        >
          <Route className="mr-1.5 h-4 w-4" />
          Routing Rules
        </Button>
      </div>

      {notice ? (
        <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          <span>{notice}</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {error ? (
        <Card className="border-destructive/40 bg-destructive/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="flex items-start gap-2.5 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <Button variant="outline" size="sm" onClick={() => setReloadNonce((n) => n + 1)}>
              Retry
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {loading ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-sm text-muted-foreground">
            <div className="mb-3 h-7 w-7 animate-spin rounded-full border-2 border-border border-t-primary" />
            Loading admin console…
          </CardContent>
        </Card>
      ) : tab === 'staff' ? (
        <div className="space-y-6">
          {/* Invite Staff Card */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <UserPlus className="h-4 w-4 text-primary" />
                Invite Staff Account
              </CardTitle>
              <CardDescription>
                No public staff signup exists. Invitations are sent via Supabase Auth Admin.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => void handleInviteSubmit(e)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label htmlFor="invite-email" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Work email
                  </label>
                  <Input
                    id="invite-email"
                    type="email"
                    required
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="officer@civicpulse.local"
                    disabled={busyKey !== null}
                  />
                </div>
                <div>
                  <label htmlFor="invite-name" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Display name (optional)
                  </label>
                  <Input
                    id="invite-name"
                    maxLength={40}
                    value={inviteName}
                    onChange={(e) => setInviteName(e.target.value)}
                    placeholder="Ward Officer"
                    disabled={busyKey !== null}
                  />
                </div>
                <div>
                  <label htmlFor="invite-role" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Role
                  </label>
                  <select
                    id="invite-role"
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as UserRole)}
                    disabled={busyKey !== null}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                  >
                    {UserRole.options.map((r) => (
                      <option key={r} value={r}>
                        {formatRoleLabel(r, false)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="invite-ward" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Initial ward (optional)
                  </label>
                  <select
                    id="invite-ward"
                    value={inviteWardId}
                    onChange={(e) => setInviteWardId(e.target.value)}
                    disabled={busyKey !== null}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                  >
                    <option value="">All / none</option>
                    {wards.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="invite-dept" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Initial department (optional)
                  </label>
                  <select
                    id="invite-dept"
                    value={inviteDeptId}
                    onChange={(e) => setInviteDeptId(e.target.value)}
                    disabled={busyKey !== null}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
                  >
                    <option value="">All / none</option>
                    {activeDepartments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end justify-between gap-3">
                  <label className="flex items-center gap-2 text-xs text-foreground">
                    <input
                      type="checkbox"
                      checked={inviteModerator}
                      onChange={(e) => setInviteModerator(e.target.checked)}
                      disabled={busyKey !== null}
                    />
                    Moderator
                  </label>
                  <Button type="submit" size="sm" disabled={busyKey !== null}>
                    {busyKey === 'invite' ? 'Inviting…' : 'Send Invite'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>

          {/* Staff Directory */}
          <div className="space-y-3">
            {staff.length === 0 ? (
              <Card>
                <CardContent className="py-12 text-center text-sm text-muted-foreground">
                  No staff accounts found.
                </CardContent>
              </Card>
            ) : (
              staff.map((member) => {
                const isSelf = member.id === profile.id;
                const isBusy = busyKey === member.id;
                return (
                  <Card key={member.id}>
                    <CardContent className="space-y-3 pt-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold text-foreground">
                              {member.displayName ?? 'Unnamed Staff'}
                            </p>
                            {isSelf ? <Badge variant="secondary">You</Badge> : null}
                            {member.isSuspended ? <Badge variant="destructive">Suspended</Badge> : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {formatRoleLabel(member.role, member.isModerator)} · ID {member.id.slice(0, 8)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`Role for ${member.displayName ?? member.id}`}
                            value={member.role}
                            disabled={isBusy}
                            onChange={(e) => {
                              const nextRole = e.target.value as UserRole;
                              void handleUpdateStaff(
                                member,
                                { role: nextRole },
                                `Change role for ${member.displayName ?? 'this user'} to ${formatRoleLabel(nextRole, false)}?`,
                              );
                            }}
                            className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                          >
                            {UserRole.options.map((r) => (
                              <option key={r} value={r}>
                                {formatRoleLabel(r, false)}
                              </option>
                            ))}
                          </select>

                          <label className="flex items-center gap-1.5 text-xs text-foreground">
                            <input
                              type="checkbox"
                              checked={member.isModerator}
                              disabled={isBusy}
                              onChange={(e) =>
                                void handleUpdateStaff(member, { isModerator: e.target.checked })
                              }
                            />
                            Mod
                          </label>

                          <Button
                            type="button"
                            size="sm"
                            variant={member.isSuspended ? 'outline' : 'destructive'}
                            disabled={isBusy || (isSelf && !member.isSuspended)}
                            onClick={() =>
                              void handleUpdateStaff(
                                member,
                                { isSuspended: !member.isSuspended },
                                member.isSuspended
                                  ? `Reactivate ${member.displayName ?? 'this staff account'}?`
                                  : `Suspend ${member.displayName ?? 'this staff account'}? They will lose portal access immediately.`,
                              )
                            }
                          >
                            {member.isSuspended ? 'Reactivate' : 'Suspend'}
                          </Button>
                        </div>
                      </div>

                      {/* Assignments */}
                      <div className="space-y-2 border-t border-border pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-medium text-muted-foreground">
                            Assigned Scopes
                          </span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setEditingStaffId(editingStaffId === member.id ? null : member.id);
                              setNewAssignWardId('');
                              setNewAssignDeptId('');
                            }}
                          >
                            <Plus className="mr-1 h-3.5 w-3.5" />
                            Add scope
                          </Button>
                        </div>

                        {member.assignments.length === 0 ? (
                          <p className="text-xs text-muted-foreground">
                            {member.role === 'super_admin'
                              ? 'Global access (all wards and departments).'
                              : 'No ward/department assignments yet.'}
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {member.assignments.map((a, idx) => (
                              <span
                                key={`${a.wardId ?? 'all'}-${a.departmentId ?? 'all'}-${idx}`}
                                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/50 px-3 py-1 text-xs"
                              >
                                {formatScopeSummary(a, wards, routing?.departments ?? [])}
                                <button
                                  type="button"
                                  aria-label="Remove assignment"
                                  disabled={isBusy}
                                  className="text-muted-foreground hover:text-destructive"
                                  onClick={() => {
                                    const next = member.assignments.filter((_, i) => i !== idx);
                                    void handleUpdateStaff(member, { assignments: next });
                                  }}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        {editingStaffId === member.id ? (
                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <select
                              value={newAssignWardId}
                              onChange={(e) => setNewAssignWardId(e.target.value)}
                              className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                            >
                              <option value="">All wards</option>
                              {wards.map((w) => (
                                <option key={w.id} value={w.id}>
                                  {w.name}
                                </option>
                              ))}
                            </select>
                            <select
                              value={newAssignDeptId}
                              onChange={(e) => setNewAssignDeptId(e.target.value)}
                              className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                            >
                              <option value="">All departments</option>
                              {activeDepartments.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name}
                                </option>
                              ))}
                            </select>
                            <Button
                              type="button"
                              size="sm"
                              disabled={isBusy || (!newAssignWardId && !newAssignDeptId)}
                              onClick={() => {
                                const next = [
                                  ...member.assignments,
                                  {
                                    wardId: newAssignWardId || null,
                                    departmentId: newAssignDeptId || null,
                                  },
                                ];
                                void handleUpdateStaff(member, { assignments: next });
                                setEditingStaffId(null);
                              }}
                            >
                              Save scope
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}

            {staffCursor ? (
              <div className="flex justify-end">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void handleLoadMoreStaff()}
                  disabled={loadingMore}
                >
                  {loadingMore ? 'Loading…' : 'Load more staff'}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        /* Routing Rules Tab */
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Category → Department Routing Rules</CardTitle>
            <CardDescription className="flex items-center gap-1.5">
              <ShieldAlert className="h-3.5 w-3.5" />
              Wards and departments are migration-managed in v1.0-MVP (read-only catalogs).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="max-w-xs">
              <label htmlFor="routing-ward" className="mb-1 block text-xs font-medium text-muted-foreground">
                Select ward
              </label>
              <select
                id="routing-ward"
                value={selectedWardId}
                onChange={(e) => setSelectedWardId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                {wards.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code}){w.isPlaceholder ? ' · Pilot' : ''}
                  </option>
                ))}
              </select>
            </div>

            {selectedWardId ? (
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-border bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">Category</th>
                      <th className="px-4 py-2.5 font-medium">Target Department</th>
                      <th className="px-4 py-2.5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {Category.options.map((cat) => {
                      const key = `${selectedWardId}:${cat}`;
                      const selectedDept = draftRuleDepts[key] ?? '';
                      const isSaving = busyKey === `rule:${key}`;
                      return (
                        <tr key={cat}>
                          <td className="px-4 py-2.5 font-medium text-foreground">
                            {formatCategoryLabel(cat)}
                          </td>
                          <td className="px-4 py-2.5">
                            <select
                              aria-label={`Department for ${cat}`}
                              value={selectedDept}
                              disabled={isSaving}
                              onChange={(e) =>
                                setDraftRuleDepts((prev) => ({
                                  ...prev,
                                  [key]: e.target.value,
                                }))
                              }
                              className="h-8 w-full max-w-xs rounded-md border border-input bg-background px-2 text-xs text-foreground"
                            >
                              <option value="">Unmapped (goes to unrouted queue)</option>
                              {activeDepartments.map((d) => (
                                <option key={d.id} value={d.id}>
                                  {d.name} ({d.code})
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isSaving || !selectedDept}
                              onClick={() => void handleSaveRule(selectedWardId, cat)}
                            >
                              {isSaving ? 'Saving…' : 'Save'}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">No wards available.</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
