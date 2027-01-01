import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { type DatabaseClient } from './db/index.js';
import { registerAuth, type AuthPluginOptions } from './plugins/auth.js';
import { registerErrorHandler } from './plugins/errorHandler.js';
import {
  createReactionRateLimitGuard,
  type SlidingWindowRateLimiter,
} from './plugins/ratelimit.js';
import { createRbacGuards, type RbacGuards } from './plugins/rbac.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAppealRoutes } from './routes/appeals.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerIssueReadRoutes } from './routes/issues.read.js';
import { registerIssueRoutes } from './routes/issues.js';
import { createMeService, registerMeRoutes, type MeService } from './routes/me.js';
import {
  createPushTokenService,
  registerPushRoutes,
  type PushTokenService,
} from './routes/push.js';
import { registerReactionRoutes } from './routes/reactions.js';
import { registerModerationRoutes } from './routes/moderation.js';
import { registerAnalyticsRoutes, registerOfficerRoutes } from './routes/officer.js';
import {
  createUploadService,
  registerUploadRoutes,
  type UploadService,
} from './routes/uploads.js';
import { createWardService, registerWardRoutes, type WardService } from './routes/wards.js';
import { createAdminService, type AdminService } from './services/admin.js';
import { createAnalyticsService, type AnalyticsService } from './services/analytics.js';
import { createIssueReadService, type IssueReadService } from './services/issues.read.js';
import { createIssueService, type IssueService } from './services/issues.js';
import { createModerationService, type ModerationService } from './services/moderation.js';
import { createOfficerService, type OfficerService } from './services/officer.js';
import {
  createSupabaseStorageClient,
  type StorageClient,
} from './services/storage.js';
import {
  createSupabaseAdminClient,
  type SupabaseAdminClient,
} from './services/supabaseAdmin.js';
import {
  createAppealService,
  createReactionService,
  type AppealService,
  type ReactionService,
} from './services/verification.js';

const REQUEST_ID_HEADER = 'x-request-id';
const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export const LOGGER_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers.apikey',
  'res.headers["set-cookie"]',
  '*.authorization',
  '*.cookie',
  '*.apikey',
  '*.token',
  '*.password',
  '*.secret',
  '*.serviceRoleKey',
  '*.service_role_key',
  '*.apiKey',
  '*.email',
  '*.phone',
] as const;

export interface BuildServerOptions {
  db?: DatabaseClient;
  supabaseUrl?: string;
  supabaseServiceRoleKey?: string;
  supabaseAdmin?: SupabaseAdminClient;
  storage?: StorageClient;
  meService?: MeService;
  uploadService?: UploadService;
  issueService?: IssueService;
  issueReadService?: IssueReadService;
  reactionService?: ReactionService;
  appealService?: AppealService;
  officerService?: OfficerService;
  analyticsService?: AnalyticsService;
  moderationService?: ModerationService;
  adminService?: AdminService;
  pushTokenService?: PushTokenService;
  reactionRateLimiter?: SlidingWindowRateLimiter;
  wardService?: WardService;
  corsOrigins?: string[];
  auth?: Omit<AuthPluginOptions, 'db' | 'supabaseUrl'>;
  checkDb?: () => Promise<boolean>;
  logLevel?: string;
  logger?: boolean;
  /** Optional hook allowing tests to register isolated test routes with guards. */
  registerTestRoutes?: (v1: FastifyInstance, guards: RbacGuards) => Promise<void> | void;
}

function resolveRequestId(raw: string | string[] | undefined): string {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate === 'string' && SAFE_REQUEST_ID_RE.test(candidate)) {
    return candidate;
  }
  return randomUUID();
}

