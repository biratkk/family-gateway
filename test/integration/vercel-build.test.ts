import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { PROXY_CLIENT_IP_HEADER, PROXY_HOST_HEADER, PROXY_PROTO_HEADER, PROXY_SECRET_HEADER } from '../../src/shared/proxy-contract.ts';
import { pickHostEnv } from '../helpers/host-env.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const VERCEL = process.platform === 'win32' ? 'vercel.cmd' : 'vercel';
const PROXY_SECRET = 'vercel-build-test-proxy-secret-0123456789abcdef';
const CRITICAL_UPLOAD_PATHS = [
  'api/gateway.ts',
  'api/_proxy.ts',
  'src/shared/proxy-contract.ts',
  'client/src/App.tsx',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vercel.json',
];
const UNTRACKED_SECRET_PATHS = [
  '.env',
  '.env.local',
  '.env.production',
  'data/family-gateway.sqlite',
  'local.sqlite',
  'local.sqlite-wal',
  'local.sqlite-shm',
  'certs/client.p12',
  'certs/client.pfx',
  'certs/server.pem',
  'certs/server.key',
  'certs/ca.crt',
];

interface BuildRoute {
  src?: string;
  dest?: string;
  status?: number;
  handle?: string;
  continue?: boolean;
  headers?: Record<string, string>;
}

interface BuiltVercelConfig {
  routes: BuildRoute[];
}

interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

function isolatedGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...pickHostEnv(),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

function checkIgnored(ignoreContent: string, paths: string[]): string[] {
  const ignoreRepo = mkdtempSync(join(tmpdir(), 'fg-vercel-ignore-'));
  try {
    const init = spawnSync('git', ['init', '--quiet'], { cwd: ignoreRepo, encoding: 'utf8', env: isolatedGitEnv() });
    assert.equal(init.status, 0, `git init failed: ${init.stderr}`);
    writeFileSync(join(ignoreRepo, '.git', 'info', 'exclude'), ignoreContent, 'utf8');
    const input = paths.length > 0 ? `${paths.join('\0')}\0` : '';
    const checked = spawnSync('git', ['check-ignore', '--no-index', '--stdin', '-z'], {
      cwd: ignoreRepo,
      encoding: 'utf8',
      input,
      env: isolatedGitEnv(),
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.ok(checked.status === 0 || checked.status === 1, `git check-ignore failed (${checked.status}): ${checked.stderr}`);
    return checked.stdout.split('\0').filter(Boolean);
  } finally {
    rmSync(ignoreRepo, { recursive: true, force: true });
  }
}

function stageVercelContext(): string {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
    env: isolatedGitEnv(),
  });
  assert.equal(listed.status, 0, `git ls-files failed: ${listed.stderr}`);
  const uploadCandidates = listed.stdout.split('\0').filter(Boolean);
  for (const required of CRITICAL_UPLOAD_PATHS) {
    assert.ok(uploadCandidates.includes(required), `upload candidate list must include ${required}`);
  }
  const ignoreContent = readFileSync(join(ROOT, '.vercelignore'), 'utf8');
  const ignored = new Set(checkIgnored(ignoreContent, uploadCandidates));
  for (const required of CRITICAL_UPLOAD_PATHS) {
    assert.equal(ignored.has(required), false, `.vercelignore must not ignore critical Vercel file ${required}`);
  }
  const ignoredUntrackedSecrets = new Set(checkIgnored(ignoreContent, UNTRACKED_SECRET_PATHS));
  for (const secretPath of UNTRACKED_SECRET_PATHS) {
    assert.ok(
      ignoredUntrackedSecrets.has(secretPath),
      `.vercelignore must exclude untracked or gitignored secret material: ${secretPath}`,
    );
  }

  const staged = mkdtempSync(join(tmpdir(), 'fg-vercel-stage-'));
  try {
    for (const relativePath of uploadCandidates) {
      if (ignored.has(relativePath)) continue;
      const destination = join(staged, relativePath);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(ROOT, relativePath), destination);
    }
    for (const excluded of ['test', 'dist', 'data', 'node_modules']) {
      assert.equal(
        existsSync(join(staged, excluded)),
        false,
        `staged Vercel context must not contain ignored directory ${excluded}/`,
      );
    }
    return staged;
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    throw error;
  }
}

