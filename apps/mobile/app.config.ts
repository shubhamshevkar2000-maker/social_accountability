import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: 'CivicPulse',
  slug: 'civicpulse',
  scheme: 'civicpulse',
  version: '1.0.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  platforms: ['android', 'ios'],
  android: {
    package: 'com.civicpulse.app',
  },
  ios: {
    bundleIdentifier: 'com.civicpulse.app',
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
    'expo-web-browser',
    [
      'expo-camera',
      {
        cameraPermission:
          'CivicPulse uses your camera only when you capture a photo of a civic issue to report.',
      },
    ],
    [
      'expo-image-picker',
      {
        photosPermission:
          'CivicPulse accesses your photo library only when you choose an existing issue photo to upload.',
      },
    ],
    [
      'expo-location',
      {
        locationWhenInUsePermission:
          'CivicPulse uses your location while reporting to pin the civic issue on the ward map.',
      },
    ],
    [
      'expo-notifications',
      {
        color: '#047857',
      },
    ],
  ],
  experiments: {
    typedRoutes: true,
  },
};

export default config;
