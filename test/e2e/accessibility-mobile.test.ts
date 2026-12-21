import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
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

interface ExpectedHttpError {
  status: number;
  urlIncludes: string;
}

function collectPageErrors(page: Page, label: string, expectedHttpErrors: ExpectedHttpError[] = []): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const httpMatch = text.match(/^Failed to load resource: the server responded with a status of (\d{3})\b/);
    if (httpMatch) {
      const status = Number(httpMatch[1]);
      const url = message.location().url ?? '';
      if (expectedHttpErrors.some((expected) => expected.status === status && url.includes(expected.urlIncludes))) {
        return;
      }
    }
    errors.push(`${label} console: ${text}`);
  });
  return errors;
}

function mockOpenRouterUsage(label: string) {
  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label, limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } },
  });
}

async function tabTo(page: Page, target: Locator, label: string): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await page.keyboard.press('Tab');
    if (await target.evaluate((element) => element === document.activeElement)) return;
  }
  throw new Error(`Could not reach ${label} with the keyboard.`);
}

async function assertFocusIndicator(page: Page, label: string): Promise<void> {
  await page.waitForTimeout(220);
  const style = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element) return null;
    const computed = getComputedStyle(element);
    const outlineVisible = computed.outlineStyle !== 'none' && parseFloat(computed.outlineWidth) > 0;
    const shadowVisible = computed.boxShadow.split(/,(?![^(]*\))/).some((part) => {
      if (/rgba\(0, 0, 0, 0\)|oklab\(0 0 0 \/ 0\)|transparent/.test(part)) return false;
      const pixels = part.match(/-?\d+(?:\.\d+)?px/g) ?? [];
      const spread = parseFloat(pixels[pixels.length - 1] ?? '0');
      return spread > 0;
    });
    return {
      tag: element.tagName.toLowerCase(),
      name: (element.innerText || element.getAttribute('aria-label') || element.id || '').trim().slice(0, 40),
      outline: computed.outline,
      boxShadow: computed.boxShadow,
      visible: outlineVisible || shadowVisible,
    };
  });
  assert.ok(style, `${label}: an element should have keyboard focus`);
  assert.ok(
    style?.visible,
    `${label}: focused ${style?.tag} "${style?.name}" needs a visible outline or ring (outline: ${style?.outline}; shadow: ${style?.boxShadow})`,
  );
}

async function assertNamedControls(page: Page, label: string): Promise<void> {
  const result = await page.evaluate(() => {
    const visible = (element: Element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        rect.width > 1 &&
        rect.height > 1 &&
        !element.closest('[aria-hidden="true"]')
      );
    };
    const controls = Array.from(
      document.querySelectorAll('a[href], button, input:not([type="hidden"]), textarea, select, [role="combobox"]'),
    ).filter(visible);
    const unnamed: string[] = [];
    for (const element of controls) {
      const html = element as HTMLElement;
      let name = (html.getAttribute('aria-label') ?? '').trim();
      const labelledBy = html.getAttribute('aria-labelledby');
      if (!name && labelledBy) {
        name = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' ')
          .trim();
      }
      if (!name && html.id) {
        const labels = Array.from(document.querySelectorAll(`label[for="${CSS.escape(html.id)}"]`));
        name = labels.map((item) => item.textContent ?? '').join(' ').trim();
      }
      if (!name) name = (html.innerText || html.getAttribute('title') || '').trim();
      if (!name) {
        unnamed.push(`${html.tagName.toLowerCase()}${html.id ? `#${html.id}` : ''}:${html.outerHTML.slice(0, 80)}`);
      }
    }
    const ids = Array.from(document.querySelectorAll('[id]')).map((element) => element.id);
    const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);
    return { controls: controls.length, unnamed, duplicateIds };
  });
  assert.ok(result.controls > 0, `${label}: expected interactive controls to audit`);
  assert.deepEqual(result.unnamed, [], `${label}: controls without accessible names`);
  assert.deepEqual(result.duplicateIds, [], `${label}: duplicate ids`);
}

