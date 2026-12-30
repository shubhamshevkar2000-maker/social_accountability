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
  plugins: ['expo-router', 'expo-secure-store', 'expo-web-browser'],
  experiments: {
    typedRoutes: true,
  },
};

export default config;
