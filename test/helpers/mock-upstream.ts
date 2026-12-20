import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface UpstreamRequest {
  method: string;
  path: string;
  authorization?: string;
  apiKey?: string;
  anthropicVersion?: string;
}

export interface UpstreamReply {
  status: number;
  body: unknown;
}

export type UpstreamHandler = (request: UpstreamRequest) => UpstreamReply | Promise<UpstreamReply>;

export interface MockUpstream {
  baseUrl: string;
  requests: UpstreamRequest[];
  openRouter: UpstreamHandler;
  anthropic: UpstreamHandler;
  openai: UpstreamHandler;
  close(): Promise<void>;
}

export async function startMockUpstream(): Promise<MockUpstream> {
  const requests: UpstreamRequest[] = [];
  const send = (response: ServerResponse, reply: UpstreamReply) => {
    response.writeHead(reply.status, { 'content-type': 'application/json' });
    response.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
  };

  const state: MockUpstream = {
    baseUrl: '',
    requests,
    openRouter: () => ({
      status: 200,
      body: { data: { label: 'Household key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
    }),
    anthropic: () => ({ status: 200, body: { data: [{ id: 'claude-test', type: 'model' }] } }),
    openai: () => ({ status: 200, body: { data: [{ id: 'gpt-test' }] } }),
    close: async () => undefined,
  };

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const recorded: UpstreamRequest = {
      method: request.method ?? 'GET',
      path: url.pathname,
      authorization: typeof request.headers.authorization === 'string' ? request.headers.authorization : undefined,
      apiKey: typeof request.headers['x-api-key'] === 'string' ? request.headers['x-api-key'] : undefined,
      anthropicVersion:
        typeof request.headers['anthropic-version'] === 'string' ? request.headers['anthropic-version'] : undefined,
    };
    requests.push(recorded);
    if (recorded.method === 'GET' && url.pathname === '/openrouter/key') {
      return send(response, await state.openRouter(recorded));
    }
    if (recorded.method === 'GET' && url.pathname === '/anthropic/v1/models') {
      return send(response, await state.anthropic(recorded));
    }
    if (recorded.method === 'GET' && url.pathname === '/openai/v1/models') {
      return send(response, await state.openai(recorded));
    }
    return send(response, { status: 404, body: { error: 'not_found' } });
  };

  const server: Server = createServer((request, response) => {
    handler(request, response).catch(() => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'mock_upstream_error' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mock upstream did not bind to a port.');
  state.baseUrl = `http://127.0.0.1:${address.port}`;
  state.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  return state;
}
