import { z } from 'zod';
import { EvidenceKind } from '../enums/index.js';

/** Hard upload size limit: 2 MiB (docs/03 §3, docs/04 AI-004). */
export const MAX_UPLOAD_SIZE_BYTES = 2_097_152;

/** Request payload for API-005 POST /uploads/sign (docs/03 §3). */
export const SignUploadReq = z.object({
  purpose: EvidenceKind,
  contentType: z.literal('image/jpeg'),
  sizeBytes: z.number().int().positive().max(MAX_UPLOAD_SIZE_BYTES),
  issueId: z.uuid().optional(),
});
export type SignUploadReq = z.infer<typeof SignUploadReq>;

/** Response payload for API-005 POST /uploads/sign (docs/03 §3). */
export const SignUploadRes = z.object({
  uploadId: z.uuid(),
  signedUrl: z.url(),
  token: z.string(),
  path: z.string(),
  expiresAt: z.iso.datetime(),
});
export type SignUploadRes = z.infer<typeof SignUploadRes>;
