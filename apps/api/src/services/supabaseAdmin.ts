import { AppError } from '../plugins/errorHandler.js';

export interface SupabaseAdminClient {
  deleteAuthUser(userId: string): Promise<void>;
}

export interface SupabaseAdminOptions {
  supabaseUrl: string;
  serviceRoleKey: string;
  fetchImpl?: typeof fetch;
}

function normalizeBaseUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

/**
 * Server-only Supabase Auth Admin helper. Never expose `serviceRoleKey` to clients or logs.
 */
export function createSupabaseAdminClient(options: SupabaseAdminOptions): SupabaseAdminClient {
  const baseUrl = normalizeBaseUrl(options.supabaseUrl);
  const fetchFn = options.fetchImpl ?? fetch;

  return {
    async deleteAuthUser(userId: string): Promise<void> {
      const response = await fetchFn(`${baseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: {
          apikey: options.serviceRoleKey,
          Authorization: `Bearer ${options.serviceRoleKey}`,
        },
      });

      if (response.ok || response.status === 404) {
        return;
      }

      throw AppError.serviceUnavailable(
        'Failed to delete auth account',
        'AUTH_ADMIN_ERROR',
      );
    },
  };
}
