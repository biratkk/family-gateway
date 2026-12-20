import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, request as httpsRequest, type Server as HttpsServer } from 'node:https';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import pg from 'pg';
import { chromium } from 'playwright';
import { createGatewayProxy } from '../../api/_proxy.ts';
import { PROXY_SECRET_HEADER } from '../../src/shared/proxy-contract.ts';
import { migrateDatabase } from '../../src/db/open-database.ts';
import { startE2EServer } from '../helpers/e2e-server.ts';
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

const adminUrl = getLoopbackTestDatabaseUrl() ?? undefined;
const skip = adminUrl ? false : 'TEST_DATABASE_URL must point to a loopback disposable PostgreSQL test database';
const PROXY_SECRET = 'edge-e2e-proxy-secret-0123456789abcdef';
const REPO_ROOT = resolve(import.meta.dirname, '../..');
const CLIENT_DIST = join(REPO_ROOT, 'dist/client');

function uniqueName(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a port.');
  const port = address.port;
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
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
  if (!adminUrl) throw new Error('TEST_DATABASE_URL is not set.');
  const adminConnection = parseLoopbackTestDatabaseUrl(adminUrl);
  const name = uniqueName('fg_edge_e2e');
  const admin = createTestAdminClient(adminConnection);
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    connection: { ...adminConnection, database: name },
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

async function listen(server: HttpServer | HttpsServer, port: number): Promise<void> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(port, '127.0.0.1', () => resolveListen());
  });
}