function buildEnv(home: string): NodeJS.ProcessEnv {
  return {
    ...pickHostEnv(),
    HOME: home,
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    VERCEL_TELEMETRY_DISABLED: '1',
    npm_config_update_notifier: 'false',
  };
}

function vercelBinaryAvailable(): boolean {
  const result = spawnSync(VERCEL, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  return result.status === 0;
}

function runVercelBuild(staged: string, env: NodeJS.ProcessEnv): void {
  mkdirSync(join(staged, '.vercel'), { recursive: true });
  writeFileSync(
    join(staged, '.vercel/project.json'),
    JSON.stringify({
      projectId: 'prj_local_vercel_build_test',
      orgId: 'team_local_vercel_build_test',
      settings: {
        framework: 'other',
        buildCommand: 'npm run build',
        installCommand: 'npm ci',
        outputDirectory: 'dist/client',
      },
    }),
  );
  const build = spawnSync(VERCEL, ['build', '--yes'], {
    cwd: staged,
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 32 * 1024 * 1024,
    env,
  });
  assert.equal(
    build.status,
    0,
    `vercel build failed in staged context\nstdout:\n${build.stdout}\nstderr:\n${build.stderr}`,
  );
}

function terminalRoute(routes: BuildRoute[], path: string): BuildRoute | undefined {
  for (const route of routes) {
    if (route.handle || route.continue || route.src === undefined) continue;
    if (!new RegExp(route.src).test(path)) continue;
    return route;
  }
  return undefined;
}

function headersForPath(routes: BuildRoute[], path: string): Map<string, string> {
  const headers = new Map<string, string>();
  for (const route of routes) {
    if (route.src === undefined || route.headers === undefined) continue;
    if (!new RegExp(route.src).test(path)) continue;
    for (const [key, value] of Object.entries(route.headers)) {
      if (!headers.has(key.toLowerCase())) headers.set(key.toLowerCase(), value);
    }
  }
  return headers;
}

function listJsFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const entryPath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listJsFiles(entryPath));
    else if (entry.name.endsWith('.js')) files.push(entryPath);
  }
  return files;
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

function localRequest(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolveRequest, rejectRequest) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path,
        headers: { host: 'family-gateway.vercel.app', ...(options.headers ?? {}) },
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
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

interface BuiltFunctionServer {
  port: number;
  stop(): Promise<void>;
}

async function startBuiltFunction(functionPath: string, env: Record<string, string>): Promise<BuiltFunctionServer> {
  const script = `
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
const gateway = await import(pathToFileURL(process.env.GATEWAY_FUNCTION_PATH).href);
const server = createServer((req, res) => { void gateway.default(req, res); });
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  console.log('READY ' + address.port);
});
`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
    env: { PATH: process.env.PATH ?? '', GATEWAY_FUNCTION_PATH: functionPath, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const port = await new Promise<number>((resolvePort, rejectPort) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectPort(new Error(`Timed out waiting for the built Vercel function. stderr: ${stderr}`));
    }, 10_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      const ready = /READY (\d+)/.exec(stdout);
      if (ready?.[1]) {
        clearTimeout(timer);
        resolvePort(Number(ready[1]));
      }
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      rejectPort(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      rejectPort(new Error(`Built Vercel function exited early (${code ?? 'null'}/${signal ?? 'null'}). stderr: ${stderr}`));
    });
  });
  return {
    port,
    stop: () =>
      new Promise<void>((resolveStop) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolveStop();
          return;
        }
        const timer = setTimeout(() => child.kill('SIGKILL'), 2_000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolveStop();
        });
        child.kill('SIGTERM');
      }),
  };
}

