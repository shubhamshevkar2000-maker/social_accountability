import { Category } from '@civicpulse/shared';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { ReportComposer, type ReportDraft } from '../src/features/report';
import type { LocationCaptureResult } from '../src/features/report/location';

const MOCK_COMPRESSED = {
  uri: 'file:///tmp/compressed.jpg',
  width: 1600,
  height: 1200,
  sizeBytes: 312_000,
  contentType: 'image/jpeg' as const,
};

async function pickGalleryPhoto() {
  jest.mocked(ImagePicker.requestMediaLibraryPermissionsAsync).mockResolvedValueOnce({
    status: ImagePicker.PermissionStatus.GRANTED,
    granted: true,
    expires: 'never',
    canAskAgain: true,
  });
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [
      {
        uri: 'file:///tmp/gallery-5mb.jpg',
        width: 4000,
        height: 3000,
        fileName: 'pothole.jpg',
        fileSize: 5_000_000,
        mimeType: 'image/jpeg',
        type: 'image',
        assetId: 'asset-1',
        duration: null,
        base64: null,
      },
    ],
  });

  await fireEvent.press(screen.getByTestId('report-gallery-button'));
  await waitFor(() => {
    expect(screen.getByTestId('report-from-gallery-badge')).toBeTruthy();
  });
}

describe('ReportComposer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('offers gallery fallback when camera permission is denied and tags captureSource=gallery', async () => {
    const onSubmitDraft = jest.fn<undefined, [ReportDraft]>();
    const captureLocation = jest.fn<Promise<LocationCaptureResult>, []>(async () => ({
      status: 'ok',
      lowAccuracy: false,
      location: {
        lat: 19.0772,
        lng: 72.9981,
        accuracyM: 18,
        locationSource: 'gps',
        capturedAt: '2026-12-30T10:00:00.000Z',
      },
    }));

    await render(
      <ReportComposer
        onSubmitDraft={onSubmitDraft}
        compressPhoto={async () => MOCK_COMPRESSED}
        captureLocation={captureLocation}
      />,
    );

    expect(screen.getByText(/Camera access is currently denied/i)).toBeTruthy();
    await pickGalleryPhoto();
    await fireEvent.press(screen.getByTestId('report-next-details-button'));

    await waitFor(() => {
      expect(screen.getByTestId('report-accuracy-badge')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('report-submit-draft-button'));
    await waitFor(() => {
      expect(onSubmitDraft).toHaveBeenCalledTimes(1);
    });

    const draft = onSubmitDraft.mock.calls[0]?.[0];
    expect(draft?.captureSource).toBe('gallery');
    expect(draft?.locationSource).toBe('gps');
    expect(draft?.photo.sizeBytes).toBe(312_000);
  });

  it('warns on GPS accuracy > 100 m and clears warning after retry with accuracy 18 m', async () => {
    const captureLocation = jest
      .fn<Promise<LocationCaptureResult>, []>()
      .mockResolvedValueOnce({
        status: 'ok',
        lowAccuracy: true,
        location: {
          lat: 19.077,
          lng: 72.998,
          accuracyM: 145,
          locationSource: 'gps',
          capturedAt: '2026-12-30T10:00:00.000Z',
        },
      })
      .mockResolvedValueOnce({
        status: 'ok',
        lowAccuracy: false,
        location: {
          lat: 19.0774,
          lng: 72.9985,
          accuracyM: 18,
          locationSource: 'gps',
          capturedAt: '2026-12-30T10:00:10.000Z',
        },
      });

    await render(
      <ReportComposer
        compressPhoto={async () => MOCK_COMPRESSED}
        captureLocation={captureLocation}
      />,
    );

    await pickGalleryPhoto();
    await fireEvent.press(screen.getByTestId('report-next-details-button'));

    await waitFor(() => {
      expect(screen.getByTestId('report-low-accuracy-warning')).toBeTruthy();
      expect(screen.getByText('±145m')).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('report-retry-gps-button'));

    await waitFor(() => {
      expect(screen.queryByTestId('report-low-accuracy-warning')).toBeNull();
      expect(screen.getByText('±18m')).toBeTruthy();
    });
  });

  it('enables manual pin defaulting to Vashi with locationSource=manual when permission denied', async () => {
    const onSubmitDraft = jest.fn<undefined, [ReportDraft]>();
    const captureLocation = jest.fn<Promise<LocationCaptureResult>, []>(async () => ({
      status: 'permission_denied',
      canAskAgain: false,
    }));

    await render(
      <ReportComposer
        onSubmitDraft={onSubmitDraft}
        compressPhoto={async () => MOCK_COMPRESSED}
        captureLocation={captureLocation}
      />,
    );

    await pickGalleryPhoto();
    await fireEvent.press(screen.getByTestId('report-next-details-button'));

    await waitFor(() => {
      expect(screen.getByTestId('report-manual-pin-panel')).toBeTruthy();
      expect(screen.getByText(/Manual pins require community verification/i)).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId('report-submit-draft-button'));
    await waitFor(() => {
      expect(onSubmitDraft).toHaveBeenCalledTimes(1);
    });

    const draft = onSubmitDraft.mock.calls[0]?.[0];
    expect(draft?.locationSource).toBe('manual');
    expect(draft?.location.lat).toBeCloseTo(19.077, 3);
    expect(draft?.location.lng).toBeCloseTo(72.998, 3);
  });

  it('caps description at 500 characters and uses shared Category enum options', async () => {
    const onSubmitDraft = jest.fn<undefined, [ReportDraft]>();
    const captureLocation = jest.fn<Promise<LocationCaptureResult>, []>(async () => ({
      status: 'ok',
      lowAccuracy: false,
      location: {
        lat: 19.0772,
        lng: 72.9981,
        accuracyM: 12,
        locationSource: 'gps',
        capturedAt: '2026-12-30T10:00:00.000Z',
      },
    }));

    await render(
      <ReportComposer
        onSubmitDraft={onSubmitDraft}
        compressPhoto={async () => MOCK_COMPRESSED}
        captureLocation={captureLocation}
      />,
    );

    await pickGalleryPhoto();
    await fireEvent.press(screen.getByTestId('report-next-details-button'));

    await waitFor(() => {
      expect(screen.getByTestId('report-description-input')).toBeTruthy();
    });

    // Every shared Category option is rendered.
    for (const cat of Category.options) {
      expect(screen.getByTestId(`report-category-${cat}`)).toBeTruthy();
    }

    const overLimit = 'a'.repeat(540);
    await fireEvent.changeText(screen.getByTestId('report-description-input'), overLimit);
    expect(screen.getByText('500/500')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('report-category-open_manhole'));
    await fireEvent.press(screen.getByTestId('report-submit-draft-button'));

    await waitFor(() => {
      expect(onSubmitDraft).toHaveBeenCalledTimes(1);
    });

    const draft = onSubmitDraft.mock.calls[0]?.[0];
    expect(draft?.description?.length).toBe(500);
    expect(draft?.categoryHint).toBe('open_manhole');
  });
});
