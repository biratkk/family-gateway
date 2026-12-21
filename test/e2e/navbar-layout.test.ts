import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const RESPONSIVE_WIDTHS = [320, 375, 414, 768, 900, 1024, 1280];

interface FocusDescriptor {
  tag: string;
  text: string;
  className: string;
  testId: string | null;
  ariaLabel: string | null;
}

interface HeaderLayout {
  directChildren: string[];
  navRightChildren: string[];
  innerLeft: number;
  innerRight: number;
  contentLeft: number;
  contentRight: number;
  brandLeft: number;
  brandRight: number;
  navRightLeft: number;
  navRightRight: number;
  linksLeft: number;
  linksRight: number;
  actionsLeft: number;
  actionsRight: number;
  signInLeft: number;
  signInRight: number;
  triggerLeft: number;
  triggerRight: number;
  triggerWidth: number;
  triggerHeight: number;
  triggerRadius: number;
  menuToggleDisplay: string;
  navLinkLabels: string[];
  navLinkHrefs: string[];
  containsProviderStatusLink: boolean;
  signInVisible: boolean;
  signOutVisible: boolean;
  navUserVisible: boolean;
  navUserText: string;
}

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

async function devSignIn(page: Page, email: string, name: string): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(email);
  await page.locator('#dev-name').fill(name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
}

