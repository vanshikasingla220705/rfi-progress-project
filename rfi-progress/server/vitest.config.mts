import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests share one test database, so run files one after another.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/rfi_test',
      JWT_SECRET: 'test-secret',
      ENABLE_TEST_CLOCK: 'true',
      SEED_ON_START: 'false',
    },
  },
});
