import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockOpenCodeUpstream, type MockOpenCodeUpstream } from '../helpers/mock-opencode-upstream.ts';

const MODEL_SLUG = 'test-vendor/pilot-model';

async function devSignIn(page: Page, server: RunningServer): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill('tools.e2e@example.test');
  await page.locator('#dev-name').fill('Tools E2E');
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
}

test('OpenCode pilot UI issues a one-time credential, hides it after reload, and lets the owner revoke it', async () => {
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
  });
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    await devSignIn(page, server);
    await page.goto(`${server.baseUrl}/app/providers`);
    await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
    await page.locator('#connect-label').fill('UI OpenRouter key');
    await page.locator('#connect-key').fill('sk-or-v1-ui-pilot-secret-123456');
    await page.getByRole('button', { name: 'Verify and connect' }).click();
    await page.locator('article.ledger-row').filter({ hasText: 'UI OpenRouter key' }).waitFor({ state: 'visible' });

    await page.goto(`${server.baseUrl}/app/tools`);
    await page.getByRole('heading', { name: 'Coding tools' }).waitFor({ state: 'visible' });
    const enabledDocsLink = page.getByRole('link', { name: 'Read the coding tools guide', exact: true });
    assert.equal(await enabledDocsLink.isVisible(), true, 'enabled pilot links to the coding tools guide');
    assert.equal(await enabledDocsLink.getAttribute('href'), '/docs/coding-tools');
    await page.getByText(/Experimental self-hosted OpenCode pilot/).first().waitFor({ state: 'visible' });
    const toolsText = await page.locator('body').innerText();
    assert.match(toolsText, /your account can incur charges/i);
    assert.match(toolsText, /not a spending limit or bill guarantee/i);
    assert.match(toolsText, /blocks new calls immediately/i);
    assert.match(toolsText, /only attempts to cancel already active calls/i);
    assert.match(toolsText, /already incurred cannot be undone/i);
    assert.match(toolsText, /confirm the provider and model terms/i);
    assert.ok(toolsText.includes('T3Code and Pi stay unavailable; no setup steps are offered for either.'));
    assert.ok(toolsText.includes('T3Code stays unavailable until it has its own revocable gateway credential and a verified route.'));
    assert.ok(toolsText.includes('Pi stays unavailable until its integration and provider checks exist.'));
    assert.equal((toolsText.match(/Not available yet/g) ?? []).length, 2, 'T3Code and Pi stay marked unavailable in the pilot view');
    assert.equal(toolsText.includes('would connect with its own revocable gateway credential'), false);
    assert.ok(!toolsText.includes('image input'), 'pilot UI must not claim image-input support');
    assert.ok(!toolsText.includes('Fastest responses'), 'pilot UI must not claim unverified speed');
    assert.ok(!toolsText.includes('Balanced pace'), 'pilot UI must not claim unverified speed');
    assert.ok(!toolsText.includes('Slowest, deliberate'), 'pilot UI must not claim unverified speed');
    await page.locator('#opencode-credential-name').waitFor({ state: 'visible' });
    await page.locator('#opencode-credential-name').fill('E2E Laptop');
    await page.getByRole('button', { name: 'Issue OpenCode credential' }).click();
    await page.getByRole('heading', { name: 'Your new OpenCode credential' }).waitFor({ state: 'visible' });

    const tokenSection = page.locator('section[aria-labelledby="opencode-token-title"]');
    const token = (await tokenSection.locator('code').first().innerText()).trim();
    assert.match(token, /^fgw_oc_[A-Za-z0-9_-]{40,}$/);
    const setupText = await tokenSection.innerText();
    assert.match(setupText, /shown once and never again/i);
    assert.match(setupText, /"model": "family-gateway\/standard"/);
    assert.match(setupText, /"apiKey": "fgw_oc_/);

    const credentialsSection = page.locator('section[aria-labelledby="opencode-credentials-title"]');
    const credentialRow = credentialsSection.locator('article.ledger-row').filter({ hasText: 'E2E Laptop' });
    await credentialRow.waitFor({ state: 'visible' });
    const credentialText = await credentialRow.innerText();
    assert.match(credentialText, /Active/);
    assert.match(credentialText, /standard/);
    assert.ok(credentialText.includes(token.slice(0, 13)));

    await page.reload();
    await page.getByRole('heading', { name: 'Coding tools' }).waitFor({ state: 'visible' });
    await credentialsSection.locator('article.ledger-row').filter({ hasText: 'E2E Laptop' }).waitFor({ state: 'visible' });
    const afterReload = await page.locator('body').innerText();
    assert.ok(!afterReload.includes(token), 'full credential token must not be available after reload');
    assert.equal(await page.getByRole('heading', { name: 'Your new OpenCode credential' }).count(), 0);

    await page.setViewportSize({ width: 375, height: 900 });
    await page.waitForTimeout(100);
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    assert.ok(overflow.scrollWidth <= overflow.clientWidth + 1, `tools page overflows at 375px: ${JSON.stringify(overflow)}`);
    await page.setViewportSize({ width: 1280, height: 900 });

    await page.getByRole('button', { name: 'Revoke E2E Laptop' }).click();
    await page.getByText(/Revoked E2E Laptop/).waitFor({ state: 'visible' });
    const revokedRow = credentialsSection.locator('article.ledger-row').filter({ hasText: 'E2E Laptop' });
    await revokedRow.getByText('Revoked', { exact: true }).waitFor({ state: 'visible' });
    assert.match(await revokedRow.innerText(), /New calls are blocked immediately/);
    assert.match(await revokedRow.innerText(), /only attempted to cancel calls that were already active/);
    assert.match(await page.locator('body').innerText(), /New calls are blocked immediately.*cancel already active calls/s);
    assert.equal(await revokedRow.getByRole('button', { name: /Revoke/ }).count(), 0);

    const proxyResponse = await fetch(`${server.baseUrl}/api/tools/opencode/v1/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'standard', messages: [{ role: 'user', content: 'hello' }] }),
    });
    assert.equal(proxyResponse.status, 403);
    assert.equal(((await proxyResponse.json()) as { error: { code: string } }).error.code, 'credential_revoked');
    assert.equal(upstream.requests.filter((request) => request.path.endsWith('/chat/completions')).length, 0);
    assert.deepEqual(pageErrors, []);
    await context.close();
  } finally {
    await browser?.close();
    await server.stop();
    await upstream.close();
  }
});