async function activeDescriptor(page: Page): Promise<FocusDescriptor> {
  return page.evaluate(() => {
    const element = document.activeElement as HTMLElement | null;
    const className = typeof element?.className === 'string' ? element.className : '';
    return {
      tag: element?.tagName ?? '',
      text: (element?.innerText ?? '').trim().replace(/\s+/g, ' '),
      className,
      testId: element?.getAttribute('data-testid') ?? null,
      ariaLabel: element?.getAttribute('aria-label') ?? null,
    };
  });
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

async function readHeaderLayout(page: Page): Promise<HeaderLayout> {
  return page.evaluate(() => {
    const inner = document.querySelector('.site-nav .site-nav__inner') as HTMLElement;
    const brand = document.querySelector('.site-nav .brand') as HTMLElement;
    const navRight = document.querySelector('.site-nav .nav-right') as HTMLElement;
    const links = document.querySelector('.site-nav .nav-links') as HTMLElement;
    const actions = document.querySelector('.site-nav .nav-actions') as HTMLElement;
    const signIn = document.querySelector('.site-nav .nav-cta') as HTMLElement | null;
    const trigger = document.querySelector('.site-nav [data-testid="theme-menu-trigger"]') as HTMLElement;
    const menuToggle = document.querySelector('.site-nav .menu-toggle') as HTMLElement;
    const signOut = document.querySelector('.site-nav .nav-actions [data-slot="button"]:not([data-testid="theme-menu-trigger"])');
    const primaryAction = (signIn ?? signOut) as HTMLElement;
    const navUser = document.querySelector('.site-nav .nav-user') as HTMLElement | null;
    const rect = (element: Element) => element.getBoundingClientRect();
    const innerRect = rect(inner);
    const innerStyle = getComputedStyle(inner);
    const contentLeft = innerRect.left + parseFloat(innerStyle.paddingLeft);
    const contentRight = innerRect.right - parseFloat(innerStyle.paddingRight);
    const brandRect = rect(brand);
    const navRightRect = rect(navRight);
    const linksRect = rect(links);
    const actionsRect = rect(actions);
    const signInRect = rect(primaryAction);
    const triggerRect = rect(trigger);
    const linkElements = Array.from(links.querySelectorAll('a')) as HTMLAnchorElement[];
    const visible = (element: Element | null): boolean => {
      if (!element) return false;
      const style = getComputedStyle(element);
      const box = rect(element);
      return style.display !== 'none' && style.visibility !== 'hidden' && box.width > 0 && box.height > 0;
    };
    return {
      directChildren: Array.from(inner.children).map((child) => (child as HTMLElement).className),
      navRightChildren: Array.from(navRight.children).map((child) => (child as HTMLElement).className),
      innerLeft: innerRect.left,
      innerRight: innerRect.right,
      contentLeft,
      contentRight,
      brandLeft: brandRect.left,
      brandRight: brandRect.right,
      navRightLeft: navRightRect.left,
      navRightRight: navRightRect.right,
      linksLeft: linksRect.left,
      linksRight: linksRect.right,
      actionsLeft: actionsRect.left,
      actionsRight: actionsRect.right,
      signInLeft: signInRect.left,
      signInRight: signInRect.right,
      triggerLeft: triggerRect.left,
      triggerRight: triggerRect.right,
      triggerWidth: triggerRect.width,
      triggerHeight: triggerRect.height,
      triggerRadius: parseFloat(getComputedStyle(trigger).borderTopLeftRadius),
      menuToggleDisplay: getComputedStyle(menuToggle).display,
      navLinkLabels: linkElements.map((link) => (link.textContent ?? '').trim()),
      navLinkHrefs: linkElements.map((link) => link.getAttribute('href') ?? ''),
      containsProviderStatusLink: Array.from(document.querySelectorAll('.site-nav a')).some((link) =>
        (link.textContent ?? '').trim().toLowerCase().includes('provider status'),
      ),
      signInVisible: visible(primaryAction),
      signOutVisible: visible(signOut),
      navUserVisible: visible(navUser),
      navUserText: (navUser?.textContent ?? '').trim(),
    };
  });
}

test('desktop marketing header is two left-logo/right-nav containers without Provider status, with keyboard order and working anchors', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'navbar-desktop-public');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  const layout = await readHeaderLayout(page);
  assert.deepEqual(layout.directChildren, ['brand', 'nav-right']);
  assert.deepEqual(layout.navRightChildren, ['nav-links', 'nav-actions']);
  assert.deepEqual(layout.navLinkLabels, ['How it works', 'Docs']);
  assert.deepEqual(layout.navLinkHrefs, ['/#how-it-works', '/docs']);
  assert.equal(layout.containsProviderStatusLink, false, 'Provider status is removed from the navbar');
  assert.equal(layout.signInVisible, true);
  assert.ok(layout.signInLeft >= layout.linksRight, 'Sign in follows the nav links without overlap');
  assert.ok(layout.signInLeft - layout.linksRight <= 24, 'remaining nav links sit immediately left of Sign in');
  assert.ok(
    Math.abs((layout.linksLeft + layout.linksRight) / 2 - (layout.contentLeft + layout.contentRight) / 2) > 24,
    'nav links are right-aligned, not centered',
  );
  assert.ok(Math.abs(layout.brandLeft - layout.contentLeft) <= 1, 'logo anchors the left container');
  assert.ok(layout.navRightRight <= layout.contentRight + 1, 'right container anchors the inner right edge');
  assert.ok(layout.brandRight < layout.navRightLeft, 'logo and right container do not overlap');
  assert.ok(layout.actionsLeft >= layout.linksRight, 'nav actions sit beside, not over, the links');
  assert.ok(layout.triggerLeft >= layout.signInRight - 1, 'theme toggle sits after Sign in inside the right container');
  assert.ok(layout.triggerRight <= layout.contentRight + 1, 'theme toggle fits inside the header');
  assert.ok(layout.triggerWidth >= 44 && layout.triggerHeight >= 44, 'theme toggle keeps a 44px target');
  assert.equal(layout.triggerRadius, 12, 'theme toggle uses 12px button corners');
  assert.equal(layout.menuToggleDisplay, 'none', 'mobile menu control is hidden on desktop');

  const anchors = await page.evaluate(() => {
    const section = document.getElementById('what-works-today');
    const oldProviderSection = document.getElementById('provider-status');
    const hero = document.querySelector('.hero-actions a[href="#what-works-today"]') as HTMLAnchorElement | null;
    const compare = Array.from(document.querySelectorAll('a')).find(
      (link) => (link.textContent ?? '').trim() === 'Compare providers',
    ) as HTMLAnchorElement | undefined;
    return {
      sectionExists: Boolean(section),
      oldProviderSectionExists: Boolean(oldProviderSection),
      sectionHeading: section?.querySelector('h2')?.textContent?.trim() ?? '',
      heroHref: hero?.getAttribute('href') ?? '',
      compareHref: compare?.getAttribute('href') ?? '',
    };
  });
  assert.equal(anchors.sectionExists, true, 'the What works today section stays on the page');
  assert.equal(anchors.oldProviderSectionExists, false, 'negative Provider status section is removed from marketing');
  assert.equal(anchors.sectionHeading, 'What works today');
  assert.equal(anchors.heroHref, '#what-works-today');
  assert.equal(anchors.compareHref, '', 'the removed closing panel no longer links to Compare providers');

  await page.getByRole('link', { name: 'See what works today' }).click();
  await page.waitForFunction(() => window.location.hash === '#what-works-today');
  await page.locator('#what-works-today').waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const focusOrder: FocusDescriptor[] = [];
  for (let index = 0; index < 6; index += 1) {
    await page.keyboard.press('Tab');
    focusOrder.push(await activeDescriptor(page));
  }
  assert.equal(focusOrder[0]?.className, 'skip-link');
  assert.match(focusOrder[1]?.className ?? '', /\bbrand\b/);
  assert.equal(focusOrder[2]?.text, 'How it works');
  assert.equal(focusOrder[3]?.text, 'Docs');
  assert.equal(focusOrder[4]?.text, 'Sign in');
  assert.equal(focusOrder[5]?.testId, 'theme-menu-trigger');
  assert.match(focusOrder[5]?.ariaLabel ?? '', /^Theme: /);
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'theme-menu-trigger');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'theme-menu-trigger');

  for (const width of RESPONSIVE_WIDTHS) {
    await assertNoOverflow(page, width, 'desktop marketing header');
    if (width >= 900) {
      const sized = await readHeaderLayout(page);
      assert.deepEqual(sized.navLinkLabels, ['How it works', 'Docs']);
      assert.equal(sized.signInVisible, true);
      assert.ok(sized.brandRight < sized.navRightLeft, `marketing header containers do not overlap at ${width}px`);
      assert.ok(sized.triggerWidth >= 44 && sized.triggerHeight >= 44, `theme trigger fits at ${width}px`);
    } else {
      assert.equal(await page.locator('.site-nav .nav-links').isVisible(), false, `nav links collapse at ${width}px`);
      assert.equal(await page.getByTestId('theme-menu-trigger').isVisible(), false, `desktop theme trigger hides at ${width}px`);
      assert.equal(await page.locator('.site-nav .nav-cta').isVisible(), true, `Sign in stays visible at ${width}px`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  assert.deepEqual(errors, []);
  await context.close();
});

test('signed-in desktop header keeps Docs and account controls in the right container and fits tablet and desktop widths', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'navbar-desktop-app');
  await devSignIn(page, 'navbar.app@example.test', 'Alexandria Cassandra Montgomery-Wellington');
  assert.equal(await page.title(), 'Overview · Family Gateway');

  const layout = await readHeaderLayout(page);
  assert.deepEqual(layout.directChildren, ['brand', 'nav-right']);
  assert.deepEqual(layout.navRightChildren, ['nav-links', 'nav-actions']);
  assert.deepEqual(layout.navLinkLabels, ['Overview', 'Providers', 'Coding tools', 'Docs']);
  assert.equal(layout.containsProviderStatusLink, false);
  assert.equal(layout.signOutVisible, true, 'Sign out remains available');
  assert.equal(layout.navUserVisible, true, 'signed-in user label remains available on desktop');
  assert.match(layout.navUserText, /Alexandria/);
  assert.ok(
    Math.abs((layout.linksLeft + layout.linksRight) / 2 - (layout.contentLeft + layout.contentRight) / 2) > 24,
    'signed-in nav links are right-aligned, not centered',
  );
  assert.ok(Math.abs(layout.brandLeft - layout.contentLeft) <= 1, 'signed-in logo anchors the left container');
  assert.ok(Math.abs(layout.navRightRight - layout.contentRight) <= 1, 'signed-in right container anchors the right edge');
  assert.ok(layout.actionsLeft >= layout.linksRight - 1, 'account actions sit immediately right of links');
  assert.ok(layout.actionsLeft - layout.linksRight <= 24, 'signed-in links sit immediately left of account actions');
  assert.ok(layout.triggerLeft >= layout.actionsLeft && layout.triggerRight <= layout.contentRight + 1);
  assert.ok(layout.triggerWidth >= 44 && layout.triggerHeight >= 44);
  const docsLink = page.locator('.site-nav .nav-links').getByRole('link', { name: 'Docs', exact: true });
  assert.equal(await docsLink.getAttribute('href'), '/docs');

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const focusOrder: FocusDescriptor[] = [];
  for (let index = 0; index < 8; index += 1) {
    await page.keyboard.press('Tab');
    focusOrder.push(await activeDescriptor(page));
  }
  assert.equal(focusOrder[0]?.className, 'skip-link');
  assert.match(focusOrder[1]?.className ?? '', /\bbrand\b/);
  assert.deepEqual(
    focusOrder.slice(2, 6).map((item) => item.text),
    ['Overview', 'Providers', 'Coding tools', 'Docs'],
  );
  assert.equal(focusOrder[6]?.text, 'Sign out');
  assert.equal(focusOrder[7]?.testId, 'theme-menu-trigger');

  for (const width of RESPONSIVE_WIDTHS) {
    await assertNoOverflow(page, width, 'signed-in header');
    if (width >= 900) {
      const sized = await readHeaderLayout(page);
      assert.deepEqual(sized.navLinkLabels, ['Overview', 'Providers', 'Coding tools', 'Docs']);
      assert.equal(sized.signOutVisible, true);
      assert.ok(sized.linksLeft >= sized.brandRight - 1, `links do not overlap brand at ${width}px`);
      assert.ok(sized.actionsLeft >= sized.linksRight - 1, `actions do not overlap links at ${width}px`);
      assert.ok(sized.triggerRight <= sized.contentRight + 1, `theme trigger fits at ${width}px`);
      assert.equal(sized.triggerWidth >= 44 && sized.triggerHeight >= 44, true);
    } else {
      assert.equal(await page.locator('.site-nav .nav-links').isVisible(), false);
      assert.equal(await page.getByTestId('theme-menu-trigger').isVisible(), false);
      assert.equal(await page.getByRole('button', { name: 'Sign out' }).isVisible(), true, `Sign out stays visible at ${width}px`);
    }
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await docsLink.click();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});

