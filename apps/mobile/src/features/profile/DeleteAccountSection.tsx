import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import type { CivicPulseApiClient } from '../../lib/api';
import { getSupabaseClient } from '../../lib/supabase';
import { mobileApi, useAuthStore } from '../../stores/auth';
import { resetPushRegistrationCache } from '../notifications';

export interface DeleteAccountSectionProps {
  api?: CivicPulseApiClient;
}

export function DeleteAccountSection({ api = mobileApi }: DeleteAccountSectionProps) {
  const queryClient = useQueryClient();
  const session = useAuthStore((s) => s.session);

  const [expanded, setExpanded] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canConfirm = confirmText.trim().toUpperCase() === 'DELETE';

  const handleDelete = async () => {
    const accessToken = session?.access_token;
    if (!accessToken || !canConfirm) {
      return;
    }

    setDeleting(true);
    setError(null);
    try {
      await api.deleteMe(accessToken);

      try {
        await getSupabaseClient().auth.signOut({ scope: 'local' });
      } catch {
        // User is already deleted server-side; ignore local sign-out transport errors.
      }

      resetPushRegistrationCache();
      queryClient.clear();
      useAuthStore.setState({
        session: null,
        profile: null,
        isLoading: false,
        error: null,
      });
      router.replace('/onboarding');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete account. Please try again.');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <View className="gap-3 rounded-2xl border border-rose-200 bg-white p-5">
      <Text className="text-sm font-semibold text-rose-800">Danger Zone</Text>
      <Text className="text-xs leading-4 text-slate-600">
        Your account, personal details, and push tokens will be permanently deleted. Reports you
        submitted will remain public anonymously.
      </Text>

      {!expanded ? (
        <Pressable
          accessibilityRole="button"
          testID="profile-delete-open-button"
          onPress={() => {
            setExpanded(true);
            setError(null);
          }}
          className="items-center rounded-xl border border-rose-300 bg-rose-50 px-4 py-3"
        >
          <Text className="text-sm font-semibold text-rose-700">Delete Account</Text>
        </Pressable>
      ) : (
        <View testID="profile-delete-confirm-panel" className="gap-3">
          <Text className="text-xs font-medium text-rose-900">
            Type <Text className="font-bold">DELETE</Text> below to permanently delete your account:
          </Text>
          <TextInput
            testID="profile-delete-confirm-input"
            value={confirmText}
            onChangeText={setConfirmText}
            autoCapitalize="characters"
            autoCorrect={false}
            placeholder="DELETE"
            className="rounded-xl border border-rose-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
          />

          {error ? (
            <View
              testID="profile-delete-error"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2"
            >
              <Text className="text-xs text-rose-700">{error}</Text>
            </View>
          ) : null}

          <View className="flex-row gap-2">
            <Pressable
              accessibilityRole="button"
              testID="profile-delete-cancel-button"
              disabled={deleting}
              onPress={() => {
                setExpanded(false);
                setConfirmText('');
                setError(null);
              }}
              className="flex-1 items-center rounded-xl border border-slate-300 bg-white py-3"
            >
              <Text className="text-xs font-semibold text-slate-700">Cancel</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              testID="profile-delete-confirm-button"
              disabled={!canConfirm || deleting}
              onPress={() => void handleDelete()}
              className={`flex-1 items-center rounded-xl py-3 ${
                canConfirm && !deleting ? 'bg-rose-700' : 'bg-rose-300'
              }`}
            >
              {deleting ? (
                <ActivityIndicator color="#ffffff" />
              ) : (
                <Text className="text-xs font-semibold text-white">Permanently Delete</Text>
              )}
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}
