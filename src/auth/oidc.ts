import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { OidcConfig } from '../config.ts';
import { randomToken } from '../lib/crypto.ts';

export interface OidcDiscovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  issuer: string;
}

export interface OidcIdentity {
  issuer: string;
  subject: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export type FetchLike = typeof fetch;

export class OidcError extends Error {}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

export class OidcClient {
  private readonly config: OidcConfig;
  private readonly fetchImpl: FetchLike;
  private discovery: Promise<OidcDiscovery> | null = null;
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(config: OidcConfig, fetchImpl: FetchLike = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async discover(): Promise<OidcDiscovery> {
    if (!this.discovery) {
      this.discovery = this.fetchDiscovery().catch((error) => {
        this.discovery = null;
        throw error;
      });
    }
    return this.discovery;
  }

  private fetchBackChannel(url: string, init: RequestInit): Promise<Response> {
    return this.fetchImpl(url, { ...init, redirect: this.config.requireHttps ? 'error' : 'follow' });
  }

  private async fetchDiscovery(): Promise<OidcDiscovery> {
    const url = this.config.discoveryUrl ?? `${this.config.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
    let response: Response;
    try {
      response = await this.fetchBackChannel(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new OidcError('OIDC discovery request failed.');
    }
    if (!response.ok) throw new OidcError(`OIDC discovery failed with status ${response.status}.`);
    const body = (await response.json()) as Partial<OidcDiscovery>;
    if (!body.authorization_endpoint || !body.token_endpoint || !body.jwks_uri || !body.issuer) {
      throw new OidcError('OIDC discovery document is incomplete.');
    }
    if (body.issuer !== this.config.issuer) {
      throw new OidcError('Identity provider issuer does not match OIDC_ISSUER.');
    }
    return {
      authorization_endpoint: this.validateDiscoveredUrl('authorization_endpoint', body.authorization_endpoint),
      token_endpoint: this.validateDiscoveredUrl('token_endpoint', body.token_endpoint),
      jwks_uri: this.validateDiscoveredUrl('jwks_uri', body.jwks_uri),
      issuer: body.issuer,
    };
  }

  private validateDiscoveredUrl(name: string, value: string): string {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new OidcError(`OIDC discovery returned an invalid ${name}.`);
    }
    if (this.config.requireHttps && parsed.protocol !== 'https:') {
      throw new OidcError(`OIDC discovery ${name} must use https:// in production.`);
    }
    return value;
  }

  newAuthorizationRequest(): {
    state: string;
    nonce: string;
    codeVerifier: string;
  } {
    return { state: randomToken(24), nonce: randomToken(24), codeVerifier: randomToken(48) };
  }

  async authorizationUrl(params: {
    state: string;
    nonce: string;
    codeVerifier: string;
    redirectUri?: string;
  }): Promise<string> {
    const discovery = await this.discover();
    const url = new URL(discovery.authorization_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', params.redirectUri ?? this.config.redirectUri);
    url.searchParams.set('scope', this.config.scopes);
    url.searchParams.set('state', params.state);
    url.searchParams.set('nonce', params.nonce);
    url.searchParams.set('code_challenge', pkceChallenge(params.codeVerifier));
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  async exchangeCode(params: { code: string; codeVerifier: string; redirectUri?: string }): Promise<string> {
    const discovery = await this.discover();
    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri ?? this.config.redirectUri,
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      code_verifier: params.codeVerifier,
    });
    const response = await this.fetchBackChannel(discovery.token_endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {
      throw new OidcError('Token exchange request failed.');
    });
    const body = (await response.json().catch(() => ({}))) as { id_token?: unknown; error?: unknown };
    if (!response.ok) {
      const code = typeof body.error === 'string' ? body.error : String(response.status);
      throw new OidcError(`Token exchange failed: ${code}.`);
    }
    if (typeof body.id_token !== 'string' || body.id_token.length === 0) {
      throw new OidcError('Token response did not include an ID token.');
    }
    return body.id_token;
  }

  async verifyIdToken(idToken: string, expectedNonce: string): Promise<OidcIdentity> {
    const discovery = await this.discover();
    if (!this.jwks) this.jwks = createRemoteJWKSet(new URL(discovery.jwks_uri));
    let payload: JWTPayload;
    try {
      const verified = await jwtVerify(idToken, this.jwks, {
        issuer: this.config.issuer,
        audience: this.config.clientId,
        clockTolerance: 30,
      });
      payload = verified.payload;
    } catch {
      throw new OidcError('ID token verification failed.');
    }
    if (payload.nonce !== expectedNonce) throw new OidcError('ID token nonce mismatch.');
    if (typeof payload.sub !== 'string' || payload.sub.length === 0) throw new OidcError('ID token has no subject.');
    if (typeof payload.email !== 'string' || payload.email.length === 0) throw new OidcError('ID token has no email.');
    if (payload.email_verified !== true) throw new OidcError('Email address is not verified by the identity provider.');
    if (discovery.issuer !== this.config.issuer) {
      throw new OidcError('Identity provider issuer does not match OIDC_ISSUER.');
    }
    const name =
      typeof payload.name === 'string' && payload.name.trim().length > 0
        ? payload.name.trim()
        : payload.email.split('@')[0]!;
    const avatarUrl = typeof payload.picture === 'string' && payload.picture.startsWith('https://') ? payload.picture : null;
    return {
      issuer: discovery.issuer,
      subject: payload.sub,
      email: payload.email.toLowerCase(),
      name,
      avatarUrl,
    };
  }

}
