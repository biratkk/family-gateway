import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockUpstream, type MockUpstream } from '../helpers/mock-upstream.ts';

let browser: Browser;
let server: RunningServer;
let upstream: MockUpstream;
let inviteUrlForSecondRun = '';

const MOBILE_WIDTHS = [320, 375, 414, 768];
const ALL_WIDTHS = [...MOBILE_WIDTHS, 1280];

before(async () => {
  upstream = await startMockUpstream();
  server = await startE2EServer({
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
  await upstream?.close();
});

function collectPageErrors(page: Page, label: string): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of [45]\d\d\b/.test(message.text())) return;
    errors.push(`${label} console: ${message.text()}`);
  });
  return errors;
}

async function assertNoOverflow(page: Page, width: number, label: string): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(80);
  const result = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll('body *'))) {
      if (element.closest('.sr-only, .skip-link')) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (element.closest('pre')) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      if (rect.right > viewport + 1 || rect.left < -1) {
        const name = `${element.tagName.toLowerCase()}.${String(element.className).replace(/\s+/g, '.').slice(0, 48)}`;
        offenders.push(`${name}[${Math.round(rect.left)},${Math.round(rect.right)}]`);
      }
    }
    return {
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewport,
      offenders: offenders.slice(0, 6),
    };
  });
  assert.ok(result.documentWidth <= result.viewport, `${label} document overflows at ${width}px: ${JSON.stringify(result)}`);
  assert.ok(result.bodyWidth <= result.viewport, `${label} body overflows at ${width}px: ${JSON.stringify(result)}`);
  assert.deepEqual(result.offenders, [], `${label} elements overflow at ${width}px: ${result.offenders.join('; ')}`);
}

async function devSignIn(page: Page, user: { email: string; name: string }): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: /Your ledger,/ }).waitFor({ state: 'visible' });
}

test('landing redesign keeps the honest gating, real logo, and responsive navigation', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing');
  await page.goto(`${server.baseUrl}/`);

  const heading = page.getByRole('heading', { name: /Share the AI usage you don’t need\./ });
  await heading.waitFor({ state: 'visible' });
  const design = await page.evaluate(() => {
    const frame = document.querySelector('.app-frame') as HTMLElement;
    const title = document.querySelector('.hero-title') as HTMLElement;
    const logo = document.querySelector('.brand-mark') as HTMLImageElement;
    const frameStyle = getComputedStyle(frame);
    const titleStyle = getComputedStyle(title);
    return {
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      frameBackground: frameStyle.backgroundColor,
      frameRadius: parseFloat(frameStyle.borderTopLeftRadius),
      titleFont: titleStyle.fontFamily,
      titleWeight: titleStyle.fontWeight,
      logoSource: logo.getAttribute('src'),
      logoLoaded: logo.complete && logo.naturalWidth > 0,
    };
  });
  assert.notEqual(design.bodyBackground, design.frameBackground, 'the canvas sits on a distinct light grey outer background');
  assert.ok(design.frameRadius >= 20, 'the dashboard canvas has clearly rounded corners');
  assert.match(design.titleFont, /Manrope/, 'the display sans is used for headings');
  assert.ok(Number(design.titleWeight) >= 700, 'headings carry strong display weight');
  assert.equal(design.logoSource, '/brand/family-gateway-mark.png');
  assert.equal(design.logoLoaded, true, 'the supplied Family Gateway mark loads');

  const preview = page.getByLabel('Sharing readiness preview');
  await preview.waitFor({ state: 'visible' });
  for (const text of ['Anthropic', 'OpenAI', 'OpenRouter', 'Sharing not supported', 'Sharing not verified', 'Usage tracking only']) {
    assert.ok((await preview.innerText()).includes(text), `hero preview keeps real provider status: ${text}`);
  }
  assert.ok((await page.locator('body').innerText()).includes('Sharing is gated'));

  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    return { className: element.className, outline: getComputedStyle(element).outlineStyle };
  });
  assert.equal(focused.className, 'skip-link');
  assert.notEqual(focused.outline, 'none');

  for (const width of ALL_WIDTHS) {
    await assertNoOverflow(page, width, 'landing');
    const cta = page.getByRole('link', { name: 'Sign in to start a group' });
    assert.equal(await cta.isVisible(), true, `hero CTA is visible at ${width}px`);
    const box = await cta.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `hero CTA fits at ${width}px`);
    assert.ok(box && box.height >= 44, `hero CTA is at least 44px tall at ${width}px`);
    assert.equal(await page.getByRole('link', { name: 'Sign in', exact: true }).first().isVisible(), true);
  }

  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  const sheet = page.locator('#site-menu');
  await sheet.waitFor({ state: 'visible' });
  await sheet.getByRole('link', { name: 'Provider status' }).click();
  await page.waitForFunction(() => window.location.hash === '#provider-status');
  const sheetClosed = await page.getByRole('button', { name: 'Open menu' }).getAttribute('aria-expanded');
  assert.equal(sheetClosed, 'false', 'mobile menu closes after navigation');

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('link', { name: 'Read the provider ledger' }).click();
  await page.waitForFunction(() => window.location.hash === '#provider-status');
  await page.getByRole('heading', { name: 'What each provider allows today.' }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});

