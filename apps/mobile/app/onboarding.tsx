import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ConsentCheckbox } from '../src/components/ConsentCheckbox';
import { useAuthStore } from '../src/stores/auth';

/**
 * Onboarding screen (FR-001, docs/01 §2.1):
 * - Independent platform disclaimer + 112 emergency warning
 * - Explicit 18+ declaration & privacy consent (linked to privacy/terms notice placeholder)
 * - ZERO camera or location permission prompts during onboarding
 * - Supports browsing signed out or proceeding to sign in
 */
export default function OnboardingScreen() {
  const [consentChecked, setConsentChecked] = useState(false);
  const [showPrivacyInfo, setShowPrivacyInfo] = useState(false);
  const markOnboardingSeen = useAuthStore((s) => s.markOnboardingSeen);

  const handleBrowseSignedOut = async () => {
    await markOnboardingSeen();
    router.replace('/(tabs)');
  };

  const handleProceedToSignIn = async () => {
    if (!consentChecked) {
      return;
    }
    await markOnboardingSeen();
    router.push({ pathname: '/auth', params: { consented: '1' } });
  };

  return (
    <SafeAreaView className="flex-1 bg-slate-50">
      <ScrollView contentContainerClassName="flex-grow justify-between px-6 py-8">
        <View>
          <Text className="text-sm font-semibold uppercase tracking-wider text-emerald-700">
            CivicPulse
          </Text>
          <Text className="mt-2 text-3xl font-bold text-slate-900">
            Report local civic issues clearly and transparently.
          </Text>
          <Text className="mt-3 text-base leading-6 text-slate-600">
            CivicPulse is an <Text className="font-semibold text-slate-900">independent civic platform</Text>{' '}
            for sharing neighbourhood problems such as potholes, garbage dumps, broken
            streetlights, and water leaks. It is not an official municipal portal.
          </Text>

          <View className="mt-6 rounded-xl border border-amber-300 bg-amber-50 p-4">
            <Text className="text-sm font-bold text-amber-900">
              Not an emergency service — dial 112 for emergencies
            </Text>
            <Text className="mt-1 text-xs leading-5 text-amber-800">
              For immediate danger to life, fire, live electrical hazards, or medical emergencies,
              always contact emergency services directly by calling 112.
            </Text>
          </View>

          <Text className="mt-6 text-xs leading-5 text-slate-500">
            Camera and location access will only be requested later when you choose to capture a
            report or view nearby issues.
          </Text>
        </View>

        <View className="mt-8 gap-3">
          <ConsentCheckbox
            checked={consentChecked}
            onToggle={() => setConsentChecked((prev) => !prev)}
          />

          <Pressable
            accessibilityRole="button"
            onPress={() => setShowPrivacyInfo((prev) => !prev)}
            className="self-start py-1"
          >
            <Text className="text-xs font-medium text-emerald-700 underline">
              {showPrivacyInfo ? 'Hide Privacy & Terms Summary' : 'Read Privacy Notice & Terms'}
            </Text>
          </Pressable>

          {showPrivacyInfo ? (
            <View className="rounded-lg border border-slate-200 bg-white p-3">
              <Text className="text-xs leading-5 text-slate-600">
                Full Privacy Notice &amp; Terms pages are published before public pilot launch
                (TASK-035). Your email and identity are never shown publicly; only your optional
                display name (default &quot;Resident&quot;) appears on reports.
              </Text>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !consentChecked }}
            testID="onboarding-signin-button"
            disabled={!consentChecked}
            onPress={() => void handleProceedToSignIn()}
            className={`mt-2 items-center rounded-xl px-4 py-3.5 ${
              consentChecked ? 'bg-emerald-700' : 'bg-slate-300'
            }`}
          >
            <Text className="text-sm font-semibold text-white">Sign In / Create Account</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            testID="onboarding-browse-button"
            onPress={() => void handleBrowseSignedOut()}
            className="items-center rounded-xl border border-slate-300 bg-white px-4 py-3.5"
          >
            <Text className="text-sm font-semibold text-slate-800">
              Browse Nearby Without Signing In
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
