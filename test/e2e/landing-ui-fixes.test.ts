import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockOidcProvider, type MockOidcProvider } from '../helpers/mock-oidc.ts';

let browser: Browser;
let server: RunningServer;
let oidc: MockOidcProvider;

const PROVIDER_LABEL = 'Supported providers:';
const CREATE_PATH = '/app?focus=create-family';

before(async () => {
  oidc = await startMockOidcProvider();
  server = await startE2EServer({
    AUTH_DEV_MODE: 'true',
    OIDC_ISSUER: oidc.issuer,
    OIDC_CLIENT_ID: oidc.clientId,
    OIDC_CLIENT_SECRET: oidc.clientSecret,
    OIDC_DISCOVERY_URL: `${oidc.issuer}/.well-known/openid-configuration`,
    RATE_LIMIT_AUTH_PER_MINUTE: '250',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '350',
  });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.stop();
  await oidc?.close();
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

async function assertNoOverflow(page: Page, width: number, height: number, label: string): Promise<void> {
  await page.setViewportSize({ width, height });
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
  assert.ok(result.documentWidth <= result.viewport, `${label}: document overflows at ${width}px: ${JSON.stringify(result)}`);
  assert.ok(result.bodyWidth <= result.viewport, `${label}: body overflows at ${width}px: ${JSON.stringify(result)}`);
  assert.deepEqual(result.offenders, [], `${label}: elements overflow at ${width}px: ${result.offenders.join('; ')}`);
}

async function readHeroLayout(page: Page) {
  return page.evaluate(() => {
    const query = (selector: string) => document.querySelector(selector) as HTMLElement;
    const toRect = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      };
    };
    const intersects = (
      first: { left: number; right: number; top: number; bottom: number },
      second: { left: number; right: number; top: number; bottom: number },
    ) => !(first.right <= second.left || second.right <= first.left || first.bottom <= second.top || second.bottom <= first.top);
    const nav = query('.site-nav');
    const hero = query('.hero');
    const content = query('.landing-hero');
    const availability = document.querySelector('.hero-availability');
    const cue = document.querySelector('.hero-invite-cue');
    const illustration = document.querySelector('.hero-illustration');
    const actions = query('.hero-actions');
    const eyebrow = query('.hero-eyebrow');
    const title = query('.hero-title');
    const lede = query('.hero-lede');
    const providerRow = query('.hero-providers-row');
    const providerLabel = query('.hero-providers-label');
    const providerList = query('.hero-providers');
    const buttons = Array.from(actions.querySelectorAll<HTMLElement>('[data-slot="button"]'));
    const navRect = toRect(nav);
    const heroRect = toRect(hero);
    const contentRect = toRect(content);
    const providerRowRect = toRect(providerRow);
    const providerLabelRect = toRect(providerLabel);
    const providerListRect = toRect(providerList);
    const buttonRects = buttons.map((button) => {
      const style = getComputedStyle(button);
      return {
        text: button.innerText.trim(),
        href: button.getAttribute('href') ?? '',
        fontSize: parseFloat(style.fontSize),
        radius: parseFloat(style.borderTopLeftRadius),
        ...toRect(button),
      };
    });
    const insideViewport = (rect: { left: number; right: number; top: number; bottom: number }) =>
      rect.left >= -1 &&
      rect.right <= window.innerWidth + 1 &&
      rect.top >= -1 &&
      rect.bottom <= window.innerHeight + 1;
    const noTextOverflow = [eyebrow, title, lede, actions, providerRow].every(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    );
    const buttonsOverlap = buttonRects.some((button, index) =>
      buttonRects.slice(index + 1).some((other) => intersects(button, other)),
    );
    const footer = query('.site-footer');
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      navRect,
      heroRect,
      footerRect: toRect(footer),
      heroMinHeight: parseFloat(getComputedStyle(hero).minHeight),
      heroText: hero.innerText,
      hasRemovedHeroExtras: Boolean(availability || cue || illustration),
      buttonRects,
      buttonCount: buttons.length,
      primaryInside: buttonRects[0] ? insideViewport(buttonRects[0]) : false,
      buttonsInsideContent: buttonRects.every((button) => button.left >= contentRect.left - 1 && button.right <= contentRect.right + 1),
      buttonsOverlap,
      providerLabelText: providerLabel.innerText.trim(),
      providerRowRect,
      providerRowInsideFirstViewport: insideViewport(providerRowRect),
      providerRowInsideContent:
        providerRowRect.left >= contentRect.left - 1 &&
        providerRowRect.right <= contentRect.right + 1 &&
        providerRowRect.top >= contentRect.top - 1 &&
        providerRowRect.bottom <= contentRect.bottom + 1,
      providerLabelBeforeLogos:
        providerLabelRect.right <= providerListRect.left + 1 &&
        Math.abs(providerLabelRect.top + providerLabelRect.height / 2 - (providerListRect.top + providerListRect.height / 2)) <= 2,
      fonts: {
        eyebrow: parseFloat(getComputedStyle(eyebrow).fontSize),
        title: parseFloat(getComputedStyle(title).fontSize),
        lede: parseFloat(getComputedStyle(lede).fontSize),
        label: parseFloat(getComputedStyle(providerLabel).fontSize),
      },
      heroContentInside:
        contentRect.left >= heroRect.left - 1 &&
        contentRect.right <= heroRect.right + 1 &&
        contentRect.top >= heroRect.top - 1 &&
        contentRect.bottom <= heroRect.bottom + 1,
      heroHeight: heroRect.height,
      heroScrollHeight: hero.scrollHeight,
      heroClientHeight: hero.clientHeight,
      heroOverflowY: getComputedStyle(hero).overflowY,
      noTextOverflow,
      pageScrollable: document.documentElement.scrollHeight > window.innerHeight,
      pagePaddingBottom: parseFloat(getComputedStyle(query('main.page')).paddingBottom),
    };
  });
}

