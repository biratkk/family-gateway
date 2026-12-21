import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockOidcProvider, type MockOidcProvider } from '../helpers/mock-oidc.ts';
import { startMockUpstream, type MockUpstream } from '../helpers/mock-upstream.ts';

let browser: Browser;
let server: RunningServer;
let oidc: MockOidcProvider;
let upstream: MockUpstream;

before(async () => {
  oidc = await startMockOidcProvider();
  upstream = await startMockUpstream();
  server = await startE2EServer({
    OIDC_ISSUER: oidc.issuer,
    OIDC_CLIENT_ID: oidc.clientId,
    OIDC_CLIENT_SECRET: oidc.clientSecret,
    OIDC_DISCOVERY_URL: `${oidc.issuer}/.well-known/openid-configuration`,
    AUTH_DEV_MODE: 'true',
    OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
    ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
    OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
    RATE_LIMIT_AUTH_PER_MINUTE: '200',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
  });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.stop();
  await oidc?.close();
  await upstream?.close();
});

function collectPageErrors(
  page: Page,
  label: string,
  options: { allowNetErrors?: () => boolean } = {},
): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    if (/^Failed to load resource: the server responded with a status of [45]\d\d\b/.test(text)) return;
    if (/^Failed to load resource: net::ERR_/.test(text) && options.allowNetErrors?.()) return;
    errors.push(`${label} console: ${text}`);
  });
  return errors;
}

async function newPage(width = 1280): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  return { context, page };
}

interface HeldProvidersList {
  captured: Promise<void>;
  release(): void;
  stop(): Promise<void>;
}

async function holdNextProvidersList(page: Page): Promise<HeldProvidersList> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markCaptured!: () => void;
  const captured = new Promise<void>((resolve) => {
    markCaptured = resolve;
  });
  let intercepted = false;
  const handler = async (route: Route) => {
    if (route.request().method() !== 'GET' || intercepted) {
      await route.continue();
      return;
    }
    intercepted = true;
    const response = await route.fetch();
    markCaptured();
    await gate;
    await route.fulfill({ response });
  };
  await page.route('**/api/providers', handler);
  return {
    captured,
    release,
    stop: () => page.unroute('**/api/providers', handler),
  };
}

async function waitForCondition(check: () => Promise<boolean>, message: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(message);
}

async function assertFitsViewport(page: Page, width: number, label: string): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(80);
  const overflow = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll('body *'))) {
      if (element.closest('.sr-only, .skip-link')) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const clippedByScroller = (() => {
        let ancestor = element.parentElement;
        while (ancestor && ancestor !== document.body) {
          const ancestorStyle = getComputedStyle(ancestor);
          if (['auto', 'scroll', 'hidden', 'clip'].includes(ancestorStyle.overflowX)) return true;
          ancestor = ancestor.parentElement;
        }
        return false;
      })();
      if (clippedByScroller) continue;
      if (rect.right > viewport + 1 || rect.left < -1) {
        const name = `${element.tagName.toLowerCase()}.${String(element.className).replace(/\s+/g, '.').slice(0, 48)}`;
        offenders.push(`${name}[${Math.round(rect.left)},${Math.round(rect.right)}]`);
      }
    }
    return {
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewport,
      offenders: offenders.slice(0, 8),
    };
  });
  assert.ok(
    overflow.documentWidth <= overflow.viewport,
    `${label} document overflows at ${width}px: ${JSON.stringify(overflow)}`,
  );
  assert.ok(overflow.bodyWidth <= overflow.viewport, `${label} body overflows at ${width}px: ${JSON.stringify(overflow)}`);
  assert.deepEqual(overflow.offenders, [], `${label} elements overflow at ${width}px: ${overflow.offenders.join('; ')}`);
}

async function devSignIn(page: Page, user: { email: string; name: string }): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByTestId('nav-user').waitFor({ state: 'visible' });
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
  const url = new URL(value);
  assert.match(url.pathname, /^\/invite\/[A-Za-z0-9_-]+$/);
  return url.pathname;
}

async function chooseOption(page: Page, triggerSelector: string, optionName: string): Promise<void> {
  await page.locator(triggerSelector).click();
  await page.getByRole('option', { name: optionName, exact: true }).click();
}

async function evaluateJson<T>(page: Page, path: string): Promise<T> {
  return page.evaluate(async (target) => {
    const response = await fetch(target);
    return { status: response.status, body: await response.json() };
  }, path) as Promise<T>;
}

function withDatabase<T>(fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(server.databasePath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    return fn(db);
  } finally {
    db.close();
  }
}

