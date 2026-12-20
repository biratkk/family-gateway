import type { Config, OidcConfig } from './config.ts';
import type { Db } from './db/app-db.ts';
import type { OidcClient, FetchLike } from './auth/oidc.ts';
import type { Clock } from './lib/time.ts';
import type { RateLimiter } from './lib/rate-limit.ts';

export interface AppContext {
  config: Config;
  db: Db;
  clock: Clock;
  rateLimiter: RateLimiter;
  oidc: OidcClient | null;
  fetchImpl: FetchLike;
}

export function oidcConfigOf(config: Config): OidcConfig | null {
  return config.oidc;
}
