import type { FastifyInstance } from 'fastify';

export interface HealthRouteDeps {
  checkDb: () => Promise<boolean>;
}

/** API-001 [v1.0-MVP]: GET /api/v1/health */
export function registerHealthRoutes(app: FastifyInstance, deps: HealthRouteDeps): void {
  app.get('/health', async (_request, reply) => {
    const dbOk = await deps.checkDb();
    if (!dbOk) {
      return reply.code(503).send({ ok: false, db: false });
    }
    return reply.code(200).send({ ok: true, db: true });
  });
}
