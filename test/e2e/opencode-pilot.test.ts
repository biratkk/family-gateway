import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import {
  startMockOpenCodeUpstream,
  type MockOpenCodeUpstream,
  type PilotReply,
} from '../helpers/mock-opencode-upstream.ts';

const MODEL_SLUG = 'test-vendor/pilot-model';
const OPENROUTER_KEY = 'sk-or-v1-opencode-e2e-secret-123456';
const OPENCODE_TESTED_VERSION = '2.3.2';
const LOOPBACK_ONLY_SANDBOX_PROFILE = [
  '(version 1)',
  '(allow default)',
  '(deny network*)',
  '(allow network-bind (local ip "localhost:*"))',
  '(allow network-inbound (local ip "localhost:*"))',
  '(allow network-outbound (remote ip "localhost:*"))',
  '',
].join('\n');

function resolveExecutable(name: string): string | null {
  if (name.includes('/')) {
    try {
      accessSync(name, constants.X_OK);
      return name;
    } catch {
      return null;
    }
  }
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

const sandboxExecAvailable = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const externalEgressControl = process.env.OPENCODE_E2E_OUTER_EGRESS_CONTROL === '1';
const egressControlAvailable = sandboxExecAvailable || externalEgressControl;

function buildIsolatedEnvironment(directory: string, extra: Record<string, string> = {}): Record<string, string> {
  mkdirSync(join(directory, 'tmp'), { recursive: true });
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: directory,
    TMPDIR: join(directory, 'tmp'),
    XDG_CONFIG_HOME: join(directory, 'config'),
    XDG_DATA_HOME: join(directory, 'data'),
    XDG_CACHE_HOME: join(directory, 'cache'),
    XDG_STATE_HOME: join(directory, 'state'),
    LANG: 'C',
    LC_ALL: 'C',
    TERM: 'dumb',
    NO_COLOR: '1',
    ...extra,
  };
}

function writeLoopbackSandboxProfile(directory: string): string {
  const profilePath = join(directory, 'loopback-only.sb');
  writeFileSync(profilePath, LOOPBACK_ONLY_SANDBOX_PROFILE);
  return profilePath;
}

function loopbackSandboxInvocation(
  profilePath: string | null,
  executable: string,
  args: string[],
): { command: string; args: string[] } {
  if (profilePath) {
    return { command: '/usr/bin/sandbox-exec', args: ['-f', profilePath, executable, ...args] };
  }
  return { command: executable, args };
}

