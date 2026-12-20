import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  createTestAdminClient,
  getLoopbackTestDatabaseUrl,
  parseLoopbackTestDatabaseUrl,
} from '../helpers/test-database.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const TEST_DATABASE_URL = getLoopbackTestDatabaseUrl() ?? undefined;
const CRITICAL_UPLOAD_PATHS = [
  'src/server.ts',
  'src/scripts/migrate.ts',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'tsconfig.server.json',
  'railway.json',
];

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function isolatedGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

function checkIgnored(ignoreContent: string, paths: string[]): string[] {
  const ignoreRepo = mkdtempSync(join(tmpdir(), 'fg-railway-ignore-'));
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
    assert.ok(
      checked.status === 0 || checked.status === 1,
      `git check-ignore failed (${checked.status}): ${checked.stderr}`,
    );
    return checked.stdout.split('\0').filter(Boolean);
  } finally {
    rmSync(ignoreRepo, { recursive: true, force: true });
  }
}

function stageRailwayContext(): string {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(listed.status, 0, `git ls-files failed: ${listed.stderr}`);
  const uploadCandidates = listed.stdout.split('\0').filter(Boolean);
  for (const required of CRITICAL_UPLOAD_PATHS) {
    assert.ok(uploadCandidates.includes(required), `source upload candidate list must include ${required}`);
  }
  const ignoreContent = readFileSync(join(ROOT, '.railwayignore'), 'utf8');
  const ignored = new Set(checkIgnored(ignoreContent, uploadCandidates));
  for (const required of CRITICAL_UPLOAD_PATHS) {
    assert.equal(ignored.has(required), false, `.railwayignore must not ignore critical server file ${required}`);
  }

  const staged = mkdtempSync(join(tmpdir(), 'fg-railway-stage-'));
  try {
    for (const relativePath of uploadCandidates) {
      if (ignored.has(relativePath)) continue;
      const destination = join(staged, relativePath);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(ROOT, relativePath), destination);
    }
    for (const excluded of ['client', 'api', 'docs', 'test', 'scripts', 'dist', 'node_modules']) {
      assert.equal(
        existsSync(join(staged, excluded)),
        false,
        `staged Railway context must not contain ignored directory ${excluded}/`,
      );
    }
    for (const required of CRITICAL_UPLOAD_PATHS) {
      assert.ok(existsSync(join(staged, required)), `staged Railway context must contain ${required}`);
    }
    return staged;
  } catch (error) {
    rmSync(staged, { recursive: true, force: true });
    throw error;
  }
}

function migrationEnv(databaseUrl: string, schema: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of [
    'DATABASE_URL',
    'DATABASE_MIGRATION_URL',
    'DATABASE_SCHEMA',
    'DATABASE_SSL_MODE',
    'DATABASE_SSL_CA_PATH',
    'DATABASE_SSL_CA_PEM',
    'DATABASE_MIGRATION_SSL_CA_PATH',
    'DATABASE_MIGRATION_SSL_CA_PEM',
    'NODE_ENV',
    'APP_BASE_URL',
    'FAMILY_GATEWAY_ENCRYPTION_KEY',
    'OPENCODE_PILOT_ENABLED',
    'PROXY_SHARED_SECRET',
    'TRUST_PROXY',
  ]) {
    delete env[key];
  }
  return {
    ...env,
    NODE_ENV: 'test',
    FAMILY_GATEWAY_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    DATABASE_URL: databaseUrl,
    DATABASE_SCHEMA: schema,
    DATABASE_SSL_MODE: 'disable',
    OPENCODE_PILOT_ENABLED: 'false',
  };
}

