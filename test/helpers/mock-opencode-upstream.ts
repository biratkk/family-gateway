import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface RecordedPilotRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  bodyText: string;
  bodyJson: unknown;
}

export interface PilotReply {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
  chunks?: string[];
  open?: (response: ServerResponse) => void;
}

export type PilotHandler = (request: RecordedPilotRequest) => PilotReply | Promise<PilotReply>;

export interface MockOpenCodeUpstream {
  baseUrl: string;
  requests: RecordedPilotRequest[];
  onKey: PilotHandler;
  onChat: PilotHandler;
  close(): Promise<void>;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

function sendReply(response: ServerResponse, reply: PilotReply): void {
  const headers: Record<string, string> = {
    'content-type': reply.chunks || reply.open ? 'text/event-stream' : 'application/json',
    ...(reply.headers ?? {}),
  };
  response.writeHead(reply.status, headers);
  if (reply.open) {
    reply.open(response);
    return;
  }
  if (reply.chunks) {
    for (const chunk of reply.chunks) response.write(chunk);
    response.end();
    return;
  }
  response.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? {}));
}

export async function startMockOpenCodeUpstream(): Promise<MockOpenCodeUpstream> {
  const requests: RecordedPilotRequest[] = [];
  const state: MockOpenCodeUpstream = {
    baseUrl: '',
    requests,
    onKey: () => ({
      status: 200,
      body: { data: { label: 'Pilot key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
    }),
    onChat: () => ({
      status: 200,
      body: {
        id: 'chatcmpl-pilot',
        object: 'chat.completion',
        created: 1,
        model: 'test-vendor/pilot-model',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Mock reply.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 5, total_tokens: 17 },
      },
    }),
    close: async () => undefined,
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const bodyText = await readBody(request);
    let bodyJson: unknown = null;
    if (bodyText) {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = null;
      }
    }
    const recorded: RecordedPilotRequest = {
      method: request.method ?? 'GET',
      path: url.pathname,
      headers: { ...request.headers },
      bodyText,
      bodyJson,
    };
    requests.push(recorded);
    if (recorded.method === 'GET' && url.pathname === '/openrouter/key') {
      return sendReply(response, await state.onKey(recorded));
    }
    if (recorded.method === 'POST' && url.pathname === '/openrouter/chat/completions') {
      return sendReply(response, await state.onChat(recorded));
    }
    if (recorded.method === 'GET' && url.pathname === '/anthropic/v1/models') {
      return sendReply(response, { status: 200, body: { data: [{ id: 'claude-test', type: 'model' }] } });
    }
    if (recorded.method === 'GET' && url.pathname === '/openai/v1/models') {
      return sendReply(response, { status: 200, body: { data: [{ id: 'gpt-test' }] } });
    }
    return sendReply(response, { status: 404, body: { error: 'not_found' } });
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'mock_upstream_error' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mock OpenCode upstream did not bind to a port.');
  state.baseUrl = `http://127.0.0.1:${address.port}`;
  state.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  return state;
}
