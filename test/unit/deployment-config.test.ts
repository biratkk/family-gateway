import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');

function readJson<T>(name: string): T {
  return JSON.parse(readFileSync(join(ROOT, name), 'utf8')) as T;
}

interface HeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

interface VercelConfig {
  buildCommand: string;
  installCommand: string;
  outputDirectory: string;
  functions: Record<string, { maxDuration: number }>;
  rewrites: Array<{ source: string; destination: string }>;
  headers: HeaderRule[];
}

interface RailwayConfig {
  build: {
    builder: string;
    buildCommand: string;
    watchPatterns: string[];
  };
  deploy: {
    startCommand: string;
    preDeployCommand: string;
    healthcheckPath: string;
    healthcheckTimeout: number;
    restartPolicyType: string;
    restartPolicyMaxRetries: number;
    numReplicas: number;
    drainingSeconds: number;
  };
}

test('Vercel config defines single-origin proxy rewrites, security headers, no-store HTML, and asset caching', () => {
  const config = readJson<VercelConfig>('vercel.json');
  assert.equal(config.buildCommand, 'npm run build');
  assert.equal(config.installCommand, 'npm ci');
  assert.equal(config.outputDirectory, 'dist/client');
  assert.ok(Object.values(config.functions).some((fn) => fn.maxDuration >= 30));

  const apiRewrites = config.rewrites
    .filter((rewrite) => rewrite.destination === '/api/gateway')
    .map((rewrite) => rewrite.source);
  assert.deepEqual(
    apiRewrites,
    ['/api', '/api/(.*)', '/auth', '/auth/(.*)'],
    'Vercel rewrites must route single and multi-segment /api and /auth paths to the gateway function',
  );
  assert.equal(
    config.rewrites.some((rewrite) => rewrite.destination.startsWith('/api/__gateway_auth')),
    false,
    'auth paths must reach the gateway function without a single-segment auth rewrite',
  );
  const spaRewrite = config.rewrites.find((rewrite) => rewrite.destination === '/index.html');
  assert.ok(spaRewrite?.source.includes('?!api|auth|assets|fonts|favicon|brand'));
  assert.ok(existsSync(join(ROOT, 'api/gateway.ts')), 'the explicit gateway function entrypoint must exist');
  assert.equal(
    existsSync(join(ROOT, 'api/[...path].ts')),
    false,
    'do not rely on Vercel catch-all function route generation for multi-segment paths',
  );

  const globalHeaders = config.headers.find((rule) => rule.source === '/(.*)');
  const globalMap = new Map(globalHeaders?.headers.map((header) => [header.key.toLowerCase(), header.value]));
  assert.equal(globalMap.get('x-content-type-options'), 'nosniff');
  assert.equal(globalMap.get('referrer-policy'), 'same-origin');
  assert.equal(globalMap.get('x-frame-options'), 'DENY');
  assert.equal(globalMap.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
  assert.match(globalMap.get('strict-transport-security') ?? '', /max-age=31536000/);

  const htmlRule = config.headers.find((rule) =>
    rule.headers.some((header) => header.key === 'Content-Security-Policy'),
  );
  const htmlMap = new Map(htmlRule?.headers.map((header) => [header.key.toLowerCase(), header.value]));
  assert.equal(htmlMap.get('cache-control'), 'no-store');
  const csp = htmlMap.get('content-security-policy') ?? '';
  for (const directive of [
    "default-src 'self'",
    "script-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "frame-ancestors 'none'",
  ]) {
    assert.ok(csp.includes(directive), `CSP must include ${directive}`);
  }
  assert.ok(htmlRule?.source.includes('?!api|auth|assets|fonts|favicon|brand'));

  for (const source of ['/api/:path*', '/api', '/api/', '/auth/:path*', '/auth', '/auth/']) {
    const rule = config.headers.find((candidate) => candidate.source === source);
    assert.equal(
      rule?.headers.find((header) => header.key === 'Cache-Control')?.value,
      'no-store',
      `${source} must explicitly declare no-store for proxy and API responses`,
    );
  }

  const assetRule = config.headers.find((rule) => rule.source === '/assets/(.*)');
  assert.equal(assetRule?.headers.find((header) => header.key === 'Cache-Control')?.value, 'public, max-age=31536000, immutable');
  const fontRule = config.headers.find((rule) => rule.source === '/fonts/(.*)');
  assert.equal(fontRule?.headers.find((header) => header.key === 'Cache-Control')?.value, 'public, max-age=604800');
});

test('TypeScript config rewrites relative import extensions for emitted Vercel function modules', () => {
  const tsconfig = readJson<{ compilerOptions: Record<string, unknown> }>('tsconfig.json');
  assert.equal(tsconfig.compilerOptions.allowImportingTsExtensions, true);
  assert.equal(tsconfig.compilerOptions.rewriteRelativeImportExtensions, true);
});

test('Railway config separates migrations, pins one process, and checks backend health', () => {
  const config = readJson<RailwayConfig>('railway.json');
  assert.equal(config.build.builder, 'RAILPACK');
  assert.equal(config.build.buildCommand, 'npm run build:server');
  assert.ok(config.build.watchPatterns.includes('src/**'));
  assert.equal(config.deploy.startCommand, 'npm start');
  assert.equal(config.deploy.preDeployCommand, 'npm run db:migrate');
  assert.equal(config.deploy.healthcheckPath, '/api/health');
  assert.ok(config.deploy.healthcheckTimeout >= 30);
  assert.equal(config.deploy.restartPolicyType, 'ON_FAILURE');
  assert.ok(config.deploy.restartPolicyMaxRetries >= 1);
  assert.equal(config.deploy.numReplicas, 1);
  assert.ok(config.deploy.drainingSeconds >= 30);

  const packageJson = readJson<{ scripts: Record<string, string> }>('package.json');
  assert.equal(packageJson.scripts['build:server'], 'tsc --noEmit -p tsconfig.server.json');
  assert.equal(
    packageJson.scripts.build,
    'tsc --noEmit && tsc --noEmit -p client/tsconfig.json && vite build --config client/vite.config.ts',
  );
  assert.equal(packageJson.scripts.start, 'node --experimental-strip-types src/server.ts');
  assert.equal(packageJson.scripts['db:migrate'], 'node --experimental-strip-types src/scripts/migrate.ts');
  assert.ok(config.build.watchPatterns.includes('tsconfig.server.json'));

  const serverTsconfig = readJson<{
    extends: string;
    include: string[];
    exclude: string[];
  }>('tsconfig.server.json');
  assert.equal(serverTsconfig.extends, './tsconfig.json');
  assert.deepEqual(serverTsconfig.include, ['src/**/*.ts']);
  for (const excluded of ['client', 'scripts', 'test', 'api']) {
    assert.ok(serverTsconfig.exclude.includes(excluded), `server tsconfig must exclude ${excluded}`);
  }
});

test('deployment ignore files exclude local secrets and keys while env example stays placeholder-only', () => {
  for (const filename of ['.vercelignore', '.railwayignore']) {
    const lines = readFileSync(join(ROOT, filename), 'utf8').split(/\r?\n/).map((line) => line.trim());
    for (const required of ['.env', '.env.*', '*.pem', '*.key', '*.sqlite*', '*.p12', '*.pfx']) {
      assert.ok(lines.includes(required), `${filename} must exclude ${required}`);
    }
    assert.ok(!lines.some((line) => line.startsWith('!.env')), `${filename} must not re-include env files`);
  }
  const railwayIgnoreLines = readFileSync(join(ROOT, '.railwayignore'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim());
  for (const excluded of ['/client/', '/api/', '/docs/', '/test/', '/scripts/']) {
    assert.ok(railwayIgnoreLines.includes(excluded), `.railwayignore must exclude ${excluded}`);
  }
  for (const line of railwayIgnoreLines) {
    if (!line || line.startsWith('#')) continue;
    assert.equal(line.startsWith('!'), false, `.railwayignore must not re-include ignored paths: ${line}`);
    if (line.endsWith('/')) {
      assert.ok(line.startsWith('/'), `.railwayignore directory pattern must be anchored at the repository root: ${line}`);
    }
  }
  assert.equal(railwayIgnoreLines.includes('scripts/'), false, 'unanchored scripts/ also ignores src/scripts/');
  const gitignoreLines = readFileSync(join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/).map((line) => line.trim());
  for (const required of ['.env', '.env.*', '!.env.example', '*.sqlite*', '*.pem', '*.key', '*.crt', '*.p12', '*.pfx']) {
    assert.ok(gitignoreLines.includes(required), `.gitignore must include ${required}`);
  }
  assert.ok(
    gitignoreLines.indexOf('!.env.example') > gitignoreLines.indexOf('.env.*'),
    '.env.example must be re-included after the .env.* ignore rule',
  );
  const envExample = readFileSync(join(ROOT, '.env.example'), 'utf8');
  assert.match(envExample, /^PROXY_SHARED_SECRET=\s*$/m);
  assert.match(envExample, /^GATEWAY_PROXY_ONLY=false$/m);
  assert.match(envExample, /^# GATEWAY_ALLOW_PREVIEW_PROXY=true$/m);
  assert.match(envExample, /^DATABASE_SSL_CA_PEM=\s*$/m);
  assert.match(envExample, /^DATABASE_MIGRATION_SSL_CA_PEM=\s*$/m);
  assert.match(envExample, /^# GATEWAY_BACKEND_ORIGIN=https:\/\/<railway-app-public-domain>$/m);
  assert.match(envExample, /^# GATEWAY_PROXY_SECRET=<same 32-512 character value as PROXY_SHARED_SECRET>$/m);
});
