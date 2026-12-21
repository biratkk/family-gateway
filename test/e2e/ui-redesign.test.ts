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
const ALL_WIDTHS = [...MOBILE_WIDTHS, 900, 1024, 1280];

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
      offenders: offenders.slice(0, 6),
    };
  });
  assert.ok(result.documentWidth <= result.viewport, `${label} document overflows at ${width}px: ${JSON.stringify(result)}`);
  assert.ok(result.bodyWidth <= result.viewport, `${label} body overflows at ${width}px: ${JSON.stringify(result)}`);
  assert.deepEqual(result.offenders, [], `${label} elements overflow at ${width}px: ${result.offenders.join('; ')}`);
}

async function assertTouchTargets(page: Page, label: string): Promise<void> {
  const items = await page.evaluate(() => {
    const selectors = [
      '.site-nav .brand',
      '.site-nav .nav-link',
      '.site-nav .nav-cta',
      '.site-nav .menu-toggle',
      '.site-nav .nav-actions [data-slot="button"]',
      '.site-footer .brand',
      '.site-footer .footer-links a',
    ];
    return Array.from(document.querySelectorAll(selectors.join(',')))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          label: ((element as HTMLElement).innerText || element.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 32),
          selector: element.className,
          width: rect.width,
          height: rect.height,
          visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden',
        };
      })
      .filter((item) => item.visible);
  });
  assert.ok(items.length >= 5, `${label}: expected header and footer touch targets to be measurable, found ${items.length}`);
  for (const item of items) {
    assert.ok(
      item.width >= 44 && item.height >= 44,
      `${label}: ${item.label || item.selector} target is ${Math.round(item.width)}x${Math.round(item.height)}, expected at least 44x44`,
    );
  }
}

async function devSignIn(page: Page, user: { email: string; name: string }): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
}

test('landing redesign keeps the honest gating, real logo, and responsive navigation', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing');
  await page.goto(`${server.baseUrl}/`);

  const heading = page.getByRole('heading', { name: 'Manage AI access for your family' });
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
      docTitleWeight: getComputedStyle(document.querySelector('.doc-title') as HTMLElement).fontWeight,
      navCtaShadow: getComputedStyle(document.querySelector('.nav-cta') as HTMLElement).boxShadow,
      primaryShadow: getComputedStyle(document.querySelector('.hero-actions [data-slot="button"]') as HTMLElement).boxShadow,
      logoSource: logo.getAttribute('src'),
      logoLoaded: logo.complete && logo.naturalWidth > 0,
    };
  });
  assert.equal(design.bodyBackground, design.frameBackground, 'the full-bleed canvas shares one page background with no contrasting outer frame');
  assert.equal(design.frameRadius, 0, 'the full-bleed canvas has no outer frame radius');
  assert.match(design.titleFont, /Inter/, 'Inter 600 headings match the Exploremiam reference direction');
  assert.equal(Number(design.titleWeight), 600, 'landing display headings use Inter weight 600');
  assert.ok(Number(design.docTitleWeight) <= 600, 'document headings stay at 600 or below');
  assert.equal(design.navCtaShadow.includes('inset'), false, 'primary nav CTA has no decorative inset shadow');
  assert.equal(design.primaryShadow.includes('inset'), false, 'primary buttons have no decorative inset shadow');
  assert.equal(design.logoSource, '/brand/family-gateway-mark.png');
  assert.equal(design.logoLoaded, true, 'the supplied Family Gateway mark loads');

  assert.equal(await page.locator('.specimen-grid, .preview-panel').count(), 0, 'the hero status mosaic is replaced');
  const heroLogos = page.locator('.hero-providers img');
  assert.equal(await heroLogos.count(), 2, 'hero shows only Anthropic and OpenAI logos');
  const heroLogoLabels = await heroLogos.evaluateAll((images) =>
    images.map((image) => ({
      alt: image.getAttribute('alt'),
      loaded: (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
    })),
  );
  assert.deepEqual(heroLogoLabels.map((logo) => logo.alt), ['Anthropic', 'OpenAI']);
  for (const logo of heroLogoLabels) assert.equal(logo.loaded, true, `${logo.alt} hero logo is accessible and loaded`);
  const landingText = await page.locator('body').innerText();
  for (const text of ['Start a private group', 'Connect your AI providers', 'See your OpenRouter usage', 'Planned', 'What we offer', 'How does this work?']) {
    assert.ok(landingText.includes(text), `marketing landing keeps positive truthful content: ${text}`);
  }
  for (const negative of ['How sharing could work', 'one request, one provider, one week', 'Sharing is gated', 'Sharing is not switched on.', 'What each provider supports in Family Gateway', 'Sharing not supported', 'Sharing not verified', 'Usage tracking only']) {
    assert.equal(landingText.includes(negative), false, `marketing landing removes repeated negative notice: ${negative}`);
  }
  assert.equal(await page.getByRole('heading', { name: 'What we offer', exact: true }).isVisible(), true);
  assert.equal(await page.getByRole('heading', { name: 'What we offer.', exact: true }).count(), 0, 'short section heading has no trailing period');
  assert.equal(await page.locator('#house-rules, .landing-rule').count(), 0, 'house rules are merged into the offer carousel');

  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    return { className: element.className, outline: getComputedStyle(element).outlineStyle };
  });
  assert.equal(focused.className, 'skip-link');
  assert.notEqual(focused.outline, 'none');
  await assertTouchTargets(page, 'landing desktop 1280');

  for (const width of ALL_WIDTHS) {
    await assertNoOverflow(page, width, 'landing');
    await assertTouchTargets(page, `landing ${width}`);
    const cta = page.getByRole('link', { name: 'Sign in to start a group' });
    assert.equal(await cta.isVisible(), true, `hero CTA is visible at ${width}px`);
    const box = await cta.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `hero CTA fits at ${width}px`);
    assert.ok(box && box.height >= 44, `hero CTA is at least 44px tall at ${width}px`);
    assert.equal(await page.getByRole('link', { name: 'Sign in', exact: true }).first().isVisible(), true);
    if (width < 900) {
      const signInBox = await page.locator('.site-nav .nav-cta').boundingBox();
      const menuBox = await page.locator('.site-nav .menu-toggle').boundingBox();
      assert.ok(signInBox && signInBox.width >= 44 && signInBox.height >= 44, `Sign in control is at least 44px at ${width}px`);
      assert.ok(menuBox && menuBox.width >= 44 && menuBox.height >= 44, `menu control is at least 44px at ${width}px`);
    }
  }

  await page.setViewportSize({ width: 375, height: 900 });
  const landingMenuBox = await page.locator('.site-nav .menu-toggle').boundingBox();
  assert.ok(landingMenuBox && landingMenuBox.width >= 44 && landingMenuBox.height >= 44);
  await page.getByRole('button', { name: 'Open menu' }).click();
  const sheet = page.locator('#site-menu');
  await sheet.waitFor({ state: 'visible' });
  await sheet.getByRole('link', { name: 'How it works' }).click();
  await page.waitForFunction(() => window.location.hash === '#how-it-works');
  const sheetClosed = await page.getByRole('button', { name: 'Open menu' }).getAttribute('aria-expanded');
  assert.equal(sheetClosed, 'false', 'mobile menu closes after navigation');

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('link', { name: 'See what we offer' }).click();
  await page.waitForFunction(() => window.location.hash === '#what-works-today');
  await page.getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});

