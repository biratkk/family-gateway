import assert from 'node:assert/strict';
import pg from 'pg';
import { test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockUpstream, type MockUpstream } from '../helpers/mock-upstream.ts';

async function devSignIn(page: Page, baseUrl: string, user: { email: string; name: string }): Promise<void> {
  await page.goto(`${baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
}

async function createGroup(page: Page, name: string): Promise<string> {
  await page.locator('#group-name').fill(name);
  await page.getByRole('button', { name: 'Create private group' }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name }).waitFor({ state: 'visible' });
  const match = new URL(page.url()).pathname.match(/\/app\/groups\/([^/]+)$/);
  assert.ok(match?.[1]);
  return match[1];
}

async function createInvite(page: Page, email: string): Promise<string> {
  const section = page.locator('section[aria-labelledby="invite-title"]');
  await section.locator('#invite-email').fill(email);
  await section.getByRole('button', { name: 'Create invitation' }).click();
  await section.getByText(`Invitation link for ${email}`).waitFor({ state: 'visible' });
  const value = await section.locator('#invite-link').inputValue();
  return new URL(value).pathname;
}

interface BalanceSnapshot {
  requests: number;
  shares: number;
  allowances: unknown[];
  connections: unknown[];
  notifications: unknown[];
  audits: unknown[];
}

async function snapshotBalances(server: RunningServer): Promise<BalanceSnapshot> {
  const db = new pg.Client({ connectionString: server.databaseUrl });
  await db.connect();
  try {
    await db.query(`SET search_path TO "${server.schema}"`);
    return {
      requests: Number((await db.query('SELECT COUNT(*) AS n FROM requests')).rows[0].n),
      shares: Number((await db.query('SELECT COUNT(*) AS n FROM shares')).rows[0].n),
      allowances: (await db.query('SELECT * FROM gateway_allowances ORDER BY id')).rows,
      connections: (await db.query(`SELECT id, provider, status, provider_limit_units, provider_used_units, provider_remaining_units,
        provider_reset_at, provider_limit_source, verified_at FROM provider_connections ORDER BY id`)).rows,
      notifications: (await db.query('SELECT * FROM notifications ORDER BY id')).rows,
      audits: (await db.query('SELECT * FROM audit_events ORDER BY id')).rows,
    };
  } finally {
    await db.end();
  }
}

const EXPECTED_REASONS: Record<string, string> = {
  'readiness-anthropic-title': 'Family Gateway does not support allowance sharing for Anthropic',
  'readiness-openai-title': 'Family Gateway does not support allowance sharing for OpenAI',
  'readiness-openrouter-title': 'Family Gateway has no verified provider-supported member-to-member allowance-sharing mechanism for OpenRouter',
};

test('group sharing readiness explains every provider, is keyboard readable, and changes no request or balance', async () => {
  const upstream: MockUpstream = await startMockUpstream();
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Sam readiness key', limit: 20, limit_remaining: 12, usage: 8, limit_reset: 'weekly' } },
  });
  let server: RunningServer | undefined;
  let browser: Browser | null = null;
  try {
    server = await startE2EServer({
    AUTH_DEV_MODE: 'true',
    OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
    ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
    OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
    RATE_LIMIT_AUTH_PER_MINUTE: '200',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
  });
    browser = await chromium.launch();
    const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const owner = await ownerContext.newPage();
    const pageErrors: string[] = [];
    owner.on('pageerror', (error) => pageErrors.push(`owner pageerror: ${error.message}`));
    owner.on('console', (message) => {
      if (message.type() !== 'error') return;
      if (/^Failed to load resource: the server responded with a status of [45]\d\d\b/.test(message.text())) return;
      pageErrors.push(`owner console: ${message.text()}`);
    });

    await devSignIn(owner, server.baseUrl, { email: 'rita.readiness@example.test', name: 'Rita Readiness' });
    const groupId = await createGroup(owner, 'Readiness House');
    const invitePath = await createInvite(owner, 'sam.readiness@example.test');

    const memberContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const member = await memberContext.newPage();
    await devSignIn(member, server.baseUrl, { email: 'sam.readiness@example.test', name: 'Sam Readiness' });
    await member.goto(`${server.baseUrl}/app/providers`);
    await member.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
    await member.locator('#connect-label').fill('Sam readiness key');
    await member.locator('#connect-key').fill('sk-or-v1-readiness-e2e-key-2468');
    await member.getByRole('button', { name: 'Verify and connect' }).click();
    await member.locator('article.ledger-row').filter({ hasText: 'Sam readiness key' }).waitFor({ state: 'visible' });

    await member.goto(`${server.baseUrl}${invitePath}`);
    await member.getByRole('button', { name: 'Join Readiness House', exact: true }).click();
    await member.waitForURL(new RegExp(`/app/groups/${groupId}$`));
    await member.getByRole('heading', { level: 1, name: 'Readiness House' }).waitFor({ state: 'visible' });

    const before = await snapshotBalances(server);
    assert.ok(before.notifications.length > 0, 'fixture has notifications to guard against writes');
    assert.ok(before.audits.length > 0, 'fixture has audit records to guard against writes');
    const pageMutations: string[] = [];
    owner.on('request', (request) => {
      if (request.method() === 'GET') return;
      const url = new URL(request.url());
      if (url.origin === server.baseUrl) pageMutations.push(`${request.method()} ${url.pathname}`);
    });

    await owner.goto(`${server.baseUrl}/app/groups/${groupId}`);
    await owner.getByRole('heading', { level: 1, name: 'Readiness House' }).waitFor({ state: 'visible' });
    const readiness = owner.getByTestId('sharing-readiness');
    await readiness.waitFor({ state: 'visible' });
    const readinessText = await readiness.innerText();

    for (const expected of [
      'Sharing readiness',
      'Read-only; nothing here creates a request or changes a balance.',
      'No request can be sent from this group yet.',
      'Approval, reservation, and balance changes remain gated',
      'until Family Gateway verifies a provider-supported member-sharing mechanism.',
      'Anthropic',
      'Sharing not supported',
      'Family Gateway does not support allowance sharing for Anthropic and never pools subscription logins.',
      'Usage tracking not available yet',
      'OpenAI',
      'Family Gateway does not support allowance sharing for OpenAI and never pools subscription logins.',
      'OpenRouter',
      'Sharing not verified',
      'Family Gateway has no verified provider-supported member-to-member allowance-sharing mechanism for OpenRouter',
      'Usage tracking only',
      'Track OpenRouter usage',
      'usage tracking does not enable sharing',
    ]) {
      assert.ok(readinessText.includes(expected), `readiness view should include: ${expected} (got: ${readinessText})`);
    }

    assert.equal(await readiness.getByRole('article').count(), 3);
    assert.equal(await readiness.getByRole('link').count(), 1, 'only a real next step is offered');
    for (const provider of ['Anthropic', 'OpenAI', 'OpenRouter'] as const) {
      const row = readiness.locator('article').filter({ hasText: provider });
      assert.equal(await row.count(), 1);
      const linkCount = await row.getByRole('link').count();
      assert.equal(linkCount, provider === 'OpenRouter' ? 1 : 0, `${provider} next-step link count`);
    }
    const nextStep = readiness.getByRole('link', { name: 'Track OpenRouter usage' });
    assert.equal(await nextStep.getAttribute('href'), '/app/providers');
    assert.equal(await readiness.locator('input, textarea, select, button').count(), 0, 'readiness view is read-only');
    const requestSection = owner.locator('section[aria-labelledby="requests-title"]');
    assert.equal(await requestSection.locator('input, textarea, select').count(), 0, 'no request fields remain');
    assert.equal(
      await requestSection.getByRole('button', { name: /Send request|Approve|Reserve/i }).count(),
      0,
      'no send, approve, or reserve action is offered',
    );
    assert.equal(await owner.locator('#request-recipient, #request-provider, #request-percent').count(), 0);

    await owner.reload();
    await readiness.waitFor({ state: 'visible' });
    await owner.keyboard.press('Tab');
    const skipLink = await owner.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      return element ? { className: element.className, text: element.innerText.trim() } : null;
    });
    assert.equal(skipLink?.className, 'skip-link');
    assert.equal(skipLink?.text, 'Skip to content');

    const foundProviders = new Set<string>();
    let foundNextStepLink = false;
    for (let step = 0; step < 40 && !foundNextStepLink; step += 1) {
      await owner.keyboard.press('Tab');
      const active = await owner.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (!element || element === document.body) return null;
        const style = getComputedStyle(element);
        return {
          tag: element.tagName.toLowerCase(),
          text: (element.innerText || element.getAttribute('aria-label') || '').trim(),
          inReadiness: Boolean(element.closest('[data-testid="sharing-readiness"]')),
          labelledBy: element.getAttribute('aria-labelledby'),
          describedBy: element.getAttribute('aria-describedby'),
          outlineStyle: style.outlineStyle,
          boxShadow: style.boxShadow,
          descriptionText: (element.getAttribute('aria-describedby') ?? '')
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => document.getElementById(id)?.textContent ?? '')
            .join(' '),
        };
      });
      if (!active) continue;
      if (active.inReadiness && active.tag === 'article') {
        assert.notEqual(active.outlineStyle, 'none', `focused ${active.labelledBy} should have a visible focus outline`);
        const titleId = active.labelledBy ?? '';
        const expectedReason = EXPECTED_REASONS[titleId];
        assert.ok(expectedReason, `unexpected readiness card title id: ${titleId}`);
        assert.ok(active.descriptionText.includes(expectedReason), `screen-reader description includes reason for ${titleId}`);
        assert.ok(active.text.includes(expectedReason), `keyboard-focused card shows reason for ${titleId}`);
        foundProviders.add(titleId);
      }
      if (active.inReadiness && active.tag === 'a' && active.text === 'Track OpenRouter usage') {
        assert.ok(
          active.outlineStyle !== 'none' || active.boxShadow !== 'none',
          'next-step link should have a visible focus indicator',
        );
        foundNextStepLink = true;
      }
    }
    assert.deepEqual([...foundProviders].sort(), Object.keys(EXPECTED_REASONS).sort());
    assert.equal(foundNextStepLink, true, 'keyboard user reaches the OpenRouter next-step link');
    await owner.keyboard.press('Enter');
    await owner.waitForURL(/\/app\/providers$/);
    await owner.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });

    assert.deepEqual(pageMutations, [], 'viewing and keyboard-reading readiness sends no mutations');
    assert.deepEqual(await snapshotBalances(server), before, 'no request, share, or balance changed');

    const gated = await owner.evaluate(async (target) => {
      const [groupResponse, sessionResponse] = await Promise.all([
        fetch(`/api/groups/${target.groupId}`),
        fetch('/api/session'),
      ]);
      const groupBody = (await groupResponse.json()) as {
        group: { members: Array<{ userId: string; email: string }> };
      };
      const session = (await sessionResponse.json()) as { csrfToken: string };
      const sam = groupBody.group.members.find((member) => member.email === 'sam.readiness@example.test');
      if (!sam) throw new Error('Sam is missing from the group.');
      const post = async (path: string, body?: unknown) => {
        const response = await fetch(path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': session.csrfToken },
          body: JSON.stringify(body ?? {}),
        });
        return { status: response.status, body: await response.json() };
      };
      return {
        connectedRecipient: await post(`/api/groups/${target.groupId}/requests`, {
          recipientId: sam.userId,
          provider: 'openrouter',
          percent: 25,
        }),
        approve: await post(`/api/groups/${target.groupId}/requests/req_missing/approve`),
        reserve: await post(`/api/groups/${target.groupId}/shares`, { requestId: 'req_missing' }),
      };
    }, { groupId });
    const gatedFromMember = await member.evaluate(async (target) => {
      const [groupResponse, sessionResponse] = await Promise.all([
        fetch(`/api/groups/${target.groupId}`),
        fetch('/api/session'),
      ]);
      const groupBody = (await groupResponse.json()) as {
        group: { members: Array<{ userId: string; email: string }> };
      };
      const session = (await sessionResponse.json()) as { csrfToken: string };
      const rita = groupBody.group.members.find((item) => item.email === 'rita.readiness@example.test');
      if (!rita) throw new Error('Rita is missing from the group.');
      const response = await fetch(`/api/groups/${target.groupId}/requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': session.csrfToken },
        body: JSON.stringify({ recipientId: rita.userId, provider: 'openrouter', percent: 25 }),
      });
      return { status: response.status, body: await response.json() };
    }, { groupId });
    assert.equal(gated.connectedRecipient.status, 409);
    assert.equal(gated.connectedRecipient.body.error.code, 'sharing_unsupported');
    assert.match(gated.connectedRecipient.body.error.message, /Nothing was sent, and no balance changed\./);
    assert.equal(gatedFromMember.status, 409);
    assert.equal(gatedFromMember.body.error.code, 'sharing_unsupported');
    assert.deepEqual(
      gatedFromMember.body.error,
      gated.connectedRecipient.body.error,
      'refusal is identical whether the recipient connected OpenRouter or not',
    );
    assert.equal(/has not connected an active/.test(gatedFromMember.body.error.message), false);
    assert.equal(gated.approve.status, 404, 'approval route stays gated');
    assert.equal(gated.reserve.status, 404, 'reservation route stays gated');
    assert.deepEqual(
      await snapshotBalances(server),
      before,
      'refused calls leave requests, notifications, audit records, and balances unchanged',
    );

    await owner.goto(`${server.baseUrl}/app`);
    await owner.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
    assert.match(await owner.locator('body').innerText(), /No requests involving you yet\./);
    for (const width of [320, 375, 414, 768]) {
      await owner.goto(`${server.baseUrl}/app/groups/${groupId}`);
      await owner.getByRole('heading', { level: 1, name: 'Readiness House' }).waitFor({ state: 'visible' });
      await readiness.waitFor({ state: 'visible' });
      await owner.setViewportSize({ width, height: 900 });
      await owner.waitForTimeout(80);
      const overflow = await owner.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        viewport: document.documentElement.clientWidth,
      }));
      assert.ok(overflow.documentWidth <= overflow.viewport, `group page overflows at ${width}px: ${JSON.stringify(overflow)}`);
      assert.ok(overflow.bodyWidth <= overflow.viewport, `group body overflows at ${width}px: ${JSON.stringify(overflow)}`);
    }

    assert.deepEqual(pageErrors, []);
    await ownerContext.close();
    await memberContext.close();
  } finally {
    await browser?.close();
    await server?.stop();
    await upstream.close();
  }
});
