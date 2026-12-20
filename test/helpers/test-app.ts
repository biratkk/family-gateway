import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { randomBytes } from 'node:crypto';
import { buildApp } from '../../src/app.ts';
import { OidcClient } from '../../src/auth/oidc.ts';
import { loadConfig, type Config } from '../../src/config.ts';
import type { AppContext } from '../../src/context.ts';
import { migrateDatabase, openAppDatabase, type Db } from '../../src/db/open-database.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';
import { ManualClock } from '../../src/lib/time.ts';
import type { MockOidcProvider } from './mock-oidc.ts';
import { createTestAdminClient, getLoopbackTestDatabaseUrl, parseLoopbackTestDatabaseUrl, type TestDatabaseConnection } from './test-database.ts';

export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');

export interface TestHarness {
  ctx: AppContext;
  app: FastifyInstance;
  clock: ManualClock;
  db: Db;
  close(): Promise<void>;
}

export function makeTestConfig(env: Record<string, string | undefined> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_PATH: ':memory:',
    FAMILY_GATEWAY_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    APP_BASE_URL: 'http://localhost:3000',
    ...env,
  });
}

export type TestBackend = 'sqlite' | 'postgres';

function selectedBackend(explicit?: TestBackend): TestBackend {
  if (explicit) return explicit;
  return process.env.TEST_DATABASE_URL ? 'postgres' : 'sqlite';
}

export async function createHarness(options: {
  oidc?: MockOidcProvider;
  clock?: ManualClock;
  env?: Record<string, string | undefined>;
  backend?: TestBackend;
  schema?: string;
} = {}): Promise<TestHarness> {
  const env: Record<string, string | undefined> = { ...(options.env ?? {}) };
  if (options.oidc) {
    env.OIDC_ISSUER = options.oidc.issuer;
    env.OIDC_CLIENT_ID = options.oidc.clientId;
    env.OIDC_CLIENT_SECRET = options.oidc.clientSecret;
    env.OIDC_DISCOVERY_URL = `${options.oidc.issuer}/.well-known/openid-configuration`;
    env.OIDC_REDIRECT_URI = 'http://localhost:3000/auth/callback';
  }
  const backend = selectedBackend(options.backend);
  let schema: string | undefined;
  let ownsSchema = false;
  let testDatabaseUrl: string | null = null;
  let testDatabaseConnection: TestDatabaseConnection | null = null;
  if (backend === 'postgres') {
    testDatabaseUrl = getLoopbackTestDatabaseUrl();
    if (!testDatabaseUrl) throw new Error('TEST_DATABASE_URL is required for the PostgreSQL test backend.');
    testDatabaseConnection = parseLoopbackTestDatabaseUrl(testDatabaseUrl);
    schema = options.schema ?? `fg_test_${randomBytes(6).toString('hex')}`;
    ownsSchema = !options.schema;
    env.DATABASE_URL = testDatabaseUrl;
    env.DATABASE_SSL_MODE = process.env.TEST_DATABASE_SSL_MODE ?? 'disable';
    delete env.DATABASE_PATH;
  }
  const config = makeTestConfig(env);
  if (config.database.driver === 'postgres') {
    await migrateDatabase(config.database, { schema });
  }
  const db = await openAppDatabase(config.database, { schema });
  const clock = options.clock ?? new ManualClock('2026-12-16T12:00:00Z');
  const ctx: AppContext = {
    config,
    db,
    clock,
    rateLimiter: new RateLimiter(clock),
    oidc: config.oidc ? new OidcClient(config.oidc) : null,
    fetchImpl: fetch,
  };
  const app = await buildApp(ctx, { logger: false });
  return {
    ctx,
    app,
    clock,
    db,
    close: async () => {
      await app.close();
      await db.close();
      if (ownsSchema && schema && testDatabaseConnection) {
        const client = createTestAdminClient(testDatabaseConnection);
        await client.connect();
        try {
          await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } finally {
          await client.end();
        }
      }
    },
  };
}

export function cookieHeader(response: LightMyRequestResponse): string {
  const cookies = response.cookies ?? [];
  return cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

export function findCookie(response: LightMyRequestResponse, name: string): string | undefined {
  return (response.cookies ?? []).find((cookie) => cookie.name === name)?.value;
}

export class BrowserSession {
  cookies = new Map<string, string>();
  csrfToken: string | null = null;
  private readonly app: FastifyInstance;

  constructor(app: FastifyInstance) {
    this.app = app;
  }

  absorb(response: LightMyRequestResponse): void {
    for (const cookie of response.cookies ?? []) {
      if (cookie.value === '' || cookie.maxAge === 0) {
        this.cookies.delete(cookie.name);
      } else {
        this.cookies.set(cookie.name, cookie.value);
      }
    }
  }

  header(): string {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async request(options: {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
    url: string;
    payload?: unknown;
    csrf?: boolean;
    headers?: Record<string, string>;
  }): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (this.cookies.size > 0) headers.cookie = this.header();
    if (options.csrf && this.csrfToken) headers['x-csrf-token'] = this.csrfToken;
    const response = await this.app.inject({
      method: options.method,
      url: options.url,
      headers,
      ...(options.payload !== undefined ? { payload: options.payload as object } : {}),
    });
    this.absorb(response);
    return response;
  }

  async refreshSession(): Promise<{
    authenticated: boolean;
    user: { id: string; email: string; name: string } | null;
    csrfToken: string | null;
  }> {
    const response = await this.request({ method: 'GET', url: '/api/session' });
    const body = response.json() as {
      authenticated: boolean;
      user: { id: string; email: string; name: string } | null;
      csrfToken: string | null;
    };
    this.csrfToken = body.csrfToken;
    return body;
  }
}

export async function devSignIn(app: FastifyInstance, email: string, name?: string): Promise<BrowserSession> {
  const browser = new BrowserSession(app);
  const response = await app.inject({
    method: 'POST',
    url: '/auth/dev',
    payload: { email, name: name ?? email.split('@')[0], returnTo: '/app' },
  });
  if (response.statusCode !== 200) {
    throw new Error(`Dev sign-in failed for ${email}: ${response.statusCode} ${response.body}`);
  }
  browser.absorb(response);
  await browser.refreshSession();
  return browser;
}
