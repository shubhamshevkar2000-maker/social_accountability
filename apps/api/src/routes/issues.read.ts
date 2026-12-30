import { CursorQuery, NearbyQuery } from '@civicpulse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { IssueReadService } from '../services/issues.read.js';

export interface IssueReadRouteDeps {
  guards: RbacGuards;
  service: IssueReadService;
}

const IssueIdParamsSchema = z.object({
  id: z.uuid(),
});

/** Registers API-007, API-008, API-009, and API-010 read routes. */
export function registerIssueReadRoutes(app: FastifyInstance, deps: IssueReadRouteDeps): void {
  const { guards, service } = deps;

  // API-007 [v1.0-MVP]: GET /api/v1/issues/nearby
  app.get('/issues/nearby', { preHandler: [guards.optionalAuth] }, async (request) => {
    const query = NearbyQuery.parse(request.query ?? {});
    return service.getNearby(query);
  });

  // API-008 [v1.0-MVP]: GET /api/v1/issues/:id
  app.get('/issues/:id', { preHandler: [guards.optionalAuth] }, async (request) => {
    const params = IssueIdParamsSchema.parse(request.params ?? {});
    return service.getIssueDetail(params.id, request.authUser);
  });

  // API-009 [v1.0-MVP]: GET /api/v1/issues/:id/timeline
  app.get('/issues/:id/timeline', { preHandler: [guards.optionalAuth] }, async (request) => {
    const params = IssueIdParamsSchema.parse(request.params ?? {});
    return service.getIssueTimeline(params.id, request.authUser);
  });

  // API-010 [v1.0-MVP]: GET /api/v1/me/issues
  app.get('/me/issues', { preHandler: [guards.requireAuth] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const query = CursorQuery.parse(request.query ?? {});
    return service.getMyIssues(user, query);
  });
}
