import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { OidcClient } from '../../src/auth/oidc.ts';
import { startMockOidcProvider, type MockOidcProvider } from '../helpers/mock-oidc.ts';
import { BrowserSession, createHarness, makeTestConfig, type TestHarness } from '../helpers/test-app.ts';
import { loadConfig } from '../../src/config.ts';

async function startGoogleSignIn(harness: TestHarness, browser: BrowserSession, returnTo = '/app') {
  const start = await browser.request({ method: 'GET', url: `/auth/google?returnTo=${encodeURIComponent(returnTo)}` });
  assert.equal(start.statusCode, 302);
  const authorizeUrl = start.headers.location as string;
  assert.ok(authorizeUrl);
  const providerResponse = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(providerResponse.status, 302);
  const callbackUrl = providerResponse.headers.get('location');
  assert.ok(callbackUrl);
  const callback = new URL(callbackUrl);
  const result = await browser.request({ method: 'GET', url: `${callback.pathname}${callback.search}` });
  return { start, authorizeUrl, result };
}

let provider: MockOidcProvider;
let harness: TestHarness;

before(async () => {
  provider = await startMockOidcProvider();
  harness = await createHarness({ oidc: provider });
});

after(async () => {
  await harness.close();
  await provider.close();
});

test('sign-in with Google uses OIDC authorization code + PKCE and requests only sign-in scopes', async () => {
  provider.authorizeRequests.length = 0;
  provider.user = { sub: 'google-sub-ada', email: 'ada@example.test', email_verified: true, name: 'Ada Lovelace' };
  const browser = new BrowserSession(harness.app);
  const { start, authorizeUrl, result } = await startGoogleSignIn(harness, browser, '/app/groups');

  const authorize = new URL(authorizeUrl);
  assert.equal(authorize.searchParams.get('response_type'), 'code');
  assert.equal(authorize.searchParams.get('scope'), 'openid email profile');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authorize.searchParams.get('code_challenge'));
  assert.ok(authorize.searchParams.get('state'));
  assert.ok(authorize.searchParams.get('nonce'));
  assert.equal(authorize.searchParams.get('access_type'), null);
  assert.equal(authorize.searchParams.get('prompt'), null);

  const stateCookie = (start.cookies ?? []).find((cookie) => cookie.name === 'fg_oidc');
  assert.ok(stateCookie, 'state cookie is set');
  assert.equal(stateCookie.httpOnly, true);
  assert.equal(stateCookie.sameSite, 'Lax');

  assert.equal(result.statusCode, 302);
  assert.equal(result.headers.location, '/app/groups');
  const sessionCookie = (result.cookies ?? []).find((cookie) => cookie.name === 'fg_session');
  assert.ok(sessionCookie, 'session cookie is set after callback');
  assert.equal(sessionCookie.httpOnly, true);
  assert.equal(sessionCookie.sameSite, 'Lax');
  assert.ok(sessionCookie.maxAge && sessionCookie.maxAge > 0);

  const session = await browser.refreshSession();
  assert.equal(session.authenticated, true);
  assert.equal(session.user?.email, 'ada@example.test');
  assert.equal(session.user?.name, 'Ada Lovelace');
  assert.ok(browser.csrfToken);
});

test('first sign-in creates one account and later sign-ins return to the same account', async () => {
  provider.user = { sub: 'google-sub-grace', email: 'grace@example.test', email_verified: true, name: 'Grace Hopper' };
  const first = new BrowserSession(harness.app);
  const firstResult = await startGoogleSignIn(harness, first);
  assert.equal(firstResult.result.headers.location, '/app');
  const firstSession = await first.refreshSession();
  const firstId = firstSession.user!.id;

  provider.user = { sub: 'google-sub-grace', email: 'grace.hopper@example.test', email_verified: true, name: 'Grace Hopper' };
  const second = new BrowserSession(harness.app);
  await startGoogleSignIn(harness, second);
  const secondSession = await second.refreshSession();
  assert.equal(secondSession.user!.id, firstId, 'same Google subject maps to the same Family Gateway account');
  assert.equal(secondSession.user!.email, 'grace.hopper@example.test');

  const count = await harness.db.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM users WHERE oidc_subject = 'google-sub-grace'",
  );
  assert.equal(count?.n, 1);

  provider.user = { sub: 'google-sub-other', email: 'other@example.test', email_verified: true, name: 'Other Person' };
  const third = new BrowserSession(harness.app);
  await startGoogleSignIn(harness, third);
  const thirdSession = await third.refreshSession();
  assert.notEqual(thirdSession.user!.id, firstId, 'a different Google account gets its own Family Gateway account');
});

