import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import {
  createServer as createHttpServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  createGatewayProxy,
  loadGatewayProxyConfig,
  ProxyConfigError,
  writeProxyError,
  type GatewayProxyOptions,
} from '../../api/_proxy.ts';
import {
  PROXY_CLIENT_IP_HEADER,
  PROXY_HOST_HEADER,
  PROXY_PROTO_HEADER,
  PROXY_SECRET_HEADER,
} from '../../src/shared/proxy-contract.ts';

const PROXY_SECRET = 'edge-proxy-secret-0123456789abcdefghij';

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface BackendReply {
  status: number;
  headers: Record<string, string | string[]>;
  body: string;
  delayMs?: number;
}

function createCertificate(): { directory: string; key: string; cert: string; certPath: string } {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-proxy-test-'));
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
  return { directory, key: readFileSync(keyPath, 'utf8'), cert: readFileSync(certPath, 'utf8'), certPath };
}

async function listen(server: Server | HttpsServer): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not bind.');
  return address.port;
}

async function close(server: Server | HttpsServer): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

function edgeRequest(
  port: number,
  options: {
    method?: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
  },
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

test('Vercel gateway proxy configuration fails closed without leaking secrets', () => {
  const valid = loadGatewayProxyConfig({
    GATEWAY_BACKEND_ORIGIN: 'https://family-gateway.up.railway.app/',
    GATEWAY_PROXY_SECRET: PROXY_SECRET,
  });
  assert.deepEqual(valid, { backendOrigin: 'https://family-gateway.up.railway.app', proxySecret: PROXY_SECRET });
  assert.deepEqual(
    loadGatewayProxyConfig({
      GATEWAY_BACKEND_ORIGIN: 'https://family-gateway.up.railway.app',
      GATEWAY_PROXY_SECRET: PROXY_SECRET,
      VERCEL_ENV: 'production',
    }),
    valid,
    'production and stable staging deployments with VERCEL_ENV=production stay enabled without a preview opt-in',
  );
  assert.deepEqual(
    loadGatewayProxyConfig({
      GATEWAY_BACKEND_ORIGIN: 'https://family-gateway.up.railway.app',
      GATEWAY_PROXY_SECRET: PROXY_SECRET,
      VERCEL_ENV: 'preview',
      GATEWAY_ALLOW_PREVIEW_PROXY: 'true',
    }),
    valid,
    'preview deployments are allowed only after explicit opt-in',
  );
  for (const previewEnv of [
    { VERCEL_ENV: 'preview' },
    { VERCEL_ENV: 'preview', GATEWAY_ALLOW_PREVIEW_PROXY: 'false' },
    { VERCEL_ENV: 'preview', GATEWAY_ALLOW_PREVIEW_PROXY: 'banana' },
  ]) {
    assert.throws(
      () =>
        loadGatewayProxyConfig({
          GATEWAY_BACKEND_ORIGIN: 'https://family-gateway.up.railway.app',
          GATEWAY_PROXY_SECRET: PROXY_SECRET,
          ...previewEnv,
        }),
      (error: unknown) =>
        error instanceof ProxyConfigError &&
        /GATEWAY_ALLOW_PREVIEW_PROXY=true/.test(error.message) &&
        !String(error.message).includes(PROXY_SECRET),
      JSON.stringify(previewEnv),
    );
  }

  const invalidEnvs: Array<Record<string, string | undefined>> = [
    {},
    { GATEWAY_PROXY_SECRET: PROXY_SECRET },
    { GATEWAY_BACKEND_ORIGIN: 'https://backend.example' },
    { GATEWAY_BACKEND_ORIGIN: 'http://backend.example', GATEWAY_PROXY_SECRET: PROXY_SECRET },
    { GATEWAY_BACKEND_ORIGIN: 'https://user:pass@backend.example', GATEWAY_PROXY_SECRET: PROXY_SECRET },
    { GATEWAY_BACKEND_ORIGIN: 'https://backend.example/base', GATEWAY_PROXY_SECRET: PROXY_SECRET },
    { GATEWAY_BACKEND_ORIGIN: 'https://backend.example/?x=1', GATEWAY_PROXY_SECRET: PROXY_SECRET },
    { GATEWAY_BACKEND_ORIGIN: 'https://backend.example', GATEWAY_PROXY_SECRET: 'too-short-secret' },
    {
      GATEWAY_BACKEND_ORIGIN: 'https://backend.example',
      GATEWAY_PROXY_SECRET: `${'a'.repeat(20)} ${'b'.repeat(20)}`,
    },
  ];
  for (const env of invalidEnvs) {
    assert.throws(
      () => loadGatewayProxyConfig(env),
      (error: unknown) =>
        error instanceof ProxyConfigError &&
        !String(error.message).includes(PROXY_SECRET) &&
        !String(error.message).includes('too-short-secret'),
      JSON.stringify(Object.keys(env)),
    );
  }
  assert.throws(
    () => createGatewayProxy({ backendOrigin: 'http://backend.example', proxySecret: PROXY_SECRET }),
    ProxyConfigError,
  );
  assert.throws(
    () => createGatewayProxy({ backendOrigin: 'https://backend.example', proxySecret: 'short' }),
    ProxyConfigError,
  );
});

test('Vercel gateway proxy configuration fails closed and the entry handler returns proxy_not_configured', async () => {
  const envCases: Array<Record<string, string>> = [
    {},
    { GATEWAY_BACKEND_ORIGIN: 'http://backend.example', GATEWAY_PROXY_SECRET: PROXY_SECRET },
    { GATEWAY_BACKEND_ORIGIN: 'https://backend.example', GATEWAY_PROXY_SECRET: 'short' },
    { GATEWAY_BACKEND_ORIGIN: 'https://backend.example/path', GATEWAY_PROXY_SECRET: PROXY_SECRET },
    {
      GATEWAY_BACKEND_ORIGIN: 'https://backend.example',
      GATEWAY_PROXY_SECRET: PROXY_SECRET,
      VERCEL_ENV: 'preview',
    },
  ];
  const envKeys = ['GATEWAY_BACKEND_ORIGIN', 'GATEWAY_PROXY_SECRET', 'VERCEL_ENV', 'GATEWAY_ALLOW_PREVIEW_PROXY'] as const;
  const previousEnv = new Map<string, string | undefined>();
  for (const key of envKeys) previousEnv.set(key, process.env[key]);
  try {
    for (const [index, env] of envCases.entries()) {
      for (const key of envKeys) delete process.env[key];
      for (const key of envKeys) {
        if (env[key]) process.env[key] = env[key];
      }
      const entryUrl = pathToFileURL(join(import.meta.dirname, '../../api/gateway.ts'));
      entryUrl.searchParams.set('fail-closed-case', String(index));
      const entry = (await import(entryUrl.href)) as {
        default: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      };
      const server = createHttpServer((req, res) => void entry.default(req, res));
      const port = await listen(server);
      try {
        const response = await edgeRequest(port, { path: '/api/session' });
        assert.equal(response.status, 503, `case ${index}`);
        assert.equal(response.headers['cache-control'], 'no-store');
        assert.equal(response.headers['x-content-type-options'], 'nosniff');
        assert.match(response.headers['strict-transport-security'] ?? '', /max-age=31536000/);
        assert.equal(JSON.parse(response.body).error.code, 'proxy_not_configured');
      } finally {
        await close(server);
      }
    }
  } finally {
    for (const key of envKeys) {
      const previous = previousEnv.get(key);
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  }
});

test('Vercel gateway proxy forwards allowlisted headers, overwrites trusted headers, and sanitizes responses', async () => {
  const tls = createCertificate();
  const recorded: RecordedRequest[] = [];
  let reply: BackendReply = {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=60',
      'set-cookie': 'fg_session=session-value; HttpOnly; Secure; SameSite=Lax',
      'x-content-type-options': 'wrong-value',
    },
    body: '{"ok":true}',
  };
  const backend = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      recorded.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const send = () => {
        res.writeHead(reply.status, reply.headers);
        res.end(reply.body);
      };
      if (reply.delayMs) setTimeout(send, reply.delayMs);
      else send();
    });
  });
  const backendPort = await listen(backend);
  const proxy = createGatewayProxy({
    backendOrigin: `https://localhost:${backendPort}`,
    proxySecret: PROXY_SECRET,
    tlsCa: tls.cert,
    maxBodyBytes: 32,
    timeoutMs: 200,
  });
  const edge = createHttpServer((req, res) => void proxy(req, res));
  const edgePort = await listen(edge);
  try {
    const response = await edgeRequest(edgePort, {
      method: 'POST',
      path: '/api/session?token=secret-query',
      headers: {
        host: 'family-gateway.vercel.app',
        'content-type': 'application/json',
        cookie: 'fg_session=browser-cookie',
        authorization: 'Bearer gateway-credential',
        'x-csrf-token': 'csrf-value',
        'x-vercel-forwarded-for': '203.0.113.5',
        'x-real-ip': '198.51.100.66',
        'x-forwarded-for': '198.51.100.7',
        'x-vercel-id': 'client-supplied-vercel-id',
        [PROXY_SECRET_HEADER]: 'client-supplied-secret',
        [PROXY_CLIENT_IP_HEADER]: '198.51.100.9',
        [PROXY_HOST_HEADER]: 'evil.example',
        [PROXY_PROTO_HEADER]: 'http',
      },
      body: '{"a":1}',
    });
    assert.equal(response.status, 200);
    assert.equal(response.body, '{"ok":true}');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['referrer-policy'], 'same-origin');
    assert.equal(response.headers['x-frame-options'], 'DENY');
    assert.equal(response.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
    assert.match(response.headers['strict-transport-security'] ?? '', /max-age=31536000/);
    assert.deepEqual(response.headers['set-cookie'], [
      'fg_session=session-value; HttpOnly; Secure; SameSite=Lax',
    ]);

    assert.equal(recorded.length, 1);
    const seen = recorded[0]!;
    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/api/session?token=secret-query');
    assert.equal(seen.body, '{"a":1}');
    assert.equal(seen.headers[PROXY_SECRET_HEADER], PROXY_SECRET);
    assert.equal(seen.headers[PROXY_CLIENT_IP_HEADER], '203.0.113.5');
    assert.equal(seen.headers[PROXY_HOST_HEADER], 'family-gateway.vercel.app');
    assert.equal(seen.headers[PROXY_PROTO_HEADER], 'https');
    assert.equal(seen.headers['x-forwarded-for'], '203.0.113.5');
    assert.equal(seen.headers['x-forwarded-host'], 'family-gateway.vercel.app');
    assert.equal(seen.headers['x-forwarded-proto'], 'https');
    assert.equal(seen.headers['x-vercel-id'], undefined);
    assert.equal(seen.headers['x-vercel-forwarded-for'], undefined);
    assert.equal(seen.headers['x-real-ip'], undefined);
    assert.equal(seen.headers.cookie, 'fg_session=browser-cookie');
    assert.equal(seen.headers.authorization, 'Bearer gateway-credential');
    assert.equal(seen.headers['x-csrf-token'], 'csrf-value');
    assert.equal(seen.headers['content-type'], 'application/json');

    reply = {
      status: 302,
      headers: { location: '/signin?error=state', 'set-cookie': 'fg_oidc=; Path=/auth; Max-Age=0' },
      body: '',
    };
    const redirect = await edgeRequest(edgePort, { path: '/auth/google?returnTo=%2Fapp' });
    assert.equal(redirect.status, 302);
    assert.equal(redirect.headers.location, '/signin?error=state');
    assert.equal(redirect.headers['cache-control'], 'no-store');
    assert.equal(recorded[1]!.url, '/auth/google?returnTo=%2Fapp');

    reply = { status: 200, headers: { 'content-type': 'text/plain' }, body: 'callback' };
    const directAuth = await edgeRequest(edgePort, { path: '/auth/callback?code=1&state=2' });
    assert.equal(directAuth.status, 200);
    assert.equal(recorded[2]!.url, '/auth/callback?code=1&state=2');
    assert.equal(recorded[2]!.headers[PROXY_CLIENT_IP_HEADER], undefined, 'missing client IP header is not invented');

    const exactAuth = await edgeRequest(edgePort, { path: '/auth' });
    assert.equal(exactAuth.status, 200);
    assert.equal(recorded[3]!.url, '/auth');

    const legacyRewrite = await edgeRequest(edgePort, { path: '/api/__gateway_auth/google' });
    assert.equal(legacyRewrite.status, 400, 'the removed legacy auth rewrite prefix is no longer proxied to /auth');
    assert.equal(JSON.parse(legacyRewrite.body).error.code, 'invalid_path');
    assert.equal(recorded.length, 4, 'rejected legacy path never reaches the backend');

    const arbitraryForwarded = await edgeRequest(edgePort, {
      path: '/api/session',
      headers: { 'x-forwarded-for': '198.51.100.8' },
    });
    assert.equal(arbitraryForwarded.status, 200);
    assert.equal(recorded[4]!.headers[PROXY_CLIENT_IP_HEADER], undefined);
    assert.equal(recorded[4]!.headers['x-forwarded-for'], undefined);
    assert.equal(recorded[4]!.headers['x-real-ip'], undefined);
    assert.equal(recorded[4]!.headers['x-vercel-forwarded-for'], undefined);
  } finally {
    await close(edge);
    await close(backend);
    rmSync(tls.directory, { recursive: true, force: true });
  }
});

