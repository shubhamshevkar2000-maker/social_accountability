import { MAX_UPLOAD_SIZE_BYTES, type OfficerIssueDetail } from '@civicpulse/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  acknowledgeIssue,
  ApiClientError,
  assignOrRerouteIssue,
  fetchRoutingOptions,
  resolveIssue,
  signAfterUpload,
  updateIssueStatus,
  uploadAfterPhotoToSignedUrl,
} from '@/lib/api';
import {
  canAcknowledge,
  canAssignOrReroute,
  canResolve,
  canStartWork,
  isOfficerActionable,
  submitAfterPhotoResolution,
  validateAfterPhotoFile,
  validateResolutionDraft,
} from '@/lib/officer-actions';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const ISO_TS = '2027-01-01T06:00:00.000Z';

const BASE_DETAIL: OfficerIssueDetail = {
  id: UUID_1,
  category: 'pothole',
  summary: 'Large pothole',
  thumbnailUrl: null,
  location: { lat: 19.077, lng: 72.998 },
  distanceM: null,
  verificationStatus: 'ai_verified',
  status: 'acknowledged',
  severity: 4,
  confirmationCount: 2,
  affectedCount: 3,
  fromGallery: false,
  createdAt: ISO_TS,
  description: 'Near bus stop',
  reporterName: 'Resident',
  isMine: false,
  myReactions: [],
  rejectionReason: null,
  appealedAt: null,
  appealReason: null,
  canAppeal: false,
  wardId: UUID_2,
  wardName: 'Vashi Pilot',
  departmentId: UUID_3,
  departmentName: 'Roads',
  assignedTo: null,
  assignedToName: null,
  isSafetyHazard: true,
  suggestedAction: 'Patch asphalt',
  confidence: 0.9,
  isAiGenerated: true,
  aiModel: 'gemini-3.5-flash-lite',
  media: [],
};

describe('officer action transition helpers (TASK-028)', () => {
  it('enforces allowed status and verification transitions', () => {
    expect(isOfficerActionable('ai_verified')).toBe(true);
    expect(isOfficerActionable('community_verified')).toBe(true);
    expect(isOfficerActionable('moderator_verified')).toBe(true);
    expect(isOfficerActionable('pending_verification')).toBe(false);
    expect(isOfficerActionable('rejected')).toBe(false);

    expect(canAcknowledge('open')).toBe(true);
    expect(canAcknowledge('acknowledged')).toBe(false);

    expect(canStartWork('acknowledged')).toBe(true);
    expect(canStartWork('assigned')).toBe(true);
    expect(canStartWork('open')).toBe(false);
    expect(canStartWork('resolved')).toBe(false);

    expect(canResolve('in_progress')).toBe(true);
    expect(canResolve('assigned')).toBe(false);

    expect(canAssignOrReroute('open')).toBe(true);
    expect(canAssignOrReroute('in_progress')).toBe(true);
    expect(canAssignOrReroute('reopened')).toBe(true);
    expect(canAssignOrReroute('resolved')).toBe(false);
    expect(canAssignOrReroute('closed')).toBe(false);
  });

  it('validates After photo JPEG type, size bounds, and manual note rules', () => {
    expect(validateAfterPhotoFile(null)).toMatch(/Select or capture/i);
    expect(validateAfterPhotoFile({ type: 'image/png', size: 1000 })).toMatch(/JPEG/i);
    expect(validateAfterPhotoFile({ type: 'image/jpeg', size: 0 })).toMatch(/empty/i);
    expect(
      validateAfterPhotoFile({ type: 'image/jpeg', size: MAX_UPLOAD_SIZE_BYTES + 1 }),
    ).toMatch(/2 MB/i);
    expect(validateAfterPhotoFile({ type: 'image/jpeg', size: 50_000 })).toBeNull();

    expect(
      validateResolutionDraft({
        file: { type: 'image/jpeg', size: 50_000 },
        locationSource: 'manual',
        lat: '19.077',
        lng: '72.998',
        note: 'Too short',
      }),
    ).toEqual({
      ok: false,
      error: 'Manual location requires an explanatory note of at least 10 characters.',
    });

    expect(
      validateResolutionDraft({
        file: { type: 'image/jpeg', size: 50_000 },
        locationSource: 'gps',
        lat: '999',
        lng: '72.998',
        note: 'Patched road',
      }).ok,
    ).toBe(false);

    expect(
      validateResolutionDraft({
        file: { type: 'image/jpeg', size: 50_000 },
        locationSource: 'manual',
        lat: '19.077',
        lng: '72.998',
        note: 'Patched pothole with cold-mix asphalt.',
      }),
    ).toEqual({
      ok: true,
      lat: 19.077,
      lng: 72.998,
      note: 'Patched pothole with cold-mix asphalt.',
    });
  });

  it('orchestrates 3-step after-photo resolution and aborts cleanly on upload failure', async () => {
    const steps: string[] = [];
    const blob = Object.assign(new Blob(['jpeg'], { type: 'image/jpeg' }), {
      name: 'after.jpg',
    });
    const signAfterUploadMock = vi.fn().mockResolvedValue({
      uploadId: UUID_2,
      signedUrl: 'https://storage.local/upload',
      token: 'tok',
      path: 'after/x.jpg',
      expiresAt: ISO_TS,
    });
    const uploadMock = vi.fn().mockResolvedValue(undefined);
    const resolveMock = vi.fn().mockResolvedValue({ ...BASE_DETAIL, status: 'resolved' });

    const res = await submitAfterPhotoResolution(
      {
        issueId: UUID_1,
        accessToken: 'tok-staff',
        file: blob,
        locationSource: 'manual',
        lat: 19.077,
        lng: 72.998,
        note: 'Completed repair and cleared debris',
        capturedAt: ISO_TS,
        onStep: (s) => steps.push(s),
      },
      {
        signAfterUpload: signAfterUploadMock,
        uploadAfterPhotoToSignedUrl: uploadMock,
        resolveIssue: resolveMock,
      },
    );

    expect(steps).toEqual(['signing', 'uploading', 'saving']);
    expect(res.status).toBe('resolved');
    expect(resolveMock).toHaveBeenCalledWith(
      UUID_1,
      expect.objectContaining({ uploadId: UUID_2, locationSource: 'manual' }),
      'tok-staff',
    );

    // Upload failure must not call resolveIssue
    uploadMock.mockRejectedValueOnce(new ApiClientError(500, 'UPLOAD_FAILED', 'boom'));
    resolveMock.mockClear();
    await expect(
      submitAfterPhotoResolution(
        {
          issueId: UUID_1,
          accessToken: 'tok-staff',
          file: blob,
          locationSource: 'gps',
          lat: 19.077,
          lng: 72.998,
          note: 'Fixed now',
        },
        {
          signAfterUpload: signAfterUploadMock,
          uploadAfterPhotoToSignedUrl: uploadMock,
          resolveIssue: resolveMock,
        },
      ),
    ).rejects.toMatchObject({ code: 'UPLOAD_FAILED' });
    expect(resolveMock).not.toHaveBeenCalled();
  });
});

