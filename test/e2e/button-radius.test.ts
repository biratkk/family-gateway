import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const PUBLIC_ROUTES = [
  '/',
  '/signin',
  '/invite/not-a-real-token',
  '/docs',
  '/docs/getting-started',
  '/docs/providers',
  '/docs/coding-tools',
  '/docs/privacy-and-security',
  '/missing-page',
];

const APP_ROUTES = ['/app', '/app/providers', '/app/tools'];

const BUTTON_LIKE_SELECTOR = [
  'button',
  '[role="button"]',
  '[data-slot="button"]',
  '.nav-cta',
  '.nav-link',
  '.theme-option',
  '.menu-toggle',
  '.docs-menu-toggle',
  '.docs-nav__link',
  '.skip-link',
].join(', ');

before(async () => {
  server = await startE2EServer({
    AUTH_DEV_MODE: 'true',
    RATE_LIMIT_AUTH_PER_MINUTE: '300',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '400',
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

async function auditButtonRadii(page: Page, label: string): Promise<number> {
  const result = await page.evaluate((selector) => {
    const corners = [
      'borderTopLeftRadius',
      'borderTopRightRadius',
      'borderBottomRightRadius',
      'borderBottomLeftRadius',
    ] as const;
    const describe = (element: Element): string => {
      const text = (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 32);
      const className = String(element.getAttribute('class') ?? '').replace(/\s+/g, '.').slice(0, 40);
      return `${element.tagName.toLowerCase()}.${className}(${text})`;
    };
    const offenders: Array<{ element: string; corner: string; radius: string }> = [];
    let checked = 0;
    let carouselControls = 0;
    for (const element of Array.from(document.querySelectorAll(selector))) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      checked += 1;
      const isCarouselControl = element.matches('.feature-carousel__control');
      if (isCarouselControl) {
        carouselControls += 1;
        if (Math.abs(rect.width - rect.height) > 1 || rect.width < 44 || rect.height < 44) {
          offenders.push({ element: describe(element), corner: 'size', radius: `${rect.width}x${rect.height}` });
        }
      }
      const expected = isCarouselControl ? '50%' : '12px';
      for (const corner of corners) {
        const value = style[corner];
        if (value === expected) continue;
        offenders.push({ element: describe(element), corner, radius: value });
      }
    }
    return { checked, carouselControls, offenders: offenders.slice(0, 20) };
  }, BUTTON_LIKE_SELECTOR);
  assert.ok(result.checked > 0, `${label}: at least one visible button-like control is measured`);
  if (await page.locator('.feature-carousel__control').count()) {
    assert.ok(result.carouselControls >= 2, `${label}: carousel controls are measured as circular exceptions`);
  }
  assert.deepEqual(
    result.offenders,
    [],
    `${label}: button-like controls use the 12px rounded-xl radius, except 44x44 circular carousel controls: ${JSON.stringify(result.offenders)}`,
  );
  return result.checked;
}

async function auditOpenMobileControls(page: Page, path: string, width: number, label: string): Promise<void> {
  if (width >= 900) return;
  const menuButton = page.getByRole('button', { name: 'Open menu' });
  if (await menuButton.isVisible()) {
    await menuButton.click();
    await page.locator('#site-menu, #app-menu').waitFor({ state: 'visible' });
    await auditButtonRadii(page, `${label} open site menu`);
    await page.keyboard.press('Escape');
    await page.locator('#site-menu, #app-menu').waitFor({ state: 'hidden' });
  }
  if (path.startsWith('/docs')) {
    const docsMenuButton = page.locator('.docs-menu-toggle');
    if (await docsMenuButton.isVisible()) {
      await docsMenuButton.click();
      await page.locator('#docs-nav').waitFor({ state: 'visible' });
      await auditButtonRadii(page, `${label} open docs menu`);
      await docsMenuButton.click();
      await page.locator('#docs-nav').waitFor({ state: 'hidden' });
    }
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

async function assertNonButtonExceptions(page: Page, label: string): Promise<void> {
  const exceptions = await page.evaluate(() => {
    const read = (selector: string) => {
      const element = document.querySelector(selector) as HTMLElement | null;
      if (!element) return null;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) return null;
      return style.borderTopLeftRadius;
    };
    return {
      logoBadge: read('.hero-provider'),
      statusDot: read('.status-dot'),
      input: read('#group-name'),
      card: read('.stat-card'),
      avatar: read('.avatar-tile'),
      iconButton: read('.theme-menu__trigger'),
      skipLink: read('.skip-link'),
      carouselControl: read('.feature-carousel__control'),
    };
  });
  if (exceptions.logoBadge) {
    assert.equal(exceptions.logoBadge, '50%', `${label}: provider logo badges stay circular`);
  }
  if (exceptions.statusDot) {
    assert.equal(exceptions.statusDot, '50%', `${label}: semantic status dots stay circular`);
  }
  if (exceptions.input) {
    assert.equal(exceptions.input, '4px', `${label}: text inputs keep the 4px field radius`);
  }
  if (exceptions.card) {
    assert.equal(exceptions.card, '4px', `${label}: cards keep the 4px surface radius`);
  }
  if (exceptions.avatar) {
    assert.equal(exceptions.avatar, '4px', `${label}: the non-button avatar tile keeps the 4px surface radius`);
  }
  if (exceptions.iconButton) {
    assert.equal(exceptions.iconButton, '12px', `${label}: icon-only theme button uses the 12px button radius`);
    assert.notEqual(exceptions.iconButton, '50%', `${label}: icon-only theme button is not forced into a circle`);
  }
  if (exceptions.skipLink) {
    assert.equal(exceptions.skipLink, '12px', `${label}: skip link styled as a button uses the 12px button radius`);
  }
  if (exceptions.carouselControl) {
    assert.equal(exceptions.carouselControl, '50%', `${label}: the landing carousel control uses the circular ghost exception`);
  }
}

test('button-like controls use computed 12px rounded-xl corners across routes, themes, and viewports while non-button surfaces stay 4px', async () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1280, 375]) {
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme: theme,
      });
      const page = await context.newPage();
      const labelPrefix = `${theme} ${width}px`;
      const errors = collectPageErrors(page, labelPrefix);

      for (const path of PUBLIC_ROUTES) {
        const label = `${labelPrefix} ${path}`;
        await page.goto(`${server.baseUrl}${path}`);
        await page.getByRole('heading', { level: 1 }).first().waitFor({ state: 'visible' });
        assert.equal(
          await page.evaluate(() => document.documentElement.dataset.theme),
          theme,
          `${label}: theme applies before auditing buttons`,
        );
        await auditButtonRadii(page, label);
        await auditOpenMobileControls(page, path, width, label);
        if (path === '/') {
          await assertNonButtonExceptions(page, `${label} landing`);
          const primaryActionRadius = await page.locator('.hero-actions [data-slot="button"]').first().evaluate((element) => {
            const style = getComputedStyle(element);
            return style.borderTopLeftRadius;
          });
          assert.equal(primaryActionRadius, '12px', `${label}: hero primary action uses 12px`);
        }
      }

      await devSignIn(page, { email: `radius.${theme}.${width}@example.test`, name: 'Radius Checker' });
      await auditButtonRadii(page, `${labelPrefix} /app`);
      await auditOpenMobileControls(page, '/app', width, `${labelPrefix} /app`);
      await assertNonButtonExceptions(page, `${labelPrefix} /app`);

      const groupResponse = await page.evaluate(async () => {
        const session = await (await fetch('/api/session')).json();
        const response = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken },
          body: JSON.stringify({ name: 'Radius House' }),
        });
        return { status: response.status, body: await response.json() };
      });
      assert.equal(groupResponse.status, 201, `${labelPrefix}: test group is created through the API`);
      const groupId = groupResponse.body.group.id as string;
      const auditRoutes = [...APP_ROUTES, `/app/groups/${groupId}`];
      for (const path of auditRoutes) {
        const label = `${labelPrefix} ${path}`;
        await page.goto(`${server.baseUrl}${path}`);
        await page.getByRole('heading', { level: 1 }).first().waitFor({ state: 'visible' });
        await auditButtonRadii(page, label);
        await auditOpenMobileControls(page, path, width, label);
        if (path.startsWith('/app/groups/')) {
          await assertNonButtonExceptions(page, `${label} group`);
        }
        if (path === '/app/providers') {
          const selectTriggerRadius = await page.locator('#connect-provider').evaluate((element) => {
            return getComputedStyle(element).borderTopLeftRadius;
          });
          assert.equal(selectTriggerRadius, '12px', `${label}: shadcn select trigger button uses 12px`);
          if (width === 1280) {
            await page.locator('#connect-provider').click();
            await page.locator('[data-slot="select-content"]').waitFor({ state: 'visible' });
            const plusInputs = await page.evaluate(() => ({
              input: getComputedStyle(document.querySelector('#connect-key') as HTMLElement).borderTopLeftRadius,
              option: getComputedStyle(document.querySelector('[data-slot="select-item"]') as HTMLElement).borderTopLeftRadius,
            }));
            assert.equal(plusInputs.input, '4px', `${label}: provider key input keeps 4px`);
            assert.equal(plusInputs.option, '4px', `${label}: select option keeps 4px`);
            await page.keyboard.press('Escape');
          }
        }
      }

      await page.goto(`${server.baseUrl}/`);
      await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
      const focusReport = await page.locator('.hero-actions [data-slot="button"]').first().evaluate((element) => {
        (element as HTMLElement).focus();
        const style = getComputedStyle(element);
        return {
          focused: document.activeElement === element,
          outlineStyle: style.outlineStyle,
          outlineWidth: parseFloat(style.outlineWidth),
          radius: style.borderTopLeftRadius,
        };
      });
      assert.equal(focusReport.focused, true, `${labelPrefix}: hero primary action can be focused`);
      assert.notEqual(focusReport.outlineStyle, 'none', `${labelPrefix}: hero primary action keeps a focus outline`);
      assert.ok(focusReport.outlineWidth >= 2, `${labelPrefix}: focus outline stays visible`);
      assert.equal(focusReport.radius, '12px', `${labelPrefix}: focus does not change the 12px radius`);

      assert.deepEqual(errors, [], `${labelPrefix}: no page errors during the radius audit`);
      await context.close();
    }
  }
});