function listenHttps(server: HttpsServer): Promise<number> {
  return new Promise<number>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        rejectListen(new Error('Backend server did not bind a TCP port.'));
        return;
      }
      resolveListen(address.port);
    });
  });
}

function closeHttps(server: HttpsServer): Promise<void> {
  return new Promise<void>((resolveClose) => server.close(() => resolveClose()));
}

test('Vercel build emits a runnable function bundle and multi-segment API/auth routes', { timeout: 300_000 }, async (t) => {
  const skip = vercelBinaryAvailable() ? false : 'vercel CLI is not installed; skipping local vercel build proof';
  if (skip) {
    t.skip(skip);
    return;
  }

  const staged = stageVercelContext();
  const isolatedHome = mkdtempSync(join(tmpdir(), 'fg-vercel-home-'));
  const tlsDirectory = mkdtempSync(join(tmpdir(), 'fg-vercel-tls-'));
  let backend: HttpsServer | undefined;
  let configuredFunction: BuiltFunctionServer | undefined;
  let unconfiguredFunction: BuiltFunctionServer | undefined;
  try {
    runVercelBuild(staged, buildEnv(isolatedHome));
    const outputDir = join(staged, '.vercel/output');
    const config = JSON.parse(readFileSync(join(outputDir, 'config.json'), 'utf8')) as BuiltVercelConfig;
    const functionDir = join(outputDir, 'functions/api/gateway.func');
    const functionPath = join(functionDir, 'api/gateway.js');

    await t.test('generated routing sends single and multi-segment API and auth paths to the gateway function', () => {
      for (const path of [
        '/api',
        '/api/',
        '/api/session',
        '/api/groups/grp_123/invitations',
        '/api/groups/grp_123/members/usr_456/remove',
        '/auth',
        '/auth/',
        '/auth/google',
        '/auth/callback',
        '/auth/example/multi/segment',
      ]) {
        assert.equal(terminalRoute(config.routes, path)?.dest, '/api/gateway', `${path} must rewrite to the gateway function`);
      }
      assert.notEqual(terminalRoute(config.routes, '/apix')?.dest, '/api/gateway');
      assert.notEqual(terminalRoute(config.routes, '/author')?.dest, '/api/gateway');
      assert.equal(
        terminalRoute(config.routes, '/api/does-not-exist')?.dest,
        '/api/gateway',
        'the generated 404 fallback must not preempt multi-segment API rewrites',
      );
    });

    await t.test('generated routing keeps no-store and security headers ahead of proxy rewrites', () => {
      for (const path of ['/api/', '/api/session', '/api/groups/grp_123/invitations', '/auth/', '/auth/google', '/auth/callback']) {
        const headers = headersForPath(config.routes, path);
        assert.equal(headers.get('cache-control'), 'no-store', `${path} must keep Cache-Control: no-store`);
        assert.equal(headers.get('x-content-type-options'), 'nosniff');
        assert.equal(headers.get('referrer-policy'), 'same-origin');
        assert.equal(headers.get('x-frame-options'), 'DENY');
        assert.equal(headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
        assert.match(headers.get('strict-transport-security') ?? '', /max-age=31536000/);
      }
    });

    await t.test('built function bundle has no unresolved .ts imports', () => {
      const vcConfig = JSON.parse(readFileSync(join(functionDir, '.vc-config.json'), 'utf8')) as {
        handler: string;
        runtime: string;
      };
      assert.equal(vcConfig.handler, 'api/gateway.js');
      assert.match(vcConfig.runtime, /^nodejs/);
      for (const file of ['api/gateway.js', 'api/_proxy.js', 'src/shared/proxy-contract.js']) {
        assert.ok(existsSync(join(functionDir, file)), `built function must contain ${file}`);
      }
      const jsFiles = listJsFiles(functionDir);
      assert.ok(jsFiles.length >= 3);
      for (const file of jsFiles) {
        const content = readFileSync(file, 'utf8');
        assert.doesNotMatch(
          content,
          /(?:from\s*|import\s*\(\s*)['"][^'"]*\.ts['"]/,
          `built function module ${relative(functionDir, file)} must not import .ts specifiers`,
        );
      }
      assert.match(
        readFileSync(join(functionDir, 'api/gateway.js'), 'utf8'),
        /from\s*["']\.\/_proxy\.js["']/,
        'gateway entry must import the emitted _proxy.js module',
      );
      assert.match(
        readFileSync(join(functionDir, 'api/_proxy.js'), 'utf8'),
        /from\s*["']\.\.\/src\/shared\/proxy-contract\.js["']/,
        'proxy module must import the emitted proxy-contract.js module',
      );
    });

    const tls = createCertificate(tlsDirectory);
    const recorded: RecordedRequest[] = [];
    backend = createHttpsServer({ key: tls.key, cert: tls.cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        recorded.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'public, max-age=60',
          'set-cookie': 'fg_session=session-value; HttpOnly; Secure; SameSite=Lax',
        });
        res.end(JSON.stringify({ ok: true, url: req.url }));
      });
    });
    const backendPort = await listenHttps(backend);
    configuredFunction = await startBuiltFunction(functionPath, {
      GATEWAY_BACKEND_ORIGIN: `https://127.0.0.1:${backendPort}`,
      GATEWAY_PROXY_SECRET: PROXY_SECRET,
      NODE_EXTRA_CA_CERTS: tls.certPath,
    });

    await t.test('built gateway function forwards multi-segment API and auth requests with security headers', async () => {
      const session = await localRequest(configuredFunction!.port, '/api/session?x=1', {
        headers: {
          'x-vercel-forwarded-for': '203.0.113.21',
          cookie: 'fg_session=browser-cookie',
        },
      });
      assert.equal(session.status, 200);
      assert.equal(session.headers['cache-control'], 'no-store');
      assert.equal(session.headers['x-content-type-options'], 'nosniff');
      assert.equal(session.headers['referrer-policy'], 'same-origin');
      assert.equal(session.headers['x-frame-options'], 'DENY');
      assert.equal(session.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=()');
      assert.match(session.headers['strict-transport-security'] ?? '', /max-age=31536000/);
      assert.deepEqual(session.headers['set-cookie'], ['fg_session=session-value; HttpOnly; Secure; SameSite=Lax']);
      assert.equal(JSON.parse(session.body).url, '/api/session?x=1');
      assert.equal(recorded[0]?.url, '/api/session?x=1');
      assert.equal(recorded[0]?.headers[PROXY_SECRET_HEADER], PROXY_SECRET);
      assert.equal(recorded[0]?.headers[PROXY_CLIENT_IP_HEADER], '203.0.113.21');
      assert.equal(recorded[0]?.headers[PROXY_HOST_HEADER], 'family-gateway.vercel.app');
      assert.equal(recorded[0]?.headers[PROXY_PROTO_HEADER], 'https');
      assert.equal(recorded[0]?.headers.cookie, 'fg_session=browser-cookie');

      const multiSegment = await localRequest(configuredFunction!.port, '/api/groups/grp_123/invitations?limit=5');
      assert.equal(multiSegment.status, 200);
      assert.equal(multiSegment.headers['cache-control'], 'no-store');
      assert.equal(recorded[1]?.url, '/api/groups/grp_123/invitations?limit=5');

      const authCallback = await localRequest(configuredFunction!.port, '/auth/callback?code=abc&state=xyz');
      assert.equal(authCallback.status, 200);
      assert.equal(authCallback.headers['cache-control'], 'no-store');
      assert.equal(recorded[2]?.url, '/auth/callback?code=abc&state=xyz');

      const authGoogle = await localRequest(configuredFunction!.port, '/auth/google?returnTo=%2Fapp');
      assert.equal(authGoogle.status, 200);
      assert.equal(authGoogle.headers['cache-control'], 'no-store');
      assert.equal(recorded[3]?.url, '/auth/google?returnTo=%2Fapp');

      const mutation = await localRequest(configuredFunction!.port, '/api/groups/grp_123/invitations', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: 'fg_session=browser-cookie',
          'x-csrf-token': 'csrf-value',
        },
        body: JSON.stringify({ email: 'member@example.test' }),
      });
      assert.equal(mutation.status, 200);
      assert.equal(mutation.headers['cache-control'], 'no-store');
      assert.equal(recorded[4]?.url, '/api/groups/grp_123/invitations');
      assert.equal(recorded[4]?.body, JSON.stringify({ email: 'member@example.test' }));
      assert.equal(recorded[4]?.headers.cookie, 'fg_session=browser-cookie');
      assert.equal(recorded[4]?.headers['x-csrf-token'], 'csrf-value');

      const legacyRewrite = await localRequest(configuredFunction!.port, '/api/__gateway_auth/google');
      assert.equal(legacyRewrite.status, 400, 'the removed legacy auth rewrite prefix is rejected');
      assert.equal(JSON.parse(legacyRewrite.body).error.code, 'invalid_path');

      const beforeRejected = recorded.length;
      for (const path of ['/api/%2e%2e/secret', '/auth/%2e%2e/secret', '/api/%5csecret']) {
        const rejected = await localRequest(configuredFunction!.port, path);
        assert.equal(rejected.status, 400, path);
        assert.equal(rejected.headers['cache-control'], 'no-store');
        assert.equal(JSON.parse(rejected.body).error.code, 'invalid_path');
      }
      assert.equal(recorded.length, beforeRejected, 'rejected traversal requests must not reach the backend');
    });

    await t.test('built gateway function still fails closed without proxy configuration', async () => {
      unconfiguredFunction = await startBuiltFunction(functionPath, {});
      const response = await localRequest(unconfiguredFunction.port, '/api/session');
      assert.equal(response.status, 503);
      assert.equal(response.headers['cache-control'], 'no-store');
      assert.equal(response.headers['x-content-type-options'], 'nosniff');
      assert.equal(JSON.parse(response.body).error.code, 'proxy_not_configured');
    });

    await t.test('built gateway function blocks preview deployments unless explicitly opted in', async () => {
      const previewBlocked = await startBuiltFunction(functionPath, {
        GATEWAY_BACKEND_ORIGIN: `https://127.0.0.1:${backendPort}`,
        GATEWAY_PROXY_SECRET: PROXY_SECRET,
        VERCEL_ENV: 'preview',
      });
      try {
        const blocked = await localRequest(previewBlocked.port, '/api/session');
        assert.equal(blocked.status, 503);
        assert.equal(blocked.headers['cache-control'], 'no-store');
        assert.equal(JSON.parse(blocked.body).error.code, 'proxy_not_configured');
      } finally {
        await previewBlocked.stop();
      }
      const previewAllowed = await startBuiltFunction(functionPath, {
        GATEWAY_BACKEND_ORIGIN: `https://127.0.0.1:${backendPort}`,
        GATEWAY_PROXY_SECRET: PROXY_SECRET,
        VERCEL_ENV: 'preview',
        GATEWAY_ALLOW_PREVIEW_PROXY: 'true',
        NODE_EXTRA_CA_CERTS: tls.certPath,
      });
      try {
        const allowed = await localRequest(previewAllowed.port, '/api/session');
        assert.equal(allowed.status, 200);
        assert.equal(allowed.headers['cache-control'], 'no-store');
        assert.equal(JSON.parse(allowed.body).url, '/api/session');
      } finally {
        await previewAllowed.stop();
      }
    });
  } finally {
    await configuredFunction?.stop();
    await unconfiguredFunction?.stop();
    if (backend) await closeHttps(backend);
    rmSync(staged, { recursive: true, force: true });
    rmSync(isolatedHome, { recursive: true, force: true });
    rmSync(tlsDirectory, { recursive: true, force: true });
  }
});
