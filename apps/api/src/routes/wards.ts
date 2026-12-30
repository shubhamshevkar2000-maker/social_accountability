import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DatabaseClient } from '../db/index.js';

export interface WardLocateResult {
  ward: { id: string; name: string } | null;
}

export interface WardService {
  locateWard(lat: number, lng: number): Promise<WardLocateResult>;
}

const WardLocateQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

export function createWardService(db: DatabaseClient): WardService {
  return {
    async locateWard(lat: number, lng: number): Promise<WardLocateResult> {
      const rows = await db.queryClient<{ id: string; name: string }[]>`
        SELECT id, name
        FROM wards
        WHERE ST_Covers(
          boundary,
          ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography
        )
        LIMIT 1
      `;
      const ward = rows[0];
      return { ward: ward ? { id: ward.id, name: ward.name } : null };
    },
  };
}

/** Registers API-018: GET /api/v1/wards/locate (public). */
export function registerWardRoutes(app: FastifyInstance, service: WardService): void {
  app.get('/wards/locate', async (request) => {
    const query = WardLocateQuerySchema.parse(request.query ?? {});
    return service.locateWard(query.lat, query.lng);
  });
}
