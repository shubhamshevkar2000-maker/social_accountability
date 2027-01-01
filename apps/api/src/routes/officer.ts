import { OfficerQueueQuery } from '@civicpulse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { OfficerService } from '../services/officer.js';

const IssueIdParams = z.object({
  id: z.uuid(),
});

export interface OfficerRoutesOptions {
  guards: RbacGuards;
  service: OfficerService;
}

/** Registers API-019 (GET /officer/issues) and API-035 (GET /officer/issues/:id). */
export function registerOfficerRoutes(app: FastifyInstance, options: OfficerRoutesOptions): void {
  const { guards, service } = options;
  const officerGuard = guards.requireRole('ward_officer', 'dept_head', 'super_admin');

  app.get('/officer/issues', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const query = OfficerQueueQuery.parse(request.query);
    return service.getOfficerQueue(user, query);
  });

  app.get('/officer/issues/:id', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const { id } = IssueIdParams.parse(request.params);
    return service.getOfficerIssueDetail(id, user);
  });
}
