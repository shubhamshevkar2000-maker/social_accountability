import { MAX_UPLOAD_SIZE_BYTES } from '@civicpulse/shared';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import type { CompressedPhoto } from './types';

export const MAX_LONGEST_SIDE_PX = 1600;
export const FALLBACK_LONGEST_SIDE_PX = 1280;
export const TARGET_COMPRESSED_BYTES = 350_000;
export const PRIMARY_QUALITY_STEPS = [0.8, 0.65, 0.5, 0.35] as const;
export const FALLBACK_QUALITY_STEPS = [0.65, 0.5, 0.35] as const;

export type ImageCompressionErrorCode =
  | 'INVALID_IMAGE'
  | 'FILE_SIZE_UNAVAILABLE'
  | 'SIZE_LIMIT_EXCEEDED';

export class ImageCompressionError extends Error {
  public readonly code: ImageCompressionErrorCode;

  constructor(code: ImageCompressionErrorCode, message: string) {
    super(message);
    this.name = 'ImageCompressionError';
    this.code = code;
  }
}

export interface SourceImageInput {
  uri: string;
  width?: number;
  height?: number;
}

export interface ManipulatedImageResult {
  uri: string;
  width: number;
  height: number;
}

export interface CompressionDeps {
  renderJpeg: (
    uri: string,
    options: { maxSide: number; resizeTo: { width?: number; height?: number } | null; quality: number },
  ) => Promise<ManipulatedImageResult>;
  getFileSizeBytes: (uri: string) => number;
}

/** Calculates proportional resize dimensions without ever upscaling smaller images. */
export function computeResizeDimensions(
  width: number | undefined,
  height: number | undefined,
  maxSide: number,
): { width?: number; height?: number } | null {
  if (!width || !height || width <= 0 || height <= 0) {
    return null;
  }
  const longestSide = Math.max(width, height);
  if (longestSide <= maxSide) {
    return null;
  }
  if (width >= height) {
    return { width: maxSide };
  }
  return { height: maxSide };
}

const defaultCompressionDeps: CompressionDeps = {
  async renderJpeg(uri, { maxSide, resizeTo, quality }) {
    const context = ImageManipulator.manipulate(uri, {
      maxWidth: maxSide,
      maxHeight: maxSide,
    });
    if (resizeTo) {
      context.resize(resizeTo);
    }
    const rendered = await context.renderAsync();
    const saved = await rendered.saveAsync({
      format: SaveFormat.JPEG,
      compress: quality,
    });
    return {
      uri: saved.uri,
      width: saved.width,
      height: saved.height,
    };
  },
  getFileSizeBytes(uri) {
    return new File(uri).size;
  },
};

/**
 * Compresses any camera or gallery image to a stripped JPEG (`<= 1600 px` longest side,
 * targeting ~300 KB, hard limit `MAX_UPLOAD_SIZE_BYTES` = 2 MB).
 */
export async function compressReportPhoto(
  source: SourceImageInput,
  deps: CompressionDeps = defaultCompressionDeps,
): Promise<CompressedPhoto> {
  if (!source.uri) {
    throw new ImageCompressionError('INVALID_IMAGE', 'No photo URI provided for compression.');
  }

  let bestCandidate: CompressedPhoto | null = null;

  const passes: Array<{ maxSide: number; qualities: readonly number[] }> = [
    { maxSide: MAX_LONGEST_SIDE_PX, qualities: PRIMARY_QUALITY_STEPS },
    { maxSide: FALLBACK_LONGEST_SIDE_PX, qualities: FALLBACK_QUALITY_STEPS },
  ];

  for (const pass of passes) {
    const resizeTo = computeResizeDimensions(source.width, source.height, pass.maxSide);

    for (const quality of pass.qualities) {
      const rendered = await deps.renderJpeg(source.uri, {
        maxSide: pass.maxSide,
        resizeTo,
        quality,
      });
      const sizeBytes = deps.getFileSizeBytes(rendered.uri);
      if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
        throw new ImageCompressionError(
          'FILE_SIZE_UNAVAILABLE',
          'Could not determine the compressed photo file size.',
        );
      }

      const candidate: CompressedPhoto = {
        uri: rendered.uri,
        width: rendered.width,
        height: rendered.height,
        sizeBytes,
        contentType: 'image/jpeg',
      };

      if (!bestCandidate || candidate.sizeBytes < bestCandidate.sizeBytes) {
        bestCandidate = candidate;
      }

      if (candidate.sizeBytes <= TARGET_COMPRESSED_BYTES) {
        return candidate;
      }
    }
  }

  if (!bestCandidate) {
    throw new ImageCompressionError('INVALID_IMAGE', 'Image compression produced no output.');
  }

  if (bestCandidate.sizeBytes > MAX_UPLOAD_SIZE_BYTES) {
    const sizeMb = (bestCandidate.sizeBytes / (1024 * 1024)).toFixed(2);
    throw new ImageCompressionError(
      'SIZE_LIMIT_EXCEEDED',
      `Photo is still ${sizeMb} MB after compression. Please retake with a smaller file (max 2.00 MB).`,
    );
  }

  return bestCandidate;
}
