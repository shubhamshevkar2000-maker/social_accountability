import { AppealReq } from '@civicpulse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { AppealService } from '../services/verification.js';

export interface AppealRouteDeps {
  guards: RbacGuards;
  service: AppealService;
}

const AppealParamsSchema = z.object({
  id: z.uuid(),
});

/** Registers API-032: POST /api/v1/issues/:id/appeal (reporter only, one-time). */
export function registerAppealRoutes(app: FastifyInstance, deps: AppealRouteDeps): void {
  app.post(
    '/issues/:id/appeal',
    {
      preHandler: [
        deps.guards.requireAuth,
        deps.guards.requireRole('citizen'),
        deps.guards.requireConsent,
      ],
    },
    async (request) => {
      const user = request.authUser;
      if (!user) {
        throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
      }
      const params = AppealParamsSchema.parse(request.params ?? {});
      const body = AppealReq.parse(request.body ?? {});
      return deps.service.submitAppeal(user, params.id, body);
    },
  );
}
