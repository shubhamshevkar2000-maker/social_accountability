import { ReactionBody, ReactionType } from '@civicpulse/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { ReactionService } from '../services/verification.js';

export interface ReactionRouteDeps {
  guards: RbacGuards;
  service: ReactionService;
  rateLimitGuard?: preHandlerHookHandler;
}

const ReactionParamsSchema = z.object({
  id: z.uuid(),
  type: ReactionType,
});

/** Registers API-011 (PUT) and API-012 (DELETE) /api/v1/issues/:id/reactions/:type. */
export function registerReactionRoutes(app: FastifyInstance, deps: ReactionRouteDeps): void {
  const preHandler: preHandlerHookHandler[] = [
    deps.guards.requireAuth,
    deps.guards.requireRole('citizen'),
    deps.guards.requireConsent,
    ...(deps.rateLimitGuard ? [deps.rateLimitGuard] : []),
  ];

  app.put('/issues/:id/reactions/:type', { preHandler }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const params = ReactionParamsSchema.parse(request.params ?? {});
    const body = ReactionBody.parse(request.body ?? {});
    return deps.service.putReaction(user, params.id, params.type, body);
  });

  app.delete('/issues/:id/reactions/:type', { preHandler }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const params = ReactionParamsSchema.parse(request.params ?? {});
    return deps.service.deleteReaction(user, params.id, params.type);
  });
}
