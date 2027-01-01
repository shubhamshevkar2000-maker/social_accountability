import { describe, expect, it, vi } from 'vitest';
import type { OfficerIssueDetail, OfficerQueueItem } from '@civicpulse/shared';
import {
  formatCategoryLabel,
  formatRelativeAge,
  formatStatusLabel,
} from '@/components/officer/issue-badges';
import {
  buildOfficerQueueQueryString,
  fetchIssueTimeline,
  fetchOfficerIssueDetail,
  fetchOfficerIssues,
} from '@/lib/api';

const SAMPLE_ITEM: OfficerQueueItem = {
  id: '22222222-2222-4222-8222-222222222222',
  category: 'open_manhole',
  summary: 'Open manhole on walkway',
  thumbnailUrl: null,
  location: { lat: 19.077, lng: 72.998, accuracyM: 12 },
  distanceM: null,
  verificationStatus: 'ai_verified',
  status: 'open',
  severity: 5,
  confirmationCount: 4,
  affectedCount: 2,
  fromGallery: false,
  createdAt: '2027-01-01T04:00:00.000Z',
  wardId: '33333333-3333-4333-8333-333333333333',
  wardName: 'Vashi',
  departmentId: '44444444-4444-4444-8444-444444444444',
  departmentName: 'Water & Drainage',
  assignedTo: null,
  assignedToName: null,
  isSafetyHazard: true,
};

const SAMPLE_DETAIL: OfficerIssueDetail = {
  ...SAMPLE_ITEM,
  description: 'Open manhole near Sector 17 signal.',
  reporterName: 'Resident',
  isMine: false,
  myReactions: [],
  rejectionReason: null,
  appealedAt: null,
  appealReason: null,
  canAppeal: false,
  suggestedAction: 'Barricade immediately and replace cover.',
  confidence: 0.93,
  isAiGenerated: true,
  aiModel: 'gemini-3.5-flash-lite',
  media: [{ url: null, kind: 'original', blurred: false, placeholder: 'pending' }],
};

describe('Officer queue API client & formatters (TASK-027)', () => {
  it('builds URL query params cleanly without leaking empty filters', () => {
    expect(buildOfficerQueueQueryString({ age: 'all' })).toBe('');
    expect(
      buildOfficerQueueQueryString({
        status: 'open',
        category: 'pothole',
        age: '1to3d',
        unrouted: true,
        cursor: 'cur_abc',
        limit: 20,
      }),
    ).toBe('?status=open&category=pothole&age=1to3d&unrouted=true&cursor=cur_abc&limit=20');
  });

  it('fetches and validates paginated officer queue items', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ items: [SAMPLE_ITEM], nextCursor: 'next-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const page = await fetchOfficerIssues(
      { status: 'open', limit: 10 },
      'tok-staff',
      { baseUrl: 'http://127.0.0.1:3001/api/v1', fetchImpl: mockFetch },
    );
    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.isSafetyHazard).toBe(true);
    expect(page.nextCursor).toBe('next-1');
  });

  it('fetches officer issue detail and surfaces 404 out-of-scope errors', async () => {
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_DETAIL), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const detail = await fetchOfficerIssueDetail(SAMPLE_ITEM.id, 'tok-staff', {
      baseUrl: 'http://127.0.0.1:3001/api/v1',
      fetchImpl: okFetch,
    });
    expect(detail.isAiGenerated).toBe(true);
    expect(detail.suggestedAction).toBe('Barricade immediately and replace cover.');

    const notFoundFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 'NOT_FOUND', message: 'Issue not found', requestId: 'req-404' },
        }),
        { status: 404, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(
      fetchOfficerIssueDetail(SAMPLE_ITEM.id, 'tok-staff', {
        baseUrl: 'http://127.0.0.1:3001/api/v1',
        fetchImpl: notFoundFetch,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('fetches and validates chronological issue timeline', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            {
              toStatus: 'open',
              actorType: 'citizen',
              publicNote: 'Issue reported',
              createdAt: '2027-01-01T04:00:00.000Z',
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const items = await fetchIssueTimeline(SAMPLE_ITEM.id, 'tok-staff', {
      baseUrl: 'http://127.0.0.1:3001/api/v1',
      fetchImpl: mockFetch,
    });
    expect(items).toHaveLength(1);
    expect(items[0]?.toStatus).toBe('open');
  });

  it('formats category, status, and relative age labels cleanly', () => {
    expect(formatCategoryLabel('open_manhole')).toBe('Open Manhole');
    expect(formatCategoryLabel(null)).toBe('Uncategorized');
    expect(formatStatusLabel('in_progress')).toBe('In Progress');
    const now = Date.parse('2027-01-01T06:00:00.000Z');
    expect(formatRelativeAge('2027-01-01T05:59:30.000Z', now)).toBe('Just now');
    expect(formatRelativeAge('2027-01-01T05:15:00.000Z', now)).toBe('45m ago');
    expect(formatRelativeAge('2027-01-01T02:00:00.000Z', now)).toBe('4h ago');
    expect(formatRelativeAge('2026-12-29T06:00:00.000Z', now)).toBe('3d ago');
  });
});