test('OIDC callback rejects a mismatched state, replays, and failures without creating a session', async () => {
  provider.user = { sub: 'google-sub-state', email: 'state@example.test', email_verified: true, name: 'State Tester' };

  const browser = new BrowserSession(harness.app);
  const start = await harness.app.inject({ method: 'GET', url: '/auth/google' });
  const authorizeUrl = start.headers.location as string;
  const providerResponse = await fetch(authorizeUrl, { redirect: 'manual' });
  const callbackUrl = new URL(providerResponse.headers.get('location') as string);

  const wrongCookie = new BrowserSession(harness.app);
  wrongCookie.absorb(start);
  wrongCookie.cookies.set('fg_oidc', 'not-the-state');
  const mismatch = await wrongCookie.request({ method: 'GET', url: `${callbackUrl.pathname}${callbackUrl.search}` });
  assert.equal(mismatch.statusCode, 302);
  assert.equal(mismatch.headers.location, '/signin?error=state');
  assert.equal((await wrongCookie.refreshSession()).authenticated, false);

  const goodBrowser = new BrowserSession(harness.app);
  goodBrowser.absorb(start);
  const success = await goodBrowser.request({ method: 'GET', url: `${callbackUrl.pathname}${callbackUrl.search}` });
  assert.equal(success.statusCode, 302);
  assert.ok((await goodBrowser.refreshSession()).authenticated);

  const replayBrowser = new BrowserSession(harness.app);
  replayBrowser.absorb(start);
  const replay = await replayBrowser.request({ method: 'GET', url: `${callbackUrl.pathname}${callbackUrl.search}` });
  assert.equal(replay.headers.location, '/signin?error=state');
  assert.equal((await replayBrowser.refreshSession()).authenticated, false);
});

test('OIDC callback rejects an unverified email and a tampered nonce', async () => {
  provider.user = { sub: 'google-sub-unverified', email: 'unverified@example.test', email_verified: false, name: 'Unverified' };
  const unverified = new BrowserSession(harness.app);
  const unverifiedFlow = await startGoogleSignIn(harness, unverified);
  assert.equal(unverifiedFlow.result.headers.location, '/signin?error=signin');
  assert.equal((await unverified.refreshSession()).authenticated, false);

  provider.user = { sub: 'google-sub-nonce', email: 'nonce@example.test', email_verified: true, name: 'Nonce' };
  provider.tamperNonce = true;
  try {
    const tampered = new BrowserSession(harness.app);
    const tamperedFlow = await startGoogleSignIn(harness, tampered);
    assert.equal(tamperedFlow.result.headers.location, '/signin?error=signin');
    assert.equal((await tampered.refreshSession()).authenticated, false);
  } finally {
    provider.tamperNonce = false;
  }
});

