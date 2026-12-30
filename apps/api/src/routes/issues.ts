import { CreateIssueReq } from '@civicpulse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { IssueService } from '../services/issues.js';

export interface IssueRouteDeps {
  guards: RbacGuards;
  service: IssueService;
}

const IdempotencyKeySchema = z.uuid();

/** Registers API-006: POST /api/v1/issues (citizen, consent required, Idempotency-Key UUID). */
export function registerIssueRoutes(app: FastifyInstance, deps: IssueRouteDeps): void {
  app.post(
    '/issues',
    {
      preHandler: [
        deps.guards.requireAuth,
        deps.guards.requireRole('citizen'),
        deps.guards.requireConsent,
      ],
    },
    async (request, reply) => {
      const user = request.authUser;
      if (!user) {
        throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
      }

      const rawKey = request.headers['idempotency-key'];
      const keyResult = IdempotencyKeySchema.safeParse(rawKey);
      if (!keyResult.success) {
        throw AppError.badRequest(
          'Valid UUID Idempotency-Key header is required',
          undefined,
          'INVALID_IDEMPOTENCY_KEY',
        );
      }

      const body = CreateIssueReq.parse(request.body ?? {});
      const result = await deps.service.createIssue(user, keyResult.data, body, request.id);
      return reply.code(result.created ? 201 : 200).send(result.issue);
    },
  );
}
