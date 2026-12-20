import { existsSync } from 'node:fs';
import { loadConfig } from './config.ts';
import { openDatabase, type Db } from './db/index.ts';
import { DatabaseWriterLockError, HardlinkedDatabaseError } from './db/writer-lock.ts';
import { buildApp } from './app.ts';
import { OidcClient } from './auth/oidc.ts';
import { RateLimiter } from './lib/rate-limit.ts';
import { systemClock } from './lib/time.ts';
import type { AppContext } from './context.ts';

if (existsSync('.env') && process.env.NODE_ENV !== 'test') {
  process.loadEnvFile('.env');
}

const config = loadConfig();

if (!config.oidc && !config.authDevMode) {
  console.error(
    'No sign-in method is configured. Set OIDC_CLIENT_ID and OIDC_CLIENT_SECRET for Google sign-in, ' +
      'or set AUTH_DEV_MODE=true for local development only.',
  );
  process.exit(1);
}

let db: Db;
try {
  db = openDatabase(config.databasePath, { rejectHardlinkedFiles: config.opencodePilot.enabled });
} catch (error) {
  console.error(
    error instanceof DatabaseWriterLockError || error instanceof HardlinkedDatabaseError ? error.message : error,
  );
  process.exit(1);
}
const clock = systemClock;
const context: AppContext = {
  config,
  db,
  clock,
  rateLimiter: new RateLimiter(clock),
  oidc: config.oidc ? new OidcClient(config.oidc) : null,
  fetchImpl: fetch,
};

const app = await buildApp(context);

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info({ env: config.env, port: config.port }, 'Family Gateway listening');
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
