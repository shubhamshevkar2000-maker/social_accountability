import type { ModerationQueueItem } from '@civicpulse/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  buildModerationQueueQueryString,
  fetchModerationQueue,
  submitModerationDecision,
} from '@/lib/api';
import { validateModerationDecisionDraft } from '@/lib/moderation';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const ISO_TS = '2027-01-01T06:00:00.000Z';

const SAMPLE_ITEM: ModerationQueueItem = {
  id: UUID_1,
  category: 'pothole',
  categoryHint: 'pothole',
  summary: 'Flagged report',
  description: 'Check PII',
  location: { lat: 19.077, lng: 72.998 },
  wardId: UUID_2,
  wardName: 'Vashi Pilot',
  departmentId: null,
  departmentName: null,
  verificationStatus: 'flagged',
  status: 'open',
  severity: 3,
  confidence: 0.65,
  suggestedAction: 'Manual review',
  aiModel: 'gemini-3.5-flash-lite',
  isAiGenerated: true,
  isHidden: false,
  fromGallery: false,
  containsPii: true,
  rejectionReason: null,
  appealedAt: null,
  appealReason: null,
  incorrectCount: 0,
  incorrectWeight: 0,
  incorrectReasons: [],
  queueReason: 'pii',
  priority: 1,
  media: [],
  createdAt: ISO_TS,
};

describe('moderation helpers (TASK-030)', () => {
  it('validates reject, hide, recategorise, approve, and restore drafts', () => {
    expect(
      validateModerationDecisionDraft({ action: 'reject', reason: 'no', category: '' }).ok,
    ).toBe(false);
    expect(
      validateModerationDecisionDraft({ action: 'hide', reason: '  ', category: '' }).ok,
    ).toBe(false);
    expect(
      validateModerationDecisionDraft({ action: 'recategorise', reason: '', category: '' }).ok,
    ).toBe(false);
    expect(
      validateModerationDecisionDraft({
        action: 'approve',
        reason: 'x'.repeat(301),
        category: '',
      }).ok,
    ).toBe(false);

    expect(
      validateModerationDecisionDraft({
        action: 'reject',
        reason: '  Screen photo  ',
        category: '',
      }),
    ).toEqual({
      ok: true,
      payload: { action: 'reject', reason: 'Screen photo' },
    });

    expect(
      validateModerationDecisionDraft({
        action: 'recategorise',
        reason: 'Waste pile',
        category: 'garbage',
      }),
    ).toEqual({
      ok: true,
      payload: { action: 'recategorise', reason: 'Waste pile', category: 'garbage' },
    });

    expect(
      validateModerationDecisionDraft({ action: 'restore', reason: '', category: '' }),
    ).toEqual({
      ok: true,
      payload: { action: 'restore' },
    });
  });
});

describe('moderation API client (TASK-030)', () => {
  const opts = { baseUrl: 'http://127.0.0.1:3001/api/v1' };

  it('serializes queue queries and parses queue/decision responses', async () => {
    expect(buildModerationQueueQueryString({})).toBe('');
    expect(buildModerationQueueQueryString({ filter: 'all', limit: 20 })).toBe('?limit=20');
    expect(
      buildModerationQueueQueryString({ filter: 'pii', cursor: 'cur1', limit: 10 }),
    ).toBe('?filter=pii&cursor=cur1&limit=10');

    const queueFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [SAMPLE_ITEM], nextCursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(
      (await fetchModerationQueue({ filter: 'pii' }, 'tok', { ...opts, fetchImpl: queueFetch }))
        .items,
    ).toHaveLength(1);

    const decisionFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ ...SAMPLE_ITEM, verificationStatus: 'moderator_verified' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    expect(
      (
        await submitModerationDecision(UUID_1, { action: 'approve' }, 'tok', {
          ...opts,
          fetchImpl: decisionFetch,
        })
      ).verificationStatus,
    ).toBe('moderator_verified');

    const forbiddenFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: 'SELF_MODERATION_FORBIDDEN',
            message: 'Cannot moderate own report',
            requestId: 'req-1',
          },
        }),
        { status: 403, headers: { 'content-type': 'application/json' } },
      ),
    );
    await expect(
      submitModerationDecision(UUID_1, { action: 'approve' }, 'tok', {
        ...opts,
        fetchImpl: forbiddenFetch,
      }),
    ).rejects.toMatchObject({ status: 403, code: 'SELF_MODERATION_FORBIDDEN' });
  });
});