async function assertFitsWidths(page: Page, label: string, widths: number[]): Promise<void> {
  const original = page.viewportSize();
  for (const width of widths) {
    await page.setViewportSize({ width, height: original?.height ?? 844 });
    await page.waitForTimeout(80);
    const overflow = await page.evaluate(() => {
      const viewport = document.documentElement.clientWidth;
      const offenders: string[] = [];
      for (const element of Array.from(document.querySelectorAll('body *'))) {
        if (element.closest('.sr-only, .skip-link, pre')) continue;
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
          const name = `${element.tagName.toLowerCase()}.${String((element as HTMLElement).className).replace(/\s+/g, '.').slice(0, 40)}`;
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
    assert.ok(
      overflow.documentWidth <= overflow.viewport,
      `${label} overflows at ${width}px: ${JSON.stringify(overflow)}`,
    );
    assert.ok(overflow.bodyWidth <= overflow.viewport, `${label} body overflows at ${width}px: ${JSON.stringify(overflow)}`);
    assert.deepEqual(overflow.offenders, [], `${label} elements overflow at ${width}px: ${overflow.offenders.join('; ')}`);
  }
  if (original) await page.setViewportSize(original);
}

async function assertTouchTargets(page: Page, selectors: string[], label: string): Promise<void> {
  const items = await page.evaluate((selectorList) => {
    return Array.from(document.querySelectorAll(selectorList.join(',')))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          name: ((element as HTMLElement).innerText || element.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 36),
          className: String((element as HTMLElement).className),
          width: rect.width,
          height: rect.height,
          visible:
            rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && !element.closest('[aria-hidden="true"]'),
        };
      })
      .filter((item) => item.visible);
  }, selectors);
  assert.ok(items.length > 0, `${label}: expected visible touch targets for ${selectors.join(', ')}`);
  for (const item of items) {
    assert.ok(
      item.width >= 44 && item.height >= 44,
      `${label}: "${item.name || item.className}" is ${Math.round(item.width)}x${Math.round(item.height)}, expected at least 44x44`,
    );
  }
}

async function assertControlSize(page: Page, target: Locator, label: string): Promise<void> {
  const box = await target.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44, `${label} should be at least 44x44, got ${JSON.stringify(box)}`);
}

async function assertRouteLayout(page: Page, label: string): Promise<void> {
  const layout = await page.evaluate(() => {
    const header = document.querySelector('.site-nav')?.getBoundingClientRect();
    const heading = document.querySelector('#main h1')?.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      viewportHeight: window.innerHeight,
      header: header ? { top: header.top, bottom: header.bottom, height: header.height } : null,
      heading: heading ? { top: heading.top, bottom: heading.bottom, height: heading.height } : null,
    };
  });
  assert.ok(layout.scrollY <= 1, `${label}: route change should return to the top (scrollY ${layout.scrollY})`);
  assert.ok(layout.header && layout.header.height > 0, `${label}: header should be rendered`);
  assert.ok(
    layout.header.top >= -1 && layout.header.bottom > 0 && layout.header.bottom <= layout.viewportHeight,
    `${label}: header should stay visible at the top of the viewport (${JSON.stringify(layout.header)})`,
  );
  assert.ok(layout.heading && layout.heading.height > 0, `${label}: page heading should be rendered`);
  assert.ok(
    layout.heading.top >= layout.header.bottom - 1,
    `${label}: page heading should sit below the header, not scrolled above it (${JSON.stringify({ header: layout.header, heading: layout.heading })})`,
  );
  assert.ok(
    layout.heading.bottom <= layout.viewportHeight,
    `${label}: page heading should be inside the viewport (${JSON.stringify(layout.heading)})`,
  );
}

async function assertFocusInViewport(page: Page, label: string): Promise<void> {
  const focus = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return {
      tag: element.tagName.toLowerCase(),
      id: element.id,
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      width: rect.width,
      height: rect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  assert.ok(focus, `${label}: focus should exist`);
  assert.ok(
    focus.width > 0 &&
      focus.height > 0 &&
      focus.bottom > 0 &&
      focus.top < focus.viewportHeight &&
      focus.right > 0 &&
      focus.left < focus.viewportWidth,
    `${label}: focused ${focus.tag}${focus.id ? `#${focus.id}` : ''} should be in the viewport (${JSON.stringify(focus)})`,
  );
}

async function tabIntoContent(page: Page, label: string, expectedText?: string): Promise<void> {
  await page.keyboard.press('Tab');
  const result = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return null;
    const rect = active.getBoundingClientRect();
    return {
      tag: active.tagName.toLowerCase(),
      text: (active.innerText || active.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' '),
      inMain: Boolean(active.closest('#main')),
      top: rect.top,
      bottom: rect.bottom,
      viewportHeight: window.innerHeight,
    };
  });
  assert.ok(result, `${label}: next Tab should focus an element`);
  assert.equal(result.inMain, true, `${label}: next Tab should enter main content, got ${JSON.stringify(result)}`);
  assert.ok(
    result.bottom > result.top && result.top < result.viewportHeight && result.bottom > 0,
    `${label}: next Tab target should be in the viewport (${JSON.stringify(result)})`,
  );
  if (expectedText) assert.equal(result.text, expectedText, `${label}: next Tab should reach ${expectedText}`);
}

