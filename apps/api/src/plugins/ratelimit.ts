import { sql } from 'drizzle-orm';
import type { preHandlerHookHandler } from 'fastify';
import type { DatabaseClient } from '../db/index.js';
import type { AuthUser } from './auth.js';
import { AppError } from './errorHandler.js';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

/** Anti-abuse limits from docs/01 §3. */
export const REPORT_LIMIT_PER_HOUR = 5;
export const REPORT_LIMIT_PER_DAY = 15;
export const REPORT_LIMIT_NEW_ACCOUNT_PER_DAY = 3;
export const REACTION_LIMIT_PER_HOUR = 60;

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly retryAfterSeconds: number;
}

/** Injectable sliding-window limiter (in-memory default; optional Redis implementation fails open). */
export interface SlidingWindowRateLimiter {
  consume(key: string): Promise<RateLimitResult>;
}

export interface InMemoryLimiterOptions {
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly now?: () => number;
}

/** Zero-dependency sliding-window limiter keeping API writes functional when Redis is offline. */
export function createInMemorySlidingWindowLimiter(
  options: InMemoryLimiterOptions,
): SlidingWindowRateLimiter {
  const nowFn = options.now ?? (() => Date.now());
  const buckets = new Map<string, number[]>();

  return {
    async consume(key: string): Promise<RateLimitResult> {
      const now = nowFn();
      const cutoff = now - options.windowMs;
      const existing = buckets.get(key) ?? [];
      const active = existing.filter((ts) => ts > cutoff);

      if (active.length >= options.maxRequests) {
        const oldest = active[0] ?? now;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
        buckets.set(key, active);
        return { allowed: false, retryAfterSeconds };
      }

      active.push(now);
      buckets.set(key, active);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

type DbTx = Parameters<Parameters<DatabaseClient['db']['transaction']>[0]>[0];

interface ReportQuotaRow {
  [key: string]: unknown;
  count_1h: number;
  count_24h: number;
  oldest_1h: string | Date | null;
  oldest_24h: string | Date | null;
  db_now: string | Date;
}

function toEpochMs(value: string | Date): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

/**
 * Enforces per-user report quotas against Postgres inside the issue creation transaction
 * AFTER the idempotency replay check (so idempotent retries return 200, never 429).
 * Works with Redis completely offline (AGENTS.md §4.5).
 */
export async function assertReportRateLimit(tx: DbTx, user: AuthUser): Promise<void> {
  const rows = await tx.execute<ReportQuotaRow>(sql`
    SELECT
      count(*) FILTER (WHERE created_at >= now() - interval '1 hour')::int AS count_1h,
      count(*)::int AS count_24h,
      min(created_at) FILTER (WHERE created_at >= now() - interval '1 hour') AS oldest_1h,
      min(created_at) AS oldest_24h,
      now() AS db_now
    FROM issues
    WHERE reporter_id = ${user.id}::uuid
      AND created_at >= now() - interval '24 hours'
  `);
  const row = Array.isArray(rows) ? rows[0] : undefined;
  const nowMs = row?.db_now ? toEpochMs(row.db_now) : Date.now();
  const isNewAccount = nowMs - user.createdAt.getTime() < DAY_MS;

  const count1h = Number(row?.count_1h ?? 0);
  const count24h = Number(row?.count_24h ?? 0);

  if (isNewAccount) {
    if (count24h >= REPORT_LIMIT_NEW_ACCOUNT_PER_DAY) {
      const oldestMs = row?.oldest_24h ? toEpochMs(row.oldest_24h) : nowMs;
      const retryAfter = Math.max(1, Math.ceil((oldestMs + DAY_MS - nowMs) / 1000));
      throw AppError.tooManyRequests(
        'New accounts are limited to 3 reports per 24 hours',
        retryAfter,
      );
    }
    return;
  }

  if (count1h >= REPORT_LIMIT_PER_HOUR) {
    const oldestMs = row?.oldest_1h ? toEpochMs(row.oldest_1h) : nowMs;
    const retryAfter = Math.max(1, Math.ceil((oldestMs + HOUR_MS - nowMs) / 1000));
    throw AppError.tooManyRequests(
      'Rate limit exceeded: maximum 5 reports per hour',
      retryAfter,
    );
  }

  if (count24h >= REPORT_LIMIT_PER_DAY) {
    const oldestMs = row?.oldest_24h ? toEpochMs(row.oldest_24h) : nowMs;
    const retryAfter = Math.max(1, Math.ceil((oldestMs + DAY_MS - nowMs) / 1000));
    throw AppError.tooManyRequests(
      'Rate limit exceeded: maximum 15 reports per 24 hours',
      retryAfter,
    );
  }
}

/** Creates a Fastify preHandler enforcing the 60/hour per-user reaction limit. */
export function createReactionRateLimitGuard(
  limiter: SlidingWindowRateLimiter = createInMemorySlidingWindowLimiter({
    maxRequests: REACTION_LIMIT_PER_HOUR,
    windowMs: HOUR_MS,
  }),
): preHandlerHookHandler {
  return async (request) => {
    const user = request.authUser;
    if (!user) {
      return;
    }
    const result = await limiter.consume(`reactions:${user.id}`);
    if (!result.allowed) {
      throw AppError.tooManyRequests(
        'Rate limit exceeded: maximum 60 reactions per hour',
        result.retryAfterSeconds,
      );
    }
  };
}