test('sign-out is local to Family Gateway and requires a valid CSRF token', async () => {
  provider.user = { sub: 'google-sub-signout', email: 'signout@example.test', email_verified: true, name: 'Sign Out' };
  const browser = new BrowserSession(harness.app);
  await startGoogleSignIn(harness, browser);
  assert.ok((await browser.refreshSession()).authenticated);

  const withoutCsrf = await browser.request({ method: 'POST', url: '/api/auth/signout' });
  assert.equal(withoutCsrf.statusCode, 403);
  assert.equal((await browser.refreshSession()).authenticated, true);

  const wrongCsrf = await browser.request({
    method: 'POST',
    url: '/api/auth/signout',
    headers: { 'x-csrf-token': 'wrong-token' },
  });
  assert.equal(wrongCsrf.statusCode, 403);

  const signOut = await browser.request({ method: 'POST', url: '/api/auth/signout', csrf: true });
  assert.equal(signOut.statusCode, 200);
  assert.deepEqual(signOut.json(), { ok: true });
  const cleared = (signOut.cookies ?? []).find((cookie) => cookie.name === 'fg_session');
  assert.ok(cleared);
  assert.equal(cleared.value, '');
  assert.equal((await browser.refreshSession()).authenticated, false);
});

test('session endpoint exposes configuration and expires sessions after the TTL', async () => {
  const fresh = await createHarness({ oidc: provider });
  try {
    const sessionResponse = await fresh.app.inject({ method: 'GET', url: '/api/session' });
    assert.deepEqual(sessionResponse.json(), {
      authenticated: false,
      user: null,
      csrfToken: null,
      auth: { google: true, devMode: false },
    });

    provider.user = { sub: 'google-sub-ttl', email: 'ttl@example.test', email_verified: true, name: 'TTL' };
    const browser = new BrowserSession(fresh.app);
    await startGoogleSignIn(fresh, browser);
    assert.equal((await browser.refreshSession()).authenticated, true);
    fresh.clock.advanceMs(15 * 24 * 60 * 60 * 1000);
    assert.equal((await browser.refreshSession()).authenticated, false);
  } finally {
    await fresh.close();
  }
});

test('dev sign-in is unavailable unless explicitly enabled outside production', async () => {
  const disabled = await createHarness();
  try {
    const response = await disabled.app.inject({
      method: 'POST',
      url: '/auth/dev',
      payload: { email: 'dev@example.test' },
    });
    assert.equal(response.statusCode, 404);
  } finally {
    await disabled.close();
  }

  assert.throws(() =>
    makeTestConfig({ NODE_ENV: 'production', AUTH_DEV_MODE: 'true', APP_BASE_URL: 'https://gateway.example' }),
  );
  assert.throws(() =>
    loadConfig({ NODE_ENV: 'test', FAMILY_GATEWAY_ENCRYPTION_KEY: 'too-short' }),
  );
  assert.throws(() => loadConfig({ NODE_ENV: 'development' }), /FAMILY_GATEWAY_ENCRYPTION_KEY/);
});

test('Google authorization start and callback routes are rate limited per client', async () => {
  const limited = await createHarness({ oidc: provider, env: { RATE_LIMIT_AUTH_PER_MINUTE: '2' } });
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const start = await limited.app.inject({ method: 'GET', url: '/auth/google' });
      assert.equal(start.statusCode, 302);
    }
    const blockedStart = await limited.app.inject({ method: 'GET', url: '/auth/google' });
    assert.equal(blockedStart.statusCode, 429);
    assert.equal((blockedStart.json() as { error: { code: string } }).error.code, 'rate_limited');
    assert.equal(blockedStart.headers['retry-after'], '60');
    const stateCount = await limited.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM oidc_states');
    assert.equal(stateCount?.n, 2, 'rate-limited authorization starts create no OIDC state rows');

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const callback = await limited.app.inject({ method: 'GET', url: '/auth/callback' });
      assert.equal(callback.statusCode, 302);
      assert.equal(callback.headers.location, '/signin?error=state');
    }
    const blockedCallback = await limited.app.inject({ method: 'GET', url: '/auth/callback' });
    assert.equal(blockedCallback.statusCode, 429);
    assert.equal(blockedCallback.headers['retry-after'], '60');

    limited.clock.advanceMs(60_000);
    const recovered = await limited.app.inject({ method: 'GET', url: '/auth/google' });
    assert.equal(recovered.statusCode, 302, 'rate limits recover after the window');
  } finally {
    await limited.close();
  }
});

