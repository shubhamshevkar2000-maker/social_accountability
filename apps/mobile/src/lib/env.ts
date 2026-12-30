/**
 * Public mobile environment config (AGENTS.md §4.2).
 * NEVER reference service-role keys, database URLs, Redis URLs, or Gemini keys here.
 */
export interface MobilePublicConfig {
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
  readonly apiUrl: string;
}

export const CONSENT_VERSION = 'v1.0';

export function getPublicConfig(): MobilePublicConfig {
  return {
    supabaseUrl: (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, ''),
    supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
    apiUrl: (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/+$/, ''),
  };
}

export function normalizeApiBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.replace(/\/+$/, '');
  if (!trimmed) {
    return '/api/v1';
  }
  return trimmed.endsWith('/api/v1') ? trimmed : `${trimmed}/api/v1`;
}
