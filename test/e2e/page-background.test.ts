import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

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

async function devSignIn(page: Page, user: { email: string; name: string }): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
}

async function assertFullBleedCanvas(page: Page, label: string, theme: 'light' | 'dark'): Promise<void> {
  const result = await page.evaluate(() => {
    const frame = document.querySelector('.app-frame') as HTMLElement;
    const nav = document.querySelector('.site-nav') as HTMLElement | null;
    const frameStyle = getComputedStyle(frame);
    const bodyStyle = getComputedStyle(document.body);
    const htmlStyle = getComputedStyle(document.documentElement);
    const rect = frame.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d')!;
    const toRgb = (color: string): number[] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    };
    return {
      viewportWidth: document.documentElement.clientWidth,
      frame: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        width: rect.width,
        background: frameStyle.backgroundColor,
        borderTopWidth: frameStyle.borderTopWidth,
        borderRightWidth: frameStyle.borderRightWidth,
        borderBottomWidth: frameStyle.borderBottomWidth,
        borderLeftWidth: frameStyle.borderLeftWidth,
        boxShadow: frameStyle.boxShadow,
        marginTop: frameStyle.marginTop,
        marginRight: frameStyle.marginRight,
        marginBottom: frameStyle.marginBottom,
        marginLeft: frameStyle.marginLeft,
        radiusTopLeft: frameStyle.borderTopLeftRadius,
        radiusTopRight: frameStyle.borderTopRightRadius,
        radiusBottomRight: frameStyle.borderBottomRightRadius,
        radiusBottomLeft: frameStyle.borderBottomLeftRadius,
      },
      body: { color: bodyStyle.backgroundColor, rgb: toRgb(bodyStyle.backgroundColor) },
      html: { color: htmlStyle.backgroundColor, rgb: toRgb(htmlStyle.backgroundColor) },
      navColor: nav ? getComputedStyle(nav).backgroundColor : null,
      frameRgb: toRgb(frameStyle.backgroundColor),
    };
  });

  assert.ok(Math.abs(result.frame.left) <= 0.5, `${label}: canvas starts at the viewport left edge, got ${result.frame.left}`);
  assert.ok(Math.abs(result.frame.top) <= 0.5, `${label}: canvas starts at the viewport top edge, got ${result.frame.top}`);
  assert.ok(
    Math.abs(result.frame.width - result.viewportWidth) <= 0.5 && result.frame.right <= result.viewportWidth + 0.5,
    `${label}: canvas spans the full viewport width, got ${result.frame.width} inside ${result.viewportWidth}`,
  );
  assert.equal(result.frame.borderTopWidth, '0px', `${label}: no outer top border`);
  assert.equal(result.frame.borderRightWidth, '0px', `${label}: no outer right border`);
  assert.equal(result.frame.borderBottomWidth, '0px', `${label}: no outer bottom border`);
  assert.equal(result.frame.borderLeftWidth, '0px', `${label}: no outer left border`);
  assert.equal(result.frame.boxShadow, 'none', `${label}: no outer frame shadow`);
  assert.equal(result.frame.marginTop, '0px', `${label}: no outer top margin`);
  assert.equal(result.frame.marginRight, '0px', `${label}: no outer right margin`);
  assert.equal(result.frame.marginBottom, '0px', `${label}: no outer bottom margin`);
  assert.equal(result.frame.marginLeft, '0px', `${label}: no outer left margin`);
  for (const corner of ['radiusTopLeft', 'radiusTopRight', 'radiusBottomRight', 'radiusBottomLeft'] as const) {
    assert.equal(result.frame[corner], '0px', `${label}: full-bleed canvas has no outer corner radius (${corner})`);
  }
  assert.equal(result.body.color, result.frame.background, `${label}: body and canvas share one background token`);
  assert.equal(result.html.color, result.frame.background, `${label}: html and canvas share one background token`);
  if (result.navColor !== null) {
    assert.equal(result.navColor, result.frame.background, `${label}: navigation sits on the same ${theme} canvas`);
  }
  for (const [surface, rgb] of [
    ['frame', result.frameRgb],
    ['body', result.body.rgb],
    ['html', result.html.rgb],
  ] as const) {
    if (theme === 'light') {
      assert.ok(
        Math.min(...rgb) >= 240 && Math.max(...rgb) - Math.min(...rgb) <= 12,
        `${label}: ${surface} background is a light neutral, got rgb(${rgb.join(', ')})`,
      );
    } else {
      assert.ok(
        Math.max(...rgb) <= 48 && Math.max(...rgb) - Math.min(...rgb) <= 24,
        `${label}: ${surface} background is a naturally dark navy neutral, got rgb(${rgb.join(', ')})`,
      );
    }
  }
}

