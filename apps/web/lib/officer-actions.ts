import {
  MAX_UPLOAD_SIZE_BYTES,
  OFFICER_ACTIONABLE_VERIFICATION_STATUSES,
  OFFICER_ASSIGNABLE_STATUSES,
  OFFICER_START_WORK_STATUSES,
  type IssueStatus,
  type LocationSource,
  type OfficerIssueDetail,
  type ResolutionReq,
  type SignUploadReq,
  type SignUploadRes,
  type VerificationStatus,
} from '@civicpulse/shared';

const ACTIONABLE_SET = new Set<VerificationStatus>(OFFICER_ACTIONABLE_VERIFICATION_STATUSES);
const ASSIGNABLE_SET = new Set<IssueStatus>(OFFICER_ASSIGNABLE_STATUSES);
const START_WORK_SET = new Set<IssueStatus>(OFFICER_START_WORK_STATUSES);

export function isOfficerActionable(status: VerificationStatus): boolean {
  return ACTIONABLE_SET.has(status);
}

export function canAcknowledge(status: IssueStatus): boolean {
  return status === 'open';
}

export function canAssignOrReroute(status: IssueStatus): boolean {
  return ASSIGNABLE_SET.has(status);
}

export function canStartWork(status: IssueStatus): boolean {
  return START_WORK_SET.has(status);
}

export function canResolve(status: IssueStatus): boolean {
  return status === 'in_progress';
}

export interface FileLike {
  readonly type: string;
  readonly size: number;
  readonly name?: string;
}

/** Validates that an After photo is a non-empty JPEG within the 2 MiB server limit. */
export function validateAfterPhotoFile(file: FileLike | null): string | null {
  if (!file) {
    return 'Select or capture an After photo (JPEG) before resolving.';
  }
  const normalizedType = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalizedType !== 'image/jpeg') {
    return 'Only JPEG images (image/jpeg) are accepted for resolution photos.';
  }
  if (file.size <= 0) {
    return 'Selected photo appears to be empty.';
  }
  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    return `Photo exceeds the maximum allowed size of ${Math.round(MAX_UPLOAD_SIZE_BYTES / (1024 * 1024))} MB.`;
  }
  return null;
}

export interface ResolutionDraftInput {
  readonly file: FileLike | null;
  readonly locationSource: LocationSource;
  readonly lat: string;
  readonly lng: string;
  readonly accuracyM?: number;
  readonly note: string;
}

export type ResolutionValidationResult =
  | {
      readonly ok: true;
      readonly lat: number;
      readonly lng: number;
      readonly accuracyM?: number;
      readonly note: string;
    }
  | { readonly ok: false; readonly error: string };

/** Client-side validator matching API-023 `ResolutionReq` rules (docs/03 §3). */
export function validateResolutionDraft(input: ResolutionDraftInput): ResolutionValidationResult {
  const fileError = validateAfterPhotoFile(input.file);
  if (fileError) {
    return { ok: false, error: fileError };
  }

  const trimmedNote = input.note.trim();
  const minNoteLength = input.locationSource === 'manual' ? 10 : 5;
  if (trimmedNote.length < minNoteLength) {
    return {
      ok: false,
      error:
        input.locationSource === 'manual'
          ? 'Manual location requires an explanatory note of at least 10 characters.'
          : 'Resolution note must be at least 5 characters.',
    };
  }
  if (trimmedNote.length > 500) {
    return { ok: false, error: 'Resolution note must be 500 characters or fewer.' };
  }

  const lat = Number(input.lat);
  const lng = Number(input.lng);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { ok: false, error: 'Latitude must be a number between -90 and 90.' };
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { ok: false, error: 'Longitude must be a number between -180 and 180.' };
  }

  return {
    ok: true,
    lat,
    lng,
    ...(input.accuracyM !== undefined && Number.isFinite(input.accuracyM) && input.accuracyM >= 0
      ? { accuracyM: input.accuracyM }
      : {}),
    note: trimmedNote,
  };
}

export type ResolutionUploadStep = 'signing' | 'uploading' | 'saving';

export interface SubmitResolutionDeps {
  readonly signAfterUpload: (req: SignUploadReq, token: string) => Promise<SignUploadRes>;
  readonly uploadAfterPhotoToSignedUrl: (signedUrl: string, file: Blob) => Promise<void>;
  readonly resolveIssue: (
    issueId: string,
    req: ResolutionReq,
    token: string,
  ) => Promise<OfficerIssueDetail>;
}

/** Runs the 3-step After photo resolution flow: sign -> PUT -> resolve. */
export async function submitAfterPhotoResolution(
  params: {
    readonly issueId: string;
    readonly accessToken: string;
    readonly file: Blob & FileLike;
    readonly locationSource: LocationSource;
    readonly lat: number;
    readonly lng: number;
    readonly accuracyM?: number;
    readonly note: string;
    readonly capturedAt?: string;
    readonly onStep?: (step: ResolutionUploadStep) => void;
  },
  deps: SubmitResolutionDeps,
): Promise<OfficerIssueDetail> {
  params.onStep?.('signing');
  const signed = await deps.signAfterUpload(
    {
      purpose: 'after',
      contentType: 'image/jpeg',
      sizeBytes: params.file.size,
      issueId: params.issueId,
    },
    params.accessToken,
  );

  params.onStep?.('uploading');
  await deps.uploadAfterPhotoToSignedUrl(signed.signedUrl, params.file);

  params.onStep?.('saving');
  return deps.resolveIssue(
    params.issueId,
    {
      uploadId: signed.uploadId,
      note: params.note,
      location: {
        lat: params.lat,
        lng: params.lng,
        ...(params.accuracyM !== undefined ? { accuracyM: params.accuracyM } : {}),
      },
      locationSource: params.locationSource,
      capturedAt: params.capturedAt ?? new Date().toISOString(),
    },
    params.accessToken,
  );
}