test('dashboard shows real allowance analytics, updates on refresh, and pages fit every viewport', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'app');
  await devSignIn(page, { email: 'ui.redesign.ada@example.test', name: 'Ada Lovelace' });

  await page.locator('#group-name').fill('Lovelace House');
  await page.getByRole('button', { name: 'Create private group' }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  const groupUrl = page.url();
  await page.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
  const groupBody = await page.locator('body').innerText();
  assert.ok(groupBody.includes('Sharing readiness'), 'group page keeps the read-only readiness view');
  assert.equal(await page.locator('section[aria-labelledby="requests-title"]').locator('input, textarea, select').count(), 0);

  const inviteSection = page.locator('section[aria-labelledby="invite-title"]');
  await inviteSection.locator('#invite-email').fill('grace.redesign@example.test');
  await inviteSection.getByRole('button', { name: 'Create invitation' }).click();
  await inviteSection.getByText('Invitation link for grace.redesign@example.test').waitFor({ state: 'visible' });
  const inviteUrl = await inviteSection.locator('#invite-link').inputValue();
  assert.match(inviteUrl, /\/invite\//);
  inviteUrlForSecondRun = inviteUrl;

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections.' }).waitFor({ state: 'visible' });
  await page.locator('#connect-label').fill('Household key');
  await page.locator('#connect-key').fill('sk-or-v1-redesign-household-key-1234');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.getByRole('status').filter({ hasText: /OpenRouter key verified and saved encrypted at rest/ }).waitFor({ state: 'visible' });
  await page.locator('article.ledger-row').filter({ hasText: 'Household key' }).waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: /Your ledger, Ada\./ }).waitFor({ state: 'visible' });
  const overview = page.locator('section[aria-label="Ledger overview"]');
  await overview.waitFor({ state: 'visible' });
  assert.match(await overview.innerText(), /Allowance overview/);
  assert.match(await overview.innerText(), /OpenRouter · Household key/);
  assert.match(await overview.innerText(), /\$15\.00/);
  assert.match(await overview.innerText(), /remaining/);
  assert.match(await overview.innerText(), /25% of reported limit used/);
  assert.match(await overview.innerText(), /Used \$5\.00/);
  assert.match(await overview.innerText(), /Reported limit \$20\.00/);
  await overview.getByRole('img', { name: '$5.00 used of $20.00 reported limit' }).waitFor({ state: 'visible' });
  const fillOne = await overview.locator('.allowance-meter__fill').evaluate((element) => (element as HTMLElement).style.width);
  assert.equal(fillOne, '25%');

  const statValue = async (label: string) =>
    (await page.locator('.stat-card').filter({ hasText: label }).locator('.stat-card__figure').innerText()).trim();
  assert.equal(await statValue('Active connections'), '1');
  assert.equal(await statValue('Groups'), '1');
  assert.equal(await statValue('Pending requests'), '0');

  const gatingText = await page.locator('.alert--warn').first().innerText();
  assert.match(gatingText, /Sharing is off for now\./);
  assert.match(gatingText, /No balances change/);

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Household key', limit: 10, limit_remaining: 4, usage: 6, limit_reset: 'daily' } },
  });
  await page.getByRole('button', { name: 'Refresh Household key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Household key\./ }).waitFor({ state: 'visible' });
  await overview.getByText('60% of reported limit used').waitFor({ state: 'visible' });
  assert.match(await overview.innerText(), /\$4\.00/);
  await overview.getByRole('img', { name: '$6.00 used of $10.00 reported limit' }).waitFor({ state: 'visible' });
  const fillTwo = await overview.locator('.allowance-meter__fill').evaluate((element) => (element as HTMLElement).style.width);
  assert.equal(fillTwo, '60%');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  const appSheet = page.locator('#app-menu');
  await appSheet.waitFor({ state: 'visible' });
  assert.match(await appSheet.innerText(), /Signed in as Ada Lovelace/);
  await appSheet.getByRole('link', { name: 'Providers' }).click();
  await page.waitForURL(/\/app\/providers$/);
  await page.getByRole('heading', { name: 'Provider connections.' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#app-menu').count(), 0, 'mobile dashboard menu closes after navigation');

  for (const width of ALL_WIDTHS) {
    await page.goto(`${server.baseUrl}/app/providers`);
    await page.getByRole('heading', { name: 'Provider connections.' }).waitFor({ state: 'visible' });
    await assertNoOverflow(page, width, 'providers');
    const connectionText = await page.locator('article.ledger-row').filter({ hasText: 'Household key' }).innerText();
    assert.ok(connectionText.includes('Remaining: $4.00'));
    assert.ok(connectionText.includes('Used: $6.00'));

    await page.goto(groupUrl);
    await page.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
    await assertNoOverflow(page, width, 'group');

    await page.goto(`${server.baseUrl}/app/tools`);
    await page.getByRole('heading', { name: 'Coding tools.' }).waitFor({ state: 'visible' });
    await assertNoOverflow(page, width, 'tools');

    await page.goto(`${server.baseUrl}/app`);
    await page.getByRole('heading', { name: /Your ledger, Ada\./ }).waitFor({ state: 'visible' });
    await assertNoOverflow(page, width, 'dashboard');
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('invitation and auth screens keep the system on mobile and complete the join flow', async () => {
  const signedOut = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await signedOut.newPage();
  const errors = collectPageErrors(page, 'invite');
  assert.ok(inviteUrlForSecondRun, 'the dashboard flow test creates an invitation link first');
  await page.goto(inviteUrlForSecondRun);
  await page.getByRole('heading', { name: 'Join Lovelace House.' }).waitFor({ state: 'visible' });
  const panel = page.locator('.form-panel');
  await panel.waitFor({ state: 'visible' });
  assert.match(await panel.innerText(), /Awaiting response/);
  for (const width of ALL_WIDTHS) await assertNoOverflow(page, width, 'invite');

  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('link', { name: 'Sign in to accept' }).click();
  await page.waitForURL(/\/signin\?returnTo=/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway.' }).waitFor({ state: 'visible' });
  for (const width of ALL_WIDTHS) await assertNoOverflow(page, width, 'signin');

  await page.locator('#dev-email').fill('grace.redesign@example.test');
  await page.locator('#dev-name').fill('Grace Hopper');
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/invite\//);
  await page.getByRole('heading', { name: 'Join Lovelace House.' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Join Lovelace House', exact: true }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
  assert.match(await page.locator('section[aria-labelledby="members-title"]').innerText(), /Grace Hopper/);
  await assertNoOverflow(page, 320, 'joined group');

  await page.goto(`${server.baseUrl}/not-a-real-route`);
  await page.getByRole('heading', { name: 'That page is not in the ledger.' }).waitFor({ state: 'visible' });
  await assertNoOverflow(page, 375, 'not found');

  assert.deepEqual(errors, []);
  await signedOut.close();
});