test('Vercel gateway proxy rejects unsafe paths, methods, oversized bodies, and backend failures', async () => {
  const tls = createCertificate();
  const recorded: RecordedRequest[] = [];
  let reply: BackendReply = { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' };
  const backend = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    recorded.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: '' });
    const send = () => {
      res.writeHead(reply.status, reply.headers);
      res.end(reply.body);
    };
    if (reply.delayMs) setTimeout(send, reply.delayMs);
    else send();
  });
  const backendPort = await listen(backend);
  const proxy = createGatewayProxy({
    backendOrigin: `https://localhost:${backendPort}`,
    proxySecret: PROXY_SECRET,
    tlsCa: tls.cert,
    maxBodyBytes: 16,
    timeoutMs: 100,
  });
  const edge = createHttpServer((req, res) => void proxy(req, res));
  const edgePort = await listen(edge);
  try {
    const methodNotAllowed = await edgeRequest(edgePort, { method: 'TRACE', path: '/api/session' });
    assert.equal(methodNotAllowed.status, 405);
    assert.equal(methodNotAllowed.headers['cache-control'], 'no-store');
    assert.ok(methodNotAllowed.headers.allow);

    for (const path of [
      '/foo',
      '/api/%2e%2e/secret',
      '/api/..%2Fsecret',
      '/api/%00secret',
      '/api/%5csecret',
      '/assets/app.js',
      '//evil.example/api/session',
    ]) {
      const response = await edgeRequest(edgePort, { path });
      assert.equal(response.status, 400, path);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(JSON.parse(response.body).error.code, 'invalid_path');
    }

    const badHost = await edgeRequest(edgePort, { path: '/api/session', headers: { host: '-invalid' } });
    assert.equal(badHost.status, 400);
    assert.equal(JSON.parse(badHost.body).error.code, 'invalid_host');

    const hugeDeclared = await edgeRequest(edgePort, {
      method: 'POST',
      path: '/api/groups',
      headers: { 'content-type': 'application/json', 'content-length': '17' },
      body: 'x'.repeat(17),
    });
    assert.equal(hugeDeclared.status, 413);
    assert.equal(hugeDeclared.headers['cache-control'], 'no-store');
    assert.equal(JSON.parse(hugeDeclared.body).error.code, 'payload_too_large');
    assert.equal(recorded.length, 0, 'rejected requests never reach the backend');

    const chunkedTooLarge = await new Promise<{ status: number; cacheControl: string | undefined; code: string }>(
      (resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port: edgePort,
            method: 'POST',
            path: '/api/groups',
            headers: { 'content-type': 'application/json' },
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { error: { code: string } };
              resolve({
                status: res.statusCode ?? 0,
                cacheControl: res.headers['cache-control'] as string | undefined,
                code: parsed.error.code,
              });
            });
          },
        );
        req.on('error', reject);
        req.write('x'.repeat(10));
        req.write('y'.repeat(10));
        req.end();
      },
    );
    assert.equal(chunkedTooLarge.status, 413);
    assert.equal(chunkedTooLarge.cacheControl, 'no-store');
    assert.equal(chunkedTooLarge.code, 'payload_too_large');
    assert.equal(recorded.length, 0, 'chunked oversized bodies never reach the backend');

    reply = { status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}' };
    const encodedPath = await edgeRequest(edgePort, { path: '/api/%73ession?x=1' });
    assert.equal(encodedPath.status, 200);
    assert.equal(encodedPath.headers['cache-control'], 'no-store');
    assert.equal(recorded[0]?.url, '/api/%73ession?x=1');
    recorded.length = 0;

    reply = { status: 200, headers: { 'content-type': 'application/json' }, body: '{}', delayMs: 300 };
    const timedOut = await edgeRequest(edgePort, { path: '/api/session' });
    assert.equal(timedOut.status, 504);
    assert.equal(timedOut.headers['cache-control'], 'no-store');
    assert.equal(JSON.parse(timedOut.body).error.code, 'gateway_timeout');

    reply = { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' };
    await close(backend);
    const unavailable = await edgeRequest(edgePort, { path: '/api/session' });
    assert.equal(unavailable.status, 502);
    assert.equal(unavailable.headers['cache-control'], 'no-store');
    assert.equal(JSON.parse(unavailable.body).error.code, 'bad_gateway');

    const missingConfig = createHttpServer((_req, res) =>
      writeProxyError(res, 503, 'proxy_not_configured', 'The gateway proxy is not configured.'),
    );
    const missingPort = await listen(missingConfig);
    try {
      const response = await edgeRequest(missingPort, { path: '/api/health' });
      assert.equal(response.status, 503);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(JSON.parse(response.body).error.code, 'proxy_not_configured');
    } finally {
      await close(missingConfig);
    }
  } finally {
    await close(edge);
    await close(backend).catch(() => undefined);
    rmSync(tls.directory, { recursive: true, force: true });
  }
});

