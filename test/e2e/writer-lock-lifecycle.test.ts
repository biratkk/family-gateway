import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { linkSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../../src/db/index.ts';
import { acquireDatabaseWriterLock, DatabaseWriterLockError } from '../../src/db/writer-lock.ts';
import type { ConnectionView } from '../../src/domain/connections.ts';
import { startMockOpenCodeUpstream, type MockOpenCodeUpstream } from '../helpers/mock-opencode-upstream.ts';
import { pickHostEnv } from '../helpers/host-env.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
const MODEL_SLUG = 'test-vendor/pilot-model';

interface SpawnedServer {
  child: ChildProcess;
  baseUrl: string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  output(): string;
}

async function freePort(): Promise<number> {
  const server = createServer();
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

function spawnServer(
  port: number,
  databasePath: string,
  extraEnv: Record<string, string> = {},
): SpawnedServer {
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--experimental-strip-types', 'src/server.ts'], {
    cwd: REPO_ROOT,
    env: {
      ...pickHostEnv(),
      NODE_ENV: 'development',
      PORT: String(port),
      HOST: '127.0.0.1',
      APP_BASE_URL: baseUrl,
      AUTH_DEV_MODE: 'true',
      DATABASE_PATH: databasePath,
      FAMILY_GATEWAY_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      CLIENT_DIST_PATH: resolve(REPO_ROOT, 'dist/client'),
      OPENCODE_PILOT_ENABLED: 'false',
      RATE_LIMIT_AUTH_PER_MINUTE: '200',
      RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
      ...extraEnv,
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
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  return { child, baseUrl, exited, output: () => output };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitForStartup(
  server: SpawnedServer,
  timeoutMs = 20_000,
): Promise<'listening' | 'exited' | 'timeout'> {
  return new Promise((resolve) => {
    let settled = false;
    let pollTimer: NodeJS.Timeout | null = null;
    let deadlineTimer: NodeJS.Timeout | null = null;
    const finish = (outcome: 'listening' | 'exited' | 'timeout') => {
      if (settled) return;
      settled = true;
      if (pollTimer) clearTimeout(pollTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      resolve(outcome);
    };
    deadlineTimer = setTimeout(() => finish('timeout'), timeoutMs);
    deadlineTimer.unref?.();
    void server.exited.then(() => finish('exited'));
    const poll = async () => {
      if (settled) return;
      try {
        const response = await fetch(`${server.baseUrl}/api/health`);
        if (response.ok) return finish('listening');
      } catch {
        // Server is still starting or has exited.
      }
      if (!settled) pollTimer = setTimeout(() => void poll(), 40);
    };
    void poll();
  });
}

async function waitForExit(
  server: SpawnedServer,
  timeoutMs = 10_000,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Server did not exit in time.\n${server.output()}`));
    }, timeoutMs);
    timer.unref?.();
    void server.exited.then((result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

async function stopForcibly(server: SpawnedServer): Promise<void> {
  if (server.child.exitCode !== null) return;
  server.child.kill('SIGKILL');
  await Promise.race([server.exited, sleep(2_000)]);
}

function waitForPromise(promise: Promise<void>, message: string, timeoutMs = 2_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    timer.unref?.();
    void promise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function signInConnectAndIssue(baseUrl: string): Promise<string> {
  const dev = await fetch(`${baseUrl}/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'lifecycle@example.test', name: 'Lifecycle E2E', returnTo: '/app' }),
  });
  assert.equal(dev.status, 200);
  const rawCookies = dev.headers.getSetCookie?.() ?? [dev.headers.get('set-cookie') ?? ''];
  const cookie = rawCookies
    .filter(Boolean)
    .map((value) => value.split(';')[0])
    .join('; ');
  const sessionResponse = await fetch(`${baseUrl}/api/session`, { headers: { cookie } });
  assert.equal(sessionResponse.status, 200);
  const session = (await sessionResponse.json()) as { csrfToken: string | null };
  assert.ok(session.csrfToken);
  const connectionResponse = await fetch(`${baseUrl}/api/providers/connections`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({
      provider: 'openrouter',
      apiKey: 'sk-or-v1-lifecycle-secret-123456',
      label: 'Lifecycle key',
    }),
  });
  if (connectionResponse.status !== 201) {
    assert.fail(`connect failed: ${connectionResponse.status} ${await connectionResponse.text()}`);
  }
  const connection = (await connectionResponse.json()) as { connection: ConnectionView };
  const credentialResponse = await fetch(`${baseUrl}/api/tools/opencode/credentials`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': session.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ connectionId: connection.connection.id }),
  });
  if (credentialResponse.status !== 201) {
    assert.fail(`issue failed: ${credentialResponse.status} ${await credentialResponse.text()}`);
  }
  const issued = (await credentialResponse.json()) as { token: string };
  return issued.token;
}

test('simultaneous gateway startup against one database allows exactly one writer', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-simultaneous-'));
  const databasePath = join(directory, 'gateway.sqlite');
  const first = spawnServer(await freePort(), databasePath);
  const second = spawnServer(await freePort(), databasePath);
  try {
    const [firstOutcome, secondOutcome] = await Promise.all([waitForStartup(first), waitForStartup(second)]);
    const outcomes = [firstOutcome, secondOutcome];
    assert.equal(
      outcomes.filter((outcome) => outcome === 'listening').length,
      1,
      `expected one listener, got ${firstOutcome}/${secondOutcome}\nfirst:\n${first.output()}\nsecond:\n${second.output()}`,
    );
    const winner = firstOutcome === 'listening' ? first : second;
    const loser = winner === first ? second : first;
    const loserExit = await waitForExit(loser, 5_000);
    assert.notEqual(loserExit.code, 0);
    assert.match(loser.output(), /cooperative single-writer sidecar lock|Another Family Gateway process/);

    winner.child.kill('SIGTERM');
    const winnerExit = await waitForExit(winner);
    assert.equal(winnerExit.code, 0, winner.output());
    const lease = acquireDatabaseWriterLock(databasePath);
    lease.release();
  } finally {
    await stopForcibly(first);
    await stopForcibly(second);
    rmSync(directory, { recursive: true, force: true });
  }
});