function probeOpenCodeVersion(binary: string): string | null {
  if (!egressControlAvailable) return null;
  const directory = mkdtempSync(join(tmpdir(), 'family-gateway-opencode-version-'));
  try {
    const env = buildIsolatedEnvironment(directory);
    const profilePath = sandboxExecAvailable ? writeLoopbackSandboxProfile(directory) : null;
    const invocation = loopbackSandboxInvocation(profilePath, binary, ['--version']);
    const result = spawnSync(invocation.command, invocation.args, {
      cwd: directory,
      env,
      encoding: 'utf8',
      timeout: 5_000,
    });
    return result.status === 0 ? result.stdout.trim() : null;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function assertSandboxEgressPolicy(profilePath: string, directory: string, loopbackHealthUrl: string): void {
  const script = `
    (async () => {
      const health = await fetch(${JSON.stringify(loopbackHealthUrl)}, { signal: AbortSignal.timeout(1500) });
      if (!health.ok) process.exit(41);
      try {
        await fetch('http://192.0.2.1:80/', { signal: AbortSignal.timeout(1500) });
        process.exit(40);
      } catch (error) {
        const code = error && error.cause && error.cause.code;
        process.exit(code === 'EPERM' || code === 'EACCES' ? 0 : 43);
      }
    })();
  `;
  const result = spawnSync('/usr/bin/sandbox-exec', ['-f', profilePath, process.execPath, '-e', script], {
    cwd: directory,
    env: buildIsolatedEnvironment(directory),
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (result.status !== 0) {
    assert.fail(`sandbox egress-denial check failed (status ${result.status}): ${result.stderr || result.stdout}`);
  }
}

const openCodeBinary = resolveExecutable(process.env.OPENCODE_BIN ?? 'opencode');
const versionOutput = openCodeBinary ? probeOpenCodeVersion(openCodeBinary) : null;
const openCodeVersion = versionOutput ? (versionOutput.match(/\d+\.\d+\.\d+/)?.[0] ?? versionOutput) : null;
const unverifiedSkipReason = !openCodeBinary
  ? `OpenCode CLI (${process.env.OPENCODE_BIN ?? 'opencode'}) is not installed`
  : !egressControlAvailable
    ? 'No enforceable loopback-only egress sandbox is available; run on macOS with /usr/bin/sandbox-exec or set OPENCODE_E2E_OUTER_EGRESS_CONTROL=1 only inside an externally network-isolated environment'
    : !openCodeVersion
      ? `OpenCode CLI (${process.env.OPENCODE_BIN ?? 'opencode'}) version could not be probed inside the isolated environment`
      : openCodeVersion !== OPENCODE_TESTED_VERSION
        ? `OpenCode CLI ${openCodeVersion} is not the pinned tested version ${OPENCODE_TESTED_VERSION}`
        : false;

function isLoopbackUrl(raw: string): boolean {
  const hostname = new URL(raw).hostname;
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1';
}

function streamReply(content: string): PilotReply {
  return {
    status: 200,
    chunks: [
      `data: ${JSON.stringify({
        id: 'chatcmpl-e2e',
        object: 'chat.completion.chunk',
        created: 1,
        model: MODEL_SLUG,
        choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
      })}\n\n`,
      `data: ${JSON.stringify({
        id: 'chatcmpl-e2e',
        object: 'chat.completion.chunk',
        created: 1,
        model: MODEL_SLUG,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      })}\n\n`,
      `data: ${JSON.stringify({
        id: 'chatcmpl-e2e',
        object: 'chat.completion.chunk',
        created: 1,
        model: MODEL_SLUG,
        choices: [],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      })}\n\n`,
      'data: [DONE]\n\n',
    ],
  };
}

function toolCallReply(path: string): PilotReply {
  return {
    status: 200,
    chunks: [
      `data: ${JSON.stringify({
        id: 'chatcmpl-e2e-tool',
        object: 'chat.completion.chunk',
        created: 1,
        model: MODEL_SLUG,
        choices: [
          {
            index: 0,
            delta: {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call_read_e2e',
                  type: 'function',
                  function: { name: 'read', arguments: JSON.stringify({ path }) },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        id: 'chatcmpl-e2e-tool',
        object: 'chat.completion.chunk',
        created: 1,
        model: MODEL_SLUG,
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      })}\n\n`,
      `data: ${JSON.stringify({
        id: 'chatcmpl-e2e-tool',
        object: 'chat.completion.chunk',
        created: 1,
        model: MODEL_SLUG,
        choices: [],
        usage: { prompt_tokens: 15, completion_tokens: 5, total_tokens: 20 },
      })}\n\n`,
      'data: [DONE]\n\n',
    ],
  };
}

async function signInAndIssueCredential(server: RunningServer): Promise<{ token: string }> {
  const devResponse = await fetch(`${server.baseUrl}/auth/dev`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'opencode-e2e@example.test', name: 'OpenCode E2E', returnTo: '/app' }),
  });
  assert.equal(devResponse.status, 200, 'dev sign-in should succeed');
  const rawCookies = devResponse.headers.getSetCookie?.() ?? [devResponse.headers.get('set-cookie') ?? ''];
  const cookie = rawCookies
    .filter(Boolean)
    .map((value) => value.split(';')[0])
    .join('; ');
  assert.ok(cookie.includes('fg_session='), 'sign-in should set a session cookie');

  const sessionResponse = await fetch(`${server.baseUrl}/api/session`, { headers: { cookie } });
  assert.equal(sessionResponse.status, 200);
  const session = (await sessionResponse.json()) as { csrfToken: string | null };
  assert.ok(session.csrfToken, 'session should return a CSRF token');
  const csrfToken = session.csrfToken;

  const connectionResponse = await fetch(`${server.baseUrl}/api/providers/connections`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ provider: 'openrouter', apiKey: OPENROUTER_KEY, label: 'E2E OpenRouter key' }),
  });
  if (connectionResponse.status !== 201) {
    assert.fail(`OpenRouter connection failed: ${connectionResponse.status} ${await connectionResponse.text()}`);
  }
  const connection = (await connectionResponse.json()) as { connection: { id: string } };

  const credentialResponse = await fetch(`${server.baseUrl}/api/tools/opencode/credentials`, {
    method: 'POST',
    headers: { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ connectionId: connection.connection.id, name: 'Real OpenCode E2E' }),
  });
  if (credentialResponse.status !== 201) {
    assert.fail(`Credential issuance failed: ${credentialResponse.status} ${await credentialResponse.text()}`);
  }
  const issued = (await credentialResponse.json()) as { token: string };
  assert.ok(issued.token.startsWith('fgw_oc_'));
  return { token: issued.token };
}