async function devSignIn(page: Page, user: { email: string; name?: string }, expectedPath = '/app') {
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  if (user.name) await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL((url) => `${url.pathname}${url.search}` === expectedPath);
}

async function scrollFooterIntoView(page: Page) {
  await page.locator('.site-footer').evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.waitForTimeout(40);
}

test('navbar and left-aligned hero fill one desktop viewport while the footer starts below the fold', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'desktop-geometry');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Manage AI access for your family' }).waitFor({ state: 'visible' });

  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 1440, height: 900 },
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
    { width: 1280, height: 550 },
    { width: 1440, height: 600 },
  ]) {
    const label = `${viewport.width}x${viewport.height}`;
    await assertNoOverflow(page, viewport.width, viewport.height, `desktop ${label}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(80);
    const report = await readHeroLayout(page);
    const navHeight = report.navRect.height;
    assert.ok(Math.abs(report.heroRect.top - report.navRect.bottom) <= 1, `${label}: hero starts immediately below the navbar`);
    assert.ok(
      Math.abs(report.heroMinHeight - (viewport.height - navHeight)) <= 1,
      `${label}: hero min-height uses the dynamic navbar height (${report.heroMinHeight} vs ${viewport.height - navHeight})`,
    );
    assert.ok(Math.abs(report.heroRect.bottom - viewport.height) <= 1, `${label}: navbar plus hero fills the first viewport exactly`);
    assert.ok(Math.abs(report.footerRect.top - viewport.height) <= 1, `${label}: footer begins at the viewport bottom so it is reached by scrolling`);
    assert.equal(report.pagePaddingBottom, 0, `${label}: landing removes the generic main bottom padding`);
    assert.equal(report.pageScrollable, true, `${label}: page can scroll to the footer`);
    assert.notEqual(report.heroOverflowY, 'hidden', `${label}: hero never clips content`);
    assert.ok(report.heroScrollHeight <= report.heroClientHeight + 1, `${label}: hero content does not overflow its box`);
    assert.equal(report.heroContentInside, true, `${label}: hero content stays inside the hero section`);
    assert.equal(report.hasRemovedHeroExtras, false, `${label}: hero has no availability line, invitation cue, or illustration`);
    assert.equal(/\bsharing\b|\bplanned\b/i.test(report.heroText), false, `${label}: hero makes no sharing claim`);
    assert.equal(report.buttonCount, 1, `${label}: hero renders one CTA`);
    assert.deepEqual(report.buttonRects.map((button) => button.text), ['Create a family'], `${label}: exact CTA label`);
    assert.equal(report.buttonRects[0]?.radius, 12, `${label}: CTA keeps 12px radius`);
    assert.equal(report.buttonsOverlap, false, `${label}: CTAs never overlap`);
    assert.equal(report.primaryInside, true, `${label}: CTA is visible in the first viewport`);
    assert.equal(report.buttonsInsideContent, true, `${label}: CTA fits the hero content column`);
    assert.equal(report.providerLabelText, PROVIDER_LABEL, `${label}: provider label stays exact`);
    assert.equal(report.providerLabelBeforeLogos, true, `${label}: provider label sits immediately before the logos`);
    assert.equal(report.providerRowInsideContent, true, `${label}: provider row stays inside the hero content`);
    assert.equal(report.providerRowInsideFirstViewport, true, `${label}: provider row is visible in the first viewport`);
    assert.equal(report.noTextOverflow, true, `${label}: hero text does not overflow horizontally`);
    assert.ok(report.fonts.title >= 28, `${label}: hero title stays readable (${report.fonts.title}px)`);
    assert.ok(report.fonts.lede >= 14, `${label}: hero body stays readable (${report.fonts.lede}px)`);
    assert.ok(report.fonts.label >= 13 && report.fonts.eyebrow >= 13, `${label}: meta copy stays readable`);
    for (const button of report.buttonRects) {
      assert.ok(button.height >= 44 && button.width >= 44, `${label}: ${button.text} keeps a 44px target`);
      assert.ok(button.fontSize >= 14, `${label}: ${button.text} keeps readable text`);
    }
    await scrollFooterIntoView(page);
    const footerBox = await page.locator('.site-footer').boundingBox();
    assert.ok(footerBox && footerBox.y >= -1 && footerBox.y < viewport.height, `${label}: footer is reachable by scrolling`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('short landscape hero keeps the Create CTA and provider label visible with readable text and no overlap', async () => {
  const context = await browser.newContext({ viewport: { width: 568, height: 320 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'short-landscape');
  const viewports = [
    { width: 568, height: 320 },
    { width: 667, height: 375 },
    { width: 700, height: 360 },
    { width: 761, height: 360 },
    { width: 812, height: 375 },
    { width: 896, height: 360 },
    { width: 926, height: 375 },
    { width: 1280, height: 550 },
    { width: 1440, height: 600 },
  ];

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Manage AI access for your family' }).waitFor({ state: 'visible' });

  for (const viewport of viewports) {
    const label = `${viewport.width}x${viewport.height}`;
    await assertNoOverflow(page, viewport.width, viewport.height, `short landscape ${label}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(60);
    const report = await readHeroLayout(page);

    assert.equal(report.hasRemovedHeroExtras, false, `${label}: hero has no availability line, invitation cue, or illustration`);
    assert.equal(report.buttonCount, 1, `${label}: hero renders one CTA`);
    assert.deepEqual(report.buttonRects.map((button) => button.text), ['Create a family'], `${label}: exact CTA label`);
    assert.equal(report.buttonRects[0]?.radius, 12, `${label}: CTA keeps 12px radius`);
    assert.equal(report.primaryInside, true, `${label}: CTA sits inside the first viewport`);
    assert.equal(report.buttonsInsideContent, true, `${label}: CTA stays inside the hero content bounds`);
    assert.equal(report.providerLabelText, PROVIDER_LABEL, `${label}: provider label stays exact`);
    assert.equal(report.providerLabelBeforeLogos, true, `${label}: provider label sits immediately before the logos`);
    assert.equal(report.providerRowInsideFirstViewport, true, `${label}: provider row stays inside the first viewport`);
    assert.equal(report.providerRowInsideContent, true, `${label}: provider row stays inside the hero content bounds`);
    for (const button of report.buttonRects) {
      assert.ok(button.width >= 44 && button.height >= 44, `${label}: ${button.text} keeps a 44px target`);
      assert.ok(button.fontSize >= 14, `${label}: ${button.text} keeps readable text`);
    }
    assert.ok(report.fonts.title >= 28, `${label}: hero title stays readable (${report.fonts.title}px)`);
    assert.ok(report.fonts.lede >= 14, `${label}: hero body stays readable (${report.fonts.lede}px)`);
    assert.ok(report.fonts.label >= 13 && report.fonts.eyebrow >= 13, `${label}: meta copy stays readable`);
    assert.equal(report.heroContentInside, true, `${label}: hero content stays inside hero bounds`);
    assert.equal(report.noTextOverflow, true, `${label}: hero copy does not clip horizontally`);
    assert.notEqual(report.heroOverflowY, 'hidden', `${label}: hero does not hide overflow`);
    assert.ok(report.heroScrollHeight <= report.heroClientHeight + 1, `${label}: hero grows naturally without clipping`);
    assert.ok(report.heroHeight >= viewport.height - report.navRect.height - 1, `${label}: hero keeps at least the remaining viewport height`);
    assert.equal(report.pageScrollable, true, `${label}: page keeps natural vertical scroll`);

    await scrollFooterIntoView(page);
    const footerBox = await page.locator('.site-footer').boundingBox();
    assert.ok(footerBox && footerBox.y >= -1 && footerBox.y < viewport.height, `${label}: footer is reachable by natural scroll`);
  }

  for (const width of [480, 568, 639, 640, 667, 699, 700, 760, 761, 767, 768, 811, 812, 899, 900, 926, 1024, 1279, 1280]) {
    const label = `${width}x360 breakpoint sweep`;
    await assertNoOverflow(page, width, 360, label);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(40);
    const report = await readHeroLayout(page);
    assert.equal(report.primaryInside, true, `${label}: Create CTA stays in the first viewport`);
    assert.equal(report.providerLabelBeforeLogos, true, `${label}: provider label stays immediately before logos`);
    assert.equal(report.heroContentInside, true, `${label}: content stays inside the hero across breakpoint changes`);
    assert.equal(report.buttonsOverlap, false, `${label}: CTAs never overlap across breakpoint changes`);
    assert.equal(report.noTextOverflow, true, `${label}: text does not clip across breakpoint changes`);
    assert.ok(report.heroScrollHeight <= report.heroClientHeight + 1, `${label}: hero does not clip across breakpoint changes`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('ultra-short landscape at 280px keeps readable type and 44px controls with accessible natural scroll', async () => {
  const context = await browser.newContext({ viewport: { width: 568, height: 280 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'ultra-short-landscape');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Manage AI access for your family' }).waitFor({ state: 'visible' });
  await assertNoOverflow(page, 568, 280, 'ultra-short 568x280');
  const report = await readHeroLayout(page);

  assert.equal(report.hasRemovedHeroExtras, false);
  assert.equal(report.buttonCount, 1);
  assert.deepEqual(report.buttonRects.map((button) => button.text), ['Create a family']);
  assert.equal(report.buttonRects[0]?.radius, 12);
  assert.equal(report.primaryInside, true, 'Create CTA stays visible in the ultra-short viewport');
  assert.equal(report.providerLabelText, PROVIDER_LABEL);
  assert.ok(report.fonts.title >= 28, `ultra-short title keeps readable size (${report.fonts.title}px)`);
  assert.ok(report.fonts.lede >= 14, `ultra-short body keeps readable size (${report.fonts.lede}px)`);
  assert.ok(report.fonts.label >= 13 && report.fonts.eyebrow >= 13, 'ultra-short meta copy keeps readable size');
  for (const button of report.buttonRects) {
    assert.ok(button.width >= 44 && button.height >= 44, `${button.text} keeps a 44px target at ultra-short height`);
    assert.ok(button.fontSize >= 14, `${button.text} keeps readable text at ultra-short height`);
  }
  assert.equal(report.buttonsInsideContent, true, 'ultra-short CTA stays inside the hero content');
  assert.equal(report.heroContentInside, true, 'ultra-short hero content stays inside the hero');
  assert.equal(report.noTextOverflow, true, 'ultra-short hero text does not clip horizontally');
  assert.notEqual(report.heroOverflowY, 'hidden', 'ultra-short hero uses natural page scroll instead of hiding overflow');
  assert.ok(report.heroScrollHeight <= report.heroClientHeight + 1, 'ultra-short hero grows naturally without clipping');
  assert.equal(report.pageScrollable, true, 'ultra-short window keeps accessible natural vertical scroll');

  for (const [label, locator] of [
    ['provider row', page.locator('.hero-providers-row')],
    ['primary CTA', page.getByRole('link', { name: 'Create a family', exact: true })],
  ] as const) {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    assert.ok(
      box && box.y >= -1 && box.y + box.height <= 280 + 1 && box.x >= -1 && box.x + box.width <= 568 + 1,
      `${label} stays reachable by natural scroll at 280px height`,
    );
  }
  await scrollFooterIntoView(page);
  const footerBox = await page.locator('.site-footer').boundingBox();
  assert.ok(footerBox && footerBox.y >= -1 && footerBox.y < 280, 'footer stays reachable by natural scroll at 280px height');

  assert.deepEqual(errors, []);
  await context.close();
});

test('320x568 mobile keeps readable hero copy, Create CTA, and provider row visible with no overflow', async () => {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'mobile-320');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Manage AI access for your family' }).waitFor({ state: 'visible' });
  await assertNoOverflow(page, 320, 568, 'mobile 320x568');
  const report = await readHeroLayout(page);

  assert.equal(report.hasRemovedHeroExtras, false);
  assert.equal(report.buttonCount, 1);
  assert.deepEqual(report.buttonRects.map((button) => button.text), ['Create a family']);
  assert.equal(report.buttonRects[0]?.radius, 12);
  assert.equal(report.primaryInside, true, 'primary Create a family CTA is visible in the first 320x568 viewport');
  assert.equal(report.providerLabelText, PROVIDER_LABEL);
  assert.equal(report.providerLabelBeforeLogos, true, 'provider label sits immediately before logos on mobile');
  assert.equal(report.providerRowInsideFirstViewport, true, 'provider row is visible in the first 320x568 viewport');
  assert.ok(report.fonts.title >= 36, `mobile title stays large and readable (${report.fonts.title}px)`);
  assert.ok(report.fonts.lede >= 16, `mobile lede stays readable (${report.fonts.lede}px)`);
  assert.ok(report.fonts.label >= 13 && report.fonts.eyebrow >= 13, 'mobile meta copy stays readable');
  for (const button of report.buttonRects) {
    assert.ok(button.width >= 44 && button.height >= 44, `${button.text} keeps a 44px touch target`);
    assert.ok(button.fontSize >= 14, `${button.text} keeps readable text`);
  }
  assert.equal(report.heroContentInside, true, 'mobile hero content stays inside the hero bounds');
  assert.equal(report.noTextOverflow, true, 'mobile hero text does not clip horizontally');
  assert.notEqual(report.heroOverflowY, 'hidden', 'mobile hero can grow naturally');
  assert.ok(report.heroScrollHeight <= report.heroClientHeight + 1, 'mobile hero does not clip content');
  assert.equal(report.pageScrollable, true, 'mobile page keeps natural vertical scroll');

  await scrollFooterIntoView(page);
  const footerBox = await page.locator('.site-footer').boundingBox();
  assert.ok(footerBox && footerBox.y >= -1 && footerBox.y < 568, 'footer is reachable by natural scroll');
  await page.evaluate(() => window.scrollTo(0, 0));

  await page.keyboard.press('Tab');
  const firstFocus = await page.evaluate(() => ({
    className: document.activeElement?.className ?? '',
    text: ((document.activeElement as HTMLElement | null)?.innerText ?? '').trim(),
    outline: getComputedStyle(document.activeElement as Element).outlineStyle,
  }));
  assert.equal(firstFocus.className, 'skip-link');
  assert.equal(firstFocus.text, 'Skip to content');
  assert.notEqual(firstFocus.outline, 'none');
  const primary = page.getByRole('link', { name: 'Create a family', exact: true });
  await primary.focus();
  const focusOutline = await primary.evaluate((element) => {
    const style = getComputedStyle(element);
    return { active: document.activeElement === element, outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) };
  });
  assert.equal(focusOutline.active, true);
  assert.notEqual(focusOutline.outlineStyle, 'none');
  assert.ok(focusOutline.outlineWidth >= 2);

  assert.deepEqual(errors, []);
  await context.close();
});

test('signed-out Create a family preserves safe returnTo through Google sign-in and focuses the existing creation form', async () => {
  oidc.user = {
    sub: 'landing-create-google',
    email: 'landing.create.google@example.test',
    email_verified: true,
    name: 'Landing Creator',
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'create-signed-out');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  assert.equal(await page.getByRole('link', { name: 'Join a family', exact: true }).count(), 0, 'removed Join CTA stays absent');
  const create = page.getByRole('link', { name: 'Create a family', exact: true });
  assert.equal(await create.getAttribute('href'), `/signin?returnTo=${encodeURIComponent(CREATE_PATH)}`);
  assert.equal(await page.locator('.hero-actions a, .hero-actions button').count(), 1, 'Create is the single hero CTA');

  await create.click();
  await page.waitForURL((url) => `${url.pathname}${url.search}` === `/signin?returnTo=${encodeURIComponent(CREATE_PATH)}`);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway', exact: true }).waitFor({ state: 'visible' });
  const googleLink = page.getByRole('link', { name: 'Continue with Google', exact: true });
  assert.equal(await googleLink.getAttribute('href'), `/auth/google?returnTo=${encodeURIComponent(CREATE_PATH)}`);

  await googleLink.click();
  await page.waitForURL((url) => `${url.pathname}${url.search}` === CREATE_PATH);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'group-name');
  const focus = await page.evaluate(() => {
    const input = document.activeElement as HTMLInputElement;
    const rect = input.getBoundingClientRect();
    return { id: input.id, top: rect.top, bottom: rect.bottom, viewportHeight: window.innerHeight, visible: rect.width > 0 && rect.height > 0 };
  });
  assert.equal(focus.id, 'group-name', 'Create a family focuses the existing group creation form');
  assert.equal(focus.visible, true);
  assert.ok(focus.top >= -1 && focus.bottom <= focus.viewportHeight + 1, 'focused creation form is visible in the viewport');

  await page.locator('#group-name').fill('Landing Create Family');
  await page.getByRole('button', { name: 'Create private group' }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Landing Create Family' }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});

test('signed-in Create a family goes straight to the existing dashboard creation form', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'signed-in-create');
  await page.goto(`${server.baseUrl}/signin`);
  await devSignIn(page, { email: 'landing.signed.in@example.test', name: 'Signed In' });
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  assert.equal(await page.getByRole('link', { name: 'Join a family', exact: true }).count(), 0);
  const create = page.getByRole('link', { name: 'Create a family', exact: true });
  assert.equal(await create.getAttribute('href'), CREATE_PATH);
  assert.equal(await page.locator('.hero-actions a, .hero-actions button').count(), 1);

  await create.click();
  await page.waitForURL((url) => `${url.pathname}${url.search}` === CREATE_PATH);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement?.id === 'group-name');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'group-name');
  const inputVisible = await page.locator('#group-name').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.top >= -1 && rect.bottom <= window.innerHeight + 1;
  });
  assert.equal(inputVisible, true, 'signed-in Create a family focuses the visible group creation form');

  assert.deepEqual(errors, []);
  await context.close();
});

