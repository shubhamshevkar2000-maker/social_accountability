import {
  CaptureSource,
  Category,
  Geo,
  LocationSource,
  MAX_UPLOAD_SIZE_BYTES,
} from '@civicpulse/shared';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { compressReportPhoto, type SourceImageInput } from './compress';
import {
  MAX_PREFERRED_ACCURACY_M,
  VASHI_DEFAULT_COORDS,
  buildManualLocation,
  captureGpsLocation,
  parseCoordinateInput,
  type LocationCaptureResult,
} from './location';
import {
  CATEGORY_LABELS,
  type CapturedLocation,
  type CompressedPhoto,
  type ReportDraft,
} from './types';
import { PUBLISH_STATUS_LABELS, type PublishStatus } from './usePublishIssue';

export type ReportStep = 'capture' | 'preview' | 'details';

export interface ReportComposerProps {
  onSubmitDraft?: (draft: ReportDraft) => void | Promise<void>;
  publishStatus?: PublishStatus;
  publishError?: string | null;
  onRetryPublish?: () => void | Promise<void>;
  onRetake?: () => void;
  /** Injectable compression helper for testing. */
  compressPhoto?: (source: SourceImageInput) => Promise<CompressedPhoto>;
  /** Injectable GPS capture helper for testing. */
  captureLocation?: () => Promise<LocationCaptureResult>;
}

const MAX_DESCRIPTION_LENGTH = 500;
const PIN_STEP_DEG = 0.0005;

