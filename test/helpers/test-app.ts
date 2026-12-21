import { randomBytes } from 'node:crypto';
import { OidcClient } from '../../src/auth/oidc.ts';
import { loadConfig, type Config } from '../../src/config.ts';
import type { AppContext } from '../../src/context.ts';
import { migrateDatabase, openAppDatabase, type Db } from '../../src/db/open-database.ts';
import { createDispatcher } from '../../src/http/router.ts';
import { RateLimiter } from '../../src/lib/rate-limit.ts';
import { ManualClock } from '../../src/lib/time.ts';
import type { MockOidcProvider } from './mock-oidc.ts';
import { createTestAdminClient, getLoopbackTestDatabaseUrl, parseLoopbackTestDatabaseUrl, type TestDatabaseConnection } from './test-database.ts';

export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
const DEFAULT_TEST_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/family_gateway';

export interface TestCookie {
  name: string;
  value: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
  path?: string;
  maxAge?: number;
}

export interface TestResponse {
  statusCode: number;
  headers: Record<string, string | string[]>;
  body: string;
  cookies: TestCookie[];
  json<T = unknown>(): T;
}

export interface InjectOptions {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: unknown;
}

export interface TestApp {
  inject(options: InjectOptions): Promise<TestResponse>;
  close(): Promise<void>;
}

export interface TestHarness {
  ctx: AppContext;
  app: TestApp;
  clock: ManualClock;
  db: Db;
  close(): Promise<void>;
}

export function makeTestConfig(env: Record<string, string | undefined> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL,
    ...(env.DATABASE_URL ? {} : { DATABASE_SSL_MODE: process.env.TEST_DATABASE_SSL_MODE ?? 'disable' }),
    FAMILY_GATEWAY_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    APP_BASE_URL: 'http://localhost:3000',
    ...env,
  });
}

function parseSetCookie(raw: string): TestCookie | null {
  const [nameValue, ...attributes] = raw.split(';').map((part) => part.trim());
  if (!nameValue) return null;
  const index = nameValue.indexOf('=');
  if (index <= 0) return null;
  const cookie: TestCookie = {
    name: nameValue.slice(0, index),
    value: decodeURIComponent(nameValue.slice(index + 1)),
    httpOnly: false,
    secure: false,
  };
  for (const attribute of attributes) {
    const lower = attribute.toLowerCase();
    if (lower === 'httponly') cookie.httpOnly = true;
    else if (lower === 'secure') cookie.secure = true;
    else if (lower.startsWith('max-age=')) cookie.maxAge = Number(attribute.slice('max-age='.length));
    else if (lower.startsWith('path=')) cookie.path = attribute.slice('path='.length);
    else if (lower.startsWith('samesite=')) cookie.sameSite = attribute.slice('samesite='.length);
  }
  return cookie;
}

function toTestResponse(response: Response, body: string): TestResponse {
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    if (key === 'set-cookie') return;
    headers[key.toLowerCase()] = value;
  });
  const rawCookies = response.headers.getSetCookie();
  if (rawCookies.length > 0) headers['set-cookie'] = rawCookies;
  const cookies = rawCookies.map(parseSetCookie).filter((cookie): cookie is TestCookie => cookie !== null);
  return {
    statusCode: response.status,
    headers,
    body,
    cookies,
    json<T = unknown>(): T {
      return JSON.parse(body) as T;
    },
  };
}

export function createTestApp(dispatcher: (request: Request) => Promise<Response>): TestApp {
  return {
    async inject(options: InjectOptions): Promise<TestResponse> {
      const headers = new Headers();
      for (const [name, value] of Object.entries(options.headers ?? {})) headers.set(name, value);
      let body: string | undefined;
      if (options.payload !== undefined) {
        if (typeof options.payload === 'string') body = options.payload;
        else body = JSON.stringify(options.payload);
        if (!headers.has('content-type')) headers.set('content-type', 'application/json');
      }
      const url = options.url.startsWith('http') ? options.url : `http://localhost:3000${options.url}`;
      const request = new Request(url, {
        method: options.method,
        headers,
        ...(body !== undefined && options.method !== 'GET' && options.method !== 'HEAD' ? { body } : {}),
      });
      const response = await dispatcher(request);
      const text = await response.text();
      return toTestResponse(response, text);
    },
    async close(): Promise<void> {
      return undefined;
    },
  };
}

export async function createHarness(options: {
  oidc?: MockOidcProvider;
  clock?: ManualClock;
  env?: Record<string, string | undefined>;
  backend?: 'postgres';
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
  const testDatabaseUrl = getLoopbackTestDatabaseUrl();
  if (!testDatabaseUrl) {
    throw new Error('TEST_DATABASE_URL is required. Start a local PostgreSQL instance and set TEST_DATABASE_URL.');
  }
  const testDatabaseConnection: TestDatabaseConnection = parseLoopbackTestDatabaseUrl(testDatabaseUrl);
  const schema = options.schema ?? `fg_test_${randomBytes(6).toString('hex')}`;
  const ownsSchema = !options.schema;
  env.DATABASE_URL = testDatabaseUrl;
  env.DATABASE_SSL_MODE = process.env.TEST_DATABASE_SSL_MODE ?? 'disable';
  env.DATABASE_SCHEMA = schema;
  const config = makeTestConfig(env);
  await migrateDatabase(config.database, { schema });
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
  const app = createTestApp(createDispatcher(ctx));
  return {
    ctx,
    app,
    clock,
    db,
    close: async () => {
      await db.close();
      if (ownsSchema) {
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

export function cookieHeader(response: TestResponse): string {
  return (response.cookies ?? []).map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
}

export function findCookie(response: TestResponse, name: string): string | undefined {
  return (response.cookies ?? []).find((cookie) => cookie.name === name)?.value;
}

export class BrowserSession {
  cookies = new Map<string, string>();
  csrfToken: string | null = null;
  private readonly app: TestApp;

  constructor(app: TestApp) {
    this.app = app;
  }

  absorb(response: TestResponse): void {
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
  }): Promise<TestResponse> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (this.cookies.size > 0) headers.cookie = this.header();
    if (options.csrf && this.csrfToken) headers['x-csrf-token'] = this.csrfToken;
    const response = await this.app.inject({
      method: options.method,
      url: options.url,
      headers,
      ...(options.payload !== undefined ? { payload: options.payload } : {}),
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

export async function devSignIn(app: TestApp, email: string, name?: string): Promise<BrowserSession> {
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