test('malicious or unsafe returnTo values fall back to /app while valid same-origin destinations are preserved', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'safe-return-to');
  for (const unsafe of ['https://evil.example/account', '//evil.example/account', '/\\evil.example']) {
    await page.goto(`${server.baseUrl}/signin?returnTo=${encodeURIComponent(unsafe)}`);
    await page.getByRole('heading', { name: 'Sign in to Family Gateway', exact: true }).waitFor({ state: 'visible' });
    assert.equal(
      await page.getByRole('link', { name: 'Continue with Google', exact: true }).getAttribute('href'),
      '/auth/google?returnTo=%2Fapp',
      `unsafe returnTo falls back for Google: ${unsafe}`,
    );
  }
  await page.goto(`${server.baseUrl}/signin?returnTo=${encodeURIComponent('https://evil.example/account')}`);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway', exact: true }).waitFor({ state: 'visible' });
  await devSignIn(page, { email: 'landing.safe.return@example.test', name: 'Safe Return' }, '/app');
  assert.equal(new URL(page.url()).origin, server.baseUrl, 'sign-in never redirects to another origin');

  const validContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const validPage = await validContext.newPage();
  const validErrors = collectPageErrors(validPage, 'valid-return-to');
  await validPage.goto(`${server.baseUrl}/signin?returnTo=${encodeURIComponent('/app/providers')}`);
  await validPage.getByRole('heading', { name: 'Sign in to Family Gateway', exact: true }).waitFor({ state: 'visible' });
  assert.equal(
    await validPage.getByRole('link', { name: 'Continue with Google', exact: true }).getAttribute('href'),
    '/auth/google?returnTo=%2Fapp%2Fproviders',
  );
  await devSignIn(validPage, { email: 'landing.valid.return@example.test', name: 'Valid Return' }, '/app/providers');
  await validPage.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  assert.deepEqual(validErrors, []);
  await validContext.close();

  assert.deepEqual(errors, []);
  await context.close();
});

