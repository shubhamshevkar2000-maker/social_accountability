import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';

export interface DatabaseClient {
  readonly db: ReturnType<typeof drizzle>;
  readonly queryClient: ReturnType<typeof postgres>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

/** Creates a PostgreSQL pool (postgres.js) wrapped with Drizzle ORM. */
export function createDb(databaseUrl: string): DatabaseClient {
  const queryClient = postgres(databaseUrl, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 5,
  });
  const db = drizzle(queryClient);

  return {
    db,
    queryClient,
    async ping(): Promise<boolean> {
      try {
        await db.execute(sql`SELECT 1`);
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      await queryClient.end({ timeout: 5 });
    },
  };
}
