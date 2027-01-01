import type { AdminStaffItem } from '@civicpulse/shared';
import { describe, expect, it, vi } from 'vitest';
import { formatScopeSummary, validateInviteStaffDraft } from '@/lib/admin';
import {
  fetchAdminRoutingConfig,
  fetchAdminStaff,
  inviteAdminStaff,
  updateAdminStaff,
  upsertAdminRoutingRule,
} from '@/lib/api';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const ISO_TS = '2027-01-01T06:00:00.000Z';

const STAFF_ITEM: AdminStaffItem = {
  id: UUID_1,
  displayName: 'Officer One',
  role: 'ward_officer',
  isModerator: false,
  isSuspended: false,
  assignments: [{ wardId: UUID_1, departmentId: UUID_2 }],
  createdAt: ISO_TS,
};

describe('admin helpers (TASK-031)', () => {
  it('validates staff invite drafts and formats scope labels', () => {
    expect(
      validateInviteStaffDraft({
        email: 'bad',
        displayName: '',
        role: 'ward_officer',
        isModerator: false,
        wardId: '',
        departmentId: '',
      }).ok,
    ).toBe(false);

    expect(
      validateInviteStaffDraft({
        email: 'cit@civicpulse.local',
        displayName: 'Cit',
        role: 'citizen',
        isModerator: false,
        wardId: '',
        departmentId: '',
      }).ok,
    ).toBe(false);

    expect(
      validateInviteStaffDraft({
        email: '  New@CivicPulse.local  ',
        displayName: '  Officer A  ',
        role: 'ward_officer',
        isModerator: true,
        wardId: UUID_1,
        departmentId: UUID_2,
      }),
    ).toEqual({
      ok: true,
      payload: {
        email: 'new@civicpulse.local',
        displayName: 'Officer A',
        role: 'ward_officer',
        isModerator: true,
        assignments: [{ wardId: UUID_1, departmentId: UUID_2 }],
      },
    });

    const wards = [{ id: UUID_1, code: 'VASHI-PILOT', name: 'Vashi Pilot', isPlaceholder: true }];
    const depts = [{ id: UUID_2, code: 'ROADS', name: 'Roads', isActive: true }];
    expect(formatScopeSummary({ wardId: UUID_1, departmentId: UUID_2 }, wards, depts)).toBe(
      'Vashi Pilot · Roads',
    );
    expect(formatScopeSummary({ wardId: null, departmentId: UUID_2 }, wards, depts)).toBe(
      'All wards · Roads',
    );
  });
});

describe('admin API client (TASK-031)', () => {
  const opts = { baseUrl: 'http://127.0.0.1:3001/api/v1' };

  it('calls list, invite, update, routing config, and routing upsert endpoints', async () => {
    const mockJson = (payload: unknown, status = 200) =>
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      );

    expect(
      (
        await fetchAdminStaff({ limit: 20 }, 'tok', {
          ...opts,
          fetchImpl: mockJson({ items: [STAFF_ITEM], nextCursor: null }),
        })
      ).items,
    ).toHaveLength(1);

    expect(
      (
        await inviteAdminStaff(
          { email: 'a@b.com', role: 'ward_officer', isModerator: false, assignments: [] },
          'tok',
          { ...opts, fetchImpl: mockJson(STAFF_ITEM, 201) },
        )
      ).id,
    ).toBe(UUID_1);

    expect(
      (
        await updateAdminStaff(UUID_1, { isSuspended: true }, 'tok', {
          ...opts,
          fetchImpl: mockJson({ ...STAFF_ITEM, isSuspended: true }),
        })
      ).isSuspended,
    ).toBe(true);

    expect(
      (
        await fetchAdminRoutingConfig('tok', {
          ...opts,
          fetchImpl: mockJson({ wards: [], departments: [], rules: [] }),
        })
      ).rules,
    ).toEqual([]);

    expect(
      (
        await upsertAdminRoutingRule(
          { wardId: UUID_1, category: 'pothole', departmentId: UUID_2 },
          'tok',
          {
            ...opts,
            fetchImpl: mockJson({
              wardId: UUID_1,
              wardName: 'Vashi Pilot',
              category: 'pothole',
              departmentId: UUID_2,
              departmentCode: 'ROADS',
              departmentName: 'Roads',
            }),
          },
        )
      ).departmentCode,
    ).toBe('ROADS');

    await expect(
      updateAdminStaff(UUID_1, { isSuspended: true }, 'tok', {
        ...opts,
        fetchImpl: mockJson(
          {
            error: {
              code: 'SELF_SUSPEND_FORBIDDEN',
              message: 'Cannot suspend self',
              requestId: 'req-1',
            },
          },
          409,
        ),
      }),
    ).rejects.toMatchObject({ status: 409, code: 'SELF_SUSPEND_FORBIDDEN' });
  });
});
