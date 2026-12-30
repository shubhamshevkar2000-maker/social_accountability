import type { MeRes, PatchMeReq } from '@civicpulse/shared';
import type { Session } from '@supabase/supabase-js';
import { create } from 'zustand';
import { createApiClient } from '../lib/api';
import { CONSENT_VERSION } from '../lib/env';
import { getSupabaseClient, secureStoreAdapter } from '../lib/supabase';

const ONBOARDING_SEEN_KEY = 'civicpulse.onboardingSeen';

export interface AuthState {
  session: Session | null;
  profile: MeRes | null;
  hasSeenOnboarding: boolean;
  isHydrated: boolean;
  isLoading: boolean;
  error: string | null;
  hydrate: () => Promise<void>;
  markOnboardingSeen: () => Promise<void>;
  setSession: (session: Session | null) => Promise<void>;
  refreshProfile: () => Promise<MeRes | null>;
  acceptConsent: (version?: string) => Promise<MeRes>;
  updateProfile: (patch: PatchMeReq) => Promise<MeRes>;
  signOut: () => Promise<void>;
  clearError: () => void;
  hasAcceptedConsent: () => boolean;
}

export const mobileApi = createApiClient({
  getAccessToken: () => useAuthStore.getState().session?.access_token ?? null,
});

const inFlightProfileLoads = new Map<string, Promise<MeRes | null>>();

export const useAuthStore = create<AuthState>((set, get) => ({
  session: null,
  profile: null,
  hasSeenOnboarding: false,
  isHydrated: false,
  isLoading: false,
  error: null,

  hydrate: async () => {
    set({ isLoading: true, error: null });
    try {
      const seenRaw = await secureStoreAdapter.getItem(ONBOARDING_SEEN_KEY);
      const hasSeenOnboarding = seenRaw === 'true';
      const supabase = getSupabaseClient();
      const { data } = await supabase.auth.getSession();
      const session = data.session ?? null;

      set({ session, hasSeenOnboarding });

      if (session) {
        await get().refreshProfile();
      } else {
        set({ profile: null });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to initialize session';
      set({ error: message });
    } finally {
      set({ isHydrated: true, isLoading: false });
    }
  },

  markOnboardingSeen: async () => {
    await secureStoreAdapter.setItem(ONBOARDING_SEEN_KEY, 'true');
    set({ hasSeenOnboarding: true });
  },

  setSession: async (session) => {
    set({ session, error: null });
    if (!session) {
      set({ profile: null, isLoading: false });
      return;
    }
    await get().refreshProfile();
  },

  refreshProfile: async () => {
    const accessToken = get().session?.access_token;
    if (!accessToken) {
      set({ profile: null });
      return null;
    }

    const existing = inFlightProfileLoads.get(accessToken);
    if (existing) {
      return existing;
    }

    const loadPromise = (async (): Promise<MeRes | null> => {
      set({ isLoading: true, error: null });
      try {
        const profile = await mobileApi.getMe(accessToken);
        if (get().session?.access_token === accessToken) {
          set({ profile });
        }
        return profile;
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to load profile';
        if (get().session?.access_token === accessToken) {
          set({ profile: null, error: message });
        }
        return null;
      } finally {
        inFlightProfileLoads.delete(accessToken);
        if (get().session?.access_token === accessToken) {
          set({ isLoading: false });
        }
      }
    })();

    inFlightProfileLoads.set(accessToken, loadPromise);
    return loadPromise;
  },

  acceptConsent: async (version = CONSENT_VERSION) => {
    return get().updateProfile({ consentVersion: version });
  },

  updateProfile: async (patch) => {
    const accessToken = get().session?.access_token ?? null;
    set({ isLoading: true, error: null });
    try {
      const profile = await mobileApi.patchMe(patch, accessToken);
      set({ profile });
      return profile;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to update profile';
      set({ error: message });
      throw err;
    } finally {
      set({ isLoading: false });
    }
  },

  signOut: async () => {
    set({ isLoading: true, error: null });
    try {
      await getSupabaseClient().auth.signOut();
    } finally {
      set({ session: null, profile: null, isLoading: false });
    }
  },

  clearError: () => set({ error: null }),

  hasAcceptedConsent: () => get().profile?.consentAcceptedAt !== null && get().profile !== null,
}));
