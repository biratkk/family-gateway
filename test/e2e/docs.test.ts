import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { DOC_PAGES } from '../../client/src/lib/docs.ts';
import { DOC_SEARCH_TEXT } from '../../client/src/lib/docs-search-text.ts';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const DOC_ROUTES: Array<{ path: string; heading: string; expected: string[]; forbidden?: string[] }> = [
  {
    path: '/docs',
    heading: 'Family Gateway docs',
    expected: [
      'What works today',
      'Sharing is off for now.',
      'Family Gateway has no verified provider-approved allowance-sharing mechanism',
      'Nothing is switched on before Family Gateway verifies a provider-supported member-sharing mechanism',
      'Disabled by default',
      'T3Code',
      'Pi',
    ],
  },
  {
    path: '/docs/getting-started',
    heading: 'Getting started',
    expected: ['What Family Gateway does', 'What does not work yet', 'OpenCode pilot', 'unavailable on PostgreSQL'],
  },
  {
    path: '/docs/google-sign-in',
    heading: 'Google sign in',
    expected: [
      'openid email profile',
      'opaque HttpOnly session cookie',
      'does not sign you out of Google',
      'OIDC_CLIENT_ID',
      'https://accounts.google.com',
    ],
  },
  {
    path: '/docs/groups-and-invites',
    heading: 'Groups and invites',
    expected: [
      'single-use',
      'seven days',
      'Only a group owner can invite',
      'Sign out and switch account',
      'Requests are visible only to the current members who sent or received that request',
      'Requests you send or receive stay visible only to you and the other party',
    ],
  },
  {
    path: '/docs/providers',
    heading: 'Provider connections',
    expected: [
      'Sharing not supported',
      'Sharing not verified',
      'Usage tracking not available yet',
      'Usage tracking only',
      'estimated',
      'calculated',
      'Missing spend is never treated as zero',
      'Disconnect is not physical erasure',
      'Connections in Family Gateway use API keys only',
      'not verified or implemented a provider-delegated usage mechanism for member sharing',
    ],
    forbidden: ['does not offer delegated usage', 'cannot be shared between accounts'],
  },
  {
    path: '/docs/coding-tools',
    heading: 'Coding tools',
    expected: [
      'Disabled by default',
      'unavailable on PostgreSQL',
      'T3Code',
      'Pi',
      'Not available yet',
      'OPENCODE_PILOT_ENABLED=true',
      'Your account, your bill.',
      'not a spending limit',
      'Images, audio, and files are refused',
      'best-effort',
      'Prompt and completion counts are stored individually',
      'Only when both provider-reported prompt and completion token counts are present and valid',
      'missing or invalid counts are never invented',
    ],
  },
  {
    path: '/docs/sharing',
    heading: 'Sharing availability',
    expected: [
      '409 sharing_unsupported',
      'No shared allowance',
      'read-only',
      'No request form',
      'Family Gateway has no verified provider-supported allowance-sharing mechanism',
    ],
  },
  {
    path: '/docs/troubleshooting',
    heading: 'Troubleshooting',
    expected: ['not configured', '409 sharing_unsupported', 'where to get help', 'https://accounts.google.com'],
  },
  {
    path: '/docs/privacy-and-security',
    heading: 'Privacy and security',
    expected: [
      'AES-256-GCM',
      'FAMILY_GATEWAY_ENCRYPTION_KEY',
      'opaque HttpOnly session cookie',
      'not a guarantee of physical erasure',
      'Prompts and responses are never logged',
      'Expiry is recorded as a system event without a member actor',
      'only current members',
      'verify-full is the production default',
      'production rejects require',
      'unverified URL sslmode values',
      'DATABASE_SSL_CA_PEM',
      'DATABASE_MIGRATION_SSL_CA_PEM',
      'prompt and completion counts are stored individually',
      'missing or invalid counts are never invented',
      'Sessions, CSRF tokens, and OIDC sign-in state are stored in the database',
      'In-memory rate-limit windows, OpenCode token-budget entries, and active-call cancellation stay per process',
    ],
    forbidden: [
      'Database TLS is configurable',
      'where certificate verification is required',
      'non-database secrets',
      'OIDC/CSRF/session secrets',
    ],
  },
];

