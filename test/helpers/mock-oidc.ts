import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { SignJWT, exportJWK, generateKeyPair, type JWTPayload } from 'jose';

export interface MockOidcUser {
  sub: string;
  email: string;
  email_verified: boolean;
  name: string;
  picture?: string;
}

interface AuthCode {
  nonce: string;
  codeChallenge: string;
  redirectUri: string;
  user: MockOidcUser;
  used: boolean;
}

export interface MockOidcProvider {
  issuer: string;
  discoveryIssuer: string;
  clientId: string;
  clientSecret: string;
  user: MockOidcUser;
  tamperNonce: boolean;
  authorizeRequests: URL[];
  tokenRequests: number;
  close(): Promise<void>;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export async function startMockOidcProvider(options: {
  clientId?: string;
  clientSecret?: string;
  user?: MockOidcUser;
  tls?: { key: string | Buffer; cert: string | Buffer };
} = {}): Promise<MockOidcProvider> {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'test-key';
  jwk.use = 'sig';
  jwk.alg = 'RS256';

  const codes = new Map<string, AuthCode>();
  const clientId = options.clientId ?? 'test-google-client-id';
  const clientSecret = options.clientSecret ?? 'test-google-client-secret';

  let baseUrl = '';
  const issuer = () => `${baseUrl}/oidc`;

  const provider: MockOidcProvider = {
    issuer: '',
    discoveryIssuer: '',
    clientId,
    clientSecret,
    user: options.user ?? {
      sub: 'google-sub-ada',
      email: 'ada@example.test',
      email_verified: true,
      name: 'Ada Lovelace',
    },
    tamperNonce: false,
    authorizeRequests: [],
    tokenRequests: 0,
    close: async () => undefined,
  };

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', baseUrl);
    if (request.method === 'GET' && url.pathname === '/oidc/.well-known/openid-configuration') {
      return sendJson(response, 200, {
        issuer: provider.discoveryIssuer,
        authorization_endpoint: `${baseUrl}/oidc/authorize`,
        token_endpoint: `${baseUrl}/oidc/token`,
        jwks_uri: `${baseUrl}/oidc/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
      });
    }
    if (request.method === 'GET' && url.pathname === '/oidc/jwks') {
      return sendJson(response, 200, { keys: [jwk] });
    }
    if (request.method === 'GET' && url.pathname === '/oidc/authorize') {
      provider.authorizeRequests.push(url);
      const redirectUri = url.searchParams.get('redirect_uri');
      const state = url.searchParams.get('state');
      const nonce = url.searchParams.get('nonce');
      const codeChallenge = url.searchParams.get('code_challenge');
      const scope = url.searchParams.get('scope') ?? '';
      const responseType = url.searchParams.get('response_type');
      const requestedClient = url.searchParams.get('client_id');
      if (
        !redirectUri ||
        !state ||
        !nonce ||
        !codeChallenge ||
        responseType !== 'code' ||
        requestedClient !== clientId ||
        !url.searchParams.get('code_challenge_method') ||
        !scope.split(' ').includes('openid')
      ) {
        return sendJson(response, 400, { error: 'invalid_request' });
      }
      const code = `code_${Math.random().toString(36).slice(2)}`;
      codes.set(code, {
        nonce,
        codeChallenge,
        redirectUri,
        user: { ...provider.user },
        used: false,
      });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', state);
      response.writeHead(302, { location: target.toString() });
      response.end();
      return;
    }
    if (request.method === 'POST' && url.pathname === '/oidc/token') {
      provider.tokenRequests += 1;
      const raw = await readBody(request);
      const form = new URLSearchParams(raw);
      const code = form.get('code') ?? '';
      const entry = codes.get(code);
      const verifier = form.get('code_verifier') ?? '';
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      const valid =
        entry &&
        !entry.used &&
        form.get('grant_type') === 'authorization_code' &&
        form.get('client_id') === clientId &&
        form.get('client_secret') === clientSecret &&
        form.get('redirect_uri') === entry.redirectUri &&
        challenge === entry.codeChallenge;
      if (!valid || !entry) {
        return sendJson(response, 400, { error: 'invalid_grant' });
      }
      entry.used = true;
      const payload: JWTPayload = {
        email: entry.user.email,
        email_verified: entry.user.email_verified,
        name: entry.user.name,
        nonce: provider.tamperNonce ? `${entry.nonce}-tampered` : entry.nonce,
      };
      if (entry.user.picture) payload.picture = entry.user.picture;
      const idToken = await new SignJWT(payload)
        .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
        .setIssuer(provider.discoveryIssuer)
        .setAudience(clientId)
        .setSubject(entry.user.sub)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(privateKey);
      return sendJson(response, 200, {
        access_token: 'mock-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
        id_token: idToken,
      });
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: 'not_found' }));
  };

  const onRequest = (request: IncomingMessage, response: ServerResponse): void => {
    handler(request, response).catch(() => {
      response.writeHead(500, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'server_error' }));
    });
  };
  const server: HttpsServer = options.tls
    ? createHttpsServer({ key: options.tls.key, cert: options.tls.cert }, onRequest)
    : (createHttpServer(onRequest) as unknown as HttpsServer);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Mock OIDC provider did not bind to a port.');
  baseUrl = `${options.tls ? 'https' : 'http'}://127.0.0.1:${address.port}`;
  provider.issuer = issuer();
  provider.discoveryIssuer = provider.issuer;
  provider.close = () =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  return provider;
}
