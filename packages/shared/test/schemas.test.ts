import { describe, expect, it } from 'vitest';
import {
  AcknowledgeReq,
  AdminRoutingConfigRes,
  AdminStaffCursorPayload,
  AdminStaffItem,
  AdminStaffPage,
  AgeingBuckets,
  AnalyticsHeatmapRes,
  AnalyticsQuery,
  AnalyticsSummaryRes,
  ApiError,
  AppealReq,
  AssignReq,
  CaptureSource,
  Category,
  CreateIssueReq,
  CursorPayload,
  CursorQuery,
  DecisionReq,
  EvidenceKind,
  Geo,
  HeatmapPoint,
  InviteStaffReq,
  IssueCard,
  IssueCardPage,
  IssueDetail,
  IssueStatus,
  MAX_UPLOAD_SIZE_BYTES,
  MeRes,
  MediaPlaceholder,
  ModerationAction,
  ModerationQueueCursorPayload,
  ModerationQueueFilter,
  ModerationQueueItem,
  ModerationQueuePage,
  ModerationQueueQuery,
  NearbyQuery,
  OFFICER_ACTIONABLE_VERIFICATION_STATUSES,
  OFFICER_ASSIGNABLE_STATUSES,
  OFFICER_START_WORK_STATUSES,
  OfficerAgeFilter,
  OfficerIssueDetail,
  OfficerQueueCursorPayload,
  OfficerQueueItem,
  OfficerQueuePage,
  OfficerQueueQuery,
  OfficerRoutingOptionsRes,
  PatchMeReq,
  PushPlatform,
  PushTokenReq,
  ReactionBody,
  ReactionCountsRes,
  ReactionType,
  ResolutionReq,
  SignUploadReq,
  SignUploadRes,
  StaffAssignmentInput,
  StatusReq,
  TimelineEntry,
  UpdateStaffReq,
  UpsertRoutingRuleReq,
  UserRole,
  VerificationStatus,
  createPageSchema,
} from '../src/index.js';
import type { IssueDetail as IssueDetailType, Page, UserRole as UserRoleType } from '../src/index.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const ISO_TS = '2026-12-30T05:00:00Z';

const VALID_GEO = { lat: 19.0771, lng: 72.9986, accuracyM: 12.5 };

const VALID_ISSUE_CARD = {
  id: UUID_1,
  category: 'pothole',
  summary: 'Deep pothole near bus stop',
  thumbnailUrl: 'https://example.supabase.co/storage/v1/object/public/issues/thumb.jpg',
  location: VALID_GEO,
  distanceM: 145.2,
  verificationStatus: 'ai_verified',
  status: 'open',
  severity: 4,
  confirmationCount: 3,
  affectedCount: 7,
  fromGallery: false,
  createdAt: ISO_TS,
} as const;

describe('enums match docs/03 SQL and docs/04 Pydantic', () => {
  it('validates all enum value sets', () => {
    const role: UserRoleType = UserRole.parse('ward_officer');
    expect(role).toBe('ward_officer');
    expect(UserRole.options).toEqual([
      'citizen',
      'field_staff',
      'ward_officer',
      'dept_head',
      'super_admin',
    ]);
    expect(Category.options).toEqual([
      'pothole',
      'garbage',
      'open_manhole',
      'exposed_wire',
      'streetlight',
      'water_leak',
      'drainage',
      'fallen_tree',
      'encroachment',
      'other',
    ]);
    expect(VerificationStatus.options).toEqual([
      'pending_verification',
      'ai_verified',
      'needs_community_verification',
      'community_verified',
      'moderator_verified',
      'flagged',
      'rejected',
      'manual_review',
    ]);
    expect(IssueStatus.options).toEqual([
      'open',
      'acknowledged',
      'assigned',
      'in_progress',
      'resolved_pending_verification',
      'resolved',
      'closed',
      'reopened',
      'merged',
    ]);
    expect(ReactionType.options).toEqual(['confirm', 'im_affected', 'report_incorrect']);
    expect(EvidenceKind.options).toEqual(['original', 'evidence', 'after']);
    expect(CaptureSource.options).toEqual(['camera', 'gallery', 'browser']);
    expect(MediaPlaceholder.options).toEqual(['pending', 'pii', 'hidden']);
    expect(ModerationAction.options).toEqual([
      'approve',
      'reject',
      'recategorise',
      'hide',
      'restore',
    ]);
  });

  it('rejects invalid enum values', () => {
    expect(UserRole.safeParse('admin').success).toBe(false);
    expect(Category.safeParse('graffiti').success).toBe(false);
    expect(VerificationStatus.safeParse('verified').success).toBe(false);
    expect(IssueStatus.safeParse('pending').success).toBe(false);
    expect(ReactionType.safeParse('upvote').success).toBe(false);
    expect(EvidenceKind.safeParse('before').success).toBe(false);
    expect(CaptureSource.safeParse('scanner').success).toBe(false);
  });
});