function closeServer(server: HttpServer | HttpsServer): Promise<void> {
  return new Promise((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}

async function startSimulatedRailwayEdge(
  targetPort: number,
  port: number,
  tls: { key: string; cert: string },
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (request, response) => {
    const headers: Record<string, string | string[] | undefined> = {
      ...request.headers,
      host: `127.0.0.1:${targetPort}`,
      'x-forwarded-for': '198.51.100.200',
      'x-forwarded-proto': 'http',
      'x-real-ip': '198.51.100.200',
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
  await listen(server, port);
  return {
    url: `https://localhost:${port}`,
    close: () => closeServer(server),
  };
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

function applyEdgeHeaders(response: ServerResponse, pathname: string, isHtml: boolean): void {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (isHtml) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', HTML_CSP);
  } else if (pathname.startsWith('/assets/')) {
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (pathname.startsWith('/fonts/')) {
    response.setHeader('Cache-Control', 'public, max-age=604800');
  }
}

interface SimulatedEdgeResponse {
  method: string;
  path: string;
  status: number;
  location: string | undefined;
  setCookie: string[];
}

function startSimulatedVercelEdge(
  port: number,
  tls: { key: string; cert: string },
  proxy: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): Promise<{ url: string; records: SimulatedEdgeResponse[]; close(): Promise<void> }> {
  const records: SimulatedEdgeResponse[] = [];
  const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (request, response) => {
    const rawUrl = request.url ?? '/';
    const pathname = rawUrl.split('?')[0] ?? '/';
    if (pathname.startsWith('/api/') || pathname === '/api' || pathname.startsWith('/auth/') || pathname === '/auth') {
      request.headers['x-vercel-forwarded-for'] = '127.0.0.1';
      request.headers['x-real-ip'] = '198.51.100.99';
      request.headers['x-forwarded-for'] = '198.51.100.88';
      response.on('finish', () => {
        const setCookieHeader = response.getHeader('set-cookie');
        const location = response.getHeader('location');
        records.push({
          method: request.method ?? 'GET',
          path: rawUrl,
          status: response.statusCode,
          location: typeof location === 'string' ? location : undefined,
          setCookie: Array.isArray(setCookieHeader)
            ? setCookieHeader.map(String)
            : setCookieHeader
              ? [String(setCookieHeader)]
              : [],
        });
      });
      void proxy(request, response);
      return;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      response.writeHead(400).end('bad request');
      return;
    }
    const candidate = resolve(CLIENT_DIST, ...decoded.split('/').filter(Boolean));
    const withinRoot = candidate === CLIENT_DIST || candidate.startsWith(CLIENT_DIST + sep);
    let isFile = false;
    try {
      isFile = withinRoot && existsSync(candidate) && statSync(candidate).isFile();
    } catch {
      isFile = false;
    }
    const looksLikeAsset = decoded.startsWith('/assets/') || decoded.startsWith('/fonts/') || extname(decoded) !== '';
    const filePath = isFile && extname(candidate) !== '' ? candidate : join(CLIENT_DIST, 'index.html');
    if (looksLikeAsset && !isFile) {
      applyEdgeHeaders(response, decoded, false);
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }
    const isHtml = extname(filePath) === '.html';
    const contentType = CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    applyEdgeHeaders(response, decoded, isHtml);
    response.writeHead(200, { 'content-type': contentType });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(filePath).pipe(response);
  });
  return new Promise((resolveStart, rejectStart) => {
    server.once('error', rejectStart);
    listen(server, port)
      .then(() => resolveStart({ url: `https://localhost:${port}`, records, close: () => closeServer(server) }))
      .catch(rejectStart);
  });
}

function tlsRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; ca?: string; rejectUnauthorized?: boolean } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = httpsRequest(
      {
        host: 'localhost',
        port,
        method: options.method ?? 'GET',
        path,
        headers: { host: `localhost:${port}`, ...(options.headers ?? {}) },
        rejectUnauthorized: options.rejectUnauthorized ?? false,
        ...(options.ca ? { ca: options.ca } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolveRequest({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', rejectRequest);
    req.end();
  });
}

function plainRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolveRequest({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', rejectRequest);
    req.end();
  });
}

async function fetchSession(page: import('playwright').Page): Promise<{
  status: number;
  cacheControl: string | null;
  body: Record<string, unknown>;
}> {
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
  'local single-origin proxy + HTTPS edge simulation runs production sign-in, groups, providers, and headers on PostgreSQL',
  { skip, timeout: 120_000 },
  async () => {
    assert.ok(existsSync(join(CLIENT_DIST, 'index.html')), 'run npm run build before this E2E test');
    const directory = mkdtempSync(join(tmpdir(), 'family-gateway-edge-e2e-'));
    const tls = createCertificate(directory);
    const database = await createDisposableDatabase();
    const oidc = await startMockOidcProvider({ tls: { key: tls.key, cert: tls.cert } });
    const upstream = await startMockUpstream({ tls: { key: tls.key, cert: tls.cert } });
    const edgePort = await freePort();
    const edgeUrl = `https://localhost:${edgePort}`;
    let backend: Awaited<ReturnType<typeof startE2EServer>> | undefined;
    let railwayEdge: Awaited<ReturnType<typeof startSimulatedRailwayEdge>> | undefined;
    let vercelEdge: Awaited<ReturnType<typeof startSimulatedVercelEdge>> | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const OPENROUTER_KEY = 'sk-or-v1-edge-proxy-postgres-key-123456';
    try {
      const migrationConfig = makeTestConfig({
        NODE_ENV: 'production',
        APP_BASE_URL: edgeUrl,
        DATABASE_URL: database.url,
        DATABASE_SSL_MODE: 'disable',
      });
      if (migrationConfig.database.driver !== 'postgres') throw new Error('expected PostgreSQL migration config');
      await migrateDatabase(migrationConfig.database);

      backend = await startE2EServer({
        NODE_ENV: 'production',
        APP_BASE_URL: edgeUrl,
        OIDC_ISSUER: oidc.issuer,
        OIDC_CLIENT_ID: oidc.clientId,
        OIDC_CLIENT_SECRET: oidc.clientSecret,
        OIDC_DISCOVERY_URL: `${oidc.issuer}/.well-known/openid-configuration`,
        OIDC_REDIRECT_URI: `${edgeUrl}/auth/callback`,
        DATABASE_URL: database.url,
        DATABASE_SSL_MODE: 'disable',
        NODE_EXTRA_CA_CERTS: tls.certPath,
        PROXY_SHARED_SECRET: PROXY_SECRET,
        TRUST_PROXY: 'false',
        AUTH_DEV_MODE: 'false',
        OPENCODE_PILOT_ENABLED: 'false',
        OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
        ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
        OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
        RATE_LIMIT_AUTH_PER_MINUTE: '200',
        RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
      });
      const railwayPort = await freePort();
      railwayEdge = await startSimulatedRailwayEdge(backend.port, railwayPort, tls);
      const proxy = createGatewayProxy({
        backendOrigin: railwayEdge.url,
        proxySecret: PROXY_SECRET,
        tlsCa: tls.cert,
      });
      vercelEdge = await startSimulatedVercelEdge(edgePort, tls, proxy);
      const edgeRecords = vercelEdge.records;

      const home = await tlsRequest(edgePort, '/');
      assert.equal(home.status, 200);
      assert.match(home.headers['content-type'] ?? '', /^text\/html/);
      assert.equal(home.headers['cache-control'], 'no-store');
      assert.equal(home.headers['content-security-policy'], HTML_CSP);
      assert.equal(home.headers['x-content-type-options'], 'nosniff');
      assert.equal(home.headers['referrer-policy'], 'same-origin');
      assert.equal(home.headers['x-frame-options'], 'DENY');
      assert.match(home.headers['strict-transport-security'] ?? '', /max-age=31536000/);
      const assetPath = home.body.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
      assert.ok(assetPath, 'index.html references a built module script');
      const asset = await tlsRequest(edgePort, assetPath);
      assert.equal(asset.status, 200);
      assert.match(asset.headers['content-type'] ?? '', /javascript/);
      assert.match(asset.headers['cache-control'] ?? '', /immutable/);
      const deepLink = await tlsRequest(edgePort, '/app/providers');
      assert.equal(deepLink.status, 200);
      assert.equal(deepLink.headers['cache-control'], 'no-store');
      assert.equal(deepLink.headers['content-security-policy'], HTML_CSP);
      const font = await tlsRequest(edgePort, '/fonts/fraunces-latin-full-normal.woff2');
      assert.equal(font.status, 200);
      assert.match(font.headers['cache-control'] ?? '', /max-age=604800/);

      const health = await tlsRequest(edgePort, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.headers['cache-control'], 'no-store');
      assert.equal(health.headers['x-content-type-options'], 'nosniff');
      assert.equal(JSON.parse(health.body).status, 'ok');

      const anonymous = await tlsRequest(edgePort, '/api/session');
      assert.equal(anonymous.status, 200);
      assert.equal(anonymous.headers['cache-control'], 'no-store');
      assert.equal(JSON.parse(anonymous.body).authenticated, false);
      const missingApi = await tlsRequest(edgePort, '/api/does-not-exist');
      assert.equal(missingApi.status, 404);
      assert.equal(missingApi.headers['cache-control'], 'no-store');
      assert.equal(JSON.parse(missingApi.body).error.code, 'not_found');

      const callbackWithoutState = await tlsRequest(edgePort, '/auth/callback?code=missing&state=missing');
      assert.equal(callbackWithoutState.status, 302);
      assert.equal(callbackWithoutState.headers.location, '/signin?error=state');
      assert.equal(callbackWithoutState.headers['cache-control'], 'no-store');
      const callbackCookies = callbackWithoutState.headers['set-cookie'];
      assert.ok(
        Array.isArray(callbackCookies) &&
          callbackCookies.some((cookie) => cookie.startsWith('fg_oidc=') && cookie.includes('Path=/auth')),
        'the proxied /auth/callback route clears the OIDC state cookie on the Vercel origin',
      );

      const directBlocked = await plainRequest(backend.port, '/api/session');
      assert.equal(directBlocked.status, 403);
      assert.equal(directBlocked.headers['cache-control'], 'no-store');
      assert.equal(JSON.parse(directBlocked.body).error.code, 'proxy_required');
      const directWrongSecret = await plainRequest(backend.port, '/api/session', {
        headers: { [PROXY_SECRET_HEADER]: 'wrong-secret-0123456789abcdefghijklmnop' },
      });
      assert.equal(directWrongSecret.status, 403);
      const directSpoofedForwarding = await plainRequest(backend.port, '/api/session', {
        headers: {
          'x-forwarded-for': '203.0.113.10',
          'x-vercel-forwarded-for': '203.0.113.11',
          'x-real-ip': '203.0.113.12',
          'x-family-gateway-client-ip': '203.0.113.13',
        },
      });
      assert.equal(directSpoofedForwarding.status, 403);
      const directHealth = await plainRequest(backend.port, '/api/health');
      assert.equal(directHealth.status, 200);
      assert.equal(directHealth.headers['cache-control'], 'no-store');

      browser = await chromium.launch();
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
      const page = await context.newPage();

      oidc.user = { sub: 'google-sub-edge-grace', email: 'grace@example.test', email_verified: true, name: 'Grace Hopper' };
      await page.goto(`${edgeUrl}/signin`);
      await page.getByRole('link', { name: 'Continue with Google' }).click();
      await page.waitForURL(`${edgeUrl}/app`);
      await page.getByTestId('nav-user').waitFor({ state: 'visible' });
      assert.equal(await page.getByTestId('nav-user').textContent(), 'Grace Hopper');

      assert.equal(
        edgeRecords.some((record) => record.path.includes('__gateway_auth')),
        false,
        'browser auth requests reach the gateway function through the preserved /auth paths, not a legacy rewrite prefix',
      );
      const authStartIndex = edgeRecords.findIndex((record) => record.path.startsWith('/auth/google?'));
      assert.ok(authStartIndex >= 0, 'the browser started Google sign-in through the simulated Vercel edge');
      const authStart = edgeRecords[authStartIndex]!;
      assert.equal(authStart.status, 302);
      assert.ok(
        authStart.setCookie.some(
          (cookie) =>
            cookie.startsWith('fg_oidc=') &&
            cookie.includes('Path=/auth') &&
            cookie.includes('HttpOnly') &&
            cookie.includes('Secure') &&
            cookie.includes('SameSite=Lax'),
        ),
        'the OIDC state cookie is scoped to /auth on the Vercel origin with Secure, HttpOnly, SameSite=Lax',
      );
      const authCallback = edgeRecords
        .slice(authStartIndex + 1)
        .find((record) => record.path.startsWith('/auth/callback?'));
      assert.ok(authCallback, 'Google redirected back through the Vercel /auth/callback route');
      assert.equal(authCallback.status, 302);
      assert.equal(authCallback.location, '/app');
      assert.ok(
        authCallback.setCookie.some(
          (cookie) =>
            cookie.startsWith('fg_session=') &&
            cookie.includes('Path=/') &&
            cookie.includes('HttpOnly') &&
            cookie.includes('Secure') &&
            cookie.includes('SameSite=Lax'),
        ),
        'the callback sets the Secure HttpOnly SameSite session cookie on the Vercel origin',
      );
      assert.ok(
        authCallback.setCookie.some((cookie) => cookie.startsWith('fg_oidc=;') && cookie.includes('Path=/auth')),
        'the callback clears the OIDC state cookie after exchanging the code',
      );

      const cookies = await context.cookies(edgeUrl);
      const sessionCookie = cookies.find((cookie) => cookie.name === 'fg_session');
      assert.ok(sessionCookie, 'session cookie is set on the Vercel origin through the proxy');
      assert.equal(sessionCookie.secure, true);
      assert.equal(sessionCookie.httpOnly, true);
      assert.equal(sessionCookie.sameSite, 'Lax');
      assert.equal(cookies.some((cookie) => cookie.name === 'fg_oidc'), false, 'OIDC state cookie is gone after callback');

      const session = await fetchSession(page);
      assert.equal(session.status, 200);
      assert.equal(session.cacheControl, 'no-store');
      assert.equal(session.body.authenticated, true);
      assert.equal((session.body.auth as { google: boolean; devMode: boolean }).google, true);
      assert.equal((session.body.auth as { devMode: boolean }).devMode, false);
      const userId = (session.body.user as { id: string }).id;
      const withoutCsrf = await page.evaluate(async () => {
        const response = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ name: 'Missing CSRF' }),
        });
        return { status: response.status, cacheControl: response.headers.get('cache-control') };
      });
      assert.equal(withoutCsrf.status, 403);
      assert.equal(withoutCsrf.cacheControl, 'no-store');

      await page.goto(`${edgeUrl}/app`);
      await page.locator('#group-name').fill('Edge Proxy House');
      await page.getByRole('button', { name: 'Create private group' }).click();
      await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
      await page.getByRole('heading', { level: 1, name: 'Edge Proxy House' }).waitFor({ state: 'visible' });
      const groupPath = new URL(page.url()).pathname;

      const inviteSection = page.locator('section[aria-labelledby="invite-title"]');
      await inviteSection.locator('#invite-email').fill('linus@example.test');
      await inviteSection.getByRole('button', { name: 'Create invitation' }).click();
      await inviteSection.getByText('Invitation link for linus@example.test').waitFor({ state: 'visible' });
      const inviteLink = await inviteSection.locator('#invite-link').inputValue();
      assert.ok(inviteLink.startsWith(`${edgeUrl}/invite/`), inviteLink);
      const invitePath = new URL(inviteLink).pathname;

      const secondContext = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
      const secondPage = await secondContext.newPage();
      oidc.user = { sub: 'google-sub-edge-linus', email: 'linus@example.test', email_verified: true, name: 'Linus Torvalds' };
      await secondPage.goto(`${edgeUrl}${invitePath}`);
      await secondPage.getByRole('link', { name: 'Sign in to accept' }).click();
      await secondPage.getByRole('link', { name: 'Continue with Google' }).click();
      await secondPage.waitForURL(`${edgeUrl}${invitePath}`);
      await secondPage.getByRole('button', { name: 'Join Edge Proxy House' }).click();
      await secondPage.waitForURL(`${edgeUrl}${groupPath}`);
      await secondPage.getByRole('heading', { level: 1, name: 'Edge Proxy House' }).waitFor({ state: 'visible' });
      await secondPage.getByText('Linus Torvalds').first().waitFor({ state: 'visible' });
      await page.reload();
      await page.getByRole('heading', { level: 1, name: 'Edge Proxy House' }).waitFor({ state: 'visible' });
      await page.getByText('Linus Torvalds').first().waitFor({ state: 'visible' });
      await secondContext.close();

      await page.goto(`${edgeUrl}/app/providers`);
      await page.locator('#connect-label').fill('Edge key');
      await page.locator('#connect-key').fill(OPENROUTER_KEY);
      await page.getByRole('button', { name: 'Verify and connect' }).click();
      await page.getByText(/key verified and saved encrypted at rest/).waitFor({ state: 'visible' });
      assert.ok(!(await page.content()).includes(OPENROUTER_KEY), 'provider key never reaches the browser');
      const created = await page.evaluate(async () => {
        const response = await fetch('/api/providers', { credentials: 'same-origin' });
        return (await response.json()) as { connections: Array<{ id: string; label: string; usage: { limitUnits: number } }> };
      });
      const connection = created.connections.find((item) => item.label === 'Edge key');
      assert.ok(connection);
      assert.equal(connection.usage.limitUnits, 20_000_000);

      upstream.openRouter = () => ({
        status: 200,
        body: { data: { label: 'Edge key', limit: 30, limit_remaining: 25, usage: 5, limit_reset: 'weekly' } },
      });
      await page.getByRole('button', { name: 'Refresh Edge key' }).click();
      await page.getByText(/Refreshed Edge key/).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Disconnect Edge key' }).click();
      await page.getByText(/Disconnected Edge key/).waitFor({ state: 'visible' });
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
      const signedOut = await fetchSession(page);
      assert.equal(signedOut.body.authenticated, false);
      assert.equal(signedOut.cacheControl, 'no-store');
      assert.equal(oidc.tokenRequests, tokenRequestsBeforeSignOut, 'sign-out does not contact Google');

      oidc.user = { sub: 'google-sub-edge-grace', email: 'grace@example.test', email_verified: true, name: 'Grace Hopper' };
      await page.goto(`${edgeUrl}/signin`);
      await page.getByRole('link', { name: 'Continue with Google' }).click();
      await page.waitForURL(`${edgeUrl}/app`);
      const repeated = await fetchSession(page);
      assert.equal((repeated.body.user as { id: string }).id, userId, 'repeat sign-in returns to the same account');
      assert.equal((await context.cookies(edgeUrl)).find((cookie) => cookie.name === 'fg_session')?.secure, true);
      await page.goto(`${edgeUrl}${groupPath}`);
      await page.getByRole('heading', { level: 1, name: 'Edge Proxy House' }).waitFor({ state: 'visible' });
      await page.getByText('Linus Torvalds').first().waitFor({ state: 'visible' });
      await context.close();
    } finally {
      await browser?.close();
      await vercelEdge?.close();
      await railwayEdge?.close();
      await backend?.stop();
      await oidc.close();
      await upstream.close();
      await database.drop();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
