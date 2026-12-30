import { ApiError } from '@civicpulse/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { loadConfig } from '../src/config.js';
import { createDb, type DatabaseClient } from '../src/db/index.js';
import { AppError } from '../src/plugins/errorHandler.js';
import { buildServer } from '../src/server.js';

const DEFAULT_LOCAL_DB_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const DEFAULT_LOCAL_SUPABASE_URL = 'http://127.0.0.1:54321';
const TEST_SERVICE_ROLE_KEY = 'test-service-role-key-not-a-real-secret';
const TEST_DB_URL = process.env.DATABASE_URL ?? DEFAULT_LOCAL_DB_URL;

describe('API config', () => {
  it('validates defaults and rejects missing required env vars', () => {
    const config = loadConfig({
      DATABASE_URL: TEST_DB_URL,
      SUPABASE_URL: DEFAULT_LOCAL_SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: TEST_SERVICE_ROLE_KEY,
    });
    expect(config.PORT).toBe(3001);
    expect(config.HOST).toBe('0.0.0.0');
    expect(config.NODE_ENV).toBe('development');
    expect(config.SUPABASE_URL).toBe(DEFAULT_LOCAL_SUPABASE_URL);
    expect(() => loadConfig({})).toThrow();
    expect(() => loadConfig({ DATABASE_URL: TEST_DB_URL })).toThrow();
    expect(() =>
      loadConfig({
        DATABASE_URL: TEST_DB_URL,
        SUPABASE_URL: DEFAULT_LOCAL_SUPABASE_URL,
      }),
    ).toThrow();
    expect(() =>
      loadConfig({
        DATABASE_URL: TEST_DB_URL,
        SUPABASE_URL: 'not-a-url',
        SUPABASE_SERVICE_ROLE_KEY: TEST_SERVICE_ROLE_KEY,
      }),
    ).toThrow();
  });
});

describe('API-001 health & error handling (mocked DB, CI-safe)', () => {
  it('returns 200 { ok: true, db: true } and generates x-request-id', async () => {
    const app = await buildServer({ checkDb: async () => true, logger: false });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, db: true });
      const requestId = res.headers['x-request-id'];
      expect(typeof requestId).toBe('string');
      expect((requestId as string).length).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });

  it('propagates safe incoming x-request-id header', async () => {
    const app = await buildServer({ checkDb: async () => true, logger: false });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/health',
        headers: { 'x-request-id': 'req-trace-123' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['x-request-id']).toBe('req-trace-123');
    } finally {
      await app.close();
    }
  });

  it('returns 503 { ok: false, db: false } when DB check fails', async () => {
    const app = await buildServer({ checkDb: async () => false, logger: false });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ ok: false, db: false });
      expect(res.headers['x-request-id']).toBeTruthy();
    } finally {
      await app.close();
    }
  });

  it('returns structured 404 matching shared ApiError for unknown routes', async () => {
    const app = await buildServer({ checkDb: async () => true, logger: false });
    try {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/does-not-exist',
        headers: { 'x-request-id': 'req-404-test' },
      });
      expect(res.statusCode).toBe(404);
      const parsed = ApiError.parse(res.json());
      expect(parsed.error.code).toBe('NOT_FOUND');
      expect(parsed.error.requestId).toBe('req-404-test');
      expect(res.headers['x-request-id']).toBe('req-404-test');
    } finally {
      await app.close();
    }
  });

  it('maps ZodError, AppError, and unexpected errors without leaking stack traces', async () => {
    const app = await buildServer({ checkDb: async () => true, logger: false });

    app.get('/__test/zod', async () => {
      z.object({ count: z.number().int() }).parse({ count: 'nope' });
    });
    app.get('/__test/app-error', async () => {
      throw AppError.unprocessable('Consent required', 'CONSENT_REQUIRED');
    });
    app.get('/__test/crash', async () => {
      throw new Error('sensitive internal db password');
    });

    try {
      const zodRes = await app.inject({ method: 'GET', url: '/__test/zod' });
      expect(zodRes.statusCode).toBe(400);
      const zodBody = ApiError.parse(zodRes.json());
      expect(zodBody.error.code).toBe('VALIDATION_ERROR');
      expect(zodBody.error.details).toBeDefined();

      const appRes = await app.inject({ method: 'GET', url: '/__test/app-error' });
      expect(appRes.statusCode).toBe(422);
      const appBody = ApiError.parse(appRes.json());
      expect(appBody.error.code).toBe('CONSENT_REQUIRED');
      expect(appBody.error.message).toBe('Consent required');

      const crashRes = await app.inject({ method: 'GET', url: '/__test/crash' });
      expect(crashRes.statusCode).toBe(500);
      const crashText = crashRes.body;
      expect(crashText).not.toContain('sensitive internal db password');
      expect(crashText).not.toContain('stack');
      const crashBody = ApiError.parse(crashRes.json());
      expect(crashBody.error.code).toBe('INTERNAL_ERROR');
      expect(crashBody.error.message).toBe('Internal server error');
    } finally {
      await app.close();
    }
  });
});

describe('API-001 health integration (live Postgres / local Supabase)', () => {
  let db: DatabaseClient | null = null;
  let dbReachable = false;

  beforeAll(async () => {
    const candidate = createDb(TEST_DB_URL);
    dbReachable = await candidate.ping();
    if (dbReachable) {
      db = candidate;
    } else {
      await candidate.close();
    }
  });

  afterAll(async () => {
    if (db) {
      await db.close();
    }
  });

  it('returns 200 { ok: true, db: true } against local Supabase', async () => {
    if (!dbReachable || !db) {
      // Skips gracefully when no Postgres service is running (e.g., unit-only CI).
      if (process.env.REQUIRE_LIVE_DB === 'true') {
        throw new Error('Live Postgres DB required but unreachable at ' + TEST_DB_URL);
      }
      return;
    }

    const app = await buildServer({ db, logger: false });
    const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, db: true });
    expect(typeof res.headers['x-request-id']).toBe('string');
    await app.close();
    db = null; // closed by Fastify onClose hook
  });
});
