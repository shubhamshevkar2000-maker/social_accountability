import { describe, expect, it, vi } from 'vitest';
import type { MeRes } from '@civicpulse/shared';
import { ApiClientError, fetchMe } from '@/lib/api';
import {
  canAccessAdmin,
  canAccessAnalytics,
  canAccessModeration,
  canAccessOfficerQueue,
  evaluatePortalAccess,
  formatRoleLabel,
} from '@/lib/auth';
import { getNavItemsForProfile } from '@/lib/nav';

function makeProfile(overrides: Partial<MeRes> = {}): MeRes {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    displayName: 'Test Staff',
    role: 'ward_officer',
    isModerator: false,
    locale: 'en',
    consentAcceptedAt: null,
    consentVersion: null,
    scopes: [],
    ...overrides,
  };
}

describe('Officer portal RBAC guards (FR-019, docs/02 §7)', () => {
  it('refuses regular citizen accounts from the officer web portal', () => {
    const citizen = makeProfile({ role: 'citizen', isModerator: false });
    const result = evaluatePortalAccess(citizen);
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toBe('citizen_refused');
    }
    expect(canAccessOfficerQueue(citizen)).toBe(false);
    expect(canAccessAnalytics(citizen)).toBe(false);
    expect(canAccessModeration(citizen)).toBe(false);
    expect(canAccessAdmin(citizen)).toBe(false);
    expect(getNavItemsForProfile(citizen)).toEqual([]);
  });

  it('allows citizen moderators into /moderation only', () => {
    const mod = makeProfile({ role: 'citizen', isModerator: true });
    expect(evaluatePortalAccess(mod)).toEqual({ allowed: true, defaultRoute: '/moderation' });
    expect(canAccessOfficerQueue(mod)).toBe(false);
    expect(canAccessAnalytics(mod)).toBe(false);
    expect(canAccessModeration(mod)).toBe(true);
    expect(canAccessAdmin(mod)).toBe(false);
    expect(getNavItemsForProfile(mod).map((i) => i.href)).toEqual(['/moderation']);
    expect(formatRoleLabel(mod.role, mod.isModerator)).toBe('Citizen · Moderator');
  });

  it('defers non-moderator field_staff to v1.1-Pilot Field PWA', () => {
    const field = makeProfile({ role: 'field_staff', isModerator: false });
    const result = evaluatePortalAccess(field);
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toBe('field_staff_v1_1');
    }
  });

  it('grants ward_officer and dept_head queue & analytics without admin', () => {
    const officer = makeProfile({ role: 'ward_officer', isModerator: false });
    expect(evaluatePortalAccess(officer)).toEqual({ allowed: true, defaultRoute: '/issues' });
    expect(getNavItemsForProfile(officer).map((i) => i.href)).toEqual(['/issues', '/analytics']);

    const head = makeProfile({ role: 'dept_head', isModerator: true });
    expect(evaluatePortalAccess(head)).toEqual({ allowed: true, defaultRoute: '/issues' });
    expect(getNavItemsForProfile(head).map((i) => i.href)).toEqual([
      '/issues',
      '/analytics',
      '/moderation',
    ]);
  });

  it('grants super_admin full navigation including /admin', () => {
    const admin = makeProfile({ role: 'super_admin', isModerator: false });
    expect(evaluatePortalAccess(admin)).toEqual({ allowed: true, defaultRoute: '/issues' });
    expect(canAccessAdmin(admin)).toBe(true);
    expect(canAccessModeration(admin)).toBe(true);
    expect(getNavItemsForProfile(admin).map((i) => i.href)).toEqual([
      '/issues',
      '/analytics',
      '/moderation',
      '/admin',
    ]);
    expect(formatRoleLabel(admin.role, admin.isModerator)).toBe('Super Admin');
  });
});

describe('fetchMe API client (API-002)', () => {
  it('validates and returns a valid MeRes payload', async () => {
    const profile = makeProfile({ role: 'dept_head', displayName: 'Dept Head' });
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(profile), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await fetchMe('tok-123', {
      baseUrl: 'http://127.0.0.1:3001/api/v1',
      fetchImpl: mockFetch,
    });
    expect(res).toEqual(profile);
    expect(mockFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:3001/api/v1/me',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer tok-123' }),
      }),
    );
  });

  it('surfaces structured 401 and 403 ApiError responses', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 'FORBIDDEN', message: 'Account suspended', requestId: 'req-1' },
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(
      fetchMe('tok-bad', { baseUrl: 'http://127.0.0.1:3001/api/v1', fetchImpl: mockFetch }),
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 403,
      code: 'FORBIDDEN',
      message: 'Account suspended',
    });
  });

  it('rejects malformed /me payloads with unknown roles', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ...makeProfile(), role: 'hacker' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(
      fetchMe('tok-123', { baseUrl: 'http://127.0.0.1:3001/api/v1', fetchImpl: mockFetch }),
    ).rejects.toThrow(ApiClientError);
  });

  it('aborts and throws TIMEOUT when the API hangs', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        });
      });
    });

    await expect(
      fetchMe('tok-123', {
        baseUrl: 'http://127.0.0.1:3001/api/v1',
        timeoutMs: 20,
        fetchImpl: mockFetch,
      }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
  });
});