test('existing invitation links still join a family through the sign-in returnTo flow', async () => {
  const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const ownerPage = await ownerContext.newPage();
  const ownerErrors = collectPageErrors(ownerPage, 'invite-owner');
  await ownerPage.goto(`${server.baseUrl}/`);
  await ownerPage.getByRole('link', { name: 'Create a family', exact: true }).click();
  await ownerPage.getByRole('heading', { name: 'Sign in to Family Gateway', exact: true }).waitFor({ state: 'visible' });
  await devSignIn(ownerPage, { email: 'landing.invite.owner@example.test', name: 'Invite Owner' }, CREATE_PATH);
  await ownerPage.waitForFunction(() => document.activeElement?.id === 'group-name');
  await ownerPage.locator('#group-name').fill('Landing Invite Family');
  await ownerPage.getByRole('button', { name: 'Create private group' }).click();
  await ownerPage.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  const inviteSection = ownerPage.locator('section[aria-labelledby="invite-title"]');
  await inviteSection.locator('#invite-email').fill('landing.invite.guest@example.test');
  await inviteSection.getByRole('button', { name: 'Create invitation' }).click();
  await ownerPage.waitForFunction(() => {
    const input = document.querySelector('#invite-link') as HTMLInputElement | null;
    return Boolean(input?.value && input.value.includes('/invite/'));
  });
  const inviteUrl = await inviteSection.locator('#invite-link').inputValue();
  assert.match(inviteUrl, /\/invite\/[A-Za-z0-9_-]+$/);

  const guestContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const guestPage = await guestContext.newPage();
  const guestErrors = collectPageErrors(guestPage, 'invite-guest');
  await guestPage.goto(inviteUrl);
  await guestPage.getByRole('heading', { name: 'Join Landing Invite Family' }).waitFor({ state: 'visible' });
  await guestPage.getByRole('link', { name: 'Sign in to accept' }).click();
  await guestPage.waitForURL(/\/signin\?returnTo=/);
  const returnTo = new URL(guestPage.url()).searchParams.get('returnTo');
  assert.match(returnTo ?? '', /^\/invite\/[A-Za-z0-9_-]+$/);
  await devSignIn(guestPage, { email: 'landing.invite.guest@example.test', name: 'Invite Guest' }, returnTo ?? '');
  await guestPage.getByRole('button', { name: 'Join Landing Invite Family' }).waitFor({ state: 'visible' });
  await guestPage.getByRole('button', { name: 'Join Landing Invite Family' }).click();
  await guestPage.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await guestPage.getByRole('heading', { level: 1, name: 'Landing Invite Family' }).waitFor({ state: 'visible' });
  assert.match(await guestPage.locator('body').innerText(), /Landing Invite Family/);

  assert.deepEqual(ownerErrors, []);
  assert.deepEqual(guestErrors, []);
  await guestContext.close();
  await ownerContext.close();
});