describe('officer action API client methods (TASK-028)', () => {
  const opts = { baseUrl: 'http://127.0.0.1:3001/api/v1' };

  it('calls acknowledge, assign, status, routing-options, sign, upload, and resolve endpoints', async () => {
    const mockJson = (payload: unknown, status = 200) =>
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
      );

    expect(
      (
        await acknowledgeIssue(UUID_1, { note: 'Seen' }, 'tok', {
          ...opts,
          fetchImpl: mockJson(BASE_DETAIL),
        })
      ).status,
    ).toBe('acknowledged');

    expect(
      (
        await assignOrRerouteIssue(UUID_1, { assigneeId: UUID_2 }, 'tok', {
          ...opts,
          fetchImpl: mockJson({ ...BASE_DETAIL, status: 'assigned' }),
        })
      ).status,
    ).toBe('assigned');

    expect(
      (
        await updateIssueStatus(UUID_1, { to: 'in_progress' }, 'tok', {
          ...opts,
          fetchImpl: mockJson({ ...BASE_DETAIL, status: 'in_progress' }),
        })
      ).status,
    ).toBe('in_progress');

    expect(
      (
        await fetchRoutingOptions(UUID_1, 'tok', {
          ...opts,
          fetchImpl: mockJson({
            departments: [{ id: UUID_3, code: 'ROADS', name: 'Roads' }],
            assignees: [{ id: UUID_2, displayName: 'Ravi', role: 'field_staff' }],
          }),
        })
      ).departments,
    ).toHaveLength(1);

    expect(
      (
        await signAfterUpload(
          { purpose: 'after', contentType: 'image/jpeg', sizeBytes: 1024, issueId: UUID_1 },
          'tok',
          {
            ...opts,
            fetchImpl: mockJson({
              uploadId: UUID_2,
              signedUrl: 'https://storage.local/put',
              token: 't',
              path: 'after/a.jpg',
              expiresAt: ISO_TS,
            }),
          },
        )
      ).uploadId,
    ).toBe(UUID_2);

    const putFetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    await uploadAfterPhotoToSignedUrl('https://storage.local/put', new Blob(['x']), {
      fetchImpl: putFetch,
    });
    expect(putFetch).toHaveBeenCalledWith(
      'https://storage.local/put',
      expect.objectContaining({
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    );

    expect(
      (
        await resolveIssue(
          UUID_1,
          {
            uploadId: UUID_2,
            note: 'Patched pothole completely',
            location: { lat: 19.077, lng: 72.998 },
            locationSource: 'manual',
            capturedAt: ISO_TS,
          },
          'tok',
          {
            ...opts,
            fetchImpl: mockJson({ ...BASE_DETAIL, status: 'resolved' }),
          },
        )
      ).status,
    ).toBe('resolved');
  });
});
