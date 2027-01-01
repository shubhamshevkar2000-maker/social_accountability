import { DecisionReq, ModerationQueueQuery } from '@civicpulse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { ModerationService } from '../services/moderation.js';

const IssueIdParams = z.object({
  id: z.uuid(),
});

export interface ModerationRoutesOptions {
  guards: RbacGuards;
  service: ModerationService;
}

/** Registers API-027 (GET /moderation/queue) and API-028 (POST /moderation/issues/:id/decision). */
export function registerModerationRoutes(
  app: FastifyInstance,
  options: ModerationRoutesOptions,
): void {
  const { guards, service } = options;

  app.get('/moderation/queue', { preHandler: [guards.requireModerator] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const query = ModerationQueueQuery.parse(request.query ?? {});
    return service.getQueue(user, query);
  });

  app.post(
    '/moderation/issues/:id/decision',
    { preHandler: [guards.requireModerator] },
    async (request) => {
      const user = request.authUser;
      if (!user) {
        throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
      }
      const { id } = IssueIdParams.parse(request.params);
      const body = DecisionReq.parse(request.body ?? {});
      return service.decideIssue(id, user, body);
    },
  );
}
