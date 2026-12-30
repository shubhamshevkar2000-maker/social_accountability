import { PushTokenReq } from '@civicpulse/shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { DatabaseClient } from '../db/index.js';
import { pushTokens } from '../db/schema.js';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';

export interface PushTokenService {
  registerToken(userId: string, req: PushTokenReq): Promise<void>;
}

export interface PushRouteDeps {
  guards: RbacGuards;
  service: PushTokenService;
}

/** Creates the Postgres upsert implementation for API-017 POST /push-tokens. */
export function createPushTokenService(db: DatabaseClient): PushTokenService {
  return {
    async registerToken(userId: string, req: PushTokenReq): Promise<void> {
      await db.db
        .insert(pushTokens)
        .values({
          token: req.token,
          userId,
          platform: req.platform,
        })
        .onConflictDoUpdate({
          target: pushTokens.token,
          set: {
            userId,
            platform: req.platform,
            updatedAt: sql`now()`,
          },
        });
    },
  };
}

/** Registers API-017: POST /api/v1/push-tokens (all signed-in roles). */
export function registerPushRoutes(app: FastifyInstance, deps: PushRouteDeps): void {
  app.post('/push-tokens', { preHandler: [deps.guards.requireAuth] }, async (request, reply) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const body = PushTokenReq.parse(request.body ?? {});
    await deps.service.registerToken(user.id, body);
    return reply.code(204).send();
  });
}
