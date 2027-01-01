import { AppError } from '../plugins/errorHandler.js';

export interface InvitedAuthUser {
  readonly id: string;
}

export interface SupabaseAdminClient {
  deleteAuthUser(userId: string): Promise<void>;
  inviteAuthUser?(email: string): Promise<InvitedAuthUser>;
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

    async inviteAuthUser(email: string): Promise<InvitedAuthUser> {
      const response = await fetchFn(`${baseUrl}/auth/v1/invite`, {
        method: 'POST',
        headers: {
          apikey: options.serviceRoleKey,
          Authorization: `Bearer ${options.serviceRoleKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email }),
      });

      if (response.status === 422 || response.status === 409) {
        throw AppError.conflict(
          'An account with this email already exists',
          'EMAIL_EXISTS',
        );
      }
      if (!response.ok) {
        throw AppError.serviceUnavailable(
          'Failed to send staff invitation',
          'AUTH_ADMIN_ERROR',
        );
      }

      const data = (await response.json()) as { id?: unknown };
      if (typeof data.id !== 'string' || !data.id) {
        throw AppError.serviceUnavailable(
          'Auth service returned an unexpected invite response',
          'AUTH_ADMIN_ERROR',
        );
      }

      return { id: data.id };
    },
  };
}
