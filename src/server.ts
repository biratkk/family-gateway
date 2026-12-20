import { existsSync } from 'node:fs';
import { loadConfig } from './config.ts';
import { openAppDatabase, type Db } from './db/open-database.ts';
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
  db = await openAppDatabase(config.database, { rejectHardlinkedFiles: config.opencodePilot.enabled });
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

let app: Awaited<ReturnType<typeof buildApp>>;
try {
  app = await buildApp(context);
} catch (error) {
  console.error(error);
  try {
    await db.close();
  } catch {
    // The database may already be closed during startup failure.
  }
  process.exit(1);
}

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  let exitCode = 0;
  try {
    app.log.info({ signal }, 'draining requests and shutting down');
    await app.close();
  } catch (error) {
    exitCode = 1;
    app.log.error(error);
  }
  try {
    await db.close();
  } catch (error) {
    exitCode = 1;
    app.log.error(error);
  }
  process.exit(exitCode);
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

try {
  await app.listen({ port: config.port, host: config.host });
  app.log.info({ env: config.env, port: config.port, database: config.database.driver }, 'Family Gateway listening');
} catch (error) {
  app.log.error(error);
  try {
    await app.close();
  } catch {
    // The server may not have started listening.
  }
  try {
    await db.close();
  } catch {
    // The database may already be closed during startup failure.
  }
  process.exit(1);
}