test('pilot-enabled startup refuses a hardlinked database before listening', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-hardlink-e2e-'));
  const databasePath = join(directory, 'gateway.sqlite');
  const hardlinkPath = join(directory, 'gateway-hardlink.sqlite');
  try {
    const seeded = openDatabase(databasePath);
    seeded.close();
    linkSync(databasePath, hardlinkPath);
    const server = spawnServer(await freePort(), databasePath, {
      OPENCODE_PILOT_ENABLED: 'true',
      OPENCODE_PILOT_TIER_ALIAS: 'standard',
      OPENCODE_PILOT_MODEL_SLUG: MODEL_SLUG,
      OPENROUTER_BASE_URL: 'http://127.0.0.1:1/openrouter',
    });
    try {
      assert.equal(await waitForStartup(server), 'exited');
      const exit = await waitForExit(server, 5_000);
      assert.notEqual(exit.code, 0);
      assert.match(server.output(), /hardlinked SQLite database file/);
      const lease = acquireDatabaseWriterLock(databasePath);
      lease.release();
    } finally {
      await stopForcibly(server);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('graceful shutdown drains active requests before closing the database and releasing the lease', async () => {
  const upstream: MockOpenCodeUpstream = await startMockOpenCodeUpstream();
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-shutdown-'));
  const databasePath = join(directory, 'gateway.sqlite');
  const server = spawnServer(await freePort(), databasePath, {
    OPENCODE_PILOT_ENABLED: 'true',
    OPENCODE_PILOT_TIER_ALIAS: 'standard',
    OPENCODE_PILOT_MODEL_SLUG: MODEL_SLUG,
    OPENCODE_PILOT_MAX_OUTPUT_TOKENS: '4096',
    OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
    RATE_LIMIT_AI_CALLS_PER_MINUTE: '200',
    UPSTREAM_TIMEOUT_MS: '60000',
  });
  let controller: AbortController | null = null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    assert.equal(await waitForStartup(server), 'listening', server.output());
    assert.throws(
      () => acquireDatabaseWriterLock(databasePath),
      DatabaseWriterLockError,
      'running server must hold the writer lock',
    );

    const token = await signInConnectAndIssue(server.baseUrl);
    let resolveUpstreamClosed!: () => void;
    const upstreamClosed = new Promise<void>((resolve) => {
      resolveUpstreamClosed = resolve;
    });
    upstream.onChat = () => ({
      status: 200,
      open: (response) => {
        response.write(
          `data: ${JSON.stringify({
            id: 'chatcmpl-drain',
            object: 'chat.completion.chunk',
            created: 1,
            model: MODEL_SLUG,
            choices: [{ index: 0, delta: { role: 'assistant', content: 'DRAIN_START' }, finish_reason: null }],
          })}\n\n`,
        );
        response.on('close', () => resolveUpstreamClosed());
      },
    });

    controller = new AbortController();
    const response = await fetch(`${server.baseUrl}/api/tools/opencode/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'standard',
        stream: true,
        messages: [{ role: 'user', content: 'hold open during shutdown' }],
      }),
      signal: controller.signal,
    });
    assert.equal(response.status, 200);
    reader = response.body!.getReader();
    const firstChunk = await reader.read();
    assert.equal(firstChunk.done, false);
    assert.match(Buffer.from(firstChunk.value).toString('utf8'), /DRAIN_START/);

    server.child.kill('SIGTERM');
    await sleep(250);
    assert.equal(server.child.exitCode, null, 'server should wait for active requests to drain before exiting');
    assert.equal(server.child.signalCode, null);
    assert.throws(
      () => acquireDatabaseWriterLock(databasePath),
      DatabaseWriterLockError,
      'database and lease must remain open while active requests are draining',
    );

    controller.abort();
    await reader.cancel().catch(() => undefined);
    reader = null;
    const exit = await waitForExit(server);
    assert.equal(exit.code, 0, server.output());
    await waitForPromise(upstreamClosed, 'upstream stream was not closed during shutdown');

    const reopened = openDatabase(databasePath);
    try {
      const users = reopened.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
      assert.equal(users.count, 1, 'database remains intact after graceful shutdown');
      assert.throws(
        () => acquireDatabaseWriterLock(databasePath),
        DatabaseWriterLockError,
        'database itself still holds its writer lease while open',
      );
    } finally {
      reopened.close();
    }

    const restarted = spawnServer(await freePort(), databasePath);
    try {
      assert.equal(await waitForStartup(restarted), 'listening', restarted.output());
      restarted.child.kill('SIGTERM');
      const restartedExit = await waitForExit(restarted);
      assert.equal(restartedExit.code, 0, restarted.output());
    } finally {
      await stopForcibly(restarted);
    }
  } finally {
    controller?.abort();
    await reader?.cancel().catch(() => undefined);
    await stopForcibly(server);
    rmSync(directory, { recursive: true, force: true });
    await upstream.close();
  }
});