test('forwarded client headers are trusted only when TRUST_PROXY is enabled', async () => {
  const untrusted = await createHarness({ env: { RATE_LIMIT_AUTH_PER_MINUTE: '1' } });
  try {
    const first = await untrusted.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    assert.equal(first.statusCode, 302);
    const second = await untrusted.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: { 'x-forwarded-for': '203.0.113.11' },
    });
    assert.equal(second.statusCode, 429, 'untrusted forwarding headers do not create separate client buckets');
  } finally {
    await untrusted.close();
  }

  const trusted = await createHarness({
    env: { RATE_LIMIT_AUTH_PER_MINUTE: '1', TRUST_PROXY: 'loopback' },
  });
  try {
    const first = await trusted.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    assert.equal(first.statusCode, 302);
    const sameClient = await trusted.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    assert.equal(sameClient.statusCode, 429);
    const otherClient = await trusted.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: { 'x-forwarded-for': '203.0.113.11' },
    });
    assert.equal(otherClient.statusCode, 302, 'trusted proxy client IPs are rate-limited independently');
  } finally {
    await trusted.close();
  }
});

test('trusted proxy configuration rejects broad forwarding trust', () => {
  for (const value of ['true', '1', 'yes', '*', '0.0.0.0/0', '::/0', 'not-an-ip', '127.0.0.1/33', '127.0.0.1/0']) {
    assert.throws(
      () => makeTestConfig({ TRUST_PROXY: value }),
      /TRUST_PROXY/,
      `expected TRUST_PROXY=${value} to fail closed`,
    );
  }
  const explicit = makeTestConfig({ TRUST_PROXY: '127.0.0.1/32, 10.0.0.0/8, ::1' });
  assert.deepEqual(explicit.trustedProxies, ['127.0.0.1/32', '10.0.0.0/8', '::1']);
  assert.deepEqual(makeTestConfig({ TRUST_PROXY: 'loopback' }).trustedProxies, ['127.0.0.1/32', '::1/128']);
  assert.deepEqual(makeTestConfig().trustedProxies, []);
});

test('production requires https for configured and discovered OIDC endpoints', async () => {
  const base = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://test:test@db.example.test/family_gateway',
    APP_BASE_URL: 'https://gateway.example',
    OIDC_CLIENT_ID: 'client-id',
    OIDC_CLIENT_SECRET: 'client-secret',
  };
  const defaults = makeTestConfig(base);
  assert.equal(defaults.oidc?.issuer, 'https://accounts.google.com');
  assert.equal(defaults.oidc?.redirectUri, 'https://gateway.example/auth/callback');
  assert.equal(defaults.oidc?.requireHttps, true);

  for (const [name, value] of [
    ['OIDC_ISSUER', 'http://issuer.example'],
    ['OIDC_ISSUER', 'not-a-url'],
    ['OIDC_DISCOVERY_URL', 'http://issuer.example/.well-known/openid-configuration'],
    ['OIDC_DISCOVERY_URL', 'not-a-url'],
    ['OIDC_REDIRECT_URI', 'http://gateway.example/auth/callback'],
    ['OIDC_REDIRECT_URI', 'not-a-url'],
  ] as const) {
    assert.throws(() => makeTestConfig({ ...base, [name]: value }), new RegExp(`${name} must`));
  }
  const https = makeTestConfig({
    ...base,
    OIDC_ISSUER: 'https://issuer.example',
    OIDC_DISCOVERY_URL: 'https://issuer.example/.well-known/openid-configuration',
    OIDC_REDIRECT_URI: 'https://gateway.example/auth/callback',
  });
  assert.equal(https.oidc?.issuer, 'https://issuer.example');
  assert.equal(https.oidc?.discoveryUrl, 'https://issuer.example/.well-known/openid-configuration');

  for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    const document = {
      issuer: 'https://issuer.example',
      authorization_endpoint: 'https://issuer.example/authorize',
      token_endpoint: 'https://issuer.example/token',
      jwks_uri: 'https://issuer.example/jwks',
      [field]: 'http://issuer.example/insecure',
    };
    const client = new OidcClient(https.oidc!, async () => new Response(JSON.stringify(document), { status: 200 }));
    await assert.rejects(client.discover(), new RegExp(`${field} must use https:// in production`));
  }
});