const ALL_WIDTHS = [320, 375, 414, 768, 1280];

before(async () => {
  server = await startE2EServer({
    AUTH_DEV_MODE: 'true',
    RATE_LIMIT_AUTH_PER_MINUTE: '200',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
  });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.stop();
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
  await page.waitForTimeout(60);
  const result = await page.evaluate(() => {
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

test('docs deep links serve the SPA and every guide keeps the current limits honest', async () => {
  assert.deepEqual(
    Object.keys(DOC_SEARCH_TEXT).sort(),
    DOC_PAGES.map((docPage) => docPage.path).sort(),
    'generated body search index covers every docs page',
  );
  for (const route of [...DOC_ROUTES, { path: '/docs/not-a-real-guide', heading: '', expected: [] }]) {
    const response = await fetch(`${server.baseUrl}${route.path}`, { headers: { accept: 'text/html' } });
    assert.equal(response.status, 200, `${route.path} returns 200`);
    assert.match(response.headers.get('content-type') ?? '', /text\/html/, `${route.path} serves HTML`);
    assert.match(
      response.headers.get('content-security-policy') ?? '',
      /default-src 'self'/,
      `${route.path} keeps the strict CSP`,
    );
    assert.match(await response.text(), /<div id="root"><\/div>/, `${route.path} serves the SPA shell`);
  }

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'docs-content');

  for (const route of DOC_ROUTES) {
    await page.goto(`${server.baseUrl}${route.path}`);
    await page.getByRole('heading', { level: 1, name: route.heading, exact: true }).waitFor({ state: 'visible' });
    const body = await page.locator('main').innerText();
    for (const text of route.expected) {
      assert.ok(
        body.toLowerCase().includes(text.toLowerCase()),
        `${route.path} includes expected current-state copy: ${text}`,
      );
    }
    for (const text of route.forbidden ?? []) {
      assert.equal(
        body.toLowerCase().includes(text.toLowerCase()),
        false,
        `${route.path} avoids blanket or outdated copy: ${text}`,
      );
    }
    const sectionsText = await page.locator('.docs-sections').innerText();
    const renderedLines = sectionsText
      .split(/\n+/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    assert.deepEqual(
      DOC_SEARCH_TEXT[route.path],
      renderedLines,
      `${route.path} generated body search text exactly matches the rendered page body`,
    );
    const sidebarActive = page.locator('.docs-nav__link[aria-current="page"]');
    assert.equal(await sidebarActive.count(), 1, `${route.path} marks exactly one sidebar link active`);
    const topDocs = page.locator('.site-nav .nav-links').getByRole('link', { name: 'Docs', exact: true });
    assert.equal(await topDocs.getAttribute('aria-current'), 'page', `${route.path} marks Docs active in the top bar`);
  }

  await page.goto(`${server.baseUrl}/docs/providers`);
  await page.getByRole('heading', { level: 1, name: 'Provider connections', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.title(), 'Provider connections · Family Gateway docs');
  assert.equal(
    await page.locator('.docs-nav').getByRole('link', { name: 'Provider connections', exact: true }).getAttribute('aria-current'),
    'page',
  );
  const providerDocLinks = page.locator('.docs-status-row a[target="_blank"]');
  assert.equal(await providerDocLinks.count(), 3, 'each provider links to its own upstream docs');
  for (const link of await providerDocLinks.all()) {
    assert.equal(await link.getAttribute('rel'), 'noreferrer');
    const box = await link.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, 'provider docs link is at least 44x44');
  }
  const providerAppLink = page.getByRole('link', { name: 'Provider connections', exact: true });
  const providerLinks = await providerAppLink.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')));
  assert.ok(providerLinks.includes('/app/providers'), 'docs link to the live provider connections page');

  await page.goto(`${server.baseUrl}/docs/coding-tools#current-availability`);
  await page.getByRole('heading', { level: 1, name: 'Coding tools', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#current-availability').count(), 1, 'section anchors exist for deep links');

  await page.goto(`${server.baseUrl}/docs/not-a-real-guide`);
  await page.getByRole('heading', { level: 1, name: 'Docs page not found', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.title(), 'Docs page not found · Family Gateway docs');
  assert.equal(await page.locator('.docs-nav').count(), 1, 'docs not-found keeps the docs navigation');
  await page.getByRole('link', { name: 'Docs overview', exact: true }).click();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/not-a-real-route`);
  await page.getByRole('heading', { name: 'That page was not found', exact: true }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});

test('docs navigation, search, pager, and keyboard flow work on desktop', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'docs-nav');

  await page.goto(`${server.baseUrl}/`);
  await page.locator('.site-nav .nav-links').getByRole('link', { name: 'Docs', exact: true }).click();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/docs`);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    return { className: element.className, outline: getComputedStyle(element).outlineStyle };
  });
  assert.equal(focused.className, 'skip-link');
  assert.notEqual(focused.outline, 'none');

  await page.locator('.docs-nav').getByRole('link', { name: 'Coding tools', exact: true }).click();
  await page.waitForURL(/\/docs\/coding-tools$/);
  await page.getByRole('heading', { level: 1, name: 'Coding tools', exact: true }).waitFor({ state: 'visible' });
  assert.equal(
    await page.locator('.docs-nav').getByRole('link', { name: 'Coding tools', exact: true }).getAttribute('aria-current'),
    'page',
  );
  const pager = page.getByRole('navigation', { name: 'Docs pages' });
  const pagerLinks = pager.getByRole('link');
  assert.equal(await pagerLinks.count(), 2);
  assert.match(await pagerLinks.nth(0).innerText(), /Provider connections/);
  assert.match(await pagerLinks.nth(1).innerText(), /Sharing availability/);
  await pagerLinks.nth(1).click();
  await page.waitForURL(/\/docs\/sharing$/);
  await page.getByRole('heading', { level: 1, name: 'Sharing availability', exact: true }).waitFor({ state: 'visible' });
  assert.match(await page.getByRole('navigation', { name: 'Docs pages' }).innerText(), /Coding tools/);
  assert.match(await page.getByRole('navigation', { name: 'Docs pages' }).innerText(), /Troubleshooting/);

  const search = page.locator('#docs-search');
  const liveStatus = page.locator('.docs-search [role="status"][aria-live="polite"]');
  assert.equal(await liveStatus.count(), 1, 'search results live region exists before searching');
  assert.equal(await liveStatus.getAttribute('aria-atomic'), 'true');
  const liveStatusHandle = await liveStatus.elementHandle();
  assert.ok(liveStatusHandle, 'search live region has a DOM node');
  assert.equal((await liveStatus.innerText()).trim(), '');
  await search.fill('PostgreSQL');
  const results = page.locator('.docs-search__results');
  await results.waitFor({ state: 'visible' });
  assert.match(await liveStatus.innerText(), /pages match/);
  assert.ok(await results.getByRole('link', { name: /Coding tools/ }).isVisible());
  await results.getByRole('link', { name: /Coding tools/ }).click();
  await page.waitForURL(/\/docs\/coding-tools$/);
  await page.getByRole('heading', { level: 1, name: 'Coding tools', exact: true }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('#docs-search')?.value === '');
  assert.equal(await search.inputValue(), '', 'search clears after following a result');
  assert.equal(await results.count(), 0, 'search results close after navigation');
  assert.equal(
    await liveStatusHandle.evaluate(
      (element) => element.isConnected && element === document.querySelector('.docs-search [role="status"]'),
    ),
    true,
    'the same search live region stays mounted across navigation',
  );
  assert.equal(await liveStatus.count(), 1, 'live region persists after navigation');
  assert.equal((await liveStatus.innerText()).trim(), '');

  await search.fill('no-such-guide-xyz');
  await page.getByText(/No page matches/).waitFor({ state: 'visible' });
  assert.match(await liveStatus.innerText(), /No page matches/);
  assert.equal(await page.locator('.docs-search__list').count(), 0);

  await search.fill('OpenRouter');
  await results.waitFor({ state: 'visible' });
  await search.press('Escape');
  assert.equal(await search.inputValue(), '', 'Escape clears the docs search');
  assert.equal(await results.count(), 0);

  for (const [term, expectedTitle] of [
    ['incur', /Coding tools/],
    ['card', /Provider connections/],
    ['dashboard', /Provider connections/],
    ['FAMILY_GATEWAY_ENCRYPTION_KEY', /Privacy and security/],
    ['OPENCODE_PILOT_MODEL_SLUG', /Coding tools/],
    ['OIDC_REDIRECT_URI', /Google sign in/],
    ['max_tokens', /Coding tools/],
    ['DATABASE_URL', /Coding tools/],
    ['/api/tools/opencode/v1/models', /Coding tools/],
    ['AUTH_DEV_MODE=true', /Google sign in/],
    ['query strings', /Privacy and security/],
  ] as Array<[string, RegExp]>) {
    await search.fill(term);
    await results.waitFor({ state: 'visible' });
    await results.getByRole('link', { name: expectedTitle }).first().waitFor({ state: 'visible' });
  }
  await search.fill('');

  await search.fill('where to get help');
  await results.waitFor({ state: 'visible' });
  await page.keyboard.press('Tab');
  const resultFocus = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    return { className: element.className, text: element.textContent ?? '' };
  });
  assert.match(resultFocus.className, /docs-search__result/);
  assert.match(resultFocus.text, /Troubleshooting/);
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/docs\/troubleshooting$/);
  await page.getByRole('heading', { level: 1, name: 'Troubleshooting', exact: true }).waitFor({ state: 'visible' });

  await search.fill('where to get help');
  await results.waitFor({ state: 'visible' });
  await results.getByRole('link', { name: /Troubleshooting/ }).click();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('#docs-search')?.value === '');
  assert.match(page.url(), /\/docs\/troubleshooting$/);
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'main', 'current-page search result focuses main');

  assert.deepEqual(errors, []);
  await context.close();
});