describe('common schemas (Geo, ApiError, pagination)', () => {
  it('validates Geo boundaries and rejects out-of-range coordinates', () => {
    expect(Geo.parse(VALID_GEO)).toEqual(VALID_GEO);
    expect(Geo.parse({ lat: -90, lng: -180, accuracyM: 0 }).lat).toBe(-90);
    expect(Geo.parse({ lat: 90, lng: 180 }).lng).toBe(180);

    expect(Geo.safeParse({ lat: 90.01, lng: 72.99 }).success).toBe(false);
    expect(Geo.safeParse({ lat: -90.01, lng: 72.99 }).success).toBe(false);
    expect(Geo.safeParse({ lat: 19.07, lng: 180.01 }).success).toBe(false);
    expect(Geo.safeParse({ lat: 19.07, lng: -180.01 }).success).toBe(false);
    expect(Geo.safeParse({ lat: 19.07, lng: 72.99, accuracyM: -1 }).success).toBe(false);
  });

  it('validates standard ApiError envelope', () => {
    const parsed = ApiError.parse({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid request body',
        details: { field: 'sizeBytes' },
        requestId: 'req_123',
      },
    });
    expect(parsed.error.code).toBe('VALIDATION_ERROR');
    expect(ApiError.safeParse({ error: { code: 'ERR', message: 'Missing id' } }).success).toBe(
      false,
    );
  });

  it('validates CursorQuery, CursorPayload, and generic page helper', () => {
    expect(CursorQuery.parse({})).toEqual({ limit: 20 });
    expect(CursorQuery.parse({ cursor: 'abc', limit: '50' })).toEqual({
      cursor: 'abc',
      limit: 50,
    });
    expect(CursorQuery.safeParse({ limit: 0 }).success).toBe(false);
    expect(CursorQuery.safeParse({ limit: 51 }).success).toBe(false);

    expect(CursorPayload.parse({ sort: 'recent', createdAt: ISO_TS, id: UUID_1 }).sort).toBe(
      'recent',
    );
    expect(
      CursorPayload.parse({
        sort: 'nearby',
        originLat: 19.07,
        originLng: 72.99,
        distanceM: 0,
        id: UUID_1,
      }).sort,
    ).toBe('nearby');
    expect(
      CursorPayload.parse({
        sort: 'priority',
        asOf: ISO_TS,
        score: 42.5,
        id: UUID_1,
      }).sort,
    ).toBe('priority');
    expect(CursorPayload.safeParse({ sort: 'oldest', id: UUID_1 }).success).toBe(false);

    const TimelinePage = createPageSchema(TimelineEntry);
    const page: Page<{ toStatus: string }> = TimelinePage.parse({
      items: [
        {
          toStatus: 'open',
          actorType: 'citizen',
          publicNote: 'Issue reported',
          createdAt: ISO_TS,
        },
      ],
      nextCursor: null,
    });
    expect(page.items).toHaveLength(1);
  });
});

