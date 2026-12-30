import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // API integration suites share one local Supabase Postgres instance;
    // disable cross-file parallelism so concurrent feed queries never observe each other's seed rows.
    fileParallelism: false,
  },
});
