import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { chromium } from 'playwright';
import { startE2EServer } from '../helpers/e2e-server.ts';
import { pickHostEnv } from '../helpers/host-env.ts';
import { startMockOidcProvider } from '../helpers/mock-oidc.ts';
import { startMockUpstream } from '../helpers/mock-upstream.ts';
import {
  createTestAdminClient,
  getLoopbackTestDatabaseUrl,
  parseLoopbackTestDatabaseUrl,
  testDatabaseClientConfig,
  type TestDatabaseConnection,
} from '../helpers/test-database.ts';
import { makeTestConfig } from '../helpers/test-app.ts';
import { migrateDatabase } from '../../src/db/open-database.ts';

const adminUrl = getLoopbackTestDatabaseUrl() ?? undefined;
const adminConnection: TestDatabaseConnection | null = adminUrl ? parseLoopbackTestDatabaseUrl(adminUrl) : null;
const skip = adminUrl ? false : 'TEST_DATABASE_URL must point to a loopback disposable PostgreSQL test database';

function uniqueName(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a port.');
  const port = address.port;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

function createCertificate(directory: string): { key: string; cert: string; certPath: string } {
  const keyPath = join(directory, 'key.pem');
  const certPath = join(directory, 'cert.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  return { key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8'), certPath };
}

