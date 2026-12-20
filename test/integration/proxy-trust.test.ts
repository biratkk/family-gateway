import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError } from '../../src/config.ts';
import { PROXY_CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from '../../src/shared/proxy-contract.ts';
import { createHarness, makeTestConfig } from '../helpers/test-app.ts';

const PROXY_SECRET = 'proxy-secret-for-tests-0123456789abcdef';

test('PROXY_SHARED_SECRET is validated without echoing the value', () => {
  for (const value of ['short', 'a'.repeat(31), `${'a'.repeat(20)} ${'b'.repeat(20)}`, 'x'.repeat(513)]) {
    assert.throws(
      () => makeTestConfig({ PROXY_SHARED_SECRET: value }),
      (error: unknown) => error instanceof ConfigError && /PROXY_SHARED_SECRET/.test(error.message) && !error.message.includes(value),
      `expected PROXY_SHARED_SECRET of length ${value.length} to be rejected`,
    );
  }
  assert.equal(makeTestConfig({ PROXY_SHARED_SECRET: PROXY_SECRET }).proxySharedSecret, PROXY_SECRET);
  assert.equal(makeTestConfig({ PROXY_SHARED_SECRET: PROXY_SECRET }).proxyOnly, false);
  assert.equal(makeTestConfig().proxySharedSecret, null);
  assert.throws(
    () => makeTestConfig({ PROXY_SHARED_SECRET: PROXY_SECRET, TRUST_PROXY: 'loopback' }),
    (error: unknown) => error instanceof ConfigError && /either TRUST_PROXY or PROXY_SHARED_SECRET/.test(error.message),
  );
  assert.throws(
    () => makeTestConfig({ GATEWAY_PROXY_ONLY: 'true' }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /GATEWAY_PROXY_ONLY=true requires PROXY_SHARED_SECRET/.test(error.message),
    'proxy-only deployments must fail closed without a proxy secret',
  );
  assert.throws(
    () => makeTestConfig({ GATEWAY_PROXY_ONLY: 'true', TRUST_PROXY: 'loopback' }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /GATEWAY_PROXY_ONLY=true requires PROXY_SHARED_SECRET/.test(error.message),
  );
  const proxyOnlyConfig = makeTestConfig({
    NODE_ENV: 'production',
    APP_BASE_URL: 'https://family-gateway.example.test',
    DATABASE_URL: 'postgresql://app:pass@127.0.0.1:5432/family_gateway',
    DATABASE_SSL_MODE: 'disable',
    GATEWAY_PROXY_ONLY: 'true',
    PROXY_SHARED_SECRET: PROXY_SECRET,
  });
  assert.equal(proxyOnlyConfig.proxyOnly, true);
  assert.equal(proxyOnlyConfig.proxySharedSecret, PROXY_SECRET);
  assert.throws(
    () =>
      makeTestConfig({
        NODE_ENV: 'production',
        APP_BASE_URL: 'https://family-gateway.example.test',
        DATABASE_URL: 'postgresql://app:pass@127.0.0.1:5432/family_gateway',
        DATABASE_SSL_MODE: 'disable',
        GATEWAY_PROXY_ONLY: 'true',
      }),
    (error: unknown) =>
      error instanceof ConfigError &&
      /GATEWAY_PROXY_ONLY=true requires PROXY_SHARED_SECRET/.test(error.message),
    'production proxy-only deployments must fail closed without PROXY_SHARED_SECRET',
  );
  assert.equal(makeTestConfig({ NODE_ENV: 'production', APP_BASE_URL: 'https://family-gateway.example.test', DATABASE_URL: 'postgresql://app:pass@127.0.0.1:5432/family_gateway', DATABASE_SSL_MODE: 'disable' }).proxyOnly, false);
});

test('configured proxy secret gates backend access, trusts only validated client IPs, and keeps health open', async () => {
  const harness = await createHarness({
    env: { PROXY_SHARED_SECRET: PROXY_SECRET, RATE_LIMIT_AUTH_PER_MINUTE: '1' },
  });
  try {
    const health = await harness.app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(health.statusCode, 200);
    assert.equal(health.headers['cache-control'], 'no-store');

    for (const url of ['/', '/api/session', '/auth/google', '/api/does-not-exist']) {
      const blocked = await harness.app.inject({ method: 'GET', url });
      assert.equal(blocked.statusCode, 403, `${url} must require the proxy secret`);
      assert.equal(blocked.headers['cache-control'], 'no-store');
      assert.equal(blocked.headers['x-content-type-options'], 'nosniff');
      assert.equal(blocked.json().error.code, 'proxy_required');
    }

    const wrong = await harness.app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { [PROXY_SECRET_HEADER]: 'wrong-secret-0123456789abcdefghijklmnop' },
    });
    assert.equal(wrong.statusCode, 403);

    const allowed = await harness.app.inject({
      method: 'GET',
      url: '/api/session',
      headers: { [PROXY_SECRET_HEADER]: PROXY_SECRET, [PROXY_CLIENT_IP_HEADER]: '203.0.113.10' },
    });
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.headers['cache-control'], 'no-store');
    assert.equal(allowed.headers['referrer-policy'], 'same-origin');
    assert.equal(allowed.headers['x-frame-options'], 'DENY');

    const first = await harness.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: {
        [PROXY_SECRET_HEADER]: PROXY_SECRET,
        [PROXY_CLIENT_IP_HEADER]: '203.0.113.10',
        'x-forwarded-for': '198.51.100.9',
      },
    });
    assert.equal(first.statusCode, 302);
    assert.equal(first.headers['cache-control'], 'no-store');

    const sameClient = await harness.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: { [PROXY_SECRET_HEADER]: PROXY_SECRET, [PROXY_CLIENT_IP_HEADER]: '203.0.113.10' },
    });
    assert.equal(sameClient.statusCode, 429);

    const otherClient = await harness.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: { [PROXY_SECRET_HEADER]: PROXY_SECRET, [PROXY_CLIENT_IP_HEADER]: '203.0.113.11' },
    });
    assert.equal(otherClient.statusCode, 302, 'validated forwarded client IPs use separate rate-limit buckets');

    const rawForwarded = await harness.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: {
        [PROXY_SECRET_HEADER]: PROXY_SECRET,
        [PROXY_CLIENT_IP_HEADER]: 'not-an-ip',
        'x-forwarded-for': '198.51.100.12',
        'x-vercel-forwarded-for': '198.51.100.14',
        'x-real-ip': '198.51.100.15',
      },
    });
    assert.equal(rawForwarded.statusCode, 302);
    const rawForwardedAgain = await harness.app.inject({
      method: 'GET',
      url: '/auth/google',
      headers: {
        [PROXY_SECRET_HEADER]: PROXY_SECRET,
        [PROXY_CLIENT_IP_HEADER]: 'still-not-an-ip',
        'x-forwarded-for': '198.51.100.13',
        'x-vercel-forwarded-for': '198.51.100.16',
        'x-real-ip': '198.51.100.17',
      },
    });
    assert.equal(rawForwardedAgain.statusCode, 429, 'unvalidated forwarding headers do not create separate buckets');

    const publicHealthWithSecret = await harness.app.inject({
      method: 'HEAD',
      url: '/api/health',
      headers: { [PROXY_SECRET_HEADER]: PROXY_SECRET },
    });
    assert.equal(publicHealthWithSecret.statusCode, 200);
  } finally {
    await harness.close();
  }
});