async function assertNoOverflow(page: Page, width: number, height: number, label: string): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(80);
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
  assert.ok(result.documentWidth <= result.viewport, `${label}: document overflows horizontally at ${width}px: ${JSON.stringify(result)}`);
  assert.ok(result.bodyWidth <= result.viewport, `${label}: body overflows horizontally at ${width}px: ${JSON.stringify(result)}`);
  assert.deepEqual(result.offenders, [], `${label}: elements overflow horizontally at ${width}px: ${result.offenders.join('; ')}`);
}

async function assertKeyboardFocusVisible(page: Page, label: string, heading: string): Promise<void> {
  await page.reload();
  await page.getByRole('heading', { level: 1, name: heading }).waitFor({ state: 'visible' });
  await page.keyboard.press('Tab');
  const skipLink = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const style = getComputedStyle(element);
    return {
      className: element.className,
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineColor: style.outlineColor,
    };
  });
  assert.match(skipLink.className, /\bskip-link\b/, `${label}: first Tab reaches the skip link`);
  assert.notEqual(skipLink.outlineStyle, 'none', `${label}: skip link has a visible focus outline`);
  assert.ok(skipLink.outlineWidth >= 2, `${label}: skip link focus outline is at least 2px, got ${skipLink.outlineWidth}`);
  assert.ok(!/transparent|rgba\(0, 0, 0, 0\)/.test(skipLink.outlineColor), `${label}: skip link focus outline stays visible`);

  await page.keyboard.press('Tab');
  const brand = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const style = getComputedStyle(element);
    return {
      className: element.className,
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
    };
  });
  assert.match(brand.className, /\bbrand\b/, `${label}: second Tab reaches the brand link`);
  assert.notEqual(brand.outlineStyle, 'none', `${label}: brand link has a visible focus outline`);
  assert.ok(brand.outlineWidth >= 2, `${label}: brand link focus outline is at least 2px, got ${brand.outlineWidth}`);
}

test('landing and signed-in app use a full-bleed light canvas with visible focus and no overflow on desktop and mobile', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'page-background');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Share the AI usage you don’t need' }).waitFor({ state: 'visible' });
  const landingHeading = 'Share the AI usage you don’t need';
  await assertFullBleedCanvas(page, 'landing desktop', 'light');
  await assertNoOverflow(page, 1280, 900, 'landing desktop');
  await assertKeyboardFocusVisible(page, 'landing desktop', landingHeading);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(80);
  await assertFullBleedCanvas(page, 'landing mobile', 'light');
  await assertNoOverflow(page, 375, 812, 'landing mobile');
  await assertKeyboardFocusVisible(page, 'landing mobile', landingHeading);

  await page.setViewportSize({ width: 1280, height: 900 });
  await devSignIn(page, { email: 'page.background@example.test', name: 'Canvas Tester' });
  await assertFullBleedCanvas(page, 'app desktop', 'light');
  await assertNoOverflow(page, 1280, 900, 'app desktop');
  await assertKeyboardFocusVisible(page, 'app desktop', 'Overview');

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(80);
  await assertFullBleedCanvas(page, 'app mobile', 'light');
  await assertNoOverflow(page, 375, 812, 'app mobile');
  await assertKeyboardFocusVisible(page, 'app mobile', 'Overview');

  assert.deepEqual(errors, []);
  await context.close();
});

test('landing and signed-in app use a naturally dark full-bleed canvas in dark theme on desktop and mobile', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'page-background-dark');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Share the AI usage you don’t need' }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  const landingHeading = 'Share the AI usage you don’t need';
  await assertFullBleedCanvas(page, 'dark landing desktop', 'dark');
  await assertNoOverflow(page, 1280, 900, 'dark landing desktop');
  await assertKeyboardFocusVisible(page, 'dark landing desktop', landingHeading);

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(80);
  await assertFullBleedCanvas(page, 'dark landing mobile', 'dark');
  await assertNoOverflow(page, 375, 812, 'dark landing mobile');
  await assertKeyboardFocusVisible(page, 'dark landing mobile', landingHeading);

  await page.setViewportSize({ width: 1280, height: 900 });
  await devSignIn(page, { email: 'page.background.dark@example.test', name: 'Dark Canvas Tester' });
  await assertFullBleedCanvas(page, 'dark app desktop', 'dark');
  await assertNoOverflow(page, 1280, 900, 'dark app desktop');
  await assertKeyboardFocusVisible(page, 'dark app desktop', 'Overview');

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(80);
  await assertFullBleedCanvas(page, 'dark app mobile', 'dark');
  await assertNoOverflow(page, 375, 812, 'dark app mobile');
  await assertKeyboardFocusVisible(page, 'dark app mobile', 'Overview');

  assert.deepEqual(errors, []);
  await context.close();
});