test('production OIDC discovery and token requests reject redirects', async () => {
  const discoveryDocument = {
    issuer: 'https://issuer.example',
    authorization_endpoint: 'https://issuer.example/authorize',
    token_endpoint: 'https://issuer.example/token',
    jwks_uri: 'https://issuer.example/jwks',
  };
  const seen: Array<{ url: string; redirect?: RequestRedirect; body?: string }> = [];
  const respond = async (url: string): Promise<Response> => {
    if (url.endsWith('/.well-known/openid-configuration')) {
      return new Response(JSON.stringify(discoveryDocument), { status: 200 });
    }
    if (url === 'https://issuer.example/redirect-discovery') {
      return new Response(null, { status: 302, headers: { location: 'https://attacker.example/discovery' } });
    }
    if (url === 'https://attacker.example/discovery') {
      return new Response(JSON.stringify(discoveryDocument), { status: 200 });
    }
    if (url === 'https://issuer.example/token') {
      return new Response(null, { status: 302, headers: { location: 'https://attacker.example/token' } });
    }
    if (url === 'https://attacker.example/token') {
      return new Response(JSON.stringify({ id_token: 'redirected-token' }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  const redirectAwareFetch: typeof fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seen.push({
      url,
      redirect: init.redirect,
      body: typeof init.body === 'string' ? init.body : undefined,
    });
    const response = await respond(url);
    if (response.status >= 300 && response.status < 400) {
      if (init.redirect === 'error') throw new TypeError('redirect blocked');
      if (init.redirect === 'manual') return response;
      const location = response.headers.get('location');
      if (!location) return response;
      return respond(location);
    }
    return response;
  };

  const redirectingDiscovery = makeTestConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://test:test@db.example.test/family_gateway',
    APP_BASE_URL: 'https://gateway.example',
    OIDC_CLIENT_ID: 'client-id',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_ISSUER: 'https://issuer.example',
    OIDC_DISCOVERY_URL: 'https://issuer.example/redirect-discovery',
  });
  const discoveryClient = new OidcClient(redirectingDiscovery.oidc!, redirectAwareFetch);
  await assert.rejects(discoveryClient.discover(), /OIDC discovery request failed/);
  assert.equal(seen[0]?.redirect, 'error');
  assert.equal(seen.some((entry) => entry.url.startsWith('https://attacker.example')), false);

  seen.length = 0;
  const production = makeTestConfig({
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://test:test@db.example.test/family_gateway',
    APP_BASE_URL: 'https://gateway.example',
    OIDC_CLIENT_ID: 'client-id',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_ISSUER: 'https://issuer.example',
  });
  const tokenClient = new OidcClient(production.oidc!, redirectAwareFetch);
  await tokenClient.discover();
  await assert.rejects(
    tokenClient.exchangeCode({ code: 'authorization-code', codeVerifier: 'verifier' }),
    /Token exchange request failed/,
  );
  const tokenCall = seen.find((entry) => entry.url === 'https://issuer.example/token');
  assert.equal(tokenCall?.redirect, 'error');
  assert.match(tokenCall?.body ?? '', /client_secret=client-secret/);
  assert.equal(seen.some((entry) => entry.url.startsWith('https://attacker.example')), false);
});

test('discovery override still requires the provider issuer to match OIDC_ISSUER', async () => {
  provider.discoveryIssuer = provider.issuer;
  const matching = makeTestConfig({
    OIDC_CLIENT_ID: provider.clientId,
    OIDC_CLIENT_SECRET: provider.clientSecret,
    OIDC_ISSUER: provider.issuer,
    OIDC_DISCOVERY_URL: `${provider.issuer}/.well-known/openid-configuration`,
  });
  const matchingClient = new OidcClient(matching.oidc!);
  assert.equal((await matchingClient.discover()).issuer, provider.issuer);

  const mismatched = makeTestConfig({
    OIDC_CLIENT_ID: provider.clientId,
    OIDC_CLIENT_SECRET: provider.clientSecret,
    OIDC_ISSUER: `${provider.issuer}/different`,
    OIDC_DISCOVERY_URL: `${provider.issuer}/.well-known/openid-configuration`,
  });
  const mismatchedClient = new OidcClient(mismatched.oidc!);
  await assert.rejects(mismatchedClient.discover(), /issuer does not match OIDC_ISSUER/);

  provider.discoveryIssuer = `${provider.issuer}/different`;
  try {
    const freshClient = new OidcClient(matching.oidc!);
    await assert.rejects(freshClient.discover(), /issuer does not match OIDC_ISSUER/);
  } finally {
    provider.discoveryIssuer = provider.issuer;
  }
});

test('blank optional OIDC settings fall back to the defaults', () => {
  const config = makeTestConfig({
    OIDC_CLIENT_ID: 'client-id',
    OIDC_CLIENT_SECRET: 'client-secret',
    OIDC_ISSUER: '',
    OIDC_REDIRECT_URI: '',
    OIDC_DISCOVERY_URL: '',
  });
  assert.equal(config.oidc?.issuer, 'https://accounts.google.com');
  assert.equal(config.oidc?.redirectUri, `${config.appBaseUrl}/auth/callback`);
  assert.equal(config.oidc?.discoveryUrl, undefined);
});

test('production requires valid https provider base URLs', () => {
  const base = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://test:test@db.example.test/family_gateway',
    APP_BASE_URL: 'https://gateway.example',
  };
  const targets = [
    ['OPENROUTER_BASE_URL', 'openrouterBaseUrl'],
    ['ANTHROPIC_BASE_URL', 'anthropicBaseUrl'],
    ['OPENAI_BASE_URL', 'openaiBaseUrl'],
  ] as const;
  for (const [name, key] of targets) {
    for (const value of ['http://provider.example', 'file:///tmp/provider', 'not-a-url']) {
      assert.throws(() => makeTestConfig({ ...base, [name]: value }), new RegExp(`${name} must`));
    }
    const configured = makeTestConfig({ ...base, [name]: 'https://proxy.example/base/' });
    assert.equal(configured.upstream[key], 'https://proxy.example/base');
  }
  const defaults = makeTestConfig(base);
  assert.equal(defaults.upstream.openrouterBaseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(defaults.upstream.anthropicBaseUrl, 'https://api.anthropic.com');
  assert.equal(defaults.upstream.openaiBaseUrl, 'https://api.openai.com');

  const local = makeTestConfig({ OPENROUTER_BASE_URL: 'http://127.0.0.1:4010/api/v1' });
  assert.equal(local.upstream.openrouterBaseUrl, 'http://127.0.0.1:4010/api/v1');
});

test('dev sign-in creates accounts and session cookies when enabled', async () => {
  const dev = await createHarness({ env: { AUTH_DEV_MODE: 'true' } });
  try {
    const response = await dev.app.inject({
      method: 'POST',
      url: '/auth/dev',
      payload: { email: 'Dev@Example.test', name: 'Dev User', returnTo: '/invite/abc' },
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { redirectTo: '/invite/abc' });
    const cookie = (response.cookies ?? []).find((c) => c.name === 'fg_session');
    assert.ok(cookie);
    assert.equal(cookie.httpOnly, true);

    const session = await dev.app.inject({ method: 'GET', url: '/api/session', headers: { cookie: `fg_session=${cookie.value}` } });
    const body = session.json() as { authenticated: boolean; user: { email: string }; auth: { devMode: boolean } };
    assert.equal(body.authenticated, true);
    assert.equal(body.user.email, 'dev@example.test');
    assert.equal(body.auth.devMode, true);

    const bad = await dev.app.inject({ method: 'POST', url: '/auth/dev', payload: { email: 'not-an-email' } });
    assert.equal(bad.statusCode, 400);
  } finally {
    await dev.close();
  }
});
