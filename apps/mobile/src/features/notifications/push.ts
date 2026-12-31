import type { PushPlatform } from '@civicpulse/shared';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { CivicPulseApiClient } from '../../lib/api';
import { mobileApi } from '../../stores/auth';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EXPO_GO_UNSUPPORTED_REASON =
  'Remote push notifications require a development or production build (not Expo Go).';
const GENERIC_PUSH_ERROR = 'Unable to enable push alerts right now. Please try again.';

export type PushRegistrationStatus =
  | 'idle'
  | 'registered'
  | 'already_registered'
  | 'denied'
  | 'unsupported_in_expo_go'
  | 'error';

export type PushRegistrationResult =
  | { status: 'registered'; token: string; platform: PushPlatform }
  | { status: 'already_registered'; token: string; platform: PushPlatform }
  | { status: 'denied'; canAskAgain: boolean }
  | { status: 'unsupported_in_expo_go'; reason: string }
  | { status: 'error'; message: string };

export interface PushRegistrationDeps {
  api?: CivicPulseApiClient;
  platform?: string;
  isExpoGo?: boolean;
  projectId?: string | null;
  getPermissionsAsync?: () => Promise<{ status: string; canAskAgain?: boolean }>;
  requestPermissionsAsync?: () => Promise<{ status: string; canAskAgain?: boolean }>;
  setupAndroidChannelAsync?: () => Promise<void>;
  getExpoPushTokenAsync?: (projectId?: string) => Promise<{ data: string }>;
}

const registeredBySession = new Map<string, string>();

/** Clears deduplication cache (used on sign-out, account deletion, and tests). */
export function resetPushRegistrationCache(): void {
  registeredBySession.clear();
}

/** Extracts and validates a UUID `issueId` from a notification payload. */
export function extractIssueIdFromNotificationData(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || !('issueId' in data)) {
    return null;
  }
  const raw = (data as { issueId: unknown }).issueId;
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

function detectExpoGo(): boolean {
  try {
    if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) {
      return true;
    }
    const legacyOwnership = (Constants as unknown as { appOwnership?: string | null }).appOwnership;
    return legacyOwnership === 'expo';
  } catch {
    return false;
  }
}

function resolveEasProjectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  if (typeof extra?.eas?.projectId === 'string' && extra.eas.projectId.length > 0) {
    return extra.eas.projectId;
  }
  const easConfig = (Constants as unknown as { easConfig?: { projectId?: string } }).easConfig;
  if (typeof easConfig?.projectId === 'string' && easConfig.projectId.length > 0) {
    return easConfig.projectId;
  }
  return null;
}

function isUnsupportedEnvironmentError(message: string): boolean {
  return /expo go|projectid|project id|not supported in expo go|remote notifications|exponotificationchannelmanager|nullpointerexception/i.test(
    message,
  );
}

function mapPushError(err: unknown): PushRegistrationResult {
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (isUnsupportedEnvironmentError(rawMessage)) {
    return {
      status: 'unsupported_in_expo_go',
      reason: EXPO_GO_UNSUPPORTED_REASON,
    };
  }
  return {
    status: 'error',
    message: GENERIC_PUSH_ERROR,
  };
}

/**
 * Registers the device for Expo Push notifications (API-017) ONLY when explicitly triggered
 * from Profile or post-report confirmation — never during onboarding.
 */
export async function registerForPushNotificationsAsync(
  accessToken: string,
  deps: PushRegistrationDeps = {},
): Promise<PushRegistrationResult> {
  const api = deps.api ?? mobileApi;
  const rawPlatform = deps.platform ?? Platform.OS;
  if (rawPlatform !== 'android' && rawPlatform !== 'ios') {
    return {
      status: 'unsupported_in_expo_go',
      reason: 'Push notifications are supported on Android and iOS devices only.',
    };
  }
  const platform: PushPlatform = rawPlatform;

  // Detect Expo Go BEFORE calling any native notification module (prevents Android channel NPE).
  const isExpoGo = deps.isExpoGo ?? detectExpoGo();
  if (isExpoGo) {
    return {
      status: 'unsupported_in_expo_go',
      reason: EXPO_GO_UNSUPPORTED_REASON,
    };
  }

  const projectId = deps.projectId !== undefined ? deps.projectId : resolveEasProjectId();

  const setupAndroidChannel =
    deps.setupAndroidChannelAsync ??
    (async () => {
      if (platform !== 'android') {
        return;
      }
      const importance =
        typeof Notifications.AndroidImportance?.DEFAULT === 'number'
          ? Notifications.AndroidImportance.DEFAULT
          : 3;
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Default',
        importance,
      });
    });

  const getPermissions =
    deps.getPermissionsAsync ?? (() => Notifications.getPermissionsAsync());
  const requestPermissions =
    deps.requestPermissionsAsync ?? (() => Notifications.requestPermissionsAsync());
  const getToken =
    deps.getExpoPushTokenAsync ??
    ((resolvedProjectId?: string) =>
      Notifications.getExpoPushTokenAsync(
        resolvedProjectId ? { projectId: resolvedProjectId } : undefined,
      ));

  try {
    try {
      await setupAndroidChannel();
    } catch (channelErr) {
      return mapPushError(channelErr);
    }

    let permission = await getPermissions();
    if (permission.status !== 'granted') {
      permission = await requestPermissions();
    }
    if (permission.status !== 'granted') {
      return {
        status: 'denied',
        canAskAgain: permission.canAskAgain ?? false,
      };
    }

    let tokenResponse: { data: string };
    try {
      tokenResponse = await getToken(projectId ?? undefined);
    } catch (tokenErr) {
      return mapPushError(tokenErr);
    }

    const token = typeof tokenResponse?.data === 'string' ? tokenResponse.data.trim() : '';
    if (token.length < 10) {
      return {
        status: 'error',
        message: 'Received an invalid push notification token.',
      };
    }

    const existing = registeredBySession.get(accessToken);
    if (existing === token) {
      return { status: 'already_registered', token, platform };
    }

    await api.registerPushToken({ token, platform }, accessToken);
    registeredBySession.set(accessToken, token);
    return { status: 'registered', token, platform };
  } catch (err) {
    return mapPushError(err);
  }
}