test('hero stays readable with provider logos and no illustration in light and dark themes', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const page = await context.newPage();
    const label = `${theme} theme`;
    const errors = collectPageErrors(page, label);
    await page.goto(`${server.baseUrl}/`);
    await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
    await page.waitForFunction(() => {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('.hero-providers img'));
      return images.length === 2 && images.every((image) => image.complete && image.naturalWidth > 0);
    });
    await assertNoOverflow(page, 1280, 900, label);
    const report = await readHeroLayout(page);
    assert.ok(Math.abs(report.footerRect.top - 900) <= 1, `${label}: footer begins below the first viewport`);
    assert.equal(report.heroScrollHeight <= report.heroClientHeight + 1, true, `${label}: hero does not clip`);
    assert.equal(report.hasRemovedHeroExtras, false, `${label}: hero illustration, availability line, and invitation cue stay removed`);

    const colors = await page.evaluate(() => {
      const logos = Array.from(document.querySelectorAll('.hero-providers img')).map((image) => image.getAttribute('src'));
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context2d = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
      const rgba = (value: string): [number, number, number, number] => {
        context2d.clearRect(0, 0, 1, 1);
        context2d.fillStyle = '#000000';
        context2d.fillStyle = value;
        context2d.fillRect(0, 0, 1, 1);
        const data = Array.from(context2d.getImageData(0, 0, 1, 1).data);
        return [data[0] ?? 0, data[1] ?? 0, data[2] ?? 0, data[3] ?? 0];
      };
      const linear = (channel: number) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      const luminance = ([r, g, b]: [number, number, number, number]) =>
        0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      const ratio = (foreground: string, background: string) => {
        const fgLum = luminance(rgba(foreground));
        const bgLum = luminance(rgba(background));
        return (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
      };
      const buttons = Array.from(document.querySelectorAll<HTMLElement>('.hero-actions [data-slot="button"]')).map(
        (button) => {
          const style = getComputedStyle(button);
          return { text: button.innerText.trim(), contrast: ratio(style.color, style.backgroundColor), radius: style.borderTopLeftRadius };
        },
      );
      const providerLabel = document.querySelector('.hero-providers-label') as HTMLElement;
      const labelStyle = getComputedStyle(providerLabel);
      const canvasStyle = getComputedStyle(document.body);
      const footer = document.querySelector('.site-footer') as HTMLElement;
      return {
        logos,
        buttons,
        labelContrast: ratio(labelStyle.color, canvasStyle.backgroundColor),
        footerText: footer.innerText,
      };
    });
    assert.deepEqual(
      colors.logos,
      theme === 'light'
        ? ['/brand/providers/anthropic-symbol-slate.svg', '/brand/providers/openai-blossom-black.svg']
        : ['/brand/providers/anthropic-symbol-ivory.svg', '/brand/providers/openai-blossom-white.svg'],
    );
    assert.equal(colors.buttons.length, 1, `${label}: one hero CTA`);
    for (const button of colors.buttons) {
      assert.ok(button.contrast >= 4.5, `${label}: ${button.text} contrast is ${button.contrast.toFixed(2)}:1`);
      assert.equal(button.radius, '12px');
    }
    assert.ok(colors.labelContrast >= 4.5, `${label}: provider label contrast is ${colors.labelContrast.toFixed(2)}:1`);
    assert.ok(colors.footerText.includes('Sharing unused AI usage is planned'));
    assert.ok(colors.footerText.includes('stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists'));
    assert.deepEqual(errors, []);
    await context.close();
  }
});
