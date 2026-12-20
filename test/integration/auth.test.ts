import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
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

  const count = harness.db.prepare("SELECT COUNT(*) AS n FROM users WHERE oidc_subject = 'google-sub-grace'").get() as {
    n: number;
  };
  assert.equal(count.n, 1);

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