async function assertHashTargetInView(page: Page, targetId: string, label: string): Promise<void> {
  const layout = await page.evaluate((id) => {
    const section = document.getElementById(id);
    const heading = section?.querySelector('h1, h2, h3') ?? null;
    if (!section || !heading) return null;
    const sectionRect = section.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    return {
      scrollY: window.scrollY,
      viewportHeight: window.innerHeight,
      sectionTop: sectionRect.top,
      headingTop: headingRect.top,
      headingBottom: headingRect.bottom,
      headingHeight: headingRect.height,
    };
  }, targetId);
  assert.ok(layout, `${label}: target section and heading should exist`);
  assert.ok(layout.scrollY > 0, `${label}: page should scroll to the hash target`);
  assert.ok(
    layout.sectionTop >= -1 && layout.sectionTop <= 4,
    `${label}: hash target section should align with the top of the viewport after the menu closes (top ${layout.sectionTop})`,
  );
  assert.ok(layout.headingHeight > 0, `${label}: target heading should be rendered`);
  assert.ok(
    layout.headingTop >= Math.max(layout.sectionTop, 0) - 1 && layout.headingBottom <= layout.viewportHeight,
    `${label}: target heading should be fully visible in the viewport (${JSON.stringify(layout)})`,
  );
}

test('keyboard-only flow signs in with Google, creates a group, invites a member, and connects a provider', async () => {
  mockOpenRouterUsage('Keyboard key');
  oidc.user = {
    sub: 'a11y-keyboard-ada',
    email: 'a11y.keyboard.ada@example.test',
    email_verified: true,
    name: 'Ada Keyboard',
  };

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'keyboard');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'Share the AI usage you don’t need' }).waitFor({ state: 'visible' });
  assert.equal(await page.title(), 'Private AI allowance workspace · Family Gateway');
  await assertNamedControls(page, 'landing');

  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'skip-link');
  await assertFocusIndicator(page, 'skip link');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  await page.keyboard.press('Tab');
  const afterSkip = await page.evaluate(() => (document.activeElement as HTMLElement).innerText.trim());
  assert.equal(afterSkip, 'Sign in to start a group', 'skip link moves the next Tab stop into the page content');

  const footer = page.locator('.site-footer');
  const footerOverview = footer.getByRole('link', { name: 'Overview', exact: true });
  await tabTo(page, footerOverview, 'footer Overview link');
  await assertFocusIndicator(page, 'footer Overview link');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  await assertRouteLayout(page, 'footer same-route navigation');
  await assertFocusInViewport(page, 'footer same-route navigation');
  await tabIntoContent(page, 'footer same-route navigation', 'Sign in to start a group');

  const footerSignIn = footer.getByRole('link', { name: 'Sign in', exact: true });
  await tabTo(page, footerSignIn, 'footer Sign in link');
  await assertFocusIndicator(page, 'footer Sign in link');
  await Promise.all([page.waitForURL(/\/signin$/), page.keyboard.press('Enter')]);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(await page.title(), 'Sign in · Family Gateway');
  await assertRouteLayout(page, 'sign in route');
  await assertFocusInViewport(page, 'sign in route');
  await assertNamedControls(page, 'sign in');
  await tabIntoContent(page, 'sign in route', 'Continue with Google');

  const googleLink = page.getByRole('link', { name: 'Continue with Google', exact: true });
  await assertFocusIndicator(page, 'Continue with Google link');
  await Promise.all([page.waitForURL(/\/app$/), page.keyboard.press('Enter')]);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await page.getByTestId('nav-user').waitFor({ state: 'visible' });
  assert.match(await page.getByTestId('nav-user').innerText(), /Ada Keyboard/);
  assert.equal(await page.title(), 'Overview · Family Gateway');
  assert.equal(oidc.authorizeRequests.length, 1);
  await assertNamedControls(page, 'dashboard');
  await assertFitsWidths(page, 'dashboard', [320, 375, 414, 1280]);

  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'main');

  const groupName = page.locator('#group-name');
  await tabTo(page, groupName, 'new group name');
  await assertFocusIndicator(page, 'group name input');
  await page.keyboard.press('Enter');
  const groupError = page.getByRole('alert').filter({ hasText: 'Give the group a name of at least 2 characters.' });
  await groupError.waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'group-name');
  assert.equal(await groupName.getAttribute('aria-invalid'), 'true');
  assert.match((await groupName.getAttribute('aria-describedby')) ?? '', /group-name-error/);
  await page.keyboard.type('Keyboard House');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Keyboard House' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(await page.title(), 'Keyboard House · Family Gateway');
  await assertRouteLayout(page, 'group route');
  await assertNamedControls(page, 'group');

  const firstReadiness = page.getByTestId('sharing-readiness').getByRole('article').first();
  await tabTo(page, firstReadiness, 'first sharing readiness card');
  await assertFocusIndicator(page, 'sharing readiness card');

  const inviteEmail = page.locator('#invite-email');
  await tabTo(page, inviteEmail, 'invite email');
  await assertFocusIndicator(page, 'invite email input');
  await page.keyboard.press('Enter');
  const inviteError = page.getByRole('alert').filter({ hasText: 'Enter an email address to invite.' });
  await inviteError.waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'invite-email');
  assert.equal(await inviteEmail.getAttribute('aria-invalid'), 'true');
  assert.match((await inviteEmail.getAttribute('aria-describedby')) ?? '', /invite-email-error/);
  await page.keyboard.type('keyboard.friend@example.test');
  await page.keyboard.press('Enter');
  await page.getByText('Invitation link for keyboard.friend@example.test').waitFor({ state: 'visible' });
  const inviteUrl = await page.locator('#invite-link').inputValue();
  assert.match(inviteUrl, new RegExp(`^${server.baseUrl}/invite/[A-Za-z0-9_-]+$`));

  const providersLink = page.getByRole('link', { name: 'Providers', exact: true }).first();
  await providersLink.focus();
  await Promise.all([page.waitForURL(/\/app\/providers$/), page.keyboard.press('Enter')]);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await page.waitForTimeout(120);
  assert.equal(
    await providersLink.evaluate((element) => element === document.activeElement),
    true,
    'route navigation keeps focus on the activated navigation control',
  );
  await assertRouteLayout(page, 'providers route');
  await assertFocusInViewport(page, 'header navigation control');
  assert.equal(await page.title(), 'Provider connections · Family Gateway');
  await assertNamedControls(page, 'providers');

  const providerSelect = page.locator('#connect-provider');
  await tabTo(page, providerSelect, 'provider select');
  await assertFocusIndicator(page, 'provider select');
  await page.keyboard.press('Space');
  await page.getByRole('listbox').waitFor({ state: 'visible' });
  await page.keyboard.press('Home');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Anthropic');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#connect-provider')?.textContent?.includes('Anthropic'));
  assert.equal(await page.locator('label[for="connect-key"]').innerText(), 'Anthropic API key');
  await providerSelect.focus();
  await page.keyboard.press('Space');
  await page.getByRole('listbox').waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'OpenAI');
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'OpenRouter');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#connect-provider')?.textContent?.includes('OpenRouter'));
  assert.equal(await page.locator('label[for="connect-key"]').innerText(), 'OpenRouter API key');

  const connectKey = page.locator('#connect-key');
  await tabTo(page, connectKey, 'provider API key');
  await assertFocusIndicator(page, 'provider API key input');
  await page.keyboard.press('Enter');
  const keyError = page.getByRole('alert').filter({ hasText: 'Paste the provider API key to verify it. Nothing was saved.' });
  await keyError.waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'connect-key');
  assert.equal(await connectKey.getAttribute('aria-invalid'), 'true');
  assert.match((await connectKey.getAttribute('aria-describedby')) ?? '', /connect-key-error/);

  const connectLabel = page.locator('#connect-label');
  await connectLabel.focus();
  await page.keyboard.type('Keyboard key');
  await tabTo(page, connectKey, 'provider API key after label');
  await page.keyboard.type('sk-or-v1-keyboard-key-12345678');
  await page.keyboard.press('Enter');
  await page.getByRole('status').filter({ hasText: /OpenRouter key verified and saved encrypted at rest/ }).waitFor({
    state: 'visible',
  });
  const card = page.locator('article.ledger-row').filter({ hasText: 'Keyboard key' });
  await card.waitFor({ state: 'visible' });
  assert.match(await card.innerText(), /OpenRouter · Keyboard key/);
  assert.match(await card.innerText(), /\$15\.00/);
  assert.equal((await page.content()).includes('sk-or-v1-keyboard-key-12345678'), false);

  const refreshButton = page.getByRole('button', { name: 'Refresh Keyboard key' });
  await tabTo(page, refreshButton, 'refresh usage button');
  await assertFocusIndicator(page, 'refresh usage button');
  await page.keyboard.press('Enter');
  await page.getByRole('status').filter({ hasText: /Refreshed Keyboard key\./ }).waitFor({ state: 'visible' });

  const ledgerLink = page.getByRole('link', { name: 'Overview', exact: true }).first();
  await ledgerLink.focus();
  await Promise.all([page.waitForURL(/\/app$/), page.keyboard.press('Enter')]);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await page.waitForTimeout(120);
  assert.equal(
    await ledgerLink.evaluate((element) => element === document.activeElement),
    true,
    'route navigation keeps focus on the activated navigation control',
  );
  await assertRouteLayout(page, 'overview route');
  await assertFocusInViewport(page, 'header navigation control');
  const overview = page.getByRole('region', { name: 'Usage overview' });
  await overview.waitFor({ state: 'visible' });
  assert.match(await overview.innerText(), /OpenRouter · Keyboard key/);
  assert.match(await overview.innerText(), /\$15\.00/);
  assert.equal(await page.title(), 'Overview · Family Gateway');

  assert.deepEqual(errors, []);
  await context.close();
});