test('mobile menus keep auth and Docs navigation, theme options, 44px targets, keyboard order, and fit narrow screens', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'navbar-mobile');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  for (const width of [320, 375, 414, 768]) {
    await assertNoOverflow(page, width, 'mobile marketing header');
    const mobileHeader = await page.evaluate(() => {
      const brand = document.querySelector('.site-nav .brand')!.getBoundingClientRect();
      const navRight = document.querySelector('.site-nav .nav-right')!.getBoundingClientRect();
      const signIn = document.querySelector('.site-nav .nav-cta')!.getBoundingClientRect();
      const menu = document.querySelector('.site-nav .menu-toggle')!.getBoundingClientRect();
      const inner = document.querySelector('.site-nav__inner')!;
      const innerRect = inner.getBoundingClientRect();
      const innerStyle = getComputedStyle(inner);
      return {
        brandRight: brand.right,
        navRightLeft: navRight.left,
        signInWidth: signIn.width,
        signInHeight: signIn.height,
        menuWidth: menu.width,
        menuHeight: menu.height,
        menuRight: menu.right,
        contentLeft: innerRect.left + parseFloat(innerStyle.paddingLeft),
        contentRight: innerRect.right - parseFloat(innerStyle.paddingRight),
        brandLeft: brand.left,
      };
    });
    assert.ok(Math.abs(mobileHeader.brandLeft - mobileHeader.contentLeft) <= 1, `logo stays left at ${width}px`);
    assert.ok(mobileHeader.brandRight <= mobileHeader.navRightLeft + 1, `logo and controls do not overlap at ${width}px`);
    assert.ok(mobileHeader.signInWidth >= 44 && mobileHeader.signInHeight >= 44, `Sign in target at ${width}px`);
    assert.ok(mobileHeader.menuWidth >= 44 && mobileHeader.menuHeight >= 44, `menu target at ${width}px`);
    assert.ok(mobileHeader.menuRight <= mobileHeader.contentRight + 1, `mobile controls fit at ${width}px`);
  }
  await page.setViewportSize({ width: 375, height: 900 });

  const menuButton = page.getByRole('button', { name: 'Open menu' });
  await menuButton.focus();
  await page.keyboard.press('Enter');
  const sheet = page.locator('#site-menu');
  await sheet.waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('button', { name: 'Close menu' }).getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await sheet.locator('.nav-link').allInnerTexts(), ['How it works', 'Docs']);
  assert.equal(await sheet.getByRole('link', { name: 'Provider status', exact: true }).count(), 0, 'mobile menu omits Provider status');
  assert.equal(await sheet.getByRole('link', { name: 'Docs', exact: true }).isVisible(), true);
  const themeGroup = sheet.getByRole('group', { name: 'Theme' });
  await themeGroup.waitFor({ state: 'visible' });

  const focusOrder: FocusDescriptor[] = [];
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press('Tab');
    focusOrder.push(await activeDescriptor(page));
  }
  assert.deepEqual(
    focusOrder.map((item) => item.text),
    ['How it works', 'Docs', 'Light', 'Dark', 'System'],
    'keyboard Tab order enters links then theme options in the mobile menu',
  );
  for (const target of await sheet.locator('.nav-link, .theme-option').all()) {
    const box = await target.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, 'mobile menu targets stay at least 44x44');
    assert.equal(await target.evaluate((element) => getComputedStyle(element).borderTopLeftRadius), '12px');
  }
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open menu');

  await page.getByRole('button', { name: 'Open menu' }).click();
  await sheet.waitFor({ state: 'visible' });
  await assertNoOverflow(page, 320, 'mobile marketing menu open');
  await page.setViewportSize({ width: 375, height: 900 });
  await sheet.getByRole('link', { name: 'Docs', exact: true }).click();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#site-menu').count(), 0);

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  await page.locator('.site-nav .nav-cta').click();
  await page.waitForURL(/\/signin$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill('navbar.mobile@example.test');
  await page.locator('#dev-name').fill('Mobile Nav Tester');
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });

  for (const width of [320, 375, 414]) {
    await assertNoOverflow(page, width, 'mobile signed-in header');
    const signOutBox = await page.getByRole('button', { name: 'Sign out' }).boundingBox();
    const menuBox = await page.getByRole('button', { name: 'Open menu' }).boundingBox();
    assert.ok(signOutBox && signOutBox.width >= 44 && signOutBox.height >= 44, `Sign out fits at ${width}px`);
    assert.ok(menuBox && menuBox.width >= 44 && menuBox.height >= 44, `app menu fits at ${width}px`);
  }
  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: 'Open menu' }).focus();
  await page.keyboard.press('Enter');
  const appSheet = page.locator('#app-menu');
  await appSheet.waitFor({ state: 'visible' });
  assert.deepEqual(
    await appSheet.locator('.nav-link').allInnerTexts(),
    ['Overview', 'Providers', 'Coding tools', 'Docs'],
    'signed-in mobile menu preserves all account navigation and Docs',
  );
  assert.equal(await appSheet.getByRole('link', { name: 'Provider status', exact: true }).count(), 0);
  assert.match(await appSheet.innerText(), /Signed in as Mobile Nav Tester/);
  await appSheet.getByRole('group', { name: 'Theme' }).waitFor({ state: 'visible' });
  for (const target of await appSheet.locator('.nav-link, .theme-option').all()) {
    const box = await target.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, 'signed-in mobile menu targets stay at least 44x44');
  }
  await page.keyboard.press('Escape');
  await appSheet.waitFor({ state: 'hidden' });

  assert.deepEqual(errors, []);
  await context.close();
});