describe('upload schemas (API-005)', () => {
  it('accepts valid SignUploadReq and SignUploadRes', () => {
    expect(
      SignUploadReq.parse({
        purpose: 'original',
        contentType: 'image/jpeg',
        sizeBytes: MAX_UPLOAD_SIZE_BYTES,
      }).sizeBytes,
    ).toBe(2_097_152);
    expect(
      SignUploadReq.parse({
        purpose: 'after',
        contentType: 'image/jpeg',
        sizeBytes: 300_000,
        issueId: UUID_1,
      }).issueId,
    ).toBe(UUID_1);

    expect(
      SignUploadRes.parse({
        uploadId: UUID_1,
        signedUrl: 'https://example.supabase.co/storage/v1/upload/sign/abc',
        token: 'tok_123',
        path: 'raw/2026/photo.jpg',
        expiresAt: ISO_TS,
      }).uploadId,
    ).toBe(UUID_1);
  });

  it('rejects oversized, non-positive, or non-JPEG uploads', () => {
    expect(
      SignUploadReq.safeParse({
        purpose: 'original',
        contentType: 'image/jpeg',
        sizeBytes: 2_097_153,
      }).success,
    ).toBe(false);
    expect(
      SignUploadReq.safeParse({
        purpose: 'original',
        contentType: 'image/jpeg',
        sizeBytes: 0,
      }).success,
    ).toBe(false);
    expect(
      SignUploadReq.safeParse({
        purpose: 'original',
        contentType: 'image/png',
        sizeBytes: 1024,
      }).success,
    ).toBe(false);
    expect(
      SignUploadReq.safeParse({
        purpose: 'evidence',
        contentType: 'image/jpeg',
        sizeBytes: 1024,
        issueId: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });
});

describe('issue schemas (API-006..012, API-032)', () => {
  it('validates CreateIssueReq and rejects description > 500 chars', () => {
    const valid = CreateIssueReq.parse({
      uploadId: UUID_1,
      description: '  Waterlogging near junction  ',
      categoryHint: 'drainage',
      location: VALID_GEO,
      locationSource: 'gps',
      capturedAt: ISO_TS,
      captureSource: 'camera',
    });
    expect(valid.description).toBe('Waterlogging near junction');

    expect(
      CreateIssueReq.safeParse({
        uploadId: UUID_1,
        description: 'a'.repeat(501),
        location: VALID_GEO,
        locationSource: 'gps',
        capturedAt: ISO_TS,
        captureSource: 'camera',
      }).success,
    ).toBe(false);
  });

  it('validates IssueCard, IssueCardPage, and IssueDetail (with placeholder and canAppeal)', () => {
    expect(IssueCard.parse(VALID_ISSUE_CARD).id).toBe(UUID_1);
    expect(
      IssueCardPage.parse({
        items: [VALID_ISSUE_CARD],
        nextCursor: 'cursor_1',
      }).items,
    ).toHaveLength(1);

    const detail: IssueDetailType = IssueDetail.parse({
      ...VALID_ISSUE_CARD,
      description: 'Large pothole blocking left lane',
      reporterName: 'Resident',
      isMine: true,
      myReactions: ['confirm'],
      rejectionReason: null,
      appealedAt: null,
      appealReason: null,
      canAppeal: false,
      departmentName: 'ROADS',
      media: [
        {
          url: null,
          kind: 'original',
          blurred: true,
          placeholder: 'pii',
        },
        {
          url: 'https://example.supabase.co/storage/v1/object/public/issues/1.jpg',
          kind: 'after',
          blurred: false,
          placeholder: null,
        },
      ],
    });
    expect(detail.canAppeal).toBe(false);
    expect(detail.media[0]?.placeholder).toBe('pii');

    expect(IssueCard.safeParse({ ...VALID_ISSUE_CARD, severity: 6 }).success).toBe(false);
    expect(IssueDetail.safeParse({ ...detail, canAppeal: 'yes' }).success).toBe(false);
    expect(
      IssueDetail.safeParse({
        ...detail,
        media: [{ url: null, kind: 'original', blurred: true, placeholder: 'unknown' }],
      }).success,
    ).toBe(false);
  });

  it('validates NearbyQuery coercion and defaults', () => {
    const parsed = NearbyQuery.parse({ lat: '19.0771', lng: '72.9986' });
    expect(parsed).toEqual({
      lat: 19.0771,
      lng: 72.9986,
      radiusM: 2000,
      sort: 'recent',
      limit: 20,
    });
    expect(NearbyQuery.safeParse({ lat: '19.07', lng: '72.99', radiusM: '499' }).success).toBe(
      false,
    );
    expect(NearbyQuery.safeParse({ lat: '19.07', lng: '72.99', radiusM: '10001' }).success).toBe(
      false,
    );
    expect(NearbyQuery.safeParse({ lat: '19.07', lng: '72.99', sort: 'popular' }).success).toBe(
      false,
    );
  });

  it('validates ReactionBody, ReactionCountsRes, AppealReq, and TimelineEntry', () => {
    expect(ReactionBody.parse({})).toEqual({});
    expect(ReactionBody.parse({ reason: '  Already fixed  ' }).reason).toBe('Already fixed');
    expect(ReactionBody.safeParse({ reason: 'no' }).success).toBe(false);

    expect(
      ReactionCountsRes.parse({
        confirmationCount: 3,
        affectedCount: 2,
        myReactions: ['confirm'],
        verificationStatus: 'community_verified',
      }).confirmationCount,
    ).toBe(3);
    expect(
      ReactionCountsRes.safeParse({
        confirmationCount: -1,
        affectedCount: 0,
        myReactions: [],
        verificationStatus: 'open',
      }).success,
    ).toBe(false);

    expect(AppealReq.parse({ reason: '  Clear open manhole visible  ' }).reason).toBe(
      'Clear open manhole visible',
    );
    expect(AppealReq.safeParse({ reason: 'bad' }).success).toBe(false);
    expect(AppealReq.safeParse({ reason: 'x'.repeat(301) }).success).toBe(false);

    expect(
      TimelineEntry.parse({
        toStatus: 'acknowledged',
        actorType: 'staff',
        publicNote: 'Department notified',
        createdAt: ISO_TS,
      }).toStatus,
    ).toBe('acknowledged');
  });
});

describe('officer and moderation schemas (API-021..023, API-028)', () => {
  it('enforces ResolutionReq manual locationSource note rule', () => {
    expect(
      ResolutionReq.parse({
        uploadId: UUID_1,
        note: 'Fixed',
        location: VALID_GEO,
        locationSource: 'gps',
        capturedAt: ISO_TS,
      }).locationSource,
    ).toBe('gps');

    expect(
      ResolutionReq.parse({
        uploadId: UUID_1,
        note: 'Repaired from depot desktop photo',
        location: VALID_GEO,
        locationSource: 'manual',
        capturedAt: ISO_TS,
      }).locationSource,
    ).toBe('manual');

    const shortManual = ResolutionReq.safeParse({
      uploadId: UUID_1,
      note: 'Too short',
      location: VALID_GEO,
      locationSource: 'manual',
      capturedAt: ISO_TS,
    });
    expect(shortManual.success).toBe(false);
    if (!shortManual.success) {
      expect(shortManual.error.issues[0]?.path).toEqual(['note']);
    }

    expect(
      ResolutionReq.safeParse({
        uploadId: UUID_1,
        note: '             ',
        location: VALID_GEO,
        locationSource: 'manual',
        capturedAt: ISO_TS,
      }).success,
    ).toBe(false);
  });

  it('validates StatusReq, AssignReq, and DecisionReq', () => {
    expect(StatusReq.parse({ to: 'in_progress', note: 'Crew dispatched' }).to).toBe('in_progress');
    expect(StatusReq.safeParse({ to: 'resolved' }).success).toBe(false);

    expect(AssignReq.parse({ assigneeId: UUID_1 }).assigneeId).toBe(UUID_1);
    expect(
      AssignReq.parse({ departmentId: UUID_2, reason: 'Belongs to drainage' }).departmentId,
    ).toBe(UUID_2);
    expect(AssignReq.safeParse({ reason: 'Missing target' }).success).toBe(false);

    expect(
      DecisionReq.parse({ action: 'recategorise', category: 'water_leak', reason: 'Pipe burst' })
        .category,
    ).toBe('water_leak');
    expect(DecisionReq.safeParse({ action: 'delete' }).success).toBe(false);
  });
});

describe('admin schemas (API-034)', () => {
  it('validates StaffAssignmentInput and rejects both fields null', () => {
    expect(StaffAssignmentInput.parse({ wardId: UUID_1, departmentId: null }).wardId).toBe(UUID_1);
    expect(
      StaffAssignmentInput.parse({ wardId: null, departmentId: UUID_2 }).departmentId,
    ).toBe(UUID_2);
    expect(StaffAssignmentInput.safeParse({ wardId: null, departmentId: null }).success).toBe(
      false,
    );
  });

  it('validates UpdateStaffReq', () => {
    const parsed = UpdateStaffReq.parse({
      role: 'dept_head',
      isModerator: true,
      isSuspended: false,
      assignments: [{ wardId: UUID_1, departmentId: UUID_2 }],
    });
    expect(parsed.role).toBe('dept_head');
    expect(UpdateStaffReq.safeParse({ role: 'owner' }).success).toBe(false);
    expect(
      UpdateStaffReq.safeParse({ assignments: [{ wardId: null, departmentId: null }] }).success,
    ).toBe(false);
  });
});

describe('me schemas (API-002, API-003)', () => {
  it('validates MeRes with scopes and nullable consent fields', () => {
    const parsed = MeRes.parse({
      id: UUID_1,
      displayName: 'Resident',
      role: 'ward_officer',
      isModerator: false,
      locale: 'en',
      consentAcceptedAt: ISO_TS,
      consentVersion: 'v1',
      scopes: [{ wardId: UUID_2, departmentId: null }],
    });
    expect(parsed.locale).toBe('en');
    expect(parsed.scopes).toHaveLength(1);
    expect(
      MeRes.safeParse({
        id: UUID_1,
        displayName: null,
        role: 'citizen',
        isModerator: false,
        locale: 'en',
        consentAcceptedAt: null,
        consentVersion: null,
        scopes: [],
      }).success,
    ).toBe(true);
  });

  it('validates PatchMeReq and rejects empty or oversized fields', () => {
    expect(PatchMeReq.parse({ displayName: '  Asha  ' }).displayName).toBe('Asha');
    expect(PatchMeReq.parse({ locale: 'en', consentVersion: 'v1' }).consentVersion).toBe('v1');
    expect(PatchMeReq.safeParse({}).success).toBe(false);
    expect(PatchMeReq.safeParse({ displayName: '' }).success).toBe(false);
    expect(PatchMeReq.safeParse({ displayName: '   ' }).success).toBe(false);
    expect(PatchMeReq.safeParse({ displayName: 'a'.repeat(41) }).success).toBe(false);
    expect(PatchMeReq.safeParse({ locale: 'x' }).success).toBe(false);
    expect(PatchMeReq.safeParse({ consentVersion: '' }).success).toBe(false);
  });
});

describe('push token schemas (API-017)', () => {
  it('validates PushPlatform and PushTokenReq and rejects invalid payloads', () => {
    expect(PushPlatform.options).toEqual(['android', 'ios']);
    expect(
      PushTokenReq.parse({
        token: '  ExponentPushToken[abcdefghijklmnop]  ',
        platform: 'android',
      }),
    ).toEqual({
      token: 'ExponentPushToken[abcdefghijklmnop]',
      platform: 'android',
    });
    expect(PushTokenReq.parse({ token: '0123456789', platform: 'ios' }).platform).toBe('ios');
    expect(PushTokenReq.safeParse({ token: 'short', platform: 'android' }).success).toBe(false);
    expect(PushTokenReq.safeParse({ token: 'a'.repeat(513), platform: 'ios' }).success).toBe(
      false,
    );
    expect(
      PushTokenReq.safeParse({ token: 'ExponentPushToken[abc123]', platform: 'web' }).success,
    ).toBe(false);
  });
});

describe('officer queue and detail schemas (API-019, API-035)', () => {
  it('validates OfficerAgeFilter and OfficerQueueQuery transforms and bounds', () => {
    expect(OfficerAgeFilter.options).toEqual(['all', 'lt24h', '1to3d', '3to7d', 'gt7d']);
    expect(OfficerQueueQuery.parse({})).toEqual({ age: 'all', limit: 20 });
    expect(
      OfficerQueueQuery.parse({
        status: 'open',
        category: 'pothole',
        wardId: UUID_1,
        departmentId: UUID_2,
        age: '1to3d',
        unrouted: 'true',
        cursor: 'abc',
        limit: '30',
      }),
    ).toEqual({
      status: 'open',
      category: 'pothole',
      wardId: UUID_1,
      departmentId: UUID_2,
      age: '1to3d',
      unrouted: true,
      cursor: 'abc',
      limit: 30,
    });
    expect(OfficerQueueQuery.parse({ unrouted: 'false' }).unrouted).toBe(false);
    expect(OfficerQueueQuery.safeParse({ unrouted: 'yes' }).success).toBe(false);
    expect(OfficerQueueQuery.safeParse({ age: '2weeks' }).success).toBe(false);
    expect(OfficerQueueQuery.safeParse({ limit: 51 }).success).toBe(false);
    expect(OfficerQueueQuery.safeParse({ limit: 0 }).success).toBe(false);
    expect(OfficerQueueQuery.safeParse({ wardId: 'not-a-uuid' }).success).toBe(false);
  });

  it('validates OfficerQueueItem, OfficerQueuePage, OfficerIssueDetail, and cursor payload', () => {
    const queueItem = OfficerQueueItem.parse({
      ...VALID_ISSUE_CARD,
      wardId: UUID_2,
      wardName: 'Vashi Pilot',
      departmentId: null,
      departmentName: null,
      assignedTo: null,
      assignedToName: null,
      isSafetyHazard: true,
    });
    expect(OfficerQueuePage.parse({ items: [queueItem], nextCursor: null }).items).toHaveLength(1);

    const detail = OfficerIssueDetail.parse({
      ...VALID_ISSUE_CARD,
      description: 'Large pothole across two lanes near the depot.',
      media: [
        {
          id: UUID_2,
          kind: 'original',
          url: 'https://example.supabase.co/storage/v1/object/sign/issue-media-private/x.jpg',
          blurred: false,
          placeholder: null,
          fromGallery: false,
        },
      ],
      reporterName: 'Asha',
      departmentName: 'Roads',
      isMine: false,
      myReactions: [],
      canAppeal: false,
      rejectionReason: null,
      appealedAt: null,
      appealReason: null,
      wardId: UUID_2,
      wardName: 'Vashi Pilot',
      departmentId: UUID_1,
      assignedTo: null,
      assignedToName: null,
      isSafetyHazard: true,
      suggestedAction: 'Patch asphalt within 24 hours.',
      confidence: 0.91,
      isAiGenerated: true,
      aiModel: 'gemini-3.5-flash-lite',
    });
    expect(detail.isAiGenerated).toBe(true);
    expect(
      OfficerIssueDetail.safeParse({
        ...detail,
        confidence: 1.5,
      }).success,
    ).toBe(false);

    const cursor = OfficerQueueCursorPayload.parse({
      sort: 'officer_queue',
      isHazard: true,
      createdAt: ISO_TS,
      id: UUID_1,
    });
    expect(CursorPayload.parse(cursor)).toEqual(cursor);
    expect(
      OfficerQueueCursorPayload.safeParse({
        sort: 'officer_queue',
        isHazard: 'yes',
        createdAt: ISO_TS,
        id: UUID_1,
      }).success,
    ).toBe(false);
  });

  it('validates AcknowledgeReq, OfficerRoutingOptionsRes, and officer transition constants', () => {
    expect(AcknowledgeReq.parse({})).toEqual({});
    expect(AcknowledgeReq.parse({ note: '  Dispatched crew  ' }).note).toBe('Dispatched crew');
    expect(AcknowledgeReq.safeParse({ note: 'x'.repeat(501) }).success).toBe(false);

    const opts = OfficerRoutingOptionsRes.parse({
      departments: [{ id: UUID_1, code: 'ROADS', name: 'Roads' }],
      assignees: [{ id: UUID_2, displayName: 'Ravi', role: 'field_staff' }],
    });
    expect(opts.departments).toHaveLength(1);
    expect(opts.assignees[0]?.role).toBe('field_staff');
    expect(
      OfficerRoutingOptionsRes.safeParse({
        departments: [],
        assignees: [{ id: UUID_2, displayName: 'Ravi', role: 'invalid' }],
      }).success,
    ).toBe(false);

    expect(OFFICER_ACTIONABLE_VERIFICATION_STATUSES).toEqual([
      'ai_verified',
      'community_verified',
      'moderator_verified',
    ]);
    expect(OFFICER_ASSIGNABLE_STATUSES).toContain('reopened');
    expect(OFFICER_ASSIGNABLE_STATUSES).not.toContain('resolved');
    expect(OFFICER_START_WORK_STATUSES).toEqual(['acknowledged', 'assigned']);
  });
});

describe('analytics schemas (API-024, API-025)', () => {
  it('validates AnalyticsQuery date ranges and UUID bounds', () => {
    expect(AnalyticsQuery.parse({})).toEqual({});
    expect(
      AnalyticsQuery.parse({
        from: '2026-12-01',
        to: '2026-12-31',
        wardId: UUID_1,
        departmentId: UUID_2,
      }),
    ).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
      wardId: UUID_1,
      departmentId: UUID_2,
    });
    expect(
      AnalyticsQuery.safeParse({
        from: '2026-12-31',
        to: '2026-12-01',
      }).success,
    ).toBe(false);
    expect(AnalyticsQuery.safeParse({ wardId: 'bad-id' }).success).toBe(false);
    expect(AnalyticsQuery.safeParse({ from: 'not-a-date' }).success).toBe(false);
  });

  it('validates AgeingBuckets, AnalyticsSummaryRes, HeatmapPoint, and AnalyticsHeatmapRes', () => {
    const byStatus = Object.fromEntries(IssueStatus.options.map((s) => [s, 0]));
    byStatus.open = 3;
    const byCategory = Object.fromEntries(Category.options.map((c) => [c, 0]));
    byCategory.pothole = 3;

    expect(
      AgeingBuckets.parse({ lt24h: 1, d1to3: 1, d3to7: 1, gt7d: 0 }),
    ).toEqual({ lt24h: 1, d1to3: 1, d3to7: 1, gt7d: 0 });
    expect(AgeingBuckets.safeParse({ lt24h: -1, d1to3: 0, d3to7: 0, gt7d: 0 }).success).toBe(false);

    const summary = AnalyticsSummaryRes.parse({
      totalIssues: 3,
      byStatus,
      byCategory,
      medianAckHours: null,
      ageing: { lt24h: 1, d1to3: 1, d3to7: 1, gt7d: 0 },
    });
    expect(summary.medianAckHours).toBeNull();
    expect(
      AnalyticsSummaryRes.safeParse({
        ...summary,
        medianAckHours: -2,
      }).success,
    ).toBe(false);

    expect(HeatmapPoint.parse([19.077, 72.998, 4])).toEqual([19.077, 72.998, 4]);
    expect(HeatmapPoint.safeParse([95, 72.998, 4]).success).toBe(false);
    expect(HeatmapPoint.safeParse([19.077, 72.998, 0]).success).toBe(false);
    expect(
      AnalyticsHeatmapRes.parse({ points: [[19.077, 72.998, 4]] }).points,
    ).toHaveLength(1);
  });
});

describe('moderation queue schemas (API-027, API-028)', () => {
  it('validates ModerationQueueFilter, ModerationQueueQuery, item, page, and cursor', () => {
    expect(ModerationQueueFilter.options).toEqual([
      'all',
      'pii',
      'flagged',
      'incorrect',
      'appealed',
      'stale',
      'hidden',
    ]);
    expect(ModerationQueueQuery.parse({})).toEqual({ filter: 'all', limit: 20 });
    expect(ModerationQueueQuery.parse({ filter: 'pii', limit: '10' })).toEqual({
      filter: 'pii',
      limit: 10,
    });
    expect(ModerationQueueQuery.safeParse({ filter: 'unknown' }).success).toBe(false);
    expect(ModerationQueueQuery.safeParse({ limit: 51 }).success).toBe(false);

    const item = ModerationQueueItem.parse({
      id: UUID_1,
      category: 'pothole',
      categoryHint: 'pothole',
      summary: 'Flagged image',
      description: 'Possible plate visible',
      location: VALID_GEO,
      wardId: UUID_2,
      wardName: 'Vashi Pilot',
      departmentId: null,
      departmentName: null,
      verificationStatus: 'flagged',
      status: 'open',
      severity: 3,
      confidence: 0.72,
      suggestedAction: 'Review PII',
      aiModel: 'gemini-3.5-flash-lite',
      isAiGenerated: true,
      isHidden: false,
      fromGallery: true,
      containsPii: true,
      rejectionReason: null,
      appealedAt: null,
      appealReason: null,
      incorrectCount: 3,
      incorrectWeight: 5,
      incorrectReasons: ['Already fixed'],
      queueReason: 'pii',
      priority: 1,
      media: [
        {
          url: 'https://example.supabase.co/storage/v1/object/sign/issue-media-private/x.jpg',
          kind: 'original',
          blurred: false,
          placeholder: null,
        },
      ],
      createdAt: ISO_TS,
    });
    expect(ModerationQueuePage.parse({ items: [item], nextCursor: null }).items).toHaveLength(1);

    const cursor = ModerationQueueCursorPayload.parse({
      sort: 'moderation_queue',
      priority: 2,
      createdAt: ISO_TS,
      id: UUID_1,
    });
    expect(CursorPayload.parse(cursor)).toEqual(cursor);
    expect(
      ModerationQueueCursorPayload.safeParse({
        sort: 'moderation_queue',
        priority: 0,
        createdAt: ISO_TS,
        id: UUID_1,
      }).success,
    ).toBe(false);
  });
});

describe('super admin schemas (API-029, API-030, API-033, API-034, API-037)', () => {
  it('validates InviteStaffReq, AdminStaffItem, AdminStaffPage, UpsertRoutingRuleReq, and cursor', () => {
    expect(
      InviteStaffReq.parse({
        email: 'officer@civicpulse.local',
        role: 'ward_officer',
        assignments: [{ wardId: UUID_1, departmentId: UUID_2 }],
      }).isModerator,
    ).toBe(false);
    expect(
      InviteStaffReq.safeParse({
        email: 'bad-email',
        role: 'ward_officer',
      }).success,
    ).toBe(false);
    expect(
      InviteStaffReq.safeParse({
        email: 'citizen@civicpulse.local',
        role: 'citizen',
        isModerator: false,
      }).success,
    ).toBe(false);
    expect(
      InviteStaffReq.safeParse({
        email: 'mod@civicpulse.local',
        role: 'citizen',
        isModerator: true,
      }).success,
    ).toBe(true);

    const item = AdminStaffItem.parse({
      id: UUID_1,
      displayName: 'Officer A',
      role: 'ward_officer',
      isModerator: false,
      isSuspended: false,
      assignments: [{ wardId: UUID_1, departmentId: UUID_2 }],
      createdAt: ISO_TS,
    });
    expect(AdminStaffPage.parse({ items: [item], nextCursor: null }).items).toHaveLength(1);

    expect(
      UpsertRoutingRuleReq.parse({
        wardId: UUID_1,
        category: 'pothole',
        departmentId: UUID_2,
      }).category,
    ).toBe('pothole');
    expect(
      UpsertRoutingRuleReq.safeParse({
        wardId: 'bad',
        category: 'pothole',
        departmentId: UUID_2,
      }).success,
    ).toBe(false);

    expect(
      AdminRoutingConfigRes.parse({
        wards: [{ id: UUID_1, code: 'VASHI-PILOT', name: 'Vashi Pilot', isPlaceholder: true }],
        departments: [{ id: UUID_2, code: 'ROADS', name: 'Roads', isActive: true }],
        rules: [
          {
            wardId: UUID_1,
            wardName: 'Vashi Pilot',
            category: 'pothole',
            departmentId: UUID_2,
            departmentCode: 'ROADS',
            departmentName: 'Roads',
          },
        ],
      }).rules,
    ).toHaveLength(1);

    const cursor = AdminStaffCursorPayload.parse({
      sort: 'admin_staff',
      createdAt: ISO_TS,
      id: UUID_1,
    });
    expect(CursorPayload.parse(cursor)).toEqual(cursor);
  });
});