test('Vercel gateway proxy aborts an upstream stream when the browser disconnects', async () => {
  const tls = createCertificate();
  let upstreamClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    upstreamClosed = resolve;
  });
  const intervals: NodeJS.Timeout[] = [];
  const backend = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    if (req.url === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      const interval = setInterval(() => res.write('data: keepalive\n\n'), 20);
      intervals.push(interval);
      res.on('close', () => {
        clearInterval(interval);
        if (!res.writableEnded) upstreamClosed();
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  const backendPort = await listen(backend);
  const proxy = createGatewayProxy({
    backendOrigin: `https://localhost:${backendPort}`,
    proxySecret: PROXY_SECRET,
    tlsCa: tls.cert,
    timeoutMs: 5_000,
  });
  const edge = createHttpServer((req, res) => void proxy(req, res));
  const edgePort = await listen(edge);
  try {
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: edgePort, path: '/api/stream' },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.once('data', () => {
            res.destroy();
            req.destroy();
            resolve();
          });
        },
      );
      req.on('error', (error) => {
        if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(error);
      });
      req.end();
    });
    let abortTimeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        closed,
        new Promise<never>((_resolve, reject) => {
          abortTimeout = setTimeout(
            () => reject(new Error('Upstream stream was not aborted after client disconnect.')),
            1500,
          );
        }),
      ]);
    } finally {
      if (abortTimeout) clearTimeout(abortTimeout);
    }
    const after = await edgeRequest(edgePort, { path: '/api/ok' });
    assert.equal(after.status, 200);
    assert.equal(after.headers['cache-control'], 'no-store');
    assert.equal(after.body, '{"ok":true}');
  } finally {
    for (const interval of intervals) clearInterval(interval);
    await close(edge);
    await close(backend);
    rmSync(tls.directory, { recursive: true, force: true });
  }
});