test('Railway ignore rules use real gitignore semantics and reject stale unanchored root directories', () => {
  const ignoreContent = readFileSync(join(ROOT, '.railwayignore'), 'utf8');
  assert.equal(ignoreContent.split(/\r?\n/).some((line) => line.trim().startsWith('!')), false);

  const staleIgnored = checkIgnored('scripts/\n', ['scripts/generate-docs-search-index.ts', 'src/scripts/migrate.ts']);
  assert.deepEqual(
    staleIgnored.sort(),
    ['scripts/generate-docs-search-index.ts', 'src/scripts/migrate.ts'],
    'stale unanchored scripts/ must be shown to ignore src/scripts/migrate.ts under real gitignore semantics',
  );
  const maliciousIgnored = checkIgnored('*.ts\n', ['src/server.ts', 'src/scripts/migrate.ts']);
  assert.deepEqual(
    maliciousIgnored.sort(),
    ['src/scripts/migrate.ts', 'src/server.ts'],
    'stale broad *.ts rule must be detected as ignoring server sources',
  );

  const ignored = new Set(
    checkIgnored(ignoreContent, [
      ...CRITICAL_UPLOAD_PATHS,
      'client/src/App.tsx',
      'api/_proxy.ts',
      'docs/deployment.md',
      'test/e2e/flow.test.ts',
      'scripts/generate-docs-search-index.ts',
      'dist/client/index.html',
      'node_modules/pkg/index.js',
      'data/family-gateway.sqlite',
      'coverage/lcov.info',
      'test-results/result.json',
      'playwright-report/index.html',
      '.vercel/project.json',
      '.env',
      '.env.local',
      'src/.env',
      'deploy.pem',
      'src/server.key',
      'certs/ca.crt',
    ]),
  );
  for (const required of CRITICAL_UPLOAD_PATHS) {
    assert.equal(ignored.has(required), false, `current .railwayignore must not ignore ${required}`);
  }
  for (const blocked of [
    'client/src/App.tsx',
    'api/_proxy.ts',
    'docs/deployment.md',
    'test/e2e/flow.test.ts',
    'scripts/generate-docs-search-index.ts',
    'dist/client/index.html',
    'node_modules/pkg/index.js',
    'data/family-gateway.sqlite',
    'coverage/lcov.info',
    'test-results/result.json',
    'playwright-report/index.html',
    '.vercel/project.json',
    '.env',
    '.env.local',
    'src/.env',
    'deploy.pem',
    'src/server.key',
    'certs/ca.crt',
  ]) {
    assert.ok(ignored.has(blocked), `current .railwayignore must ignore ${blocked}`);
  }
});

test('Railway upload context installs, builds, and migrates from the real staged server entrypoint', async (t) => {
  const staged = stageRailwayContext();
  try {
    const install = spawnSync(NPM, ['ci', '--no-audit', '--no-fund', '--prefer-offline'], {
      cwd: staged,
      encoding: 'utf8',
      timeout: 240_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    assert.equal(
      install.status,
      0,
      `npm ci failed in staged Railway context\nstdout:\n${install.stdout}\nstderr:\n${install.stderr}`,
    );

    const railway = readJson<{ build: { buildCommand: string }; deploy: { preDeployCommand: string } }>(
      join(staged, 'railway.json'),
    );
    assert.equal(railway.build.buildCommand, 'npm run build:server');
    const buildScript = railway.build.buildCommand.replace(/^npm run /, '');
    const build = spawnSync(NPM, ['run', buildScript], {
      cwd: staged,
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    assert.equal(
      build.status,
      0,
      `Railway build command failed in staged context\nstdout:\n${build.stdout}\nstderr:\n${build.stderr}`,
    );

    const migrationSkip = TEST_DATABASE_URL
      ? false
      : 'TEST_DATABASE_URL is not set; staged db:migrate verification requires a disposable loopback PostgreSQL database';
    await t.test('staged db:migrate runs against disposable loopback PostgreSQL', { skip: migrationSkip }, async () => {
      if (!TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is not set.');
      assert.equal(railway.deploy.preDeployCommand, 'npm run db:migrate');
      const connection = parseLoopbackTestDatabaseUrl(TEST_DATABASE_URL);
      const schema = `fg_railway_migrate_${randomBytes(5).toString('hex')}`;
      const admin = createTestAdminClient(connection);
      await admin.connect();
      try {
        const migrate = spawnSync(NPM, ['run', 'db:migrate'], {
          cwd: staged,
          encoding: 'utf8',
          timeout: 120_000,
          maxBuffer: 16 * 1024 * 1024,
          env: migrationEnv(TEST_DATABASE_URL, schema),
        });
        assert.equal(
          migrate.status,
          0,
          `staged db:migrate failed against disposable PostgreSQL\nstdout:\n${migrate.stdout}\nstderr:\n${migrate.stderr}`,
        );
        assert.match(migrate.stdout, /Database migrations ready \(PostgreSQL, ssl=disable\)/);
        const versions = await admin.query<{ version: number }>(
          `SELECT version FROM "${schema}".schema_migrations ORDER BY version`,
        );
        assert.ok(versions.rows.length > 0, 'staged db:migrate must record migration history');
        const tables = await admin.query<{ table_name: string }>(
          'SELECT table_name FROM information_schema.tables WHERE table_schema = $1',
          [schema],
        );
        const tableNames = new Set(tables.rows.map((row) => row.table_name));
        for (const expected of ['sessions', 'oidc_states', 'users', 'groups', 'provider_connections']) {
          assert.ok(tableNames.has(expected), `staged db:migrate must create table ${expected}`);
        }
      } finally {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
        await admin.end().catch(() => undefined);
      }
    });
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
});