test('mobile touch flow signs in, creates a group, invites a member, connects a provider, and joins from the invite', async () => {
  mockOpenRouterUsage('Mobile key');
  oidc.user = {
    sub: 'a11y-mobile-grace',
    email: 'a11y.mobile.grace@example.test',
    email_verified: true,
    name: 'Grace Mobile',
  };

  const context: BrowserContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: server.baseUrl });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'mobile');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'Share the AI usage you don’t need' }).waitFor({ state: 'visible' });
  await assertFitsWidths(page, 'landing', [320, 375, 414]);
  await assertTouchTargets(
    page,
    ['.site-nav .brand', '.site-nav .nav-cta', '.site-nav .menu-toggle', '.hero-actions [data-slot="button"]'],
    'landing mobile',
  );

  const menuButton = page.getByRole('button', { name: 'Open menu' });
  await menuButton.tap();
  const siteMenu = page.locator('#site-menu');
  await siteMenu.waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: 'Close menu' }).getAttribute('aria-expanded'), 'true');
  await assertTouchTargets(page, ['#site-menu .nav-link'], 'landing menu sheet');
  await page.getByRole('button', { name: 'Close menu' }).focus();
  await page.keyboard.press('Tab');
  const focusedInsideMenu = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return active?.closest('#site-menu') ? active.innerText.trim() : null;
  });
  assert.equal(focusedInsideMenu, 'How it works', 'Tab moves focus inside the open mobile menu');
  await page.keyboard.press('Escape');
  await page.locator('#site-menu').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open menu');

  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  await page.locator('#site-menu').getByRole('link', { name: 'How it works' }).tap();
  await page.waitForFunction(() => window.location.hash === '#how-it-works');
  await page.locator('#site-menu').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'how-it-works');
  await assertHashTargetInView(page, 'how-it-works', 'mobile menu hash navigation');

  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  await page.locator('#site-menu').getByRole('link', { name: 'Docs' }).tap();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'Share the AI usage you don’t need' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  await page.locator('#site-menu').getByRole('link', { name: 'How it works' }).tap();
  await page.locator('#site-menu').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.location.hash === '#how-it-works');
  await page.waitForFunction(() => document.activeElement?.id === 'how-it-works');
  await assertHashTargetInView(page, 'how-it-works', 'mobile same-route hash navigation');

  await page.locator('.site-nav .nav-cta').tap();
  await page.waitForURL(/\/signin$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  assert.equal(await page.title(), 'Sign in · Family Gateway');
  await assertRouteLayout(page, 'sign in route');
  await assertFitsWidths(page, 'sign in', [320, 375, 414]);
  await assertControlSize(page, page.getByRole('link', { name: 'Back to overview' }), 'sign-in back link');

  await Promise.all([
    page.waitForURL(/\/app$/),
    page.getByRole('link', { name: 'Continue with Google', exact: true }).tap(),
  ]);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await page.getByTestId('nav-user').waitFor({ state: 'attached' });
  assert.match((await page.getByTestId('nav-user').textContent()) ?? '', /Grace Mobile/);
  assert.equal(await page.title(), 'Overview · Family Gateway');
  await assertRouteLayout(page, 'dashboard initial load');
  await assertFitsWidths(page, 'dashboard', [320, 375, 414]);
  await assertTouchTargets(
    page,
    [
      '.site-nav .brand',
      '.site-nav .menu-toggle',
      '.site-nav .nav-actions [data-slot="button"]',
      '.site-footer .brand',
      '.site-footer .footer-links a',
    ],
    'dashboard mobile',
  );

  const groupInput = page.locator('#group-name');
  await groupInput.fill('Touch House');
  await page.getByRole('button', { name: 'Create private group' }).tap();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Touch House' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(await page.title(), 'Touch House · Family Gateway');
  await assertRouteLayout(page, 'group route');
  await assertFitsWidths(page, 'group', [320, 375, 414]);

  const inviteSection = page.locator('section[aria-labelledby="invite-title"]');
  await inviteSection.locator('#invite-email').fill('mobile.friend@example.test');
  await inviteSection.getByRole('button', { name: 'Create invitation' }).tap();
  await inviteSection.getByText('Invitation link for mobile.friend@example.test').waitFor({ state: 'visible' });
  const inviteUrl = await inviteSection.locator('#invite-link').inputValue();
  assert.match(inviteUrl, new RegExp(`^${server.baseUrl}/invite/[A-Za-z0-9_-]+$`));
  await inviteSection.getByRole('button', { name: 'Copy link' }).tap();
  await inviteSection.getByRole('button', { name: 'Copied' }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), inviteUrl);

  await page.getByRole('button', { name: 'Open menu' }).tap();
  const appMenu = page.locator('#app-menu');
  await appMenu.waitFor({ state: 'visible' });
  assert.match(await appMenu.innerText(), /Signed in as Grace Mobile/);
  await appMenu.getByRole('link', { name: 'Providers' }).tap();
  await page.waitForURL(/\/app\/providers$/);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await page.locator('#app-menu').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(await page.title(), 'Provider connections · Family Gateway');
  await assertRouteLayout(page, 'providers route');
  await assertFitsWidths(page, 'providers', [320, 375, 414]);
  await assertTouchTargets(
    page,
    [
      '.site-nav .brand',
      '.site-nav .menu-toggle',
      '.site-nav .nav-actions [data-slot="button"]',
      '.site-footer .brand',
      '.site-footer .footer-links a',
      '.provider-doc-link',
    ],
    'providers mobile',
  );
  await assertControlSize(page, page.locator('#connect-provider'), 'provider select');
  await assertControlSize(page, page.locator('#connect-label'), 'connection label input');
  await assertControlSize(page, page.locator('#connect-key'), 'provider API key input');
  await assertControlSize(page, page.getByRole('button', { name: 'Verify and connect' }), 'verify and connect button');

  await page.locator('#connect-provider').tap();
  await page.getByRole('listbox').waitFor({ state: 'visible' });
  await page.getByRole('option', { name: 'OpenRouter', exact: true }).tap();
  await page.locator('#connect-label').fill('Mobile key');
  await page.locator('#connect-key').fill('sk-or-v1-mobile-key-12345678');
  await page.getByRole('button', { name: 'Verify and connect' }).tap();
  await page.getByRole('status').filter({ hasText: /OpenRouter key verified and saved encrypted at rest/ }).waitFor({
    state: 'visible',
  });
  const card = page.locator('article.ledger-row').filter({ hasText: 'Mobile key' });
  await card.waitFor({ state: 'visible' });
  assert.match(await card.innerText(), /OpenRouter · Mobile key/);
  assert.match(await card.innerText(), /\$15\.00/);
  assert.equal((await page.content()).includes('sk-or-v1-mobile-key-12345678'), false);
  await assertFitsWidths(page, 'providers connected', [320, 375, 414]);

  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.locator('#app-menu').waitFor({ state: 'visible' });
  await page.locator('#app-menu').getByRole('link', { name: 'Overview' }).tap();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  await assertRouteLayout(page, 'dashboard route');
  await page.locator('.overview-panel').waitFor({ state: 'visible' });
  assert.match(await page.locator('.overview-panel').innerText(), /OpenRouter · Mobile key/);
  assert.match(await page.locator('.overview-panel').innerText(), /\$15\.00/);
  await assertFitsWidths(page, 'dashboard connected', [320, 375, 414]);

  await page.getByRole('button', { name: 'Open menu' }).tap();
  await page.locator('#app-menu').waitFor({ state: 'visible' });
  await page.locator('#app-menu').getByRole('link', { name: 'Overview' }).tap();
  await page.locator('#app-menu').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  await assertRouteLayout(page, 'mobile same-route navigation');

  await page.getByRole('button', { name: 'Sign out' }).tap();
  await page.waitForURL(/\/signin\?returnTo=%2Fapp$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  await assertRouteLayout(page, 'signed out route');

  oidc.user = {
    sub: 'a11y-mobile-friend',
    email: 'mobile.friend@example.test',
    email_verified: true,
    name: 'Friend Mobile',
  };
  await page.goto(inviteUrl);
  await page.getByRole('heading', { name: 'Join Touch House' }).waitFor({ state: 'visible' });
  assert.equal(await page.title(), 'Join Touch House · Family Gateway');
  await assertFitsWidths(page, 'invite', [320, 375, 414]);
  await page.getByRole('link', { name: 'Sign in to accept' }).tap();
  await page.waitForURL(/\/signin\?returnTo=%2Finvite%2F/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  await Promise.all([
    page.waitForURL(/\/invite\//),
    page.getByRole('link', { name: 'Continue with Google', exact: true }).tap(),
  ]);
  await page.getByRole('heading', { name: 'Join Touch House' }).waitFor({ state: 'visible' });
  assert.equal(await page.title(), 'Join Touch House · Family Gateway');
  await page.getByRole('button', { name: 'Join Touch House', exact: true }).tap();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Touch House' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.match(await page.locator('section[aria-labelledby="members-title"]').innerText(), /Friend Mobile/);
  assert.equal(await page.title(), 'Touch House · Family Gateway');
  await assertRouteLayout(page, 'joined group route');
  await assertFitsWidths(page, 'joined group', [320, 375, 414]);

  assert.deepEqual(errors, []);
  await context.close();
});

test('provider key errors mark and focus the key only for key rejections, clear on provider change, and keep outages and expired sessions valid', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'provider-errors', [
    { status: 400, urlIncludes: '/api/providers/connections' },
    { status: 502, urlIncludes: '/api/providers/connections' },
    { status: 401, urlIncludes: '/api/providers/connections' },
  ]);

  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill('a11y.provider.errors@example.test');
  await page.locator('#dev-name').fill('Provider Errors');
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });

  const select = page.locator('#connect-provider');
  const keyInput = page.locator('#connect-key');
  const keyError = page.locator('#connect-key-error');
  const formError = page.locator('#connect-form-error');
  const submit = page.getByRole('button', { name: 'Verify and connect' });

  upstream.openRouter = () => ({ status: 401, body: { error: { message: 'Invalid API key' } } });
  await page.locator('#connect-label').fill('Rejected key');
  await keyInput.fill('sk-or-v1-rejected-key-12345678');
  await submit.click();
  await page.getByRole('alert').filter({ hasText: /OpenRouter rejected that API key\./ }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'connect-key', 'a key rejection returns focus to the key field');
  assert.equal(await keyInput.getAttribute('aria-invalid'), 'true');
  assert.match((await keyInput.getAttribute('aria-describedby')) ?? '', /connect-key-error/);
  assert.match(await keyError.innerText(), /OpenRouter rejected that API key\./);
  assert.equal(await keyError.evaluate((element) => Boolean(element.closest('[data-slot="field"]'))), true);
  assert.equal(await formError.count(), 0);

  await select.click();
  await page.getByRole('option', { name: 'Anthropic', exact: true }).click();
  await page.locator('#connect-key-error').waitFor({ state: 'detached' });
  assert.equal(await keyInput.getAttribute('aria-invalid'), null);
  assert.equal(await keyInput.getAttribute('aria-describedby'), 'connect-key-hint');
  assert.match(await page.locator('label[for="connect-key"]').innerText(), /Anthropic API key/);

  await select.click();
  await page.getByRole('option', { name: 'OpenRouter', exact: true }).click();
  upstream.openRouter = () => ({ status: 500, body: { error: 'upstream down' } });
  await page.locator('#connect-label').fill('Outage key');
  await keyInput.fill('sk-or-v1-outage-key-12345678');
  await submit.click();
  await formError.waitFor({ state: 'visible' });
  assert.match(await formError.innerText(), /OpenRouter returned an error \(HTTP 500\) while verifying the key\./);
  assert.equal(await formError.getAttribute('role'), 'alert');
  assert.equal(
    await formError.evaluate((element) => element.closest('[data-slot="field"]') === null),
    true,
    'an outage alert should be form-level, not attached to the key field',
  );
  assert.equal(await page.locator('#connect-key-error').count(), 0);
  const outageFocus = await page.evaluate(() => ({ id: document.activeElement?.id, tag: document.activeElement?.tagName }));
  assert.notEqual(outageFocus.id, 'connect-key', 'an outage does not move focus to the key field');
  assert.notEqual(outageFocus.tag, 'INPUT');
  assert.equal(await keyInput.getAttribute('aria-invalid'), null, 'an outage does not mark the key invalid');
  assert.equal(await keyInput.getAttribute('aria-describedby'), 'connect-key-hint');
  assert.equal(await page.locator('article.ledger-row').filter({ hasText: 'Outage key' }).count(), 0);

  await select.click();
  await page.getByRole('option', { name: 'OpenAI', exact: true }).click();
  await formError.waitFor({ state: 'detached' });
  assert.equal(await page.locator('#connect-key-error').count(), 0);
  assert.equal(await keyInput.getAttribute('aria-invalid'), null, 'changing provider clears the stale outage error');
  assert.equal(await keyInput.getAttribute('aria-describedby'), 'connect-key-hint');

  await select.click();
  await page.getByRole('option', { name: 'OpenRouter', exact: true }).click();
  await context.clearCookies();
  await page.locator('#connect-label').fill('Expired session key');
  await keyInput.fill('sk-or-v1-expired-session-key-12345678');
  await submit.click();
  await formError.waitFor({ state: 'visible' });
  assert.match(await formError.innerText(), /Sign in to continue\./);
  assert.equal(await formError.getAttribute('role'), 'alert');
  assert.equal(
    await formError.evaluate((element) => element.closest('[data-slot="field"]') === null),
    true,
    'an expired-session alert should be form-level, not attached to the key field',
  );
  assert.equal(await page.locator('#connect-key-error').count(), 0);
  const sessionFocus = await page.evaluate(() => ({ id: document.activeElement?.id, tag: document.activeElement?.tagName }));
  assert.notEqual(sessionFocus.id, 'connect-key', 'an expired session does not move focus to the key field');
  assert.notEqual(sessionFocus.tag, 'INPUT');
  assert.equal(await keyInput.getAttribute('aria-invalid'), null, 'an expired session does not mark the key invalid');
  assert.equal(await keyInput.getAttribute('aria-describedby'), 'connect-key-hint');

  assert.deepEqual(errors, []);
  await context.close();
});