async function createDisposableDatabase(): Promise<{
  url: string;
  connection: TestDatabaseConnection;
  drop(): Promise<void>;
}> {
  if (!adminUrl || !adminConnection) throw new Error('TEST_DATABASE_URL is not set.');
  const name = uniqueName('fg_e2e');
  const admin = createTestAdminClient(adminConnection);
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const connection: TestDatabaseConnection = { ...adminConnection, database: name };
  return {
    url: url.toString(),
    connection,
    drop: async () => {
      const cleanup = createTestAdminClient(adminConnection);
      await cleanup.connect();
      try {
        await cleanup.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
          [name],
        );
        await cleanup.query(`DROP DATABASE IF EXISTS "${name}"`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

async function startHttpsProxy(
  targetPort: number,
  port: number,
  tls: { key: string; cert: string },
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (request, response) => {
    const forwardedFor = request.socket.remoteAddress ?? '127.0.0.1';
    const headers: Record<string, string | string[] | undefined> = {
      ...request.headers,
      host: `127.0.0.1:${targetPort}`,
      'x-forwarded-proto': 'https',
      'x-forwarded-host': request.headers.host ?? `localhost:${port}`,
      'x-forwarded-for': forwardedFor,
    };
    const upstream = httpRequest(
      {
        host: '127.0.0.1',
        port: targetPort,
        method: request.method,
        path: request.url,
        headers,
      },
      (upstreamResponse) => {
        response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      },
    );
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502);
      response.end();
    });
    request.pipe(upstream);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  return {
    url: `https://localhost:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function fetchSession(
  page: import('playwright').Page,
): Promise<{ status: number; cacheControl: string | null; body: Record<string, unknown> }> {
  return page.evaluate(async () => {
    const response = await fetch('/api/session', { credentials: 'same-origin' });
    return {
      status: response.status,
      cacheControl: response.headers.get('cache-control'),
      body: (await response.json()) as Record<string, unknown>,
    };
  });
}

test(
  'real browser Google sign-in, groups, provider refresh/disconnect, and sign-out work through an HTTPS proxy on PostgreSQL',
  { skip, timeout: 120_000 },
  async () => {
    const directory = mkdtempSync(join(tmpdir(), 'family-gateway-pg-e2e-'));
    const tls = createCertificate(directory);
    const database = await createDisposableDatabase();
    const oidc = await startMockOidcProvider({ tls: { key: tls.key, cert: tls.cert } });
    const upstream = await startMockUpstream({ tls: { key: tls.key, cert: tls.cert } });
    const proxyPort = await freePort();
    const proxyUrl = `https://localhost:${proxyPort}`;
    let server: Awaited<ReturnType<typeof startE2EServer>> | undefined;
    let proxy: Awaited<ReturnType<typeof startHttpsProxy>> | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const OPENROUTER_KEY = 'sk-or-v1-https-proxy-postgres-key-123456';
    try {
      const migrationConfig = makeTestConfig({ DATABASE_URL: database.url, DATABASE_SSL_MODE: 'disable' });
      if (migrationConfig.database.driver !== 'postgres') throw new Error('expected PostgreSQL migration config');
      const unmigratedStartup = spawnSync(process.execPath, ['--experimental-strip-types', 'src/server.ts'], {
        cwd: resolve(import.meta.dirname, '../..'),
        env: {
          ...pickHostEnv(),
          NODE_ENV: 'production',
          APP_BASE_URL: proxyUrl,
          OIDC_ISSUER: oidc.issuer,
          OIDC_CLIENT_ID: oidc.clientId,
          OIDC_CLIENT_SECRET: oidc.clientSecret,
          OIDC_REDIRECT_URI: `${proxyUrl}/auth/callback`,
          DATABASE_URL: database.url,
          DATABASE_MIGRATION_URL: database.url,
          DATABASE_SSL_MODE: 'disable',
          FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 5).toString('base64'),
          HOST: '127.0.0.1',
          PORT: String(await freePort()),
        },
        encoding: 'utf8',
        timeout: 10_000,
      });
      assert.notEqual(unmigratedStartup.status, 0, 'server must refuse to serve an uninitialized PostgreSQL database');
      assert.match(unmigratedStartup.stderr, /schema.*is not initialized/);
      const unmigratedClient = new pg.Client(testDatabaseClientConfig(database.connection));
      await unmigratedClient.connect();
      try {
        const tables = await unmigratedClient.query<{ n: string }>(
          "SELECT COUNT(*)::text AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')",
        );
        assert.equal(tables.rows[0]?.n, '0', 'unmigrated serving process must not create tables');
      } finally {
        await unmigratedClient.end();
      }
      await migrateDatabase(migrationConfig.database);
      server = await startE2EServer({
        NODE_ENV: 'production',
        APP_BASE_URL: proxyUrl,
        OIDC_ISSUER: oidc.issuer,
        OIDC_CLIENT_ID: oidc.clientId,
        OIDC_CLIENT_SECRET: oidc.clientSecret,
        OIDC_DISCOVERY_URL: `${oidc.issuer}/.well-known/openid-configuration`,
        OIDC_REDIRECT_URI: `${proxyUrl}/auth/callback`,
        DATABASE_URL: database.url,
        DATABASE_SSL_MODE: 'disable',
        NODE_EXTRA_CA_CERTS: tls.certPath,
        TRUST_PROXY: 'loopback',
        AUTH_DEV_MODE: 'false',
        OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
        ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
        OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
        RATE_LIMIT_AUTH_PER_MINUTE: '200',
        RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
      });
      proxy = await startHttpsProxy(server.port, proxyPort, tls);
      browser = await chromium.launch();
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();

      oidc.user = { sub: 'google-sub-https-grace', email: 'grace@example.test', email_verified: true, name: 'Grace Hopper' };
      await page.goto(`${proxyUrl}/signin`);
      await page.getByRole('link', { name: 'Continue with Google' }).click();
      await page.waitForURL(`${proxyUrl}/app`);
      await page.getByTestId('nav-user').waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId('nav-user').textContent(), 'Grace Hopper');

      const cookies = await context.cookies(proxyUrl);
      const sessionCookie = cookies.find((cookie) => cookie.name === 'fg_session');
      assert.ok(sessionCookie, 'session cookie is set through the HTTPS proxy');
      assert.equal(sessionCookie.secure, true, 'HTTPS base URL marks the session cookie Secure');
      assert.equal(sessionCookie.httpOnly, true);
      assert.equal(sessionCookie.sameSite, 'Lax');

      const session = await fetchSession(page);
      assert.equal(session.status, 200);
      assert.equal(session.cacheControl, 'no-store');
      assert.equal(session.body.authenticated, true);
      assert.equal((session.body.auth as { google: boolean; devMode: boolean }).google, true);
      assert.equal((session.body.auth as { devMode: boolean }).devMode, false);
      const userId = (session.body.user as { id: string }).id;
      const csrfToken = session.body.csrfToken as string;
      assert.ok(csrfToken);
      const tokensAfterFirstSignIn = oidc.tokenRequests;

      const withoutCsrf = await page.evaluate(async () => {
        const response = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ name: 'Missing CSRF' }),
        });
        return response.status;
      });
      assert.equal(withoutCsrf, 403, 'mutations without the CSRF header are rejected');

      await page.locator('#group-name').fill('Postgres Proxy House');
      await page.getByRole('button', { name: 'Create private group' }).click();
      await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
      await page.getByRole('heading', { level: 1, name: 'Postgres Proxy House' }).waitFor({ state: 'visible' });
      const groupPath = new URL(page.url()).pathname;

      const inviteSection = page.locator('section[aria-labelledby="invite-title"]');
      await inviteSection.locator('#invite-email').fill('linus@example.test');
      await inviteSection.getByRole('button', { name: 'Create invitation' }).click();
      await inviteSection.getByText('Invitation link for linus@example.test').waitFor({ state: 'visible' });
      const inviteLink = await inviteSection.locator('#invite-link').inputValue();
      assert.ok(inviteLink.startsWith(`${proxyUrl}/invite/`), inviteLink);
      const invitePath = new URL(inviteLink).pathname;

      const secondContext = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
      const secondPage = await secondContext.newPage();
      oidc.user = { sub: 'google-sub-https-linus', email: 'linus@example.test', email_verified: true, name: 'Linus Torvalds' };
      await secondPage.goto(`${proxyUrl}${invitePath}`);
      await secondPage.getByRole('link', { name: 'Sign in to accept' }).click();
      await secondPage.getByRole('link', { name: 'Continue with Google' }).click();
      await secondPage.waitForURL(`${proxyUrl}${invitePath}`);
      await secondPage.getByRole('button', { name: 'Join Postgres Proxy House' }).click();
      await secondPage.waitForURL(`${proxyUrl}${groupPath}`);
      await secondPage.getByRole('heading', { level: 1, name: 'Postgres Proxy House' }).waitFor({ state: 'visible' });
      await secondPage.getByText('Linus Torvalds').first().waitFor({ state: 'visible' });

      await page.reload();
      await page.getByRole('heading', { level: 1, name: 'Postgres Proxy House' }).waitFor({ state: 'visible' });
      await page.getByText('Linus Torvalds').first().waitFor({ state: 'visible' });
      await secondContext.close();

      await page.goto(`${proxyUrl}/app/providers`);
      await page.locator('#connect-label').fill('Proxy key');
      await page.locator('#connect-key').fill(OPENROUTER_KEY);
      await page.getByRole('button', { name: 'Verify and connect' }).click();
      await page.getByText(/key verified and saved encrypted at rest/).waitFor({ state: 'visible' });
      assert.ok(!(await page.content()).includes(OPENROUTER_KEY), 'provider key is never returned to the browser');
      const created = await page.evaluate(async () => {
        const response = await fetch('/api/providers', { credentials: 'same-origin' });
        return (await response.json()) as { connections: Array<{ id: string; label: string; usage: { limitUnits: number } }> };
      });
      const connection = created.connections.find((item) => item.label === 'Proxy key');
      assert.ok(connection);
      assert.equal(connection.usage.limitUnits, 20_000_000);

      upstream.openRouter = () => ({
        status: 200,
        body: { data: { label: 'Proxy key', limit: 30, limit_remaining: 25, usage: 5, limit_reset: 'weekly' } },
      });
      await page.getByRole('button', { name: 'Refresh Proxy key' }).click();
      await page.getByText(/Refreshed Proxy key/).waitFor({ state: 'visible' });
      const refreshed = await page.evaluate(async () => {
        const response = await fetch('/api/providers', { credentials: 'same-origin' });
        return (await response.json()) as { connections: Array<{ id: string; label: string; usage: { limitUnits: number } }> };
      });
      assert.equal(refreshed.connections.find((item) => item.label === 'Proxy key')?.usage.limitUnits, 30_000_000);

      await page.getByRole('button', { name: 'Disconnect Proxy key' }).click();
      await page.getByText(/Disconnected Proxy key/).waitFor({ state: 'visible' });
      const admin = new pg.Client(testDatabaseClientConfig(database.connection));
      await admin.connect();
      try {
        const row = await admin.query<{
          status: string;
          credential_ciphertext: string;
          credential_iv: string;
          credential_tag: string;
        }>(
          'SELECT status, credential_ciphertext, credential_iv, credential_tag FROM provider_connections WHERE id = $1',
          [connection.id],
        );
        assert.deepEqual(row.rows[0], {
          status: 'revoked',
          credential_ciphertext: '',
          credential_iv: '',
          credential_tag: '',
        });
      } finally {
        await admin.end();
      }

      const tokenRequestsBeforeSignOut = oidc.tokenRequests;
      await page.getByRole('button', { name: 'Sign out' }).click();
      await page.waitForURL(/\/signin(\?|$)/);
      const signedOutSession = await fetchSession(page);
      assert.equal(signedOutSession.body.authenticated, false);
      assert.equal(signedOutSession.cacheControl, 'no-store');
      assert.equal(oidc.tokenRequests, tokenRequestsBeforeSignOut, 'Family Gateway sign-out does not contact Google');

      oidc.user = { sub: 'google-sub-https-grace', email: 'grace@example.test', email_verified: true, name: 'Grace Hopper' };
      await page.goto(`${proxyUrl}/signin`);
      await page.getByRole('link', { name: 'Continue with Google' }).click();
      await page.waitForURL(`${proxyUrl}/app`);
      const repeated = await fetchSession(page);
      assert.equal((repeated.body.user as { id: string }).id, userId, 'repeat Google sign-in returns to the same account');
      assert.ok(oidc.tokenRequests > tokenRequestsBeforeSignOut);
      const cookiesAfter = await context.cookies(proxyUrl);
      assert.equal(cookiesAfter.find((cookie) => cookie.name === 'fg_session')?.secure, true);

      await page.goto(`${proxyUrl}${groupPath}`);
      await page.getByRole('heading', { level: 1, name: 'Postgres Proxy House' }).waitFor({ state: 'visible' });
      await page.getByText('Linus Torvalds').first().waitFor({ state: 'visible' });
      await context.close();
    } finally {
      await browser?.close();
      await proxy?.close();
      await server?.stop();
      await oidc.close();
      await upstream.close();
      await database.drop();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
