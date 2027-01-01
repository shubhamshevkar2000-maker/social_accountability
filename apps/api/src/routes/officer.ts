import {
  AcknowledgeReq,
  AnalyticsQuery,
  AssignReq,
  OfficerQueueQuery,
  ResolutionReq,
  StatusReq,
} from '@civicpulse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { AnalyticsService } from '../services/analytics.js';
import type { OfficerService } from '../services/officer.js';

const IssueIdParams = z.object({
  id: z.uuid(),
});

export interface OfficerRoutesOptions {
  guards: RbacGuards;
  service: OfficerService;
}

/**
 * Registers officer queue, detail, routing options, and lifecycle mutation routes:
 * API-019, API-020, API-021, API-022, API-023, API-035, API-036.
 */
export function registerOfficerRoutes(app: FastifyInstance, options: OfficerRoutesOptions): void {
  const { guards, service } = options;
  const officerGuard = guards.requireRole('ward_officer', 'dept_head', 'super_admin');
  const statusGuard = guards.requireRole('field_staff', 'ward_officer', 'dept_head', 'super_admin');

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

  app.get('/officer/issues/:id/routing-options', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const { id } = IssueIdParams.parse(request.params);
    return service.getRoutingOptions(id, user);
  });

  app.post('/officer/issues/:id/acknowledge', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const { id } = IssueIdParams.parse(request.params);
    const body = AcknowledgeReq.parse(request.body ?? {});
    return service.acknowledgeIssue(id, user, body);
  });

  app.post('/officer/issues/:id/assign', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const { id } = IssueIdParams.parse(request.params);
    const body = AssignReq.parse(request.body ?? {});
    return service.assignOrRerouteIssue(id, user, body);
  });

  app.post('/officer/issues/:id/status', { preHandler: [statusGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const { id } = IssueIdParams.parse(request.params);
    const body = StatusReq.parse(request.body ?? {});
    return service.updateIssueStatus(id, user, body);
  });

  app.post('/officer/issues/:id/resolution', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const { id } = IssueIdParams.parse(request.params);
    const body = ResolutionReq.parse(request.body ?? {});
    return service.resolveIssue(id, user, body);
  });
}

export interface AnalyticsRoutesOptions {
  guards: RbacGuards;
  service: AnalyticsService;
}

/** Registers API-024 (GET /officer/analytics/summary) and API-025 (GET /officer/analytics/heatmap). */
export function registerAnalyticsRoutes(
  app: FastifyInstance,
  options: AnalyticsRoutesOptions,
): void {
  const { guards, service } = options;
  const officerGuard = guards.requireRole('ward_officer', 'dept_head', 'super_admin');

  app.get('/officer/analytics/summary', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const query = AnalyticsQuery.parse(request.query ?? {});
    return service.getSummary(user, query);
  });

  app.get('/officer/analytics/heatmap', { preHandler: [officerGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const query = AnalyticsQuery.parse(request.query ?? {});
    return service.getHeatmap(user, query);
  });
}