async function runOpenCode(
  directory: string,
  workDirectory: string,
  gatewayBaseUrl: string,
  token: string,
  profilePath: string | null,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const config = {
    $schema: 'https://opencode.ai/config.json',
    model: 'family-gateway/standard',
    provider: {
      'family-gateway': {
        npm: '@ai-sdk/openai-compatible',
        name: 'Family Gateway',
        options: {
          baseURL: `${gatewayBaseUrl}/api/tools/opencode/v1`,
          apiKey: token,
        },
        models: {
          standard: { name: 'Standard' },
        },
      },
    },
  };
  const env = buildIsolatedEnvironment(directory, {
    OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: 'true',
    OPENCODE_DISABLE_FREE_MODELS: 'true',
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    OPENCODE_DISABLE_CLAUDE_CODE: 'true',
    OPENCODE_DB: join(directory, 'opencode.db'),
  });
  assert.ok(openCodeBinary, 'OpenCode binary must be resolved before running');
  assert.equal(isLoopbackUrl(gatewayBaseUrl), true, 'gateway URL must be loopback-only');
  assert.equal(isLoopbackUrl(config.provider['family-gateway'].options.baseURL), true);
  assert.equal(profilePath !== null || externalEgressControl, true, 'an egress control must be active');
  const runArgs = [
    'run',
    '--model',
    'family-gateway/standard',
    '--format',
    'json',
    'Read the test file and report the result.',
  ];
  const invocation = loopbackSandboxInvocation(profilePath, openCodeBinary, runArgs);
  const child = spawn(invocation.command, invocation.args, {
    cwd: workDirectory,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);
  const code = await new Promise<number | null>((resolve) => child.once('exit', (exitCode) => resolve(exitCode)));
  clearTimeout(timeout);
  return { code, stdout, stderr };
}

test(
  'real OpenCode streams through the gateway and completes a mocked tool round-trip',
  { skip: unverifiedSkipReason },
  async () => {
    const upstream: MockOpenCodeUpstream = await startMockOpenCodeUpstream();
    const server = await startE2EServer({
      AUTH_DEV_MODE: 'true',
      OPENCODE_PILOT_ENABLED: 'true',
      OPENCODE_PILOT_TIER_ALIAS: 'standard',
      OPENCODE_PILOT_MODEL_SLUG: MODEL_SLUG,
      OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
      ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
      OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
      RATE_LIMIT_AUTH_PER_MINUTE: '200',
      RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
      RATE_LIMIT_AI_CALLS_PER_MINUTE: '200',
      RATE_LIMIT_AI_TOKENS_PER_MINUTE: '5000000',
    });
    const directory = mkdtempSync(join(tmpdir(), 'family-gateway-opencode-e2e-'));
    const workDirectory = join(directory, 'work');
    mkdirSync(workDirectory);
    const testFile = join(workDirectory, 'pilot-tool.txt');
    writeFileSync(testFile, 'PILOT_TOOL_OK\n');
    assert.equal(isLoopbackUrl(server.baseUrl), true, 'E2E gateway must be loopback-only');
    assert.equal(isLoopbackUrl(upstream.baseUrl), true, 'mock provider must be loopback-only');

    let toolResultSeen = false;
    upstream.onChat = (request) => {
      const body = request.bodyJson as {
        messages?: Array<{ role?: string; content?: unknown }>;
        tools?: unknown[];
      };
      const tools = body.tools ?? [];
      if (tools.length === 0) return streamReply('Pilot title');
      const toolMessage = body.messages?.find((message) => message.role === 'tool');
      if (!toolMessage) return toolCallReply(testFile);
      toolResultSeen = typeof toolMessage.content === 'string' && toolMessage.content.includes('PILOT_TOOL_OK');
      return streamReply('TOOL_ROUNDTRIP_OK');
    };

    try {
      const profilePath = sandboxExecAvailable ? writeLoopbackSandboxProfile(directory) : null;
      if (profilePath) {
        assertSandboxEgressPolicy(profilePath, directory, `${server.baseUrl}/api/health`);
      }
      const { token } = await signInAndIssueCredential(server);
      const result = await runOpenCode(directory, workDirectory, server.baseUrl, token, profilePath);
      assert.equal(result.code, 0, `OpenCode exited with ${result.code}. stderr: ${result.stderr}`);
      assert.match(result.stdout, /TOOL_ROUNDTRIP_OK/);
      assert.equal(toolResultSeen, true, 'OpenCode should send the tool result back through the gateway');
      assert.ok(!result.stdout.includes(token), 'OpenCode output must not contain the gateway credential');
      assert.ok(!result.stderr.includes(token), 'OpenCode stderr must not contain the gateway credential');
      assert.ok(!result.stdout.includes(OPENROUTER_KEY), 'OpenCode output must not contain the provider key');
      assert.ok(!result.stderr.includes(OPENROUTER_KEY), 'OpenCode stderr must not contain the provider key');

      const chatRequests = upstream.requests.filter((request) => request.path === '/openrouter/chat/completions');
      assert.ok(chatRequests.length >= 3, `expected title, tool-call, and tool-result requests, got ${chatRequests.length}`);
      for (const request of chatRequests) {
        const body = request.bodyJson as Record<string, unknown>;
        assert.equal(body.model, MODEL_SLUG, 'every upstream request uses only the configured model slug');
        assert.equal(body.stream, true);
        assert.equal('models' in body, false);
        assert.equal('provider' in body, false);
        assert.equal('route' in body, false);
        assert.equal(request.headers.authorization, `Bearer ${OPENROUTER_KEY}`);
        assert.ok(!JSON.stringify(request.headers).includes(token), 'gateway token stays out of upstream headers');
      }
      const toolRequest = chatRequests.find((request) => {
        const body = request.bodyJson as { tools?: unknown[]; messages?: Array<{ role?: string }> };
        return (body.tools?.length ?? 0) > 0 && !body.messages?.some((message) => message.role === 'tool');
      });
      assert.ok(toolRequest, 'OpenCode should send available tools to the gateway');
      const toolNames = (toolRequest.bodyJson as { tools: Array<{ function?: { name?: string } }> }).tools.map(
        (tool) => tool.function?.name,
      );
      assert.ok(toolNames.includes('read'));

      const db = new DatabaseSync(server.databasePath, { readOnly: true });
      try {
        const usageRows = db.prepare('SELECT * FROM usage_events ORDER BY rowid').all() as Array<Record<string, unknown>>;
        assert.ok(usageRows.length >= 3, 'each OpenCode chat completion should record a usage event');
        for (const row of usageRows) {
          assert.equal(row.model, MODEL_SLUG);
          assert.equal(row.tier, 'standard');
          assert.equal(row.provider, 'openrouter');
          assert.equal(row.share_id, null);
          assert.equal(row.status, 'completed');
        }
        assert.ok(usageRows.some((row) => row.prompt_tokens === 15 && row.completion_tokens === 5));
        const usageText = JSON.stringify(usageRows);
        assert.ok(!usageText.includes('PILOT_TOOL_OK'), 'tool result must not be stored in usage records');
        assert.ok(!usageText.includes('Read the test file'), 'prompt text must not be stored in usage records');

        const credential = db
          .prepare('SELECT * FROM gateway_credentials ORDER BY rowid DESC LIMIT 1')
          .get() as Record<string, unknown>;
        assert.ok(credential.last_used_at, 'using OpenCode updates credential last-used time');
        assert.ok(!JSON.stringify(credential).includes(token), 'only the token hash and prefix are stored');
      } finally {
        db.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
      await server.stop();
      await upstream.close();
    }
  },
);