test('serves the built client with strict headers, deep links, and no leaked files', async () => {
  const home = await fetch(`${server.baseUrl}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-type') ?? '', /^text\/html/);
  const csp = home.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  const html = await home.text();
  assert.match(html, /<div id="root"><\/div>/);
  const assetPath = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(assetPath, 'index.html references a built module script');
  const asset = await fetch(`${server.baseUrl}${assetPath}`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') ?? '', /javascript/);
  assert.match(asset.headers.get('cache-control') ?? '', /immutable/);

  const deepLink = await fetch(`${server.baseUrl}/app/providers`);
  assert.equal(deepLink.status, 200);
  assert.match(deepLink.headers.get('content-type') ?? '', /^text\/html/);
  assert.match(deepLink.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.match(await deepLink.text(), /<div id="root"><\/div>/);

  const font = await fetch(`${server.baseUrl}/fonts/fraunces-latin-full-normal.woff2`);
  assert.equal(font.status, 200);
  assert.match(font.headers.get('content-type') ?? '', /font\/woff2/);
  assert.match(font.headers.get('cache-control') ?? '', /max-age=604800/);

  const missingApi = await fetch(`${server.baseUrl}/api/does-not-exist`);
  assert.equal(missingApi.status, 404);
  assert.equal((await missingApi.json()).error.code, 'not_found');

  const missingAsset = await fetch(`${server.baseUrl}/assets/does-not-exist.js`);
  assert.equal(missingAsset.status, 404);
  assert.equal((await missingAsset.json()).error.code, 'not_found');

  const traversal = await fetch(`${server.baseUrl}/%2e%2e/package.json`);
  assert.equal(traversal.status, 404);
  assert.equal((await traversal.json()).error.code, 'not_found');

  const health = await fetch(`${server.baseUrl}/api/health`);
  assert.equal(health.status, 200);
});

test('landing page leads with positive available features, labels planned sharing, and fits 320, 375, 414, and 768px viewports', async () => {
  const { context, page } = await newPage();
  const errors = collectPageErrors(page, 'landing');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'Manage AI access for your family' }).waitFor({ state: 'visible' });
  const text = await page.locator('body').innerText();
  for (const expected of [
    'Create a private group, connect your AI providers, and see the OpenRouter spend and limits that OpenRouter reports.',
    'See what we offer',
    'Private groups and OpenRouter usage today; allowance sharing is planned.',
    'How does this work?',
    'Planned',
    'Sharing unused AI allowance (the AI usage available on a plan) is planned. You can set up your group now, but you cannot share allowance yet.',
    'Sharing availability and details in Docs',
    'Current availability and details in Docs',
    'What we offer',
    'Private groups, connected provider keys, and OpenRouter usage are ready to use.',
    'Start a private group',
    'Create a private group and invite people by email. Only current members can see group content. Owners manage invitations, revoke unused links, and remove members.',
    'Connect your AI providers',
    'Add Anthropic, OpenAI, or OpenRouter API keys. Keys are encrypted at rest, and you can disconnect a key at any time. The full key is never returned to the browser, logged, or shown to other members. Only a short hint and label are visible.',
    'See your OpenRouter usage',
    'See the spend and limits that OpenRouter reports. Missing spend stays unknown, and usage records store amounts, not prompts or replies.',
    'Read Anthropic docs',
    'Read OpenAI docs',
    'Read OpenRouter docs',
    'Sharing stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists.',
  ]) {
    assert.ok(text.includes(expected), `landing page should include: ${expected}`);
  }
  for (const removed of [
    'Sharing is gated',
    'Family Gateway has no verified provider-supported member-sharing mechanism yet.',
    'Sharing is not switched on.',
    'What each provider supports in Family Gateway',
    'Sharing not supported',
    'Sharing not verified',
    'Usage tracking only',
    'Usage tracking not available yet',
    'Allowance requests and sharing',
    'Coding tool connections',
    'Opt-in pilot',
    'What works today, plainly',
    'What works today',
    'House rules',
    'A request is a promise, not a transfer',
    'Here is what runs today, and what stays off until Family Gateway verifies member sharing.',
    'Start where the ground is solid.',
    'Compare providers',
    'How sharing could work',
    'one request, one provider, one week',
    'How a request would work',
    'Groups are visible only to their current members, and invitation details stay with the owner.',
    'Provider keys are encrypted at rest and never returned to the browser, logged, or shown to other members.',
    'Sign-in: Google OpenID Connect',
    'Provider keys encrypted at rest',
    'Balances shown in the provider’s own units',
  ]) {
    assert.equal(text.includes(removed), false, `negative or retired landing copy is removed: ${removed}`);
  }
  for (const moved of [
    'shown with the provider reset time',
    'the calculated amount, and the reset time',
    'can be disconnected or refreshed at any time',
    'SQLite WAL cleanup',
    'reset time estimated from the key’s reset cadence and labelled as an estimate',
    'labelled as calculated',
  ]) {
    assert.equal(text.includes(moved), false, `landing page should keep dense detail off the landing: ${moved}`);
  }

  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element) return null;
    const style = getComputedStyle(element);
    return { text: element.innerText.trim(), className: element.className, outlineStyle: style.outlineStyle };
  });
  assert.equal(focused?.className, 'skip-link');
  assert.equal(focused?.text, 'Skip to content');
  assert.notEqual(focused?.outlineStyle, 'none');

  await page.getByRole('link', { name: 'See what we offer' }).click();
  await page.waitForFunction(() => window.location.hash === '#what-works-today');
  await page.waitForFunction(() => {
    const target = document.getElementById('what-works-today');
    if (!target) return false;
    const rect = target.getBoundingClientRect();
    return rect.top < window.innerHeight && rect.bottom > 0;
  });

  for (const width of [320, 375, 414, 768]) {
    await assertFitsViewport(page, width, 'landing');
    const cta = page.getByRole('link', { name: 'Sign in to start a group' });
    assert.equal(await cta.isVisible(), true, `hero call to action is visible at ${width}px`);
    const box = await cta.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `hero call to action fits at ${width}px`);
    assert.ok(box && box.height >= 44, `hero call to action has a 44px tap target at ${width}px`);
    assert.equal(await page.getByRole('link', { name: 'Sign in', exact: true }).first().isVisible(), true);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('Google sign-in creates an account, repeat sign-in returns to it, and sign-out ends only this session', async () => {
  oidc.user = { sub: 'google-sub-ada', email: 'ada@example.test', email_verified: true, name: 'Ada Lovelace' };
  const { context, page } = await newPage();
  const errors = collectPageErrors(page, 'google');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.baseUrl });

  await page.goto(`${server.baseUrl}/signin`);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  const sessionBefore = await evaluateJson<{ status: number; body: { auth: { google: boolean; devMode: boolean } } }>(
    page,
    '/api/session',
  );
  assert.equal(sessionBefore.body.auth.google, true);
  assert.equal(sessionBefore.body.auth.devMode, true);

  await Promise.all([
    page.waitForURL(/\/app$/),
    page.getByRole('link', { name: 'Continue with Google' }).click(),
  ]);
  await page.getByTestId('nav-user').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('nav-user').innerText(), /Ada Lovelace/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });

  const first = await evaluateJson<{
    body: { authenticated: boolean; user: { id: string; email: string; name: string } };
  }>(page, '/api/session');
  assert.equal(first.body.authenticated, true);
  assert.equal(first.body.user.email, 'ada@example.test');
  const firstId = first.body.user.id;
  assert.equal(oidc.authorizeRequests.length, 1);
  assert.equal(oidc.authorizeRequests[0]?.searchParams.get('scope'), 'openid email profile');

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(/\/signin\?returnTo=%2Fapp$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  const afterSignOut = await evaluateJson<{ body: { authenticated: boolean } }>(page, '/api/session');
  assert.equal(afterSignOut.body.authenticated, false);
  const cookies = await context.cookies();
  assert.equal(cookies.some((cookie) => cookie.name === 'fg_session'), false);

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.waitForURL(/\/signin\?returnTo=%2Fapp%2Fproviders$/);
  await Promise.all([
    page.waitForURL(/\/app\/providers$/),
    page.getByRole('link', { name: 'Continue with Google' }).click(),
  ]);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  const second = await evaluateJson<{ body: { user: { id: string } } }>(page, '/api/session');
  assert.equal(second.body.user.id, firstId, 'repeat Google sign-in returns to the same account');
  assert.equal(oidc.authorizeRequests.length, 2);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(/\/signin\?returnTo=/);
  await page.getByRole('link', { name: 'Continue with Google' }).waitFor({ state: 'visible' });
  assert.deepEqual(errors, []);
  await context.close();
});

test('public Google sign-in routes reject excess attempts with 429', async () => {
  const limited = await startE2EServer({
    OIDC_ISSUER: oidc.issuer,
    OIDC_CLIENT_ID: oidc.clientId,
    OIDC_CLIENT_SECRET: oidc.clientSecret,
    OIDC_DISCOVERY_URL: `${oidc.issuer}/.well-known/openid-configuration`,
    AUTH_DEV_MODE: 'true',
    RATE_LIMIT_AUTH_PER_MINUTE: '2',
  });
  try {
    for (const path of ['/auth/google', '/auth/callback']) {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const response = await fetch(`${limited.baseUrl}${path}`, { redirect: 'manual' });
        statuses.push(response.status);
        if (attempt === 2) {
          assert.equal(response.headers.get('retry-after'), '60');
          const body = (await response.json()) as { error: { code: string } };
          assert.equal(body.error.code, 'rate_limited');
        }
      }
      assert.deepEqual(statuses, [302, 302, 429], `${path} should allow two attempts then rate-limit`);
    }
  } finally {
    await limited.stop();
  }
});

test('private group invites work once, revoked and mismatched invites fail, and removed members lose access', async () => {
  const owner = await newPage();
  const ownerErrors = collectPageErrors(owner.page, 'owner');
  await owner.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.baseUrl });
  await devSignIn(owner.page, { email: 'owen.owner@example.test', name: 'Owen Owner' });
  const groupId = await createGroup(owner.page, 'Lovelace House');

  const graceInvite = await createInvite(owner.page, 'grace.hopper@example.test');
  const firstLinkValue = await owner.page.locator('#invite-link').inputValue();
  assert.ok(firstLinkValue.startsWith(server.baseUrl));
  await owner.page.getByRole('button', { name: 'Copy link' }).click();
  await owner.page.getByRole('button', { name: 'Copied' }).waitFor({ state: 'visible' });
  const clipboard = await owner.page.evaluate(() => navigator.clipboard.readText());
  assert.equal(clipboard, firstLinkValue);

  const revokedInvite = await createInvite(owner.page, 'revoked.person@example.test');
  const inviteSection = owner.page.locator('section[aria-labelledby="invite-title"]');
  await inviteSection.getByRole('button', { name: 'Revoke invitation for revoked.person@example.test' }).click();
  await inviteSection.getByRole('button', { name: 'Revoke invitation for revoked.person@example.test' }).waitFor({ state: 'hidden' });
  assert.equal(await owner.page.locator('#invite-link').count(), 0, 'revoked invite link is cleared');
  const revokedLedgerText = await owner.page
    .locator('section[aria-labelledby="invite-title"] .ledger')
    .innerText();
  assert.match(revokedLedgerText, /revoked\.person@example\.test[\s\S]*revoked/);

  const { context: graceContext, page: grace } = await newPage();
  const graceErrors = collectPageErrors(grace, 'grace');
  await grace.goto(`${server.baseUrl}${revokedInvite}`);
  await grace.getByRole('heading', { name: 'Join Lovelace House' }).waitFor({ state: 'visible' });
  const revokedInviteText = await grace.locator('.form-panel').innerText();
  assert.match(revokedInviteText, /Revoked/);
  assert.match(revokedInviteText, /This invitation was revoked by the group owner\./);
  assert.equal(await grace.getByRole('link', { name: 'Sign in to accept' }).count(), 0);

  await grace.goto(`${server.baseUrl}${graceInvite}`);
  await grace.getByRole('heading', { name: 'Join Lovelace House' }).waitFor({ state: 'visible' });
  const signedOutText = await grace.locator('.form-panel').innerText();
  assert.match(signedOutText, /g•••@example\.test/, 'signed-out invite view masks the invited email');
  await grace.getByRole('link', { name: 'Sign in to accept' }).click();
  await grace.waitForURL(/\/signin\?returnTo=%2Finvite%2F/);
  await grace.locator('#dev-email').fill('grace.hopper@example.test');
  await grace.locator('#dev-name').fill('Grace Hopper');
  await grace.getByRole('button', { name: 'Sign in for development' }).click();
  await grace.waitForURL(new RegExp(`/invite/`));
  await grace.getByRole('heading', { name: 'Join Lovelace House' }).waitFor({ state: 'visible' });
  const readyInviteText = await grace.locator('.form-panel').innerText();
  assert.ok(readyInviteText.includes('Group members can see each other’s names and group activity.'));
  assert.ok(readyInviteText.includes('Requests are visible only to the current members who sent or received them.'));
  assert.ok(
    readyInviteText.includes(
      'Allowance sharing stays off in Family Gateway until a provider-supported member-sharing mechanism is verified.',
    ),
  );
  await grace.getByRole('button', { name: 'Join Lovelace House', exact: true }).click();
  await grace.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await grace.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
  assert.match(await grace.locator('section[aria-labelledby="members-title"]').innerText(), /Grace Hopper/);
  assert.match(
    await grace.locator('section[aria-labelledby="invite-title"]').innerText(),
    /Only the group owner can invite or remove people in this group\./,
  );
  await grace.goto(`${server.baseUrl}${graceInvite}`);
  await grace.getByText('This invitation was already accepted.').first().waitFor({ state: 'visible' });

  const { context: outsiderContext, page: outsider } = await newPage();
  const outsiderErrors = collectPageErrors(outsider, 'outsider');
  await devSignIn(outsider, { email: 'oscar.outsider@example.test', name: 'Oscar Outsider' });
  await outsider.goto(`${server.baseUrl}${revokedInvite}`);
  await outsider.getByText(/This invitation was revoked by the group owner\./).waitFor({ state: 'visible' });
  assert.equal(await outsider.getByRole('button', { name: 'Join Lovelace House' }).count(), 0);

  const mismatchInvite = await createInvite(owner.page, 'target.person@example.test');
  await outsider.goto(`${server.baseUrl}${mismatchInvite}`);
  await outsider.getByText(/This invitation was sent to/).waitFor({ state: 'visible' });
  const mismatchText = await outsider.locator('.form-panel').innerText();
  assert.match(mismatchText, /t•••@example\.test/);
  assert.match(mismatchText, /oscar\.outsider@example\.test/);
  assert.equal(await outsider.getByRole('button', { name: /Join Lovelace House/ }).count(), 0);
  const forcedAccept = await outsider.evaluate(async ({ token }) => {
    const session = await fetch('/api/session').then((response) => response.json());
    const response = await fetch(`/api/invitations/${token}/accept`, {
      method: 'POST',
      headers: { 'x-csrf-token': session.csrfToken },
    });
    return { status: response.status, body: await response.json() };
  }, { token: mismatchInvite.replace('/invite/', '') });
  assert.equal(forcedAccept.status, 403);
  assert.equal(forcedAccept.body.error.code, 'forbidden');
  assert.match(forcedAccept.body.error.message, /sent to a different email address/);

  const outsiderGroup = await evaluateJson<{ status: number; body: unknown }>(outsider, `/api/groups/${groupId}`);
  assert.equal(outsiderGroup.status, 404);
  assert.equal(JSON.stringify(outsiderGroup.body).includes('Lovelace'), false);
  const outsiderRequests = await evaluateJson<{ status: number }>(outsider, `/api/groups/${groupId}/requests`);
  assert.equal(outsiderRequests.status, 404);
  await outsider.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await outsider
    .getByRole('alert')
    .filter({ hasText: 'That group does not exist, or you are not a member.' })
    .waitFor({ state: 'visible' });
  assert.equal((await outsider.locator('body').innerText()).includes('Lovelace House'), false);

  await owner.page.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await owner.page.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
  await owner.page.getByRole('button', { name: 'Remove Grace Hopper from Lovelace House' }).click();
  await owner.page.getByText(/Removed Grace Hopper\./).waitFor({ state: 'visible' });
  await owner.page.getByTestId('nav-user').waitFor({ state: 'visible' });
  await assertFitsViewport(owner.page, 375, 'owner group');

  await grace.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await grace
    .getByRole('alert')
    .filter({ hasText: 'That group does not exist, or you are not a member.' })
    .waitFor({ state: 'visible' });
  assert.equal((await grace.locator('body').innerText()).includes('Lovelace House'), false);
  const graceGroup = await evaluateJson<{ status: number }>(grace, `/api/groups/${groupId}`);
  assert.equal(graceGroup.status, 404);
  const graceGroupList = await evaluateJson<{ body: { groups: Array<{ id: string }> } }>(grace, '/api/groups');
  assert.equal(graceGroupList.body.groups.some((group) => group.id === groupId), false);
  const graceRequests = await evaluateJson<{ status: number }>(grace, `/api/groups/${groupId}/requests`);
  assert.equal(graceRequests.status, 404);
  await grace.goto(`${server.baseUrl}/app`);
  await grace.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await grace.getByText('You are not in a group yet.').waitFor({ state: 'visible' });
  assert.equal(await grace.locator(`a[href="/app/groups/${groupId}"]`).count(), 0);
  assert.match(await grace.locator('body').innerText(), /You were removed from Lovelace House/);

  await owner.page.getByRole('button', { name: 'Delete group' }).click();
  await owner.page.waitForURL(/\/app$/);
  await owner.page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await owner.page.getByText('You are not in a group yet.').waitFor({ state: 'visible' });

  assert.deepEqual(ownerErrors, []);
  assert.deepEqual(graceErrors, []);
  assert.deepEqual(outsiderErrors, []);
  await graceContext.close();
  await outsiderContext.close();
  await owner.context.close();
});

test('provider connections show real OpenRouter usage, refuse to invent balances, and keep keys secret', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Household key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
  upstream.anthropic = () => ({ status: 200, body: { data: [{ id: 'claude-test', type: 'model' }] } });
  upstream.openai = () => ({ status: 200, body: { data: [{ id: 'gpt-test' }] } });

  const { context, page } = await newPage();
  const errors = collectPageErrors(page, 'providers');
  await devSignIn(page, { email: 'pat.providers@example.test', name: 'Pat Provider' });
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });

  const capabilityText = await page.locator('section[aria-labelledby="capabilities-title"]').innerText();
  assert.match(capabilityText, /Anthropic[\s\S]*Sharing not supported[\s\S]*Usage tracking not available yet/);
  assert.match(capabilityText, /OpenAI[\s\S]*Sharing not supported[\s\S]*Usage tracking not available yet/);
  assert.match(capabilityText, /OpenRouter[\s\S]*Sharing not verified[\s\S]*Usage tracking only/);
  assert.equal((capabilityText.match(/Sharing not supported/g) ?? []).length, 2);
  assert.equal((capabilityText.match(/Usage tracking not available yet/g) ?? []).length, 2);
  assert.equal((capabilityText.match(/Usage tracking only/g) ?? []).length, 1);
  assert.equal((capabilityText.match(/Neither yet/g) ?? []).length, 0, 'capability badges do not repeat per provider');
  assert.equal((capabilityText.match(/Sharing supported/g) ?? []).length, 0);
  for (const expected of [
    'Key and disconnect notes',
    'Provider keys are verified before saving, encrypted at rest, and never returned by the API or written to logs.',
    'Disconnect is not physical erasure.',
    'database logs, old row versions, replicas, backups, and filesystem snapshots may retain older copies until they expire.',
    'Reset times estimated from the key’s reset cadence are labelled as estimates',
    'labelled as calculated',
    'missing spend stays unknown instead of becoming zero',
    'no reported limit leaves the balance unknown',
  ]) {
    assert.ok(capabilityText.includes(expected), `provider disclosures should include: ${expected}`);
  }
  assert.equal(capabilityText.includes('SQLite WAL cleanup'), false, 'provider disclosures are media-neutral, not SQLite-only');
  const providerDocLinks = page.locator('.provider-entry a[aria-label$="(opens in a new tab)"]');
  assert.equal(await providerDocLinks.count(), 3);
  for (const link of await providerDocLinks.all()) {
    const box = await link.boundingBox();
    assert.ok(box && box.height >= 44, 'provider docs link is at least 44px tall');
  }

  const openRouterKey = 'sk-or-v1-secret-household-key-3456';
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Household key');
  await page.locator('#connect-key').fill(openRouterKey);
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.getByRole('status').filter({ hasText: /OpenRouter key verified and saved encrypted at rest/ }).waitFor({
    state: 'visible',
  });

  const householdCard = page.locator('article.ledger-row').filter({ hasText: 'Household key' });
  await householdCard.waitFor({ state: 'visible' });
  const householdText = await householdCard.innerText();
  for (const expected of [
    'OpenRouter · Household key',
    'Usage tracking only',
    'Key sk-o…3456',
    'Provider-reported limit',
    'Limit: $20.00',
    'Used: $5.00',
    'Remaining: $15.00',
    'Estimated reset',
    'Reported by OpenRouter, not set by Family Gateway.',
    'The reset time is estimated from the key’s weekly reset cadence',
    'Sharing: Family Gateway has no verified provider-supported member-to-member allowance-sharing mechanism for OpenRouter',
  ]) {
    assert.ok(householdText.includes(expected), `OpenRouter card should include: ${expected} (got: ${householdText})`);
  }
  assert.equal(await page.content().then((html) => html.includes(openRouterKey)), false, 'full key never reaches the DOM');
  const stored = JSON.stringify((await evaluateJson<{ body: unknown }>(page, '/api/providers')).body);
  assert.equal(stored.includes(openRouterKey), false);
  assert.equal(stored.includes('sk-o…3456'), true);
  assert.equal(await page.locator('#connect-key').inputValue(), '', 'key field is cleared after connecting');

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Household key', limit: 10, limit_remaining: 4, usage: 6, limit_reset: 'daily' } },
  });
  await page.getByRole('button', { name: 'Refresh Household key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Household key\./ }).waitFor({ state: 'visible' });
  await waitForCondition(
    async () => (await householdCard.innerText()).includes('Limit: $10.00'),
    'refreshed OpenRouter limit should appear',
  );
  const refreshedText = await householdCard.innerText();
  assert.ok(refreshedText.includes('Used: $6.00'));
  assert.ok(refreshedText.includes('Remaining: $4.00'));

  upstream.openRouter = () => ({ status: 500, body: { error: 'upstream down' } });
  await page.getByRole('button', { name: 'Refresh Household key' }).click();
  await page.getByRole('alert').filter({ hasText: /OpenRouter/ }).waitFor({ state: 'visible' });
  assert.ok((await householdCard.innerText()).includes('Remaining: $4.00'), 'failed refresh keeps the last verified snapshot');

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'No limit key', limit: null, limit_remaining: null, usage: 3.2, limit_reset: null } },
  });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('No limit key');
  await page.locator('#connect-key').fill('sk-or-v1-unknown-limit-key-5678');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  const noLimitCard = page.locator('article.ledger-row').filter({ hasText: 'No limit key' });
  await noLimitCard.waitFor({ state: 'visible' });
  const noLimitText = await noLimitCard.innerText();
  for (const expected of [
    'Limit unknown',
    'Remaining balance unknown — not a confirmed amount.',
    'Spend to date: $3.20',
    'Provider limit: unknown',
  ]) {
    assert.ok(noLimitText.includes(expected), `unknown-limit card should include: ${expected}`);
  }
  assert.equal(noLimitText.includes('Provider-reported limit'), false);
  assert.equal(noLimitText.includes('Remaining: $'), false);

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Missing usage key', limit: 20, limit_remaining: null, usage: null, limit_reset: 'weekly' } },
  });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Missing usage key');
  await page.locator('#connect-key').fill('sk-or-v1-missing-usage-key-2468');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  const missingUsageCard = page.locator('article.ledger-row').filter({ hasText: 'Missing usage key' });
  await missingUsageCard.waitFor({ state: 'visible' });
  const missingUsageText = await missingUsageCard.innerText();
  for (const expected of [
    'Provider-reported limit',
    'Limit: $20.00',
    'Used: Unknown',
    'Remaining: Unknown',
    'Estimated reset',
    'OpenRouter did not report spend for this key',
  ]) {
    assert.ok(missingUsageText.includes(expected), `missing-usage card should include: ${expected} (got: ${missingUsageText})`);
  }
  assert.equal(missingUsageText.includes('Used: $0.00'), false, 'missing spend is not shown as zero');
  assert.equal(missingUsageText.includes('Remaining: $'), false, 'missing spend is not turned into a balance');
  assert.equal(missingUsageText.includes('Resets '), false, 'the estimated reset time is labelled as estimated');

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Calculated remaining key', limit: 20, limit_remaining: null, usage: 4, limit_reset: null } },
  });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Calculated remaining key');
  await page.locator('#connect-key').fill('sk-or-v1-calculated-remaining-key-1357');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  const calculatedCard = page.locator('article.ledger-row').filter({ hasText: 'Calculated remaining key' });
  await calculatedCard.waitFor({ state: 'visible' });
  const calculatedText = await calculatedCard.innerText();
  for (const expected of [
    'Limit: $20.00',
    'Used: $4.00',
    'Calculated remaining: $16.00',
    'Remaining is calculated by Family Gateway as the reported limit minus reported spend',
  ]) {
    assert.ok(calculatedText.includes(expected), `calculated-remaining card should include: ${expected} (got: ${calculatedText})`);
  }
  assert.equal(calculatedText.includes('Remaining: $'), false, 'omitted remaining is not shown as provider-reported');

  const anthropicKey = 'sk-ant-api03-secret-claude-key-9999';
  await chooseOption(page, '#connect-provider', 'Anthropic');
  await page.locator('#connect-label').fill('Claude key');
  await page.locator('#connect-key').fill(anthropicKey);
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  const claudeCard = page.locator('article.ledger-row').filter({ hasText: 'Claude key' });
  await claudeCard.waitFor({ state: 'visible' });
  const claudeText = await claudeCard.innerText();
  for (const expected of [
    'Anthropic · Claude key',
    'Neither yet',
    'Key sk-a…9999',
    'Limit unknown',
    'No balance is shown for this provider.',
    'Sharing: Family Gateway does not support allowance sharing for Anthropic',
  ]) {
    assert.ok(claudeText.includes(expected), `Anthropic card should include: ${expected}`);
  }
  assert.equal(claudeText.includes('Provider-reported limit'), false);
  assert.equal((await page.content()).includes(anthropicKey), false);

  upstream.openai = () => ({ status: 401, body: { error: { message: 'Incorrect API key provided' } } });
  const beforeInvalid = await evaluateJson<{ body: { connections: unknown[] } }>(page, '/api/providers');
  await chooseOption(page, '#connect-provider', 'OpenAI');
  await page.locator('#connect-label').fill('Bad key');
  await page.locator('#connect-key').fill('sk-bad-key-00000000');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.getByRole('alert').filter({ hasText: /OpenAI/ }).waitFor({ state: 'visible' });
  const afterInvalid = await evaluateJson<{ body: { connections: unknown[] } }>(page, '/api/providers');
  assert.equal(afterInvalid.body.connections.length, beforeInvalid.body.connections.length);
  assert.equal(await page.locator('article.ledger-row').filter({ hasText: 'Bad key' }).count(), 0);

  const ciphertextBeforeDisconnect = withDatabase((db) => {
    const row = db
      .prepare("SELECT credential_ciphertext FROM provider_connections WHERE label = 'Claude key'")
      .get() as { credential_ciphertext: string };
    assert.ok(row.credential_ciphertext.length > 0);
    return row.credential_ciphertext;
  });
  const blockingReader = new DatabaseSync(server.databasePath);
  blockingReader.exec('PRAGMA busy_timeout = 5000;');
  blockingReader.exec('BEGIN');
  blockingReader.prepare('SELECT COUNT(*) AS n FROM provider_connections').get();
  try {
    await page.getByRole('button', { name: 'Disconnect Claude key' }).click();
    await page.getByRole('status').filter({ hasText: /Disconnected Claude key\./ }).waitFor({ state: 'visible' });
    const walPath = `${server.databasePath}-wal`;
    assert.equal(
      existsSync(walPath) && readFileSync(walPath).includes(Buffer.from(ciphertextBeforeDisconnect)),
      true,
      'a blocking reader keeps old ciphertext in the WAL while the checkpoint is busy',
    );
  } finally {
    blockingReader.exec('COMMIT');
    blockingReader.close();
  }
  const disconnectedCard = page.locator('article.ledger-row').filter({ hasText: 'Claude key' });
  await waitForCondition(
    async () => (await disconnectedCard.innerText()).includes('Disconnected'),
    'disconnected connection should be labelled',
  );
  assert.match(await disconnectedCard.innerText(), /Its live stored credential was cleared/);
  assert.match(await disconnectedCard.innerText(), /Cleanup is best effort and not a guarantee of physical erasure/);
  assert.match(
    await disconnectedCard.innerText(),
    /database logs, old row versions, replicas, backups, and filesystem snapshots may retain older copies until they expire/,
  );
  assert.equal((await disconnectedCard.innerText()).includes('SQLite WAL cleanup'), false);
  assert.equal(await disconnectedCard.getByRole('button', { name: 'Refresh Claude key' }).count(), 0);
  const storedAfterDisconnect = await evaluateJson<{
    body: { connections: Array<{ provider: string; label: string; status: string }> };
  }>(page, '/api/providers');
  const claudeRecord = storedAfterDisconnect.body.connections.find((item) => item.label === 'Claude key');
  assert.equal(claudeRecord?.status, 'revoked');
  assert.equal(claudeRecord?.provider, 'anthropic');

  const atRest = new DatabaseSync(server.databasePath, { readOnly: true });
  try {
    const row = atRest
      .prepare(
        "SELECT credential_ciphertext, credential_iv, credential_tag FROM provider_connections WHERE label = 'Claude key'",
      )
      .get() as { credential_ciphertext: string; credential_iv: string; credential_tag: string };
    assert.equal(row.credential_ciphertext, '');
    assert.equal(row.credential_iv, '');
    assert.equal(row.credential_tag, '');
  } finally {
    atRest.close();
  }
  const health = await fetch(`${server.baseUrl}/api/health`);
  assert.equal(health.status, 200);
  for (const path of [server.databasePath, `${server.databasePath}-wal`]) {
    if (!existsSync(path)) continue;
    assert.equal(
      readFileSync(path).includes(Buffer.from(ciphertextBeforeDisconnect)),
      false,
      `disconnected ciphertext should not remain in ${path} after contention clears`,
    );
  }

  for (const width of [320, 375, 414, 768]) {
    await assertFitsViewport(page, width, 'providers');
    assert.equal(await page.getByRole('button', { name: 'Verify and connect' }).isVisible(), true);
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const dashboardText = await page.locator('section[aria-labelledby="allowances-title"]').innerText();
  assert.ok(dashboardText.includes('OpenRouter · Household key'));
  assert.ok(dashboardText.includes('Provider-reported limit'));
  assert.ok(dashboardText.includes('$4.00 remaining'));
  assert.ok(dashboardText.includes('OpenRouter · No limit key'));
  assert.ok(dashboardText.includes('Limit unknown'));
  assert.ok(dashboardText.includes('$3.20 spent to date'));
  assert.ok(dashboardText.includes('OpenRouter · Missing usage key'));
  assert.ok(dashboardText.includes('Remaining unknown'));
  assert.ok(dashboardText.includes('Spend unknown of $20.00'));
  assert.ok(dashboardText.includes('OpenRouter · Calculated remaining key'));
  assert.ok(dashboardText.includes('$16.00 remaining (calculated)'));
  assert.ok(dashboardText.includes('Remaining calculated from the reported limit minus reported spend'));
  assert.equal(dashboardText.includes('$0.00 used'), false, 'missing spend is not shown as zero on the dashboard');
  assert.equal(dashboardText.includes('Claude key'), false, 'revoked connections are not listed as active allowances');
  assert.ok(dashboardText.includes('Sharing not available'));

  for (const width of [320, 375, 414, 768]) {
    await assertFitsViewport(page, width, 'dashboard');
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('legacy OpenRouter snapshots stay unverified until refreshed', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Legacy key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
  const { context, page } = await newPage();
  const errors = collectPageErrors(page, 'legacy');
  await devSignIn(page, { email: 'legacy.providers@example.test', name: 'Legacy Provider' });
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Legacy key');
  await page.locator('#connect-key').fill('sk-or-v1-legacy-provider-key-9753');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  const card = page.locator('article.ledger-row').filter({ hasText: 'Legacy key' });
  await card.waitFor({ state: 'visible' });

  withDatabase((db) => {
    db.prepare("UPDATE provider_connections SET provider_meta_json = ? WHERE label = 'Legacy key'").run(
      JSON.stringify({ resetCadence: 'weekly' }),
    );
  });
  await page.reload();
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  const legacyCard = page.locator('article.ledger-row').filter({ hasText: 'Legacy key' });
  await legacyCard.waitFor({ state: 'visible' });
  const unverifiedText = await legacyCard.innerText();
  for (const expected of [
    'Unverified snapshot',
    'Stored usage is hidden until you refresh this connection.',
    'saved without balance provenance',
  ]) {
    assert.ok(unverifiedText.includes(expected), `legacy card should include: ${expected} (got: ${unverifiedText})`);
  }
  assert.equal(unverifiedText.includes('Limit: $20.00'), false, 'legacy stored limit is not shown as verified');
  assert.equal(unverifiedText.includes('Remaining: $15.00'), false, 'legacy stored remaining is hidden');

  upstream.openRouter = () => ({ status: 500, body: { error: 'upstream down' } });
  await legacyCard.getByRole('button', { name: 'Refresh Legacy key' }).click();
  const providerFailure = page.getByRole('alert').filter({ hasText: /Could not refresh Legacy key\./ });
  await providerFailure.waitFor({ state: 'visible' });
  const providerFailureText = await providerFailure.innerText();
  assert.match(providerFailureText, /no verified figures yet, so stored figures stay hidden/);
  assert.equal(providerFailureText.includes('last verified snapshot was kept'), false);
  const stillUnverifiedText = await legacyCard.innerText();
  assert.equal(stillUnverifiedText.includes('Limit: $20.00'), false);
  assert.equal(stillUnverifiedText.includes('Remaining: $15.00'), false);

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const allowances = page.locator('section[aria-labelledby="allowances-title"]');
  const dashboardLegacy = allowances.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Legacy key' });
  await dashboardLegacy.waitFor({ state: 'visible' });
  const hiddenDashboardText = await dashboardLegacy.innerText();
  for (const expected of [
    'Unverified snapshot',
    'Refresh required',
    'Last verified',
    'saved without balance provenance',
  ]) {
    assert.ok(hiddenDashboardText.includes(expected), `legacy dashboard card should include: ${expected} (got: ${hiddenDashboardText})`);
  }
  assert.equal(hiddenDashboardText.includes('$15.00'), false, 'legacy dashboard figures stay hidden before refresh');
  assert.equal(hiddenDashboardText.includes('$20.00'), false, 'legacy dashboard limit stays hidden before refresh');
  assert.equal(await dashboardLegacy.getByRole('button', { name: 'Refresh Legacy key' }).isVisible(), true);

  await dashboardLegacy.getByRole('button', { name: 'Refresh Legacy key' }).click();
  const legacyFailure = page.getByRole('alert').filter({ hasText: /Could not refresh Legacy key\./ });
  await legacyFailure.waitFor({ state: 'visible' });
  const legacyFailureText = await legacyFailure.innerText();
  assert.match(legacyFailureText, /no verified figures yet, so stored figures stay hidden/);
  assert.equal(legacyFailureText.includes('last verified snapshot was kept'), false);
  const stillHiddenDashboardText = await dashboardLegacy.innerText();
  assert.equal(stillHiddenDashboardText.includes('$15.00'), false, 'failed legacy refresh leaves stored figures hidden');
  assert.equal(stillHiddenDashboardText.includes('$20.00'), false, 'failed legacy refresh leaves stored limit hidden');
  await waitForCondition(
    async () => !(await dashboardLegacy.getByRole('button', { name: 'Refresh Legacy key' }).isDisabled()),
    'legacy refresh button should return to idle after failure',
  );

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Legacy key', limit: 30, limit_remaining: 20, usage: 10, limit_reset: 'daily' } },
  });
  await dashboardLegacy.getByRole('button', { name: 'Refresh Legacy key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Legacy key\./ }).waitFor({ state: 'visible' });
  await waitForCondition(
    async () => (await dashboardLegacy.innerText()).includes('$20.00 remaining'),
    'refreshed legacy dashboard card should reveal verified usage',
  );
  const verifiedText = await dashboardLegacy.innerText();
  assert.ok(verifiedText.includes('$10.00 used of $30.00'));
  assert.equal(verifiedText.includes('Unverified snapshot'), false);
  assert.equal(verifiedText.includes('saved without balance provenance'), false);
  assert.deepEqual(errors, []);
  await context.close();
});

test('dashboard OpenRouter cards refresh in place, keep the last verified snapshot on failure, and keep missing spend unknown', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Dash key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
  const { context, page } = await newPage();
  let allowNetErrors = false;
  const errors = collectPageErrors(page, 'dashboard-refresh', { allowNetErrors: () => allowNetErrors });
  await devSignIn(page, { email: 'dash.providers@example.test', name: 'Dash Provider' });
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });

  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Dash key');
  await page.locator('#connect-key').fill('sk-or-v1-dash-key-11112222');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.locator('article.ledger-row').filter({ hasText: 'Dash key' }).waitFor({ state: 'visible' });

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Dash missing', limit: 20, limit_remaining: null, usage: null, limit_reset: 'weekly' } },
  });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Dash missing');
  await page.locator('#connect-key').fill('sk-or-v1-dash-missing-key-33334444');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.locator('article.ledger-row').filter({ hasText: 'Dash missing' }).waitFor({ state: 'visible' });

  withDatabase((db) => {
    db.prepare(
      "UPDATE provider_connections SET verified_at = '2020-01-01T00:00:00.000Z' WHERE label IN ('Dash key', 'Dash missing')",
    ).run();
  });

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const allowances = page.locator('section[aria-labelledby="allowances-title"]');
  const dashCard = allowances.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Dash key' });
  const missingCard = allowances.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Dash missing' });
  await dashCard.waitFor({ state: 'visible' });
  await missingCard.waitFor({ state: 'visible' });

  const initialDashText = await dashCard.innerText();
  for (const expected of [
    'Last verified Jan 1, 2020',
    '$15.00 remaining',
    '$5.00 used of $20.00',
  ]) {
    assert.ok(initialDashText.includes(expected), `dashboard card should include: ${expected} (got: ${initialDashText})`);
  }
  assert.equal(await dashCard.getByRole('button', { name: 'Refresh Dash key' }).isVisible(), true);
  const initialMissingText = await missingCard.innerText();
  for (const expected of ['Last verified Jan 1, 2020', 'Remaining unknown', 'Spend unknown of $20.00']) {
    assert.ok(initialMissingText.includes(expected), `missing-spend card should include: ${expected} (got: ${initialMissingText})`);
  }
  assert.equal(initialMissingText.includes('$0.00 used'), false, 'unknown spend is never shown as zero');
  assert.equal(await missingCard.getByRole('button', { name: 'Refresh Dash missing' }).isVisible(), true);

  upstream.openRouter = (request) => {
    if (request.authorization?.includes('dash-missing-key')) {
      return {
        status: 200,
        body: { data: { label: 'Dash missing', limit: 20, limit_remaining: null, usage: null, limit_reset: 'weekly' } },
      };
    }
    return {
      status: 200,
      body: { data: { label: 'Dash key', limit: 10, limit_remaining: 4, usage: 6, limit_reset: 'daily' } },
    };
  };
  await dashCard.getByRole('button', { name: 'Refresh Dash key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Dash key\./ }).waitFor({ state: 'visible' });
  await waitForCondition(
    async () => (await dashCard.innerText()).includes('$4.00 remaining'),
    'dashboard refresh should update the OpenRouter card',
  );
  const refreshedDashText = await dashCard.innerText();
  for (const expected of ['$6.00 used of $10.00', 'Last verified']) {
    assert.ok(refreshedDashText.includes(expected), `refreshed dashboard card should include: ${expected}`);
  }
  assert.equal(refreshedDashText.includes('Jan 1, 2020'), false, 'Last verified timestamp updates after refresh');

  upstream.openRouter = () => ({ status: 500, body: { error: 'upstream down' } });
  await dashCard.getByRole('button', { name: 'Refresh Dash key' }).click();
  const failureAlert = page
    .getByRole('alert')
    .filter({ hasText: /Could not refresh Dash key\. The last verified snapshot was kept\./ });
  await failureAlert.waitFor({ state: 'visible' });
  assert.match(await failureAlert.innerText(), /OpenRouter/);
  const afterFailureText = await dashCard.innerText();
  assert.ok(afterFailureText.includes('$4.00 remaining'), 'failed refresh keeps the last verified snapshot');
  assert.ok(afterFailureText.includes('$6.00 used of $10.00'));

  upstream.openRouter = (request) => {
    if (request.authorization?.includes('dash-missing-key')) {
      return {
        status: 200,
        body: { data: { label: 'Dash missing', limit: 20, limit_remaining: null, usage: null, limit_reset: 'weekly' } },
      };
    }
    return { status: 500, body: { error: 'upstream down' } };
  };
  await missingCard.getByRole('button', { name: 'Refresh Dash missing' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Dash missing\./ }).waitFor({ state: 'visible' });
  await waitForCondition(
    async () => !(await missingCard.innerText()).includes('Jan 1, 2020'),
    'missing-spend card should finish refreshing',
  );
  const refreshedMissingText = await missingCard.innerText();
  for (const expected of ['Remaining unknown', 'Spend unknown of $20.00']) {
    assert.ok(refreshedMissingText.includes(expected), `refreshed missing-spend card should include: ${expected}`);
  }
  assert.equal(refreshedMissingText.includes('$0.00 used'), false, 'refreshed unknown spend is never shown as zero');
  assert.equal(refreshedMissingText.includes('$0.00 remaining'), false);

  allowNetErrors = true;
  await context.setOffline(true);
  try {
    await dashCard.getByRole('button', { name: 'Refresh Dash key' }).click();
    const offlineAlert = page
      .getByRole('alert')
      .filter({ hasText: /Could not refresh Dash key\. The last verified snapshot was kept\./ });
    await offlineAlert.waitFor({ state: 'visible' });
    assert.match(await offlineAlert.innerText(), /Could not reach Family Gateway/);
    const offlineText = await dashCard.innerText();
    assert.ok(offlineText.includes('$4.00 remaining'), 'offline refresh keeps last verified remaining balance visible');
    assert.ok(offlineText.includes('$6.00 used of $10.00'), 'offline refresh keeps last verified spend visible');
  } finally {
    await context.setOffline(false);
  }
  await waitForCondition(
    async () => !(await dashCard.getByRole('button', { name: 'Refresh Dash key' }).isDisabled()),
    'offline refresh button should return to idle',
  );
  allowNetErrors = false;

  let releaseDashKey!: (reply: { status: number; body: unknown }) => void;
  let releaseDashMissing!: (reply: { status: number; body: unknown }) => void;
  const dashKeyReply = new Promise<{ status: number; body: unknown }>((resolve) => {
    releaseDashKey = resolve;
  });
  const dashMissingReply = new Promise<{ status: number; body: unknown }>((resolve) => {
    releaseDashMissing = resolve;
  });
  let markDashKeyStarted!: () => void;
  const dashKeyStarted = new Promise<void>((resolve) => {
    markDashKeyStarted = resolve;
  });
  let markDashMissingStarted!: () => void;
  const dashMissingStarted = new Promise<void>((resolve) => {
    markDashMissingStarted = resolve;
  });
  upstream.openRouter = (request) => {
    if (request.authorization?.includes('dash-missing-key')) {
      markDashMissingStarted();
      return dashMissingReply;
    }
    markDashKeyStarted();
    return dashKeyReply;
  };

  const dashRefreshButton = dashCard.getByRole('button', { name: 'Refresh Dash key' });
  const missingRefreshButton = missingCard.getByRole('button', { name: 'Refresh Dash missing' });
  await dashRefreshButton.click();
  await dashKeyStarted;
  assert.match(await dashRefreshButton.innerText(), /Refreshing…/);
  assert.equal(await dashRefreshButton.isDisabled(), true, 'the pending card disables its own refresh button');
  assert.equal(await missingRefreshButton.isDisabled(), false, 'the other card stays independently refreshable');

  await missingRefreshButton.click();
  await dashMissingStarted;
  assert.match(await missingRefreshButton.innerText(), /Refreshing…/);
  assert.equal(await missingRefreshButton.isDisabled(), true);
  assert.match(await dashRefreshButton.innerText(), /Refreshing…/);
  assert.equal(await dashRefreshButton.isDisabled(), true, 'both cards show pending independently');

  releaseDashMissing({
    status: 200,
    body: { data: { label: 'Dash missing', limit: 30, limit_remaining: 22, usage: 8, limit_reset: 'weekly' } },
  });
  await waitForCondition(
    async () => (await missingCard.innerText()).includes('$22.00 remaining'),
    'the first finished card should update on its own',
  );
  assert.equal(await missingRefreshButton.isDisabled(), false, 'the first finished card returns to idle');
  assert.match(await dashRefreshButton.innerText(), /Refreshing…/, 'the other card is still pending');
  assert.equal(await dashRefreshButton.isDisabled(), true);
  assert.ok((await dashCard.innerText()).includes('$4.00 remaining'), 'the pending card keeps its previous figures');

  releaseDashKey({
    status: 200,
    body: { data: { label: 'Dash key', limit: 12, limit_remaining: 2, usage: 10, limit_reset: 'daily' } },
  });
  await waitForCondition(
    async () => (await dashCard.innerText()).includes('$2.00 remaining'),
    'the second finished card should update on its own',
  );
  assert.equal(await dashRefreshButton.isDisabled(), false);
  assert.ok((await missingCard.innerText()).includes('$22.00 remaining'), 'the first card keeps its refreshed figures');
  assert.ok((await dashCard.innerText()).includes('$10.00 used of $12.00'));

  assert.deepEqual(errors, []);
  await context.close();
});

test('stale list loads do not replace newer refreshed figures on dashboard or providers', async () => {
  const staleKey = 'sk-or-v1-stale-load-key-2468';
  const triggerKey = 'sk-or-v1-trigger-connect-key-1357';
  const staleReply = (remaining: number, used: number, limit: number, cadence: string) => ({
    status: 200,
    body: {
      data: {
        label: 'Stale key',
        limit,
        limit_remaining: remaining,
        usage: used,
        limit_reset: cadence,
      },
    },
  });
  upstream.openRouter = (request) => {
    if (request.authorization?.includes('trigger-key')) {
      return {
        status: 200,
        body: { data: { label: 'Trigger key', limit: 50, limit_remaining: 45, usage: 5, limit_reset: 'weekly' } },
      };
    }
    return staleReply(15, 5, 20, 'weekly');
  };

  const { context, page } = await newPage();
  const errors = collectPageErrors(page, 'stale-load');
  await devSignIn(page, { email: 'stale.load@example.test', name: 'Stale Load' });
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Stale key');
  await page.locator('#connect-key').fill(staleKey);
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  const providerStaleCard = page.locator('article.ledger-row').filter({ hasText: 'Stale key' });
  await providerStaleCard.waitFor({ state: 'visible' });
  assert.match(await providerStaleCard.innerText(), /Remaining: \$15\.00/);

  withDatabase((db) => {
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get('stale.load@example.test') as { id: string };
    db.prepare(
      `INSERT INTO notifications (id, user_id, kind, title, body, link, created_at)
       VALUES ('ntf_e2e_stale_load', ?, 'test', 'Stale list load trigger', 'Mark me read.', NULL, ?)`,
    ).run(user.id, new Date().toISOString());
  });

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const allowances = page.locator('section[aria-labelledby="allowances-title"]');
  const dashboardCard = allowances.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Stale key' });
  await dashboardCard.waitFor({ state: 'visible' });
  assert.ok((await dashboardCard.innerText()).includes('$15.00 remaining'));

  const dashboardHold = await holdNextProvidersList(page);
  await page.getByRole('button', { name: 'Mark read' }).click();
  await dashboardHold.captured;

  upstream.openRouter = () => staleReply(4, 6, 10, 'daily');
  await dashboardCard.getByRole('button', { name: 'Refresh Stale key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Stale key\./ }).waitFor({ state: 'visible' });
  await waitForCondition(
    async () => (await dashboardCard.innerText()).includes('$4.00 remaining'),
    'dashboard refresh should apply before the held list load returns',
  );

  dashboardHold.release();
  await waitForCondition(
    async () => (await page.getByRole('button', { name: 'Mark read' }).count()) === 0,
    'the held dashboard list load should finish',
  );
  await dashboardHold.stop();
  const dashboardTextAfterLoad = await dashboardCard.innerText();
  assert.ok(dashboardTextAfterLoad.includes('$4.00 remaining'), 'stale dashboard load keeps refreshed remaining');
  assert.ok(dashboardTextAfterLoad.includes('$6.00 used of $10.00'), 'stale dashboard load keeps refreshed spend');

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  const providerCard = page.locator('article.ledger-row').filter({ hasText: 'Stale key' });
  await providerCard.waitFor({ state: 'visible' });
  assert.match(await providerCard.innerText(), /Remaining: \$4\.00/);

  const providerHold = await holdNextProvidersList(page);
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Trigger key');
  await page.locator('#connect-key').fill(triggerKey);
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await providerHold.captured;

  upstream.openRouter = () => staleReply(1, 7, 8, 'daily');
  await providerCard.getByRole('button', { name: 'Refresh Stale key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Stale key\./ }).waitFor({ state: 'visible' });
  await waitForCondition(
    async () => (await providerCard.innerText()).includes('Remaining: $1.00'),
    'provider refresh should apply before the held list load returns',
  );

  providerHold.release();
  const triggerCard = page.locator('article.ledger-row').filter({ hasText: 'Trigger key' });
  await triggerCard.waitFor({ state: 'visible' });
  await providerHold.stop();
  const providerTextAfterLoad = await providerCard.innerText();
  assert.ok(providerTextAfterLoad.includes('Remaining: $1.00'), 'stale providers load keeps refreshed remaining');
  assert.ok(providerTextAfterLoad.includes('Used: $7.00'), 'stale providers load keeps refreshed spend');
  assert.ok(providerTextAfterLoad.includes('Limit: $8.00'), 'stale providers load keeps refreshed limit');

  assert.deepEqual(errors, []);
  await context.close();
});

test('refresh cannot overwrite a connection disconnected while it is in flight', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Race key', limit: 20, limit_remaining: 10, usage: 10, limit_reset: 'weekly' } },
  });
  const { context, page } = await newPage();
  const errors = collectPageErrors(page, 'race');
  await devSignIn(page, { email: 'race.providers@example.test', name: 'Race Provider' });
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill('Race key');
  await page.locator('#connect-key').fill('sk-or-v1-race-e2e-key-8642');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  const card = page.locator('article.ledger-row').filter({ hasText: 'Race key' });
  await card.waitFor({ state: 'visible' });

  let release!: (reply: { status: number; body: unknown }) => void;
  const pendingReply = new Promise<{ status: number; body: unknown }>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    started = resolve;
  });
  upstream.openRouter = () => {
    started();
    return pendingReply;
  };

  await page.getByRole('button', { name: 'Refresh Race key' }).click();
  await startedPromise;
  await page.getByRole('button', { name: 'Disconnect Race key' }).click();
  await page.getByRole('status').filter({ hasText: /Disconnected Race key\./ }).waitFor({ state: 'visible' });
  release({
    status: 200,
    body: { data: { label: 'Race key', limit: 5, limit_remaining: 4, usage: 1, limit_reset: 'daily' } },
  });
  await page.getByRole('alert').filter({ hasText: /This provider connection was disconnected\./ }).waitFor({
    state: 'visible',
  });

  const stored = withDatabase(
    (db) =>
      db
        .prepare("SELECT status, provider_limit_units, provider_used_units FROM provider_connections WHERE label = 'Race key'")
        .get() as { status: string; provider_limit_units: number; provider_used_units: number },
  );
  assert.equal(stored.status, 'revoked');
  assert.equal(stored.provider_limit_units, 20_000_000, 'the in-flight refresh does not update the revoked row');
  assert.equal(stored.provider_used_units, 10_000_000);
  assert.deepEqual(errors, []);
  await context.close();
});

test('allowance requests are refused with an honest reason, change nothing, and coding tools stay gated', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Sam key', limit: 20, limit_remaining: 12, usage: 8, limit_reset: 'weekly' } },
  });
  const { context: ritaContext, page: rita } = await newPage();
  const ritaErrors = collectPageErrors(rita, 'rita');
  await devSignIn(rita, { email: 'rita.requester@example.test', name: 'Rita Requester' });
  const groupId = await createGroup(rita, 'Sharing Lab');
  const invitePath = await createInvite(rita, 'sam.studious@example.test');

  const { context: samContext, page: sam } = await newPage();
  const samErrors = collectPageErrors(sam, 'sam');
  await devSignIn(sam, { email: 'sam.studious@example.test', name: 'Sam Studious' });
  await sam.goto(`${server.baseUrl}/app/providers`);
  await sam.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await chooseOption(sam, '#connect-provider', 'OpenRouter');
  await sam.locator('#connect-label').fill('Sam OpenRouter');
  await sam.locator('#connect-key').fill('sk-or-v1-sam-secret-key-4321');
  await sam.getByRole('button', { name: 'Verify and connect' }).click();
  await sam.locator('article.ledger-row').filter({ hasText: 'Sam OpenRouter' }).waitFor({ state: 'visible' });

  await sam.goto(`${server.baseUrl}${invitePath}`);
  await sam.getByRole('button', { name: 'Join Sharing Lab', exact: true }).click();
  await sam.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await sam.getByRole('heading', { level: 1, name: 'Sharing Lab' }).waitFor({ state: 'visible' });

  await rita.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await rita.getByRole('heading', { level: 1, name: 'Sharing Lab' }).waitFor({ state: 'visible' });
  const readiness = rita.getByTestId('sharing-readiness');
  await readiness.waitFor({ state: 'visible' });
  const readinessText = await readiness.innerText();
  for (const expected of [
    'Sharing readiness',
    'No request can be sent from this group yet.',
    'Approval, reservation, and balance changes remain gated',
    'Read-only; nothing here creates a request or changes a balance.',
    'until Family Gateway verifies a provider-supported member-sharing mechanism.',
    'Nothing on this page creates a request or changes a balance.',
    'Anthropic',
    'Sharing not supported',
    'Family Gateway does not support allowance sharing for Anthropic and never pools subscription logins.',
    'OpenAI',
    'Family Gateway does not support allowance sharing for OpenAI and never pools subscription logins.',
    'OpenRouter',
    'Sharing not verified',
    'Family Gateway has no verified provider-supported member-to-member allowance-sharing mechanism for OpenRouter',
    'Usage tracking only',
    'Track OpenRouter usage',
    'usage tracking does not enable sharing',
  ]) {
    assert.ok(readinessText.includes(expected), `sharing readiness should include: ${expected} (got: ${readinessText})`);
  }
  assert.equal(await readiness.getByRole('link').count(), 1, 'only OpenRouter has a real next step');
  assert.equal(await readiness.getByRole('link', { name: 'Track OpenRouter usage' }).count(), 1);
  const requestSection = rita.locator('section[aria-labelledby="requests-title"]');
  assert.equal(await requestSection.locator('input, textarea, select').count(), 0, 'no request form fields remain');
  assert.equal(await requestSection.getByRole('button', { name: /Send request|Approve|Reserve/ }).count(), 0);
  assert.equal(await rita.locator('#request-recipient').count(), 0);

  const refusals = await rita.evaluate(async (target) => {
    const [groupResponse, sessionResponse] = await Promise.all([
      fetch(`/api/groups/${target.groupId}`),
      fetch('/api/session'),
    ]);
    const groupBody = (await groupResponse.json()) as {
      group: { members: Array<{ userId: string; email: string }> };
    };
    const sessionBody = (await sessionResponse.json()) as { csrfToken: string };
    const sam = groupBody.group.members.find((member) => member.email === 'sam.studious@example.test');
    if (!sam) throw new Error('Sam is missing from the group.');
    const post = async (provider: string) => {
      const response = await fetch(`/api/groups/${target.groupId}/requests`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-csrf-token': sessionBody.csrfToken },
        body: JSON.stringify({
          recipientId: sam.userId,
          provider,
          percent: 25,
          message: 'Pairing on the API today.',
        }),
      });
      return { status: response.status, body: await response.json() };
    };
    return { openrouter: await post('openrouter'), anthropic: await post('anthropic') };
  }, { groupId });
  assert.equal(refusals.openrouter.status, 409);
  assert.equal(refusals.openrouter.body.error.code, 'sharing_unsupported');
  assert.match(
    refusals.openrouter.body.error.message,
    /Family Gateway has no verified member-to-member allowance-sharing mechanism for OpenRouter/,
  );
  assert.match(refusals.openrouter.body.error.message, /Nothing was sent, and no balance changed\./);
  assert.ok(
    refusals.openrouter.body.error.message.includes(
      'Family Gateway will not spend from a connected key on anyone else’s behalf.',
    ),
  );
  assert.equal(refusals.anthropic.status, 409);
  assert.equal(refusals.anthropic.body.error.code, 'sharing_unsupported');
  assert.match(
    refusals.anthropic.body.error.message,
    /Family Gateway has no verified member-to-member allowance-sharing mechanism for Anthropic/,
  );
  assert.match(refusals.anthropic.body.error.message, /Nothing was sent, and no balance changed\./);
  assert.equal(
    refusals.anthropic.body.error.message.includes('has not connected an active'),
    false,
    'refusal must not reveal whether the recipient connected a provider',
  );
  const requestsAfterOpenRouter = await evaluateJson<{ body: { requests: unknown[] } }>(
    rita,
    `/api/groups/${groupId}/requests`,
  );
  assert.deepEqual(requestsAfterOpenRouter.body.requests, []);

  await sam.reload();
  await sam.getByRole('heading', { level: 1, name: 'Sharing Lab' }).waitFor({ state: 'visible' });
  await sam.getByText('No requests involving you in this group yet.').waitFor({ state: 'visible' });
  await sam.goto(`${server.baseUrl}/app`);
  await sam.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  assert.match(await sam.locator('body').innerText(), /No requests involving you yet\./);
  const samSession = await evaluateJson<{ body: { authenticated: boolean } }>(sam, '/api/session');
  assert.equal(samSession.body.authenticated, true);

  await rita.goto(`${server.baseUrl}/app/tools`);
  await rita.getByRole('heading', { name: 'Coding tools' }).waitFor({ state: 'visible' });
  const toolsText = await rita.locator('body').innerText();
  for (const expected of [
    'The OpenCode pilot is disabled by default.',
    'It needs explicit operator opt-in on SQLite, is unavailable on PostgreSQL, and never enables allowance sharing.',
    'OpenCode',
    'T3Code',
    'Pi',
    'Experimental pilot',
    'Disabled by default',
    'Not available yet',
    'No setup steps offered',
    'OpenCode is an opt-in experimental pilot, off by default and unavailable on PostgreSQL, that uses only your own active OpenRouter connection.',
    'T3Code stays unavailable until it has its own revocable gateway credential and a verified route.',
    'Pi stays unavailable until its integration and provider checks exist.',
    'OpenCode pilot disclosures',
    'Pilot calls use your own active OpenRouter connection and can incur charges on your own account.',
    'The configured output cap is a request parameter, not a spending limit or bill guarantee.',
    'Revoking a credential blocks new calls immediately, but Family Gateway only attempts to cancel calls already active; best-effort cancellation cannot undo charges already incurred.',
    'The pilot accepts only text content and function tools; images, audio, and files are refused.',
    'The pilot is disabled by default, requires explicit operator opt-in on SQLite, and fails closed on PostgreSQL deployments.',
  ]) {
    assert.ok(toolsText.includes(expected), `tools page should include: ${expected}`);
  }
  assert.equal((toolsText.match(/Not available yet/g) ?? []).length, 2, 'T3Code and Pi are honestly marked unavailable');
  assert.equal(toolsText.includes('Coding tool connections are not available yet.'), false);
  assert.equal(await rita.locator('input, textarea, select').count(), 0, 'no credential entry is offered');
  for (const width of [320, 375, 414, 768]) {
    await assertFitsViewport(rita, width, 'tools');
  }

  await rita.setViewportSize({ width: 1280, height: 900 });
  await rita.getByRole('button', { name: 'Sign out' }).click();
  await rita.waitForURL(/\/signin\?returnTo=%2Fapp%2Ftools$/);
  await rita.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  const signedOut = await evaluateJson<{ body: { authenticated: boolean } }>(rita, '/api/session');
  assert.equal(signedOut.body.authenticated, false);
  await rita.goto(`${server.baseUrl}/app`);
  await rita.waitForURL(/\/signin\?returnTo=%2Fapp$/);
  await rita.getByRole('link', { name: 'Continue with Google' }).waitFor({ state: 'visible' });

  assert.deepEqual(ritaErrors, []);
  assert.deepEqual(samErrors, []);
  await ritaContext.close();
  await samContext.close();
});

test('request history is visible only to current group members who are parties', async () => {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Quiet usage key', limit: 20, limit_remaining: 16, usage: 4, limit_reset: 'weekly' } },
  });
  const ownerPage = await newPage();
  const ownerErrors = collectPageErrors(ownerPage.page, 'ivy');
  await devSignIn(ownerPage.page, { email: 'ivy.owner@example.test', name: 'Ivy Owner' });
  const groupName = 'Quiet Usage';
  const groupId = await createGroup(ownerPage.page, groupName);
  const mayaInvite = await createInvite(ownerPage.page, 'maya.member@example.test');
  const theoInvite = await createInvite(ownerPage.page, 'theo.third@example.test');

  const mayaPage = await newPage();
  const mayaErrors = collectPageErrors(mayaPage.page, 'maya');
  await devSignIn(mayaPage.page, { email: 'maya.member@example.test', name: 'Maya Member' });
  await mayaPage.page.goto(`${server.baseUrl}${mayaInvite}`);
  await mayaPage.page.getByRole('button', { name: `Join ${groupName}`, exact: true }).click();
  await mayaPage.page.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await mayaPage.page.getByRole('heading', { level: 1, name: groupName }).waitFor({ state: 'visible' });

  const theoPage = await newPage();
  const theoErrors = collectPageErrors(theoPage.page, 'theo');
  await devSignIn(theoPage.page, { email: 'theo.third@example.test', name: 'Theo Third' });
  await theoPage.page.goto(`${server.baseUrl}${theoInvite}`);
  await theoPage.page.getByRole('button', { name: `Join ${groupName}`, exact: true }).click();
  await theoPage.page.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await theoPage.page.getByRole('heading', { level: 1, name: groupName }).waitFor({ state: 'visible' });

  await ownerPage.page.goto(`${server.baseUrl}/app/providers`);
  await ownerPage.page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await chooseOption(ownerPage.page, '#connect-provider', 'OpenRouter');
  await ownerPage.page.locator('#connect-label').fill('Quiet usage key');
  await ownerPage.page.locator('#connect-key').fill('sk-or-v1-quiet-usage-key-1234');
  await ownerPage.page.getByRole('button', { name: 'Verify and connect' }).click();
  await ownerPage.page.getByRole('status').filter({ hasText: /OpenRouter key verified/ }).waitFor({ state: 'visible' });

  const message = 'Release week model budget.';
  const seeded = withDatabase((db) => {
    const user = (email: string) =>
      (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }).id;
    const ownerId = user('ivy.owner@example.test');
    const mayaId = user('maya.member@example.test');
    const connection = db
      .prepare("SELECT id FROM provider_connections WHERE user_id = ? AND status = 'active'")
      .get(ownerId) as { id: string };
    const requestId = 'req_e2e_visibility';
    db.prepare(
      `INSERT INTO requests (id, group_id, requester_id, recipient_id, recipient_connection_id, provider, percent,
        total_allowance_units, requested_units, window_start, window_end, status, message, created_at)
       VALUES (?, ?, ?, ?, ?, 'openrouter', 20, 20000000, 4000000, '2030-01-07T00:00:00.000Z', '2030-01-14T00:00:00.000Z',
         'pending', ?, ?)`,
    ).run(requestId, groupId, mayaId, ownerId, connection.id, message, new Date().toISOString());
    db.prepare(
      `INSERT INTO audit_events (id, group_id, actor_id, action, subject_type, subject_id, metadata_json, created_at)
       VALUES (?, ?, ?, 'request.created', 'request', ?, ?, ?)`,
    ).run(
      'aud_e2e_visibility',
      groupId,
      mayaId,
      requestId,
      JSON.stringify({ provider: 'openrouter', percent: 20 }),
      new Date().toISOString(),
    );
    return { requestId };
  });

  await ownerPage.page.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await ownerPage.page.getByRole('heading', { level: 1, name: groupName }).waitFor({ state: 'visible' });
  await mayaPage.page.reload();
  await mayaPage.page.getByRole('heading', { level: 1, name: groupName }).waitFor({ state: 'visible' });
  await theoPage.page.reload();
  await theoPage.page.getByRole('heading', { level: 1, name: groupName }).waitFor({ state: 'visible' });

  for (const [label, page] of [
    ['owner', ownerPage.page],
    ['requester', mayaPage.page],
  ] as const) {
    await page.locator('section[aria-labelledby="requests-title"]').getByText(message).waitFor({ state: 'visible' });
    const listed = await evaluateJson<{ body: { requests: Array<{ id: string; status: string }> } }>(page, '/api/requests');
    assert.ok(
      listed.body.requests.some((request) => request.id === seeded.requestId && request.status === 'pending'),
      `${label} sees the request as a party`,
    );
  }

  const theoSection = theoPage.page.locator('section[aria-labelledby="requests-title"]');
  await theoSection.getByText('No requests involving you in this group yet.').waitFor({ state: 'visible' });
  assert.equal((await theoSection.innerText()).includes(message), false, 'unrelated members cannot see request content');
  const theoActivity = theoPage.page.locator('section[aria-labelledby="activity-title"]');
  assert.equal((await theoActivity.innerText()).toLowerCase().includes('sent an allowance request'), false);
  await theoPage.page.goto(`${server.baseUrl}/app`);
  await theoPage.page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await theoPage.page.getByText('No requests involving you yet.').waitFor({ state: 'visible' });
  assert.equal((await theoPage.page.locator('body').innerText()).includes(message), false);
  const theoRequests = await evaluateJson<{ body: { requests: unknown[] } }>(theoPage.page, '/api/requests');
  assert.deepEqual(theoRequests.body.requests, []);
  const theoGroupRequests = await evaluateJson<{ body: { requests: unknown[] } }>(
    theoPage.page,
    `/api/groups/${groupId}/requests`,
  );
  assert.deepEqual(theoGroupRequests.body.requests, []);
  const theoGroupDetail = await evaluateJson<{ body: unknown }>(theoPage.page, `/api/groups/${groupId}`);
  assert.equal(JSON.stringify(theoGroupDetail.body).includes(seeded.requestId), false, 'group detail hides unrelated requests');
  assert.equal(JSON.stringify(theoGroupDetail.body).includes('request.created'), false);
  const ownerGroupDetail = await evaluateJson<{ body: { activity: Array<{ action: string; subjectId: string | null }> } }>(
    ownerPage.page,
    `/api/groups/${groupId}`,
  );
  assert.ok(
    ownerGroupDetail.body.activity.some(
      (event) => event.action === 'request.created' && event.subjectId === seeded.requestId,
    ),
    'parties keep request activity',
  );

  await mayaPage.page.getByRole('button', { name: 'Leave group' }).click();
  await mayaPage.page.waitForURL(/\/app$/);
  await mayaPage.page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await mayaPage.page.getByText('No requests involving you yet.').waitFor({ state: 'visible' });
  assert.equal((await mayaPage.page.locator('body').innerText()).includes(message), false);
  const mayaAfterLeave = await evaluateJson<{ body: { requests: unknown[] } }>(mayaPage.page, '/api/requests');
  assert.deepEqual(mayaAfterLeave.body.requests, [], 'members who leave lose their request history');
  const mayaGroupAfterLeave = await evaluateJson<{ status: number }>(mayaPage.page, `/api/groups/${groupId}/requests`);
  assert.equal(mayaGroupAfterLeave.status, 404);
  await mayaPage.page.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await mayaPage.page
    .getByRole('alert')
    .filter({ hasText: 'That group does not exist, or you are not a member.' })
    .waitFor({ state: 'visible' });

  await ownerPage.page.reload();
  await ownerPage.page.getByRole('heading', { level: 1, name: groupName }).waitFor({ state: 'visible' });
  const ownerRequestSection = ownerPage.page.locator('section[aria-labelledby="requests-title"]');
  await ownerRequestSection.getByText(message).waitFor({ state: 'visible' });
  assert.match(await ownerRequestSection.innerText(), /canceled/);
  const ownerRequests = await evaluateJson<{ body: { requests: Array<{ id: string; status: string }> } }>(
    ownerPage.page,
    '/api/requests',
  );
  assert.equal(
    ownerRequests.body.requests.find((request) => request.id === seeded.requestId)?.status,
    'canceled',
    'the remaining party keeps the canceled request in their history',
  );

  assert.deepEqual(ownerErrors, []);
  assert.deepEqual(mayaErrors, []);
  assert.deepEqual(theoErrors, []);
  await ownerPage.context.close();
  await mayaPage.context.close();
  await theoPage.context.close();
});

test('members can leave a shared group and lose access to its group data', async () => {
  const { context, page } = await newPage();
  const errors = collectPageErrors(page, 'leave');
  await devSignIn(page, { email: 'lena.owner@example.test', name: 'Lena Owner' });
  const groupId = await createGroup(page, 'Weekend Crew');
  const invitePath = await createInvite(page, 'milo.member@example.test');

  const member = await newPage();
  const memberErrors = collectPageErrors(member.page, 'milo');
  await devSignIn(member.page, { email: 'milo.member@example.test', name: 'Milo Member' });
  await member.page.goto(`${server.baseUrl}${invitePath}`);
  await member.page.getByRole('button', { name: 'Join Weekend Crew', exact: true }).click();
  await member.page.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await member.page.getByRole('heading', { level: 1, name: 'Weekend Crew' }).waitFor({ state: 'visible' });

  await member.page.getByRole('button', { name: 'Leave group' }).click();
  await member.page.waitForURL(/\/app$/);
  await member.page.getByText('You are not in a group yet.').waitFor({ state: 'visible' });
  const afterLeave = await evaluateJson<{ status: number }>(member.page, `/api/groups/${groupId}`);
  assert.equal(afterLeave.status, 404);

  await page.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await page.getByRole('heading', { level: 1, name: 'Weekend Crew' }).waitFor({ state: 'visible' });
  const ownerView = await page.locator('section[aria-labelledby="members-title"]').innerText();
  assert.ok(ownerView.includes('Lena Owner'));
  assert.equal(ownerView.includes('Milo Member'), false);
  assert.equal(await page.getByRole('button', { name: 'Delete group' }).isVisible(), true);

  assert.deepEqual(errors, []);
  assert.deepEqual(memberErrors, []);
  await context.close();
  await member.context.close();
});