test('docs stay responsive and navigable on mobile and tablet widths', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'docs-mobile');

  await page.goto(`${server.baseUrl}/docs`);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#docs-nav').isVisible(), false, 'docs sidebar starts closed on mobile');
  const menuButton = page.getByRole('button', { name: 'Open docs menu' });
  const menuBox = await menuButton.boundingBox();
  assert.ok(menuBox && menuBox.width >= 44 && menuBox.height >= 44, 'docs menu button is at least 44px');

  await menuButton.click();
  await page.locator('#docs-nav').waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: 'Close docs menu' }).getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Escape');
  await page.locator('#docs-nav').waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('button', { name: 'Open docs menu' }).getAttribute('aria-expanded'), 'false');
  const escapeFocus = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    return { className: element.className, controls: element.getAttribute('aria-controls') };
  });
  assert.match(escapeFocus.className, /docs-menu-toggle/, 'Escape restores focus to the docs menu button');
  assert.equal(escapeFocus.controls, 'docs-nav');

  await menuButton.click();
  await page.locator('#docs-nav').waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: 'Close docs menu' }).getAttribute('aria-expanded'), 'true');
  const navTargets = await page.locator('#docs-nav .docs-nav__link').evaluateAll((nodes) =>
    nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }),
  );
  assert.ok(navTargets.length > 0);
  for (const target of navTargets) {
    assert.ok(target.width >= 44 && target.height >= 44, 'docs nav target is at least 44x44');
  }
  const searchBox = await page.locator('#docs-search').boundingBox();
  assert.ok(searchBox && searchBox.height >= 44, 'docs search field is at least 44px tall');

  await page.locator('#docs-nav').getByRole('link', { name: 'Groups and invites', exact: true }).click();
  await page.waitForURL(/\/docs\/groups-and-invites$/);
  await page.getByRole('heading', { level: 1, name: 'Groups and invites', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#docs-nav').isVisible(), false, 'docs menu closes after navigation');
  assert.equal(await page.getByRole('button', { name: 'Open docs menu' }).getAttribute('aria-expanded'), 'false');
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'main',
    'mobile docs navigation moves focus to the main content',
  );

  await page.getByRole('button', { name: 'Open docs menu' }).click();
  await page.locator('#docs-nav').waitFor({ state: 'visible' });
  await page.locator('#docs-nav').getByRole('link', { name: 'Groups and invites', exact: true }).click();
  await page.locator('#docs-nav').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.match(page.url(), /\/docs\/groups-and-invites$/);
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'main',
    'same-route docs navigation moves focus to main instead of body',
  );

  await page.getByRole('button', { name: 'Open docs menu' }).click();
  await page.locator('#docs-nav').waitFor({ state: 'visible' });
  await page.locator('#docs-search').fill('OpenRouter');
  const mobileResult = page.locator('.docs-search__results').getByRole('link', { name: /Provider connections/ }).first();
  await mobileResult.waitFor({ state: 'visible' });
  await mobileResult.click();
  await page.waitForURL(/\/docs\/providers$/);
  await page.getByRole('heading', { level: 1, name: 'Provider connections', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#docs-nav').isVisible(), false, 'docs menu closes after following a mobile search result');
  await page.waitForFunction(() => document.activeElement?.id === 'main');

  await page.getByRole('button', { name: 'Open docs menu' }).click();
  await page.locator('#docs-nav').waitFor({ state: 'visible' });
  await page.locator('#docs-search').fill('card');
  const currentPageResult = page
    .locator('.docs-search__results')
    .getByRole('link', { name: /Provider connections/ })
    .first();
  await currentPageResult.waitFor({ state: 'visible' });
  await currentPageResult.click();
  await page.locator('#docs-nav').waitFor({ state: 'hidden' });
  assert.match(page.url(), /\/docs\/providers$/);
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'main',
    'searching the current docs page focuses main instead of body',
  );

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('button', { name: 'Open menu' }).click();
  const siteMenu = page.locator('#site-menu');
  await siteMenu.waitFor({ state: 'visible' });
  await siteMenu.getByRole('link', { name: 'Docs', exact: true }).click();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#site-menu').count(), 0, 'site mobile menu closes after navigating to docs');
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'main',
    'site mobile Docs navigation focuses main instead of body',
  );

  await page.getByRole('button', { name: 'Open menu' }).click();
  const sameRouteMenu = page.locator('#site-menu');
  await sameRouteMenu.waitFor({ state: 'visible' });
  await sameRouteMenu.getByRole('link', { name: 'Docs', exact: true }).click();
  await page.waitForFunction(() => document.getElementById('site-menu') === null);
  assert.match(page.url(), /\/docs$/, 'clicking Docs for the current route keeps the same URL');
  assert.equal(await page.locator('#site-menu').count(), 0, 'site mobile menu closes when clicking the current-route Docs link');
  await page.waitForFunction(() => document.activeElement?.id === 'main');
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'main',
    'current-route site mobile Docs link focuses main instead of body',
  );

  for (const route of DOC_ROUTES) {
    for (const width of ALL_WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${server.baseUrl}${route.path}`);
      await page.getByRole('heading', { level: 1, name: route.heading, exact: true }).waitFor({ state: 'visible' });
      await assertNoOverflow(page, width, route.path);
      if (width < 1024) {
        const toggle = page.locator('.docs-menu-toggle');
        const box = await toggle.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44, `${route.path} docs menu control fits at ${width}px`);
      }
    }
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('docs hash deep links scroll section anchors into the viewport', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'docs-hash');

  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 375, height: 812 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(`${server.baseUrl}/docs/providers#usage-tracking-on-openrouter`);
    const target = page.locator('#usage-tracking-on-openrouter');
    await target.waitFor({ state: 'visible' });
    await page.waitForFunction(
      (id) => {
        const element = document.getElementById(id);
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight && window.scrollY > 0;
      },
      'usage-tracking-on-openrouter',
    );
    const box = await target.boundingBox();
    assert.ok(
      box && box.y >= 0 && box.y + box.height <= viewport.height,
      `hash target is in the viewport at ${viewport.width}px: ${JSON.stringify(box)}`,
    );
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('docs search index check mode matches rendered current source pages', () => {
  const result = spawnSync(
    process.execPath,
    ['--experimental-strip-types', 'scripts/generate-docs-search-index.ts', '--check'],
    { cwd: process.cwd(), encoding: 'utf8' },
  );
  assert.equal(result.status, 0, `check mode failed: ${result.stderr || result.stdout}`);
  assert.match(result.stdout, /Docs search index matches 9 rendered docs pages\./);
});

test('product pages keep their disclosures and link to docs, and signed-in nav fits tablet width', async () => {
  const context = await browser.newContext({ viewport: { width: 900, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'docs-product');

  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').fill('docs.nav.check@example.test');
  await page.locator('#dev-name').fill('Alexandria Cassandra Montgomery-Wellington the Third');
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });

  const headerLayout = await page.evaluate(() => {
    const brand = document.querySelector('.site-nav .brand')!.getBoundingClientRect();
    const links = document.querySelector('.site-nav .nav-links')!.getBoundingClientRect();
    const actions = document.querySelector('.site-nav .nav-actions')!.getBoundingClientRect();
    return {
      brandRight: brand.right,
      linksLeft: links.left,
      linksRight: links.right,
      actionsLeft: actions.left,
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  assert.equal(headerLayout.overflow, false, 'signed-in header does not overflow at 900px');
  assert.ok(headerLayout.linksLeft >= headerLayout.brandRight - 1, 'signed-in nav links do not overlap the brand');
  assert.ok(headerLayout.actionsLeft >= headerLayout.linksRight - 1, 'signed-in actions do not overlap nav links');

  const appDocs = page.locator('.site-nav .nav-links').getByRole('link', { name: 'Docs', exact: true });
  assert.equal(await appDocs.isVisible(), true);
  await appDocs.click();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections', exact: true }).waitFor({ state: 'visible' });
  const providerBody = await page.locator('main').innerText();
  assert.ok(providerBody.includes('Key and disconnect notes'), 'provider page keeps its safety disclosures');
  assert.ok(
    providerBody.includes('Family Gateway does not support allowance sharing for Anthropic'),
    'provider page uses Family Gateway-scoped sharing wording',
  );
  assert.equal(
    providerBody.includes('does not offer delegated usage'),
    false,
    'provider page avoids blanket provider-delegation claims',
  );
  await page.getByRole('link', { name: 'Read the provider and tracking guide', exact: true }).click();
  await page.waitForURL(/\/docs\/providers$/);
  await page.getByRole('heading', { level: 1, name: 'Provider connections', exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/app/tools`);
  await page.getByRole('heading', { name: 'Coding tools', exact: true }).waitFor({ state: 'visible' });
  const toolsBody = await page.locator('main').innerText();
  assert.ok(toolsBody.includes('The OpenCode pilot is disabled by default.'), 'tools page keeps its pilot disclosure');
  await page.getByRole('link', { name: 'Read the coding tools guide', exact: true }).click();
  await page.waitForURL(/\/docs\/coding-tools$/);
  await page.getByRole('heading', { level: 1, name: 'Coding tools', exact: true }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});
