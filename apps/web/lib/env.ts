/**
 * Public runtime environment variables allowed in browser bundles (AGENTS.md §4.2, docs/02 §8).
 * NEVER reference service-role keys, DB URLs, Redis URLs, or Gemini keys here.
 */

export interface WebPublicEnv {
  readonly apiUrl: string;
  readonly supabaseUrl: string;
  readonly supabaseAnonKey: string;
}

export function getPublicEnv(): WebPublicEnv {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL?.trim() || 'http://127.0.0.1:3001/api/v1';
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || 'http://127.0.0.1:54321';
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || '';

  return {
    apiUrl: apiUrl.replace(/\/+$/, ''),
    supabaseUrl: supabaseUrl.replace(/\/+$/, ''),
    supabaseAnonKey,
  };
}
