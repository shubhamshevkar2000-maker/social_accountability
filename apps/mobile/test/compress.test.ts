import { MAX_UPLOAD_SIZE_BYTES } from '@civicpulse/shared';
import {
  FALLBACK_LONGEST_SIDE_PX,
  ImageCompressionError,
  MAX_LONGEST_SIDE_PX,
  compressReportPhoto,
  computeResizeDimensions,
} from '../src/features/report/compress';

describe('compressReportPhoto', () => {
  it('downscales a 5 MB 4000x3000 photo to <= 1600 px and adaptively targets ~300 KB', async () => {
    const sizeByAttempt: Record<string, number> = {
      '1600:0.8': 1_250_000,
      '1600:0.65': 680_000,
      '1600:0.5': 310_000,
    };
    const attempts: Array<{ maxSide: number; width?: number; quality: number }> = [];

    const result = await compressReportPhoto(
      { uri: 'file:///tmp/raw-5mb.jpg', width: 4000, height: 3000 },
      {
        renderJpeg: async (_uri, { maxSide, resizeTo, quality }) => {
          attempts.push({ maxSide, width: resizeTo?.width, quality });
          return {
            uri: `file:///tmp/out-${maxSide}-${quality}.jpg`,
            width: resizeTo?.width ?? 4000,
            height: resizeTo?.width ? Math.round((resizeTo.width * 3000) / 4000) : 3000,
          };
        },
        getFileSizeBytes: (uri) => {
          const match = uri.match(/out-(\d+)-([0-9.]+)\.jpg/);
          const key = match ? `${match[1]}:${match[2]}` : '';
          return sizeByAttempt[key] ?? 5_242_880;
        },
      },
    );

    expect(result.contentType).toBe('image/jpeg');
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(MAX_LONGEST_SIDE_PX);
    expect(result.sizeBytes).toBe(310_000);
    expect(result.sizeBytes).toBeLessThanOrEqual(MAX_UPLOAD_SIZE_BYTES);
    expect(attempts).toEqual([
      { maxSide: 1600, width: 1600, quality: 0.8 },
      { maxSide: 1600, width: 1600, quality: 0.65 },
      { maxSide: 1600, width: 1600, quality: 0.5 },
    ]);
  });

  it('falls back to 1280 px when 1600 px stays above target size', async () => {
    const result = await compressReportPhoto(
      { uri: 'file:///tmp/dense.jpg', width: 3000, height: 4000 },
      {
        renderJpeg: async (_uri, { maxSide, resizeTo, quality }) => {
          const height = resizeTo?.height ?? 4000;
          return {
            uri: `file:///tmp/dense-${maxSide}-${quality}.jpg`,
            width: Math.round((height * 3000) / 4000),
            height,
          };
        },
        getFileSizeBytes: (uri) => {
          if (uri.includes(`dense-${FALLBACK_LONGEST_SIDE_PX}-0.65`)) {
            return 295_000;
          }
          return 950_000;
        },
      },
    );

    expect(result.height).toBe(FALLBACK_LONGEST_SIDE_PX);
    expect(result.width).toBe(960);
    expect(result.sizeBytes).toBe(295_000);
  });

  it('throws SIZE_LIMIT_EXCEEDED if image remains over 2 MB after all passes', async () => {
    await expect(
      compressReportPhoto(
        { uri: 'file:///tmp/huge.jpg', width: 4000, height: 3000 },
        {
          renderJpeg: async (_uri, { maxSide, quality }) => ({
            uri: `file:///tmp/huge-${maxSide}-${quality}.jpg`,
            width: maxSide,
            height: Math.round((maxSide * 3) / 4),
          }),
          getFileSizeBytes: () => MAX_UPLOAD_SIZE_BYTES + 1024,
        },
      ),
    ).rejects.toThrow(ImageCompressionError);
  });

  it('never upscales images already smaller than the max longest side', async () => {
    expect(computeResizeDimensions(1200, 900, MAX_LONGEST_SIDE_PX)).toBeNull();
    expect(computeResizeDimensions(800, 1600, MAX_LONGEST_SIDE_PX)).toBeNull();

    let capturedResize: { width?: number; height?: number } | null = null;
    const result = await compressReportPhoto(
      { uri: 'file:///tmp/small.jpg', width: 1024, height: 768 },
      {
        renderJpeg: async (_uri, { resizeTo }) => {
          capturedResize = resizeTo;
          return { uri: 'file:///tmp/small-out.jpg', width: 1024, height: 768 };
        },
        getFileSizeBytes: () => 180_000,
      },
    );

    expect(capturedResize).toBeNull();
    expect(result.width).toBe(1024);
    expect(result.height).toBe(768);
  });
});