function formatKb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ReportComposer({
  onSubmitDraft,
  publishStatus = 'idle',
  publishError = null,
  onRetryPublish,
  onRetake,
  compressPhoto = compressReportPhoto,
  captureLocation = captureGpsLocation,
}: ReportComposerProps) {
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const cameraRef = useRef<CameraView | null>(null);

  const [step, setStep] = useState<ReportStep>('capture');
  const [isProcessingPhoto, setIsProcessingPhoto] = useState(false);
  const [photo, setPhoto] = useState<CompressedPhoto | null>(null);
  const [captureSource, setCaptureSource] = useState<CaptureSource>('camera');
  const [photoCapturedAt, setPhotoCapturedAt] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);

  const [locationLoading, setLocationLoading] = useState(false);
  const [location, setLocation] = useState<CapturedLocation | null>(null);
  const [lowAccuracy, setLowAccuracy] = useState(false);
  const [locationDenied, setLocationDenied] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState(false);
  const [manualLatText, setManualLatText] = useState(VASHI_DEFAULT_COORDS.lat.toFixed(4));
  const [manualLngText, setManualLngText] = useState(VASHI_DEFAULT_COORDS.lng.toFixed(4));

  const [description, setDescription] = useState('');
  const [categoryHint, setCategoryHint] = useState<Category | undefined>(undefined);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSelectedImage = useCallback(
    async (source: SourceImageInput, origin: CaptureSource) => {
      setIsProcessingPhoto(true);
      setPhotoError(null);
      setSubmitError(null);
      try {
        const compressed = await compressPhoto(source);
        setPhoto(compressed);
        setCaptureSource(origin);
        setPhotoCapturedAt(new Date().toISOString());
        setStep('preview');
      } catch (err) {
        setPhotoError(
          err instanceof Error ? err.message : 'Unable to process the selected photo.',
        );
      } finally {
        setIsProcessingPhoto(false);
      }
    },
    [compressPhoto],
  );

  const handleTakePhoto = useCallback(async () => {
    if (!cameraRef.current) {
      setPhotoError('Camera is not ready yet. Please try again.');
      return;
    }
    setIsProcessingPhoto(true);
    setPhotoError(null);
    try {
      const captured = await cameraRef.current.takePictureAsync({
        quality: 0.9,
        exif: false,
      });
      if (!captured?.uri) {
        setPhotoError('No photo was captured. Please try again.');
        setIsProcessingPhoto(false);
        return;
      }
      await handleSelectedImage(
        { uri: captured.uri, width: captured.width, height: captured.height },
        'camera',
      );
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Failed to capture photo.');
      setIsProcessingPhoto(false);
    }
  }, [handleSelectedImage]);

  const handlePickFromGallery = useCallback(async () => {
    setPhotoError(null);
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (permission.status !== 'granted') {
        setPhotoError('Photo library permission is required to choose an image from gallery.');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: false,
        exif: false,
        quality: 1,
      });
      if (result.canceled || !result.assets || result.assets.length === 0) {
        return;
      }
      const asset = result.assets[0];
      if (!asset?.uri) {
        return;
      }
      await handleSelectedImage(
        { uri: asset.uri, width: asset.width, height: asset.height },
        'gallery',
      );
    } catch (err) {
      setPhotoError(err instanceof Error ? err.message : 'Unable to open gallery.');
    }
  }, [handleSelectedImage]);

  const enableManualPin = useCallback(
    (lat: number = VASHI_DEFAULT_COORDS.lat, lng: number = VASHI_DEFAULT_COORDS.lng) => {
    setManualMode(true);
    setManualLatText(lat.toFixed(4));
    setManualLngText(lng.toFixed(4));
    setLocation(buildManualLocation(lat, lng));
    setLowAccuracy(false);
    setLocationError(null);
  }, []);

  const runGpsCapture = useCallback(async () => {
    setLocationLoading(true);
    setLocationError(null);
    setLocationDenied(false);
    setManualMode(false);
    try {
      const result = await captureLocation();
      if (result.status === 'ok') {
        setLocation(result.location);
        setLowAccuracy(result.lowAccuracy);
        setManualMode(false);
      } else if (result.status === 'permission_denied') {
        setLocationDenied(true);
        enableManualPin();
      } else {
        setLocationError(result.message);
        enableManualPin();
      }
    } finally {
      setLocationLoading(false);
    }
  }, [captureLocation, enableManualPin]);

  useEffect(() => {
    if (step === 'details' && !location && !locationLoading && !manualMode) {
      void runGpsCapture();
    }
  }, [step, location, locationLoading, manualMode, runGpsCapture]);

  const handleRetake = () => {
    setPhoto(null);
    setPhotoCapturedAt(null);
    setPhotoError(null);
    setSubmitError(null);
    onRetake?.();
    setStep('capture');
  };

  const handleManualCoordsApply = (latStr: string, lngStr: string) => {
    setManualLatText(latStr);
    setManualLngText(lngStr);
    const parsed = parseCoordinateInput(latStr, lngStr);
    if (parsed.ok) {
      setLocation(buildManualLocation(parsed.lat, parsed.lng));
      setLocationError(null);
    } else {
      setLocationError(parsed.message);
    }
  };

  const handleNudgePin = (dLat: number, dLng: number) => {
    const parsed = parseCoordinateInput(manualLatText, manualLngText);
    const baseLat = parsed.ok ? parsed.lat : VASHI_DEFAULT_COORDS.lat;
    const baseLng = parsed.ok ? parsed.lng : VASHI_DEFAULT_COORDS.lng;
    const nextLat = Math.max(-90, Math.min(90, Number((baseLat + dLat).toFixed(5))));
    const nextLng = Math.max(-180, Math.min(180, Number((baseLng + dLng).toFixed(5))));
    handleManualCoordsApply(nextLat.toFixed(4), nextLng.toFixed(4));
  };

  const handleSubmit = async () => {
    setSubmitError(null);
    if (!photo) {
      setSubmitError('Please capture or choose a photo first.');
      return;
    }
    if (photo.sizeBytes > MAX_UPLOAD_SIZE_BYTES) {
      setSubmitError('Photo exceeds the 2 MB maximum limit. Please retake.');
      return;
    }
    if (!location) {
      setSubmitError('Waiting for location. Retry GPS or use a manual pin.');
      return;
    }
    if (manualMode) {
      const parsed = parseCoordinateInput(manualLatText, manualLngText);
      if (!parsed.ok) {
        setSubmitError(parsed.message);
        return;
      }
    }

    const trimmedDescription = description.trim();
    if (trimmedDescription.length > MAX_DESCRIPTION_LENGTH) {
      setSubmitError(`Description must be ${MAX_DESCRIPTION_LENGTH} characters or fewer.`);
      return;
    }

    const validatedGeo = Geo.safeParse({
      lat: location.lat,
      lng: location.lng,
      ...(location.accuracyM !== undefined ? { accuracyM: location.accuracyM } : {}),
    });
    if (!validatedGeo.success) {
      setSubmitError('Location coordinates are invalid.');
      return;
    }

    const validatedCaptureSource = CaptureSource.parse(captureSource);
    const validatedLocationSource = LocationSource.parse(
      manualMode ? 'manual' : location.locationSource,
    );
    const validatedCategory = categoryHint ? Category.parse(categoryHint) : undefined;

    const draft: ReportDraft = {
      photo,
      captureSource: validatedCaptureSource,
      location: validatedGeo.data,
      locationSource: validatedLocationSource,
      capturedAt: photoCapturedAt ?? location.capturedAt,
      ...(trimmedDescription.length > 0 ? { description: trimmedDescription } : {}),
      ...(validatedCategory ? { categoryHint: validatedCategory } : {}),
    };

    setIsSubmitting(true);
    try {
      await onSubmitDraft?.(draft);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to prepare draft.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (step === 'capture') {
    const granted = cameraPermission?.granted === true;
    const denied = cameraPermission !== null && !granted;

    return (
      <View className="flex-1 bg-slate-950">
        {granted ? (
          <View className="flex-1">
            <CameraView ref={cameraRef} style={{ flex: 1 }} facing="back" />
            <View className="border-t border-slate-800 bg-slate-950 px-6 pb-8 pt-5">
              {photoError ? (
                <View className="mb-3 rounded-lg border border-rose-400/50 bg-rose-950 px-3 py-2">
                  <Text className="text-xs text-rose-100">{photoError}</Text>
                </View>
              ) : null}
              <View className="flex-row items-center justify-between gap-3">
                <Pressable
                  accessibilityRole="button"
                  testID="report-gallery-button"
                  disabled={isProcessingPhoto}
                  onPress={() => void handlePickFromGallery()}
                  className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-3"
                >
                  <Text className="text-sm font-medium text-white">Choose from Gallery</Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  testID="report-shutter-button"
                  disabled={isProcessingPhoto}
                  onPress={() => void handleTakePhoto()}
                  className="items-center justify-center rounded-full border-4 border-white bg-emerald-600 px-6 py-4"
                >
                  {isProcessingPhoto ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text className="text-sm font-bold text-white">Capture</Text>
                  )}
                </Pressable>
              </View>
            </View>
          </View>
        ) : (
          <View className="flex-1 items-center justify-center bg-slate-50 px-6">
            <View className="w-full rounded-2xl border border-slate-200 bg-white p-6">
              <Text className="text-xl font-bold text-slate-900">Report a Civic Issue</Text>
              <Text className="mt-2 text-sm leading-5 text-slate-600">
                {denied
                  ? 'Camera access is currently denied. You can grant camera access or choose an existing photo from your gallery (marked "From gallery").'
                  : 'Capture a live photo of the issue (recommended) or select one from your gallery.'}
              </Text>

              {photoError ? (
                <View className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3">
                  <Text className="text-xs text-rose-700">{photoError}</Text>
                </View>
              ) : null}

              <View className="mt-5 gap-3">
                <Pressable
                  accessibilityRole="button"
                  testID="report-enable-camera-button"
                  disabled={isProcessingPhoto}
                  onPress={() => void requestCameraPermission()}
                  className="items-center rounded-xl bg-emerald-700 px-4 py-3.5"
                >
                  <Text className="text-sm font-semibold text-white">
                    {denied ? 'Allow Camera Access' : 'Enable Camera'}
                  </Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  testID="report-gallery-button"
                  disabled={isProcessingPhoto}
                  onPress={() => void handlePickFromGallery()}
                  className="items-center rounded-xl border border-slate-300 bg-white px-4 py-3.5"
                >
                  {isProcessingPhoto ? (
                    <ActivityIndicator color="#0f172a" />
                  ) : (
                    <Text className="text-sm font-semibold text-slate-800">
                      Choose from Gallery
                    </Text>
                  )}
                </Pressable>
              </View>
            </View>
          </View>
        )}
      </View>
    );
  }

  if (step === 'preview' && photo) {
    return (
      <View className="flex-1 bg-slate-950">
        <View className="flex-1 justify-center bg-black">
          <Image
            source={{ uri: photo.uri }}
            style={{ width: '100%', height: '100%' }}
            resizeMode="contain"
          />
        </View>
        <View className="border-t border-slate-800 bg-white px-6 pb-8 pt-5">
          <View className="mb-4 flex-row flex-wrap items-center gap-2">
            <View className="rounded-full bg-slate-100 px-3 py-1">
              <Text className="text-xs font-medium text-slate-700">
                JPEG · {formatKb(photo.sizeBytes)} · {photo.width}×{photo.height}
              </Text>
            </View>
            {captureSource === 'gallery' ? (
              <View
                testID="report-from-gallery-badge"
                className="rounded-full bg-amber-100 px-3 py-1"
              >
                <Text className="text-xs font-semibold text-amber-900">From gallery</Text>
              </View>
            ) : null}
          </View>

          <View className="flex-row gap-3">
            <Pressable
              accessibilityRole="button"
              testID="report-retake-button"
              onPress={handleRetake}
              className="flex-1 items-center rounded-xl border border-slate-300 bg-white px-4 py-3.5"
            >
              <Text className="text-sm font-semibold text-slate-800">Retake</Text>
            </Pressable>

            <Pressable
              accessibilityRole="button"
              testID="report-next-details-button"
              onPress={() => setStep('details')}
              className="flex-1 items-center rounded-xl bg-emerald-700 px-4 py-3.5"
            >
              <Text className="text-sm font-semibold text-white">Next: Location</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-slate-50"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerClassName="px-5 py-6 gap-5">
        {photo ? (
          <View className="flex-row items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3">
            <Image
              source={{ uri: photo.uri }}
              className="h-20 w-20 rounded-xl bg-slate-200"
              resizeMode="cover"
            />
            <View className="flex-1 gap-1">
              <Text className="text-sm font-semibold text-slate-900">Photo ready</Text>
              <Text className="text-xs text-slate-600">
                {formatKb(photo.sizeBytes)} · {photo.width}×{photo.height} JPEG
              </Text>
              {captureSource === 'gallery' ? (
                <View
                  testID="report-from-gallery-badge"
                  className="self-start rounded-full bg-amber-100 px-2.5 py-0.5"
                >
                  <Text className="text-[11px] font-semibold text-amber-900">From gallery</Text>
                </View>
              ) : null}
            </View>
            <Pressable
              accessibilityRole="button"
              testID="report-retake-button"
              onPress={handleRetake}
              className="rounded-lg border border-slate-300 px-3 py-2"
            >
              <Text className="text-xs font-medium text-slate-700">Retake</Text>
            </Pressable>
          </View>
        ) : null}

        <View className="rounded-2xl border border-slate-200 bg-white p-4">
          <View className="flex-row items-center justify-between">
            <Text className="text-base font-semibold text-slate-900">Issue Location</Text>
            {location && !manualMode && location.accuracyM !== undefined ? (
              <View
                testID="report-accuracy-badge"
                className={`rounded-full px-2.5 py-0.5 ${
                  lowAccuracy ? 'bg-amber-100' : 'bg-emerald-100'
                }`}
              >
                <Text
                  className={`text-xs font-semibold ${
                    lowAccuracy ? 'text-amber-900' : 'text-emerald-800'
                  }`}
                >
                  ±{location.accuracyM}m
                </Text>
              </View>
            ) : null}
          </View>

          {locationLoading ? (
            <View className="mt-3 flex-row items-center gap-2">
              <ActivityIndicator size="small" color="#047857" />
              <Text className="text-xs text-slate-600">Checking GPS accuracy…</Text>
            </View>
          ) : null}

          {!manualMode && location && !locationLoading ? (
            <View className="mt-2 gap-2">
              <Text className="text-xs text-slate-600">
                GPS: {location.lat.toFixed(5)}, {location.lng.toFixed(5)}
              </Text>
              {lowAccuracy ? (
                <View
                  testID="report-low-accuracy-warning"
                  className="rounded-xl border border-amber-200 bg-amber-50 p-3"
                >
                  <Text className="text-xs leading-4 text-amber-900">
                    GPS accuracy is ±{location.accuracyM}m (above {MAX_PREFERRED_ACCURACY_M}m).
                    Move to open sky and retry GPS, or place a manual pin.
                  </Text>
                  <View className="mt-2.5 flex-row gap-2">
                    <Pressable
                      accessibilityRole="button"
                      testID="report-retry-gps-button"
                      onPress={() => void runGpsCapture()}
                      className="rounded-lg bg-amber-700 px-3 py-2"
                    >
                      <Text className="text-xs font-semibold text-white">Retry GPS</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      testID="report-use-manual-pin-button"
                      onPress={() => enableManualPin(location.lat, location.lng)}
                      className="rounded-lg border border-amber-300 bg-white px-3 py-2"
                    >
                      <Text className="text-xs font-semibold text-amber-900">Use Manual Pin</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <View className="flex-row gap-3 pt-1">
                  <Pressable
                    accessibilityRole="button"
                    testID="report-retry-gps-button"
                    onPress={() => void runGpsCapture()}
                  >
                    <Text className="text-xs font-medium text-emerald-700">Refresh GPS</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    testID="report-use-manual-pin-button"
                    onPress={() => enableManualPin(location.lat, location.lng)}
                  >
                    <Text className="text-xs font-medium text-slate-600">Adjust pin manually</Text>
                  </Pressable>
                </View>
              )}
            </View>
          ) : null}

          {manualMode ? (
            <View testID="report-manual-pin-panel" className="mt-3 gap-3">
              <View className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                <Text className="text-xs leading-4 text-amber-900">
                  {locationDenied
                    ? 'Location permission was denied. Place a manual pin below. Manual pins require community verification.'
                    : 'Manual pin selected. Manual pins require community verification.'}
                </Text>
              </View>

              <View className="flex-row gap-3">
                <View className="flex-1">
                  <Text className="mb-1 text-xs font-medium text-slate-700">Latitude</Text>
                  <TextInput
                    testID="report-manual-lat-input"
                    value={manualLatText}
                    onChangeText={(text) => handleManualCoordsApply(text, manualLngText)}
                    keyboardType="numeric"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  />
                </View>
                <View className="flex-1">
                  <Text className="mb-1 text-xs font-medium text-slate-700">Longitude</Text>
                  <TextInput
                    testID="report-manual-lng-input"
                    value={manualLngText}
                    onChangeText={(text) => handleManualCoordsApply(manualLatText, text)}
                    keyboardType="numeric"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
                  />
                </View>
              </View>

              <View className="flex-row flex-wrap gap-2">
                <Pressable
                  accessibilityRole="button"
                  onPress={() => handleNudgePin(PIN_STEP_DEG, 0)}
                  className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5"
                >
                  <Text className="text-xs text-slate-700">N</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => handleNudgePin(-PIN_STEP_DEG, 0)}
                  className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5"
                >
                  <Text className="text-xs text-slate-700">S</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => handleNudgePin(0, PIN_STEP_DEG)}
                  className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5"
                >
                  <Text className="text-xs text-slate-700">E</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => handleNudgePin(0, -PIN_STEP_DEG)}
                  className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5"
                >
                  <Text className="text-xs text-slate-700">W</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  testID="report-retry-gps-button"
                  onPress={() => void runGpsCapture()}
                  className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5"
                >
                  <Text className="text-xs font-medium text-emerald-800">Retry GPS</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {locationError ? (
            <Text className="mt-2 text-xs text-rose-700">{locationError}</Text>
          ) : null}
        </View>

        <View className="rounded-2xl border border-slate-200 bg-white p-4">
          <View className="mb-1.5 flex-row items-center justify-between">
            <Text className="text-base font-semibold text-slate-900">Description (optional)</Text>
            <Text testID="report-description-counter" className="text-xs text-slate-500">
              {description.length}/{MAX_DESCRIPTION_LENGTH}
            </Text>
          </View>
          <TextInput
            testID="report-description-input"
            value={description}
            onChangeText={(text) => setDescription(text.slice(0, MAX_DESCRIPTION_LENGTH))}
            multiline
            maxLength={MAX_DESCRIPTION_LENGTH}
            placeholder="Briefly describe the hazard or landmark nearby"
            className="min-h-[88px] rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm text-slate-900"
            textAlignVertical="top"
          />
        </View>

        <View className="rounded-2xl border border-slate-200 bg-white p-4">
          <Text className="mb-2 text-base font-semibold text-slate-900">
            Category Hint (optional)
          </Text>
          <View className="flex-row flex-wrap gap-2">
            {Category.options.map((cat) => {
              const selected = categoryHint === cat;
              return (
                <Pressable
                  key={cat}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  testID={`report-category-${cat}`}
                  onPress={() => setCategoryHint((prev) => (prev === cat ? undefined : cat))}
                  className={`rounded-full border px-3 py-1.5 ${
                    selected
                      ? 'border-emerald-700 bg-emerald-700'
                      : 'border-slate-300 bg-white'
                  }`}
                >
                  <Text
                    className={`text-xs font-medium ${
                      selected ? 'text-white' : 'text-slate-700'
                    }`}
                  >
                    {CATEGORY_LABELS[cat]}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {submitError || publishError ? (
          <View
            testID="report-publish-error"
            className="rounded-xl border border-rose-200 bg-rose-50 p-3"
          >
            <Text className="text-xs leading-4 text-rose-700">{submitError ?? publishError}</Text>
            {publishStatus === 'failed' && onRetryPublish ? (
              <Pressable
                accessibilityRole="button"
                testID="report-retry-publish-button"
                onPress={() => void onRetryPublish()}
                className="mt-2.5 self-start rounded-lg bg-rose-700 px-3 py-2"
              >
                <Text className="text-xs font-semibold text-white">Retry Publish</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {(() => {
          const isPublishing =
            isSubmitting ||
            publishStatus === 'signing' ||
            publishStatus === 'uploading' ||
            publishStatus === 'creating';
          const progressLabel =
            publishStatus === 'signing' ||
            publishStatus === 'uploading' ||
            publishStatus === 'creating'
              ? PUBLISH_STATUS_LABELS[publishStatus]
              : 'Publish Report';

          return (
            <Pressable
              accessibilityRole="button"
              testID="report-submit-draft-button"
              disabled={isPublishing || locationLoading}
              onPress={() => void handleSubmit()}
              className={`mb-6 flex-row items-center justify-center gap-2 rounded-xl px-4 py-4 ${
                isPublishing || locationLoading ? 'bg-emerald-700/70' : 'bg-emerald-700'
              }`}
            >
              {isPublishing ? <ActivityIndicator color="#ffffff" /> : null}
              <Text className="text-sm font-semibold text-white">{progressLabel}</Text>
            </Pressable>
          );
        })()}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