test('provider select keeps focus on the next field after keyboard selection and returns focus on Escape', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'select-focus');

  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill('a11y.select.focus@example.test');
  await page.locator('#dev-name').fill('Select Focus');
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });

  const select = page.locator('#connect-provider');
  for (let run = 0; run < 12; run += 1) {
    await select.focus();
    await page.keyboard.press('Space');
    await page.getByRole('listbox').waitFor({ state: 'visible' });
    await page.keyboard.press('Home');
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Anthropic');
    await page.keyboard.press('Enter');

    let tabs = 0;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const activeId = await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
      if (activeId === 'connect-key') break;
      await page.keyboard.press('Tab');
      tabs += 1;
    }
    assert.ok(tabs <= 30, `run ${run}: Tab reaches the provider API key input after selecting`);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      'connect-key',
      `run ${run}: Tab lands on the provider API key input immediately after selection`,
    );
    await page.waitForTimeout(300);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      'connect-key',
      `run ${run}: focus remains on the provider API key input past the select close delay`,
    );
    assert.equal(await page.getByRole('listbox').count(), 0, `run ${run}: the select list stays closed`);
  }

  for (let run = 0; run < 3; run += 1) {
    await select.focus();
    await page.keyboard.press('Space');
    await page.getByRole('listbox').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.getByRole('listbox').waitFor({ state: 'detached' });
    await page.waitForTimeout(300);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      'connect-provider',
      `Escape run ${run}: closing returns focus to the select trigger`,
    );
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'connect-key');
    await page.waitForTimeout(300);
    assert.equal(
      await page.evaluate(() => document.activeElement?.id),
      'connect-key',
      `Escape run ${run}: tabbing after Escape keeps focus on the next input`,
    );
  }

  assert.deepEqual(errors, []);
  await context.close();
});
