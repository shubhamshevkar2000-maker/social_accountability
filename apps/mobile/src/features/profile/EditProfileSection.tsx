import { PatchMeReq } from '@civicpulse/shared';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';
import { useAuthStore } from '../../stores/auth';

const LOCALE_OPTIONS = [
  { code: 'en', label: 'English' },
  { code: 'mr', label: 'Marathi' },
  { code: 'hi', label: 'Hindi' },
] as const;

export function EditProfileSection() {
  const profile = useAuthStore((s) => s.profile);
  const updateProfile = useAuthStore((s) => s.updateProfile);

  const [displayName, setDisplayName] = useState(profile?.displayName ?? '');
  const [locale, setLocale] = useState(profile?.locale ?? 'en');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(profile?.displayName ?? '');
    setLocale(profile?.locale ?? 'en');
  }, [profile?.displayName, profile?.locale]);

  const handleSave = async () => {
    setError(null);
    setSuccess(null);

    const trimmedName = displayName.trim();
    if (trimmedName.length === 0) {
      setError('Display name cannot be empty.');
      return;
    }
    if (trimmedName.length > 40) {
      setError('Display name must be 40 characters or fewer.');
      return;
    }

    const parsed = PatchMeReq.safeParse({
      displayName: trimmedName,
      locale,
    });
    if (!parsed.success) {
      setError('Please enter a valid display name (1–40 characters).');
      return;
    }

    setSaving(true);
    try {
      await updateProfile(parsed.data);
      setSuccess('Profile saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <View className="gap-3 rounded-2xl border border-slate-200 bg-white p-5">
      <Text className="text-sm font-semibold text-slate-900">Edit Profile</Text>

      <View>
        <View className="mb-1 flex-row items-center justify-between">
          <Text className="text-xs font-medium text-slate-700">Display Name</Text>
          <Text className="text-[11px] text-slate-400">{displayName.length}/40</Text>
        </View>
        <TextInput
          testID="profile-display-name-input"
          value={displayName}
          onChangeText={(text) => {
            setDisplayName(text);
            setSuccess(null);
          }}
          placeholder="Your public display name"
          className="rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900"
        />
      </View>

      <View>
        <Text className="mb-1.5 text-xs font-medium text-slate-700">Language</Text>
        <View className="flex-row gap-2">
          {LOCALE_OPTIONS.map((opt) => {
            const active = locale === opt.code;
            return (
              <Pressable
                key={opt.code}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                testID={`profile-locale-${opt.code}`}
                onPress={() => {
                  setLocale(opt.code);
                  setSuccess(null);
                }}
                className={`flex-1 items-center rounded-xl border py-2 ${
                  active ? 'border-emerald-700 bg-emerald-700' : 'border-slate-300 bg-white'
                }`}
              >
                <Text className={`text-xs font-semibold ${active ? 'text-white' : 'text-slate-700'}`}>
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {error ? (
        <View
          testID="profile-edit-error"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2"
        >
          <Text className="text-xs text-rose-700">{error}</Text>
        </View>
      ) : null}

      {success ? (
        <View
          testID="profile-edit-success"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2"
        >
          <Text className="text-xs text-emerald-800">{success}</Text>
        </View>
      ) : null}

      <Pressable
        accessibilityRole="button"
        testID="profile-save-button"
        disabled={saving}
        onPress={() => void handleSave()}
        className="items-center rounded-xl bg-emerald-700 px-4 py-3"
      >
        {saving ? (
          <ActivityIndicator color="#ffffff" />
        ) : (
          <Text className="text-sm font-semibold text-white">Save Profile</Text>
        )}
      </Pressable>
    </View>
  );
}
