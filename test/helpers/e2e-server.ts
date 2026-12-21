import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pickHostEnv } from './host-env.ts';
import { randomBytes } from 'node:crypto';
import { loadDatabaseConfig } from '../../src/config.ts';
import { migrateDatabase } from '../../src/db/open-database.ts';
import { createTestAdminClient, getLoopbackTestDatabaseUrl, parseLoopbackTestDatabaseUrl } from './test-database.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');

export interface RunningServer {
  baseUrl: string;
  port: number;
  databasePath: string;
  databaseUrl: string;
  schema: string;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a port for the E2E server.');
  const port = address.port;
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
  return port;
}

export async function startE2EServer(
  env: Record<string, string>,
  options: { waitForStatus?: number; useExistingDatabase?: boolean } = {},
): Promise<RunningServer> {
  const databaseUrl = options.useExistingDatabase ? env.DATABASE_URL : getLoopbackTestDatabaseUrl();
  if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required for E2E tests.');
  parseLoopbackTestDatabaseUrl(databaseUrl);
  const schema = options.useExistingDatabase ? (env.DATABASE_SCHEMA ?? 'public') : `fg_e2e_${randomBytes(8).toString('hex')}`;
  const distDir = `.next-e2e-${schema}`;
  const databaseEnv = { DATABASE_URL: databaseUrl, DATABASE_SCHEMA: schema, DATABASE_SSL_MODE: 'disable' };
  if (!options.useExistingDatabase) await migrateDatabase(loadDatabaseConfig(databaseEnv), { schema });
  const dropSchema = async () => {
    if (options.useExistingDatabase) return;
    const client = createTestAdminClient(parseLoopbackTestDatabaseUrl(databaseUrl));
    await client.connect();
    try { await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await client.end(); }
  };
  if (env.NODE_ENV !== 'production') {
    writeFileSync(resolve(REPO_ROOT, `${distDir}.tsconfig.json`), JSON.stringify({
      extends: './tsconfig.json',
      include: ['app/**/*.ts', 'app/**/*.tsx', 'src/**/*.ts', 'client/src/**/*.ts', 'client/src/**/*.tsx'],
    }));
  }
  const port = await freePort();
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-e2e-'));
  const databasePath = join(directory, 'gateway.sqlite');
  const baseUrl = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn(process.execPath, ['node_modules/next/dist/bin/next', env.NODE_ENV === 'production' ? 'start' : 'dev', '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: REPO_ROOT,
    env: {
      ...pickHostEnv(),
      NODE_ENV: 'development',
      ...(env.NODE_ENV === 'production' ? {} : { FAMILY_GATEWAY_NEXT_DIST_DIR: distDir }),
      PORT: String(port),
      HOST: '127.0.0.1',
      APP_BASE_URL: baseUrl,
      OIDC_REDIRECT_URI: `${baseUrl}/auth/callback`,
      DATABASE_PATH: databasePath,
      FAMILY_GATEWAY_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      CLIENT_DIST_PATH: resolve(REPO_ROOT, 'dist/client'),
      ...env,
      ...databaseEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });

  const deadline = Date.now() + 20_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      await dropSchema();
      rmSync(resolve(REPO_ROOT, distDir), { recursive: true, force: true });
      rmSync(resolve(REPO_ROOT, `${distDir}.tsconfig.json`), { force: true });
      throw new Error(`E2E server exited early with code ${child.exitCode}.\n${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.status === (options.waitForStatus ?? 200)) {
        ready = true;
        break;
      }
    } catch {
      // Server is still starting.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  if (!ready) {
    child.kill('SIGKILL');
    await dropSchema();
    rmSync(resolve(REPO_ROOT, distDir), { recursive: true, force: true });
      rmSync(resolve(REPO_ROOT, `${distDir}.tsconfig.json`), { force: true });
    throw new Error(`E2E server did not become ready.\n${output}`);
  }

  return {
    baseUrl,
    port,
    databasePath,
    databaseUrl,
    schema,
    stop: async () => {
      if (child.exitCode === null) {
        const exited = new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));
        child.kill('SIGTERM');
        await Promise.race([exited, new Promise<void>((resolveTimeout) => setTimeout(resolveTimeout, 3000))]);
        if (child.exitCode === null) child.kill('SIGKILL');
      }
      rmSync(directory, { recursive: true, force: true });
      await dropSchema();
      rmSync(resolve(REPO_ROOT, distDir), { recursive: true, force: true });
      rmSync(resolve(REPO_ROOT, `${distDir}.tsconfig.json`), { force: true });
    },
  };
}
