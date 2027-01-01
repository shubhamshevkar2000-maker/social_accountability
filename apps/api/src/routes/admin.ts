import {
  CursorQuery,
  InviteStaffReq,
  UpdateStaffReq,
  UpsertRoutingRuleReq,
} from '@civicpulse/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '../plugins/errorHandler.js';
import type { RbacGuards } from '../plugins/rbac.js';
import type { AdminService } from '../services/admin.js';

const UserIdParams = z.object({
  id: z.uuid(),
});

export interface AdminRoutesOptions {
  guards: RbacGuards;
  service: AdminService;
}

/** Registers super_admin routes: API-029, API-030, API-033, API-034, API-037. */
export function registerAdminRoutes(app: FastifyInstance, options: AdminRoutesOptions): void {
  const { guards, service } = options;
  const adminGuard = guards.requireRole('super_admin');

  app.get('/admin/staff', { preHandler: [adminGuard] }, async (request) => {
    const query = CursorQuery.parse(request.query ?? {});
    return service.listStaff(query);
  });

  app.post('/admin/staff', { preHandler: [adminGuard] }, async (request, reply) => {
    const body = InviteStaffReq.parse(request.body ?? {});
    const created = await service.inviteStaff(body);
    return reply.code(201).send(created);
  });

  app.patch('/admin/staff/:id', { preHandler: [adminGuard] }, async (request) => {
    const user = request.authUser;
    if (!user) {
      throw AppError.unauthorized('Authentication required', 'UNAUTHORIZED');
    }
    const { id } = UserIdParams.parse(request.params);
    const body = UpdateStaffReq.parse(request.body ?? {});
    return service.updateStaff(id, user, body);
  });

  app.get('/admin/routing-rules', { preHandler: [adminGuard] }, async () => {
    return service.getRoutingConfig();
  });

  app.put('/admin/routing-rules', { preHandler: [adminGuard] }, async (request) => {
    const body = UpsertRoutingRuleReq.parse(request.body ?? {});
    return service.upsertRoutingRule(body);
  });
}