test('dashboard shows real allowance analytics, updates on refresh, and pages fit every viewport', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'app');
  await devSignIn(page, { email: 'ui.redesign.ada@example.test', name: 'Ada Lovelace' });
  await assertTouchTargets(page, 'dashboard desktop 1280');

  await page.locator('#group-name').fill('Lovelace House');
  await page.getByRole('button', { name: 'Create private group' }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  const groupUrl = page.url();
  await page.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
  const groupBody = await page.locator('body').innerText();
  assert.ok(groupBody.includes('Sharing readiness'), 'group page keeps the read-only readiness view');
  assert.ok(
    groupBody.includes('Requests are visible only to current members who sent or received them.'),
    'group page keeps the request visibility disclosure',
  );
  const readiness = page.getByTestId('sharing-readiness');
  assert.equal(await readiness.evaluate((element) => element.tagName), 'SECTION', 'readiness view is a labelled region, not a generic div');
  await page.getByRole('region', { name: 'Sharing readiness' }).waitFor({ state: 'visible' });
  assert.equal(await readiness.getByRole('article').count(), 3);
  assert.equal(await page.locator('section[aria-labelledby="requests-title"]').locator('input, textarea, select').count(), 0);

  const inviteSection = page.locator('section[aria-labelledby="invite-title"]');
  await inviteSection.locator('#invite-email').fill('grace.redesign@example.test');
  await inviteSection.getByRole('button', { name: 'Create invitation' }).click();
  await inviteSection.getByText('Invitation link for grace.redesign@example.test').waitFor({ state: 'visible' });
  const inviteUrl = await inviteSection.locator('#invite-link').inputValue();
  assert.match(inviteUrl, /\/invite\//);
  inviteUrlForSecondRun = inviteUrl;

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await page.locator('#connect-label').fill('Household key');
  await page.locator('#connect-key').fill('sk-or-v1-redesign-household-key-1234');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.getByRole('status').filter({ hasText: /OpenRouter key verified and saved encrypted at rest/ }).waitFor({ state: 'visible' });
  await page.locator('article.ledger-row').filter({ hasText: 'Household key' }).waitFor({ state: 'visible' });
  const providerDisclosure = await page.locator('.provider-disclosure').innerText();
  for (const expected of [
    'Key and disconnect notes',
    'Provider keys are verified before saving, encrypted at rest, and never returned by the API or written to logs.',
    'database logs, old row versions, replicas, backups, and filesystem snapshots may retain older copies until they expire.',
    'Reset times estimated from the key’s reset cadence are labelled as estimates',
    'labelled as calculated',
    'missing spend stays unknown instead of becoming zero',
  ]) {
    assert.ok(providerDisclosure.includes(expected), `provider page preserves disclosure: ${expected}`);
  }
  assert.equal(providerDisclosure.includes('SQLite WAL cleanup'), false);
  const providerDocLinks = page.locator('.provider-entry a[aria-label$="(opens in a new tab)"]');
  assert.equal(await providerDocLinks.count(), 3);
  for (const link of await providerDocLinks.all()) {
    const box = await link.boundingBox();
    assert.ok(box && box.height >= 44, 'provider docs link on the providers page is at least 44px tall');
  }

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const overview = page.getByRole('region', { name: 'Usage overview' });
  await overview.waitFor({ state: 'visible' });
  const atAGlance = page.getByRole('region', { name: 'At a glance' });
  await atAGlance.waitFor({ state: 'visible' });
  assert.equal(await page.locator('.stat-stack').evaluate((element) => element.tagName), 'SECTION', 'stat cards sit in a named region, not an aria-labelled div');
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
  assert.match(gatingText, /Family Gateway has no verified provider-supported member-sharing mechanism for any launch provider/);
  assert.equal(
    gatingText.includes('No launch provider has verified that allowance sharing between accounts is allowed'),
    false,
  );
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

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Household key', limit: 10, limit_remaining: 0, usage: 15, limit_reset: 'daily' } },
  });
  await page.getByRole('button', { name: 'Refresh Household key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Household key\./ }).waitFor({ state: 'visible' });
  await overview.getByText('150% of reported limit used').waitFor({ state: 'visible' });
  const overLimitText = await overview.innerText();
  assert.equal(overLimitText.includes('100% of reported limit used'), false, 'raw over-limit percentage is not clamped in text');
  assert.match(overLimitText, /\$0\.00/);
  assert.match(overLimitText, /Used \$15\.00/);
  assert.match(overLimitText, /Reported limit \$10\.00/);
  await overview.getByRole('img', { name: '$15.00 used of $10.00 reported limit' }).waitFor({ state: 'visible' });
  const fillOver = await overview.locator('.allowance-meter__fill').evaluate((element) => (element as HTMLElement).style.width);
  assert.equal(fillOver, '100%', 'visual bar is clamped to full while raw percentage stays 150%');

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Zero limit key', limit: 0, limit_remaining: 0, usage: 0, limit_reset: 'weekly' } },
  });
  await page.locator('#connect-label').fill('Zero limit key');
  await page.locator('#connect-key').fill('sk-or-v1-redesign-zero-limit-key-5678');
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.getByRole('status').filter({ hasText: /OpenRouter key verified and saved encrypted at rest/ }).waitFor({ state: 'visible' });
  const zeroLimitCard = page.locator('article.ledger-row').filter({ hasText: 'Zero limit key' });
  await zeroLimitCard.waitFor({ state: 'visible' });
  const zeroLimitText = await zeroLimitCard.innerText();
  for (const expected of ['Provider-reported limit', 'Limit: $0.00', 'Used: $0.00', 'Remaining: $0.00']) {
    assert.ok(zeroLimitText.includes(expected), `zero-limit provider card includes ${expected}: ${zeroLimitText}`);
  }
  assert.equal(await zeroLimitCard.locator('.usage-meter').count(), 0, 'a zero limit renders no usage meter');
  assert.equal((await page.content()).includes('Infinity'), false, 'zero limit never produces Infinity');
  assert.equal((await page.content()).includes('NaN'), false, 'zero limit never produces NaN');

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await overview.waitFor({ state: 'visible' });
  assert.equal(await statValue('Active connections'), '2');
  assert.match(await overview.innerText(), /150% of reported limit used/);
  assert.equal((await overview.innerText()).includes('Zero limit key'), false, 'a zero-limit connection is not charted');
  const zeroDashboardCard = page.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Zero limit key' });
  assert.equal(await zeroDashboardCard.locator('.usage-meter').count(), 0);
  assert.equal((await page.content()).includes('Infinity'), false);
  assert.equal((await page.content()).includes('NaN'), false);

  await page.setViewportSize({ width: 375, height: 900 });
  const appMenuBox = await page.locator('.site-nav .menu-toggle').boundingBox();
  const signOutBox = await page.getByRole('button', { name: 'Sign out' }).boundingBox();
  assert.ok(appMenuBox && appMenuBox.width >= 44 && appMenuBox.height >= 44, 'dashboard menu control is at least 44px');
  assert.ok(signOutBox && signOutBox.width >= 44 && signOutBox.height >= 44, 'dashboard Sign out control is at least 44px');
  await page.getByRole('button', { name: 'Open menu' }).click();
  const appSheet = page.locator('#app-menu');
  await appSheet.waitFor({ state: 'visible' });
  assert.match(await appSheet.innerText(), /Signed in as Ada Lovelace/);
  await appSheet.getByRole('link', { name: 'Providers' }).click();
  await page.waitForURL(/\/app\/providers$/);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#app-menu').count(), 0, 'mobile dashboard menu closes after navigation');

  for (const width of ALL_WIDTHS) {
    await page.goto(`${server.baseUrl}/app/providers`);
    await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
    await assertNoOverflow(page, width, 'providers');
    const connectionText = await page.locator('article.ledger-row').filter({ hasText: 'Household key' }).innerText();
    assert.ok(connectionText.includes('Remaining: $0.00'));
    assert.ok(connectionText.includes('Used: $15.00'));
    assert.equal(await page.locator('article.ledger-row').filter({ hasText: 'Zero limit key' }).locator('.usage-meter').count(), 0);

    await page.goto(groupUrl);
    await page.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
    await assertNoOverflow(page, width, 'group');

    await page.goto(`${server.baseUrl}/app/tools`);
    await page.getByRole('heading', { name: 'Coding tools' }).waitFor({ state: 'visible' });
    const toolsText = await page.locator('body').innerText();
    for (const expected of [
      'The OpenCode pilot is disabled by default.',
      'It needs explicit operator opt-in on SQLite, is unavailable on PostgreSQL, and never enables allowance sharing.',
      'OpenCode is an opt-in experimental pilot, off by default and unavailable on PostgreSQL, that uses only your own active OpenRouter connection.',
      'T3Code stays unavailable until it has its own revocable gateway credential and a verified route.',
      'Pi stays unavailable until its integration and provider checks exist.',
      'OpenCode pilot disclosures',
      'The configured output cap is a request parameter, not a spending limit or bill guarantee.',
      'fails closed on PostgreSQL deployments.',
    ]) {
      assert.ok(toolsText.includes(expected), `tools page explains pilot and limits: ${expected}`);
    }
    assert.equal(await page.locator('input, textarea, select').count(), 0, 'disabled pilot page offers no credential form');
    await assertNoOverflow(page, width, 'tools');

    await page.goto(`${server.baseUrl}/app`);
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
    await assertNoOverflow(page, width, 'dashboard');
    await assertTouchTargets(page, `dashboard ${width}`);
    if (width < 900) {
      const menuBox = await page.locator('.site-nav .menu-toggle').boundingBox();
      const signOutControl = await page.getByRole('button', { name: 'Sign out' }).boundingBox();
      assert.ok(menuBox && menuBox.width >= 44 && menuBox.height >= 44, `dashboard menu control is at least 44px at ${width}px`);
      assert.ok(signOutControl && signOutControl.width >= 44 && signOutControl.height >= 44, `dashboard Sign out control is at least 44px at ${width}px`);
    }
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
  await page.getByRole('heading', { name: 'Join Lovelace House' }).waitFor({ state: 'visible' });
  const panel = page.locator('.form-panel');
  await panel.waitFor({ state: 'visible' });
  assert.match(await panel.innerText(), /Awaiting response/);
  for (const width of ALL_WIDTHS) await assertNoOverflow(page, width, 'invite');

  await page.setViewportSize({ width: 320, height: 900 });
  await page.getByRole('link', { name: 'Sign in to accept' }).click();
  await page.waitForURL(/\/signin\?returnTo=/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  for (const width of ALL_WIDTHS) await assertNoOverflow(page, width, 'signin');

  await page.locator('#dev-email').fill('grace.redesign@example.test');
  await page.locator('#dev-name').fill('Grace Hopper');
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/invite\//);
  await page.getByRole('heading', { name: 'Join Lovelace House' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Join Lovelace House', exact: true }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Lovelace House' }).waitFor({ state: 'visible' });
  assert.match(await page.locator('section[aria-labelledby="members-title"]').innerText(), /Grace Hopper/);
  await assertNoOverflow(page, 320, 'joined group');

  await page.goto(`${server.baseUrl}/not-a-real-route`);
  await page.getByRole('heading', { name: 'That page was not found', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.getByText('That page was not found.', { exact: true }).count(), 0, 'not-found headline has no trailing period');
  await assertNoOverflow(page, 375, 'not found');

  assert.deepEqual(errors, []);
  await signedOut.close();
});

