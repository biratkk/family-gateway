import { loadConfig } from '../config.ts';
import type { AppContext } from '../context.ts';
import { openAppDatabase, type Db } from '../db/open-database.ts';
import { OidcClient } from '../auth/oidc.ts';
import { PostgresRateLimiter } from '../lib/postgres-rate-limit.ts';
import { systemClock } from '../lib/time.ts';
import { createDispatcher } from './router.ts';
import { json } from './response.ts';

let handlerPromise: Promise<(request: Request) => Promise<Response>> | null = null;

export function createRuntimeContext(config: ReturnType<typeof loadConfig>, db: Db): AppContext {
  const clock = systemClock;
  return {
    config,
    db,
    clock,
    rateLimiter: new PostgresRateLimiter(db, clock),
    oidc: config.oidc ? new OidcClient(config.oidc) : null,
    fetchImpl: fetch,
  };
}

function getRuntimeHandler(): Promise<(request: Request) => Promise<Response>> {
  if (!handlerPromise) {
    handlerPromise = (async () => {
      const config = loadConfig();
      if (!config.oidc && !config.authDevMode) {
        throw new Error(
          'No sign-in method is configured. Set OIDC_CLIENT_ID and OIDC_CLIENT_SECRET for Google sign-in, ' +
            'or set AUTH_DEV_MODE=true for local development only.',
        );
      }
      const db = await openAppDatabase(config.database);
      return createDispatcher(createRuntimeContext(config, db));
    })().catch((error) => {
      handlerPromise = null;
      throw error;
    });
  }
  return handlerPromise;
}

export async function handleNextRequest(request: Request): Promise<Response> {
  try {
    const handler = await getRuntimeHandler();
    return await handler(request);
  } catch (error) {
    console.error('Family Gateway request failed', error);
    return json(500, {
      error: { code: 'internal_error', message: 'Something went wrong on our side. Try again.' },
    });
  }
}
