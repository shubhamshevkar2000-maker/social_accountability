import { makeRedirectUri } from 'expo-auth-session';
import { router, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ConsentCheckbox } from '../src/components/ConsentCheckbox';
import { CONSENT_VERSION } from '../src/lib/env';
import { getSupabaseClient } from '../src/lib/supabase';
import { useAuthStore } from '../src/stores/auth';

WebBrowser.maybeCompleteAuthSession();

type AuthStep = 'entry' | 'otp' | 'consent';

export default function AuthScreen() {
  const params = useLocalSearchParams<{ consented?: string }>();
  const [step, setStep] = useState<AuthStep>('entry');
  const [email, setEmail] = useState('');
  const [otp, setOtp] = useState('');
  const [consentChecked, setConsentChecked] = useState(params.consented === '1');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const setSession = useAuthStore((s) => s.setSession);
  const acceptConsent = useAuthStore((s) => s.acceptConsent);

  const completePostSignIn = async () => {
    const { profile, error: storeError } = useAuthStore.getState();
    if (!profile) {
      setLocalError(
        storeError ?? 'Signed in, but could not load your profile. Please retry.',
      );
      return;
    }

    if (profile.consentAcceptedAt === null) {
      if (params.consented === '1') {
        await acceptConsent(CONSENT_VERSION);
        router.replace('/(tabs)');
        return;
      }
      setStep('consent');
      return;
    }

    router.replace('/(tabs)');
  };

  const handleRequestOtp = async () => {
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setLocalError('Please enter a valid email address.');
      return;
    }

    setBusy(true);
    setLocalError(null);
    setMessage(null);
    try {
      const { error } = await getSupabaseClient().auth.signInWithOtp({
        email: trimmedEmail,
      });
      if (error) {
        setLocalError(error.message);
        return;
      }
      setStep('otp');
      setMessage('A 6-digit verification code has been sent to your email.');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to send verification code.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyOtp = async () => {
    const trimmedEmail = email.trim().toLowerCase();
    const trimmedOtp = otp.trim();
    if (!/^\d{6}$/.test(trimmedOtp)) {
      setLocalError('Enter the 6-digit code from your email.');
      return;
    }

    setBusy(true);
    setLocalError(null);
    setMessage(null);
    try {
      const { data, error } = await getSupabaseClient().auth.verifyOtp({
        email: trimmedEmail,
        token: trimmedOtp,
        type: 'email',
      });
      if (error || !data.session) {
        setLocalError(error?.message ?? 'Invalid verification code.');
        return;
      }
      await setSession(data.session);
      await completePostSignIn();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setLocalError(null);
    setMessage(null);
    try {
      const redirectTo = makeRedirectUri({
        scheme: 'civicpulse',
        path: 'auth/callback',
      });
      const supabase = getSupabaseClient();
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          skipBrowserRedirect: true,
        },
      });
      if (error || !data.url) {
        setLocalError(error?.message ?? 'Unable to start Google sign-in.');
        return;
      }

      const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
      if (result.type !== 'success') {
        return;
      }

      const { data: sessionData, error: codeError } =
        await supabase.auth.exchangeCodeForSession(result.url);
      if (codeError || !sessionData.session) {
        setLocalError(codeError?.message ?? 'Google sign-in could not be completed.');
        return;
      }
      await setSession(sessionData.session);
      await completePostSignIn();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveConsent = async () => {
    if (!consentChecked) {
      setLocalError('Please confirm the 18+ and privacy consent checkbox to continue.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      await acceptConsent(CONSENT_VERSION);
      router.replace('/(tabs)');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to record consent.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView className="flex-1 bg-slate-50">
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerClassName="flex-grow justify-center px-6 py-8">
          <View className="rounded-2xl border border-slate-200 bg-white p-6">
            <Text className="text-2xl font-bold text-slate-900">
              {step === 'consent' ? 'Confirm Eligibility & Consent' : 'Sign In to CivicPulse'}
            </Text>

            {message ? (
              <View className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                <Text className="text-xs text-emerald-800">{message}</Text>
              </View>
            ) : null}

            {localError ? (
              <View className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3">
                <Text className="text-xs text-rose-700">{localError}</Text>
              </View>
            ) : null}

            {step === 'entry' ? (
              <View className="mt-5 gap-4">
                <View>
                  <Text className="mb-1.5 text-sm font-medium text-slate-700">Email address</Text>
                  <TextInput
                    testID="auth-email-input"
                    value={email}
                    onChangeText={setEmail}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    placeholder="you@example.com"
                    className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900"
                  />
                </View>

                <Pressable
                  accessibilityRole="button"
                  testID="auth-send-otp-button"
                  disabled={busy}
                  onPress={() => void handleRequestOtp()}
                  className="items-center rounded-xl bg-emerald-700 px-4 py-3.5"
                >
                  {busy ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text className="text-sm font-semibold text-white">Send 6-Digit Code</Text>
                  )}
                </Pressable>

                <View className="flex-row items-center gap-3 py-1">
                  <View className="h-px flex-1 bg-slate-200" />
                  <Text className="text-xs text-slate-400">OR</Text>
                  <View className="h-px flex-1 bg-slate-200" />
                </View>

                <Pressable
                  accessibilityRole="button"
                  testID="auth-google-button"
                  disabled={busy}
                  onPress={() => void handleGoogleSignIn()}
                  className="items-center rounded-xl border border-slate-300 bg-white px-4 py-3.5"
                >
                  <Text className="text-sm font-semibold text-slate-800">Continue with Google</Text>
                </Pressable>
              </View>
            ) : null}

            {step === 'otp' ? (
              <View className="mt-5 gap-4">
                <Text className="text-sm text-slate-600">
                  Enter the 6-digit code sent to <Text className="font-semibold">{email.trim()}</Text>.
                </Text>
                <TextInput
                  testID="auth-otp-input"
                  value={otp}
                  onChangeText={setOtp}
                  keyboardType="number-pad"
                  maxLength={6}
                  placeholder="123456"
                  className="rounded-xl border border-slate-300 bg-white px-4 py-3 text-center text-xl tracking-widest text-slate-900"
                />

                <Pressable
                  accessibilityRole="button"
                  testID="auth-verify-otp-button"
                  disabled={busy}
                  onPress={() => void handleVerifyOtp()}
                  className="items-center rounded-xl bg-emerald-700 px-4 py-3.5"
                >
                  {busy ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text className="text-sm font-semibold text-white">Verify &amp; Continue</Text>
                  )}
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  onPress={() => setStep('entry')}
                  className="items-center py-2"
                >
                  <Text className="text-xs font-medium text-slate-600">Use a different email</Text>
                </Pressable>
              </View>
            ) : null}

            {step === 'consent' ? (
              <View className="mt-5 gap-4">
                <Text className="text-sm leading-5 text-slate-600">
                  Before submitting reports or reacting, please confirm you are 18+ and accept our
                  privacy notice.
                </Text>
                <ConsentCheckbox
                  checked={consentChecked}
                  onToggle={() => setConsentChecked((prev) => !prev)}
                  testID="auth-consent-checkbox"
                />
                <Pressable
                  accessibilityRole="button"
                  testID="auth-save-consent-button"
                  disabled={busy || !consentChecked}
                  onPress={() => void handleSaveConsent()}
                  className={`items-center rounded-xl px-4 py-3.5 ${
                    consentChecked ? 'bg-emerald-700' : 'bg-slate-300'
                  }`}
                >
                  {busy ? (
                    <ActivityIndicator color="#ffffff" />
                  ) : (
                    <Text className="text-sm font-semibold text-white">Accept &amp; Enter App</Text>
                  )}
                </Pressable>
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              onPress={() => router.replace('/(tabs)')}
              className="mt-4 items-center py-2"
            >
              <Text className="text-xs font-medium text-slate-500">
                Continue browsing without signing in
              </Text>
            </Pressable>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
