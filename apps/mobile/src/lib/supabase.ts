import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { getPublicConfig } from './env';

const memoryFallback = new Map<string, string>();

/** Encrypted storage adapter backed by expo-secure-store with safe fallback for tests/non-native runtimes. */
export const secureStoreAdapter = {
  async getItem(key: string): Promise<string | null> {
    try {
      return await SecureStore.getItemAsync(key);
    } catch {
      return memoryFallback.get(key) ?? null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    try {
      await SecureStore.setItemAsync(key, value);
    } catch {
      memoryFallback.set(key, value);
    }
  },
  async removeItem(key: string): Promise<void> {
    try {
      await SecureStore.deleteItemAsync(key);
    } catch {
      memoryFallback.delete(key);
    }
  },
};

let clientInstance: SupabaseClient | null = null;

/** Lazily constructs the singleton Supabase Auth client using only public anon credentials. */
export function getSupabaseClient(): SupabaseClient {
  if (clientInstance) {
    return clientInstance;
  }

  const { supabaseUrl, supabaseAnonKey } = getPublicConfig();
  clientInstance = createClient(
    supabaseUrl || 'http://127.0.0.1:54321',
    supabaseAnonKey || 'placeholder-anon-key',
    {
      auth: {
        storage: secureStoreAdapter,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
      },
    },
  );
  return clientInstance;
}
