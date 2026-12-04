/** All configuration comes from environment variables, with safe local defaults. */
const env = process.env;

export const config = {
  port: Number(env.PORT ?? 4000),
  databaseUrl: env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/rfi',
  jwtSecret: env.JWT_SECRET ?? 'dev-only-secret-change-me',
  /** Lets an admin move the server clock (for demos: curing time, 48 h, 30 days). */
  testClock: (env.ENABLE_TEST_CLOCK ?? 'true') === 'true',
  /** Load sample data on first start when the database is empty. */
  seedOnStart: (env.SEED_ON_START ?? 'true') === 'true',
  /** Serve the built React app from this folder (single-container deploy). */
  webDist: env.WEB_DIST ?? '',
  cookieSecure: env.COOKIE_SECURE === 'true',
  isTest: env.NODE_ENV === 'test',
};

if (!config.isTest && env.NODE_ENV === 'production' && config.jwtSecret === 'dev-only-secret-change-me') {
  // eslint-disable-next-line no-console
  console.warn('WARNING: JWT_SECRET is not set; using the development secret.');
}
