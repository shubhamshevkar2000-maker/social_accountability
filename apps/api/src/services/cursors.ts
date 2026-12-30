import { CursorPayload, type NearbySort } from '@civicpulse/shared';
import { AppError } from '../plugins/errorHandler.js';

/** Encodes a validated cursor payload as base64url JSON (docs/03 §2, §6). */
export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/** Decodes and validates a base64url JSON cursor matching the expected sort mode. */
export function decodeCursor<S extends NearbySort>(
  raw: string,
  expectedSort: S,
): Extract<CursorPayload, { sort: S }> {
  let jsonText: string;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) {
      throw new Error('Invalid base64url characters');
    }
    jsonText = Buffer.from(raw, 'base64url').toString('utf8');
  } catch {
    throw AppError.badRequest('Malformed pagination cursor', undefined, 'INVALID_CURSOR');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonText);
  } catch {
    throw AppError.badRequest('Malformed pagination cursor', undefined, 'INVALID_CURSOR');
  }

  const result = CursorPayload.safeParse(parsedJson);
  if (!result.success || result.data.sort !== expectedSort) {
    throw AppError.badRequest('Invalid pagination cursor', undefined, 'INVALID_CURSOR');
  }

  return result.data as Extract<CursorPayload, { sort: S }>;
}
