import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function railwayIgnorePatterns(): string[] {
  return readFileSync(join(ROOT, '.railwayignore'), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
}

function globPattern(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function isRailwayIgnored(relativePath: string, patterns: string[]): boolean {
  const segments = relativePath.split('/');
  for (const rawPattern of patterns) {
    if (rawPattern.endsWith('/')) {
      const directory = rawPattern.slice(0, -1).replace(/^\/+/, '');
      if (relativePath === directory || relativePath.startsWith(`${directory}/`)) return true;
      continue;
    }
    const pattern = rawPattern.replace(/^\/+/, '');
    const matcher = globPattern(pattern);
    if (pattern.includes('/')) {
      if (matcher.test(relativePath)) return true;
    } else if (segments.some((segment) => matcher.test(segment))) {
      return true;
    }
  }
  return false;
}

test('Railway upload context installs and runs the real server build without client or scripts', () => {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(listed.status, 0, `git ls-files failed: ${listed.stderr}`);
  const uploadCandidates = listed.stdout.split('\0').filter(Boolean);
  const patterns = railwayIgnorePatterns();
  const staged = mkdtempSync(join(tmpdir(), 'fg-railway-stage-'));
  try {
    for (const relativePath of uploadCandidates) {
      if (isRailwayIgnored(relativePath, patterns)) continue;
      const destination = join(staged, relativePath);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(ROOT, relativePath), destination);
    }

    for (const excluded of ['client', 'api', 'docs', 'test', 'scripts']) {
      assert.equal(
        existsSync(join(staged, excluded)),
        false,
        `staged Railway context must not contain ignored directory ${excluded}/`,
      );
    }
    for (const required of [
      'package.json',
      'package-lock.json',
      'railway.json',
      'tsconfig.json',
      'tsconfig.server.json',
      'src/server.ts',
      'src/scripts/migrate.ts',
    ]) {
      assert.ok(existsSync(join(staged, required)), `staged Railway context must contain ${required}`);
    }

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

    const railway = readJson<{ build: { buildCommand: string } }>(join(staged, 'railway.json'));
    assert.equal(railway.build.buildCommand, 'npm run build:server');
    const scriptName = railway.build.buildCommand.replace(/^npm run /, '');
    const build = spawnSync(NPM, ['run', scriptName], {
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
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
});