/** Builds and configures the Fastify API server instance. */
export async function buildServer(options: BuildServerOptions = {}): Promise<FastifyInstance> {
  const db = options.db;
  const checkDb =
    options.checkDb ??
    (db ? () => db.ping() : async () => false);

  const app = Fastify({
    requestIdHeader: REQUEST_ID_HEADER,
    genReqId: (req) => resolveRequestId(req.headers[REQUEST_ID_HEADER]),
    logger:
      options.logger === false
        ? false
        : {
            level: options.logLevel ?? 'info',
            redact: {
              paths: [...LOGGER_REDACT_PATHS],
              censor: '[REDACTED]',
            },
          },
  });

  const allowedOrigins = new Set(
    options.corsOrigins ??
      (process.env.CORS_ORIGIN ?? 'http://127.0.0.1:3000,http://localhost:3000')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
  );

  app.addHook('onRequest', async (request, reply) => {
    const origin = request.headers.origin;
    if (typeof origin === 'string' && allowedOrigins.has(origin)) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'Origin');
      reply.header('access-control-allow-headers', 'Authorization, Content-Type, Idempotency-Key');
      reply.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      if (request.method === 'OPTIONS') {
        return reply.code(204).send();
      }
    }
    return undefined;
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(REQUEST_ID_HEADER, request.id);
    return payload;
  });

  if (db) {
    app.addHook('onClose', async () => {
      await db.close();
    });
  }

  registerErrorHandler(app);

  const auth = registerAuth(app, {
    supabaseUrl: options.supabaseUrl,
    db,
    verifyToken: options.auth?.verifyToken,
    loadUser: options.auth?.loadUser,
  });
  const guards = createRbacGuards(auth);

  const supabaseAdmin =
    options.supabaseAdmin ??
    (options.supabaseUrl && options.supabaseServiceRoleKey
      ? createSupabaseAdminClient({
          supabaseUrl: options.supabaseUrl,
          serviceRoleKey: options.supabaseServiceRoleKey,
        })
      : undefined);

  const storage =
    options.storage ??
    (options.supabaseUrl && options.supabaseServiceRoleKey
      ? createSupabaseStorageClient({
          supabaseUrl: options.supabaseUrl,
          serviceRoleKey: options.supabaseServiceRoleKey,
        })
      : undefined);

  const meService =
    options.meService ??
    (db && supabaseAdmin ? createMeService(db, supabaseAdmin) : undefined);

  const uploadService =
    options.uploadService ??
    (db && storage ? createUploadService({ db, storage }) : undefined);

  const issueService =
    options.issueService ??
    (db && storage ? createIssueService({ db, storage }) : undefined);

  const issueReadService =
    options.issueReadService ??
    (db && storage ? createIssueReadService({ db, storage }) : undefined);

  const reactionService =
    options.reactionService ?? (db ? createReactionService(db) : undefined);

  const appealService =
    options.appealService ??
    (db && issueReadService ? createAppealService(db, issueReadService) : undefined);

  const officerService =
    options.officerService ??
    (db && storage ? createOfficerService({ db, storage }) : undefined);

  const analyticsService =
    options.analyticsService ?? (db ? createAnalyticsService(db) : undefined);

  const moderationService =
    options.moderationService ??
    (db && storage ? createModerationService({ db, storage }) : undefined);

  const adminService =
    options.adminService ??
    (db && supabaseAdmin ? createAdminService({ db, supabaseAdmin }) : undefined);

  const pushTokenService =
    options.pushTokenService ?? (db ? createPushTokenService(db) : undefined);

  const reactionRateLimitGuard = createReactionRateLimitGuard(options.reactionRateLimiter);

  const wardService =
    options.wardService ?? (db ? createWardService(db) : undefined);

  await app.register(
    async (v1) => {
      registerHealthRoutes(v1, { checkDb });
      if (meService) {
        registerMeRoutes(v1, { guards, service: meService });
      }
      if (uploadService) {
        registerUploadRoutes(v1, { guards, service: uploadService });
      }
      if (issueService) {
        registerIssueRoutes(v1, { guards, service: issueService });
      }
      if (issueReadService) {
        registerIssueReadRoutes(v1, { guards, service: issueReadService });
      }
      if (reactionService) {
        registerReactionRoutes(v1, {
          guards,
          service: reactionService,
          rateLimitGuard: reactionRateLimitGuard,
        });
      }
      if (appealService) {
        registerAppealRoutes(v1, { guards, service: appealService });
      }
      if (officerService) {
        registerOfficerRoutes(v1, { guards, service: officerService });
      }
      if (analyticsService) {
        registerAnalyticsRoutes(v1, { guards, service: analyticsService });
      }
      if (moderationService) {
        registerModerationRoutes(v1, { guards, service: moderationService });
      }
      if (adminService) {
        registerAdminRoutes(v1, { guards, service: adminService });
      }
      if (pushTokenService) {
        registerPushRoutes(v1, { guards, service: pushTokenService });
      }
      if (wardService) {
        registerWardRoutes(v1, wardService);
      }
      if (options.registerTestRoutes) {
        await options.registerTestRoutes(v1, guards);
      }
    },
    { prefix: '/api/v1' },
  );

  return app;
}
