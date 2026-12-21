import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const LANDING_WIDTHS = [320, 375, 414, 768, 1280, 1440];

interface LandingReport {
  viewportHeight: number;
  navHeight: number;
  heroMinHeight: number;
  heroHeight: number;
  heroExpectedHeight: number;
  heroPaddingTop: number;
  heroPaddingBottom: number;
  heroOverflowY: string;
  heroScrollHeight: number;
  heroClientHeight: number;
  heroContentInside: boolean;
  headingInside: boolean;
  headingHeight: number;
  containerPaddingLeft: number;
  footerHeight: number;
  footerMinHeight: string;
  footerTop: number;
  footerAfterHero: boolean;
  documentWidth: number;
  bodyWidth: number;
  viewportWidth: number;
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

async function readLandingReport(page: Page): Promise<LandingReport> {
  return page.evaluate(() => {
    const nav = document.querySelector('.site-nav') as HTMLElement;
    const hero = document.querySelector('.landing-page .hero') as HTMLElement;
    const container = hero.querySelector(':scope > .container') as HTMLElement;
    const heading = hero.querySelector('.hero-title') as HTMLElement;
    const footer = document.querySelector('.site-footer') as HTMLElement;
    const navRect = nav.getBoundingClientRect();
    const heroRect = hero.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const headingRect = heading.getBoundingClientRect();
    const footerRect = footer.getBoundingClientRect();
    const heroStyle = getComputedStyle(hero);
    const footerStyle = getComputedStyle(footer);
    const containerStyle = getComputedStyle(container);
    const paddingTop = parseFloat(heroStyle.paddingTop);
    const paddingBottom = parseFloat(heroStyle.paddingBottom);
    const viewportHeight = window.innerHeight;
    return {
      viewportHeight,
      navHeight: navRect.height,
      heroMinHeight: parseFloat(heroStyle.minHeight),
      heroHeight: heroRect.height,
      heroExpectedHeight: Math.max(viewportHeight - navRect.height, paddingTop + paddingBottom + containerRect.height),
      heroPaddingTop: paddingTop,
      heroPaddingBottom: paddingBottom,
      heroOverflowY: heroStyle.overflowY,
      heroScrollHeight: hero.scrollHeight,
      heroClientHeight: hero.clientHeight,
      heroContentInside: containerRect.top >= heroRect.top - 1 && containerRect.bottom <= heroRect.bottom + 1,
      headingInside:
        headingRect.height > 0 &&
        headingRect.top >= heroRect.top - 1 &&
        headingRect.bottom <= heroRect.bottom + 1 &&
        headingRect.left >= heroRect.left - 1 &&
        headingRect.right <= heroRect.right + 1,
      headingHeight: headingRect.height,
      containerPaddingLeft: parseFloat(containerStyle.paddingLeft),
      footerHeight: footerRect.height,
      footerMinHeight: footerStyle.minHeight,
      footerTop: footerRect.top + window.scrollY,
      footerAfterHero: footerRect.top >= heroRect.bottom - 1,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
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

test('landing hero fills the viewport beside the navbar and the footer follows naturally without clipping', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing-height');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  const anchors = await page.evaluate(() => ({
    sectionCount: document.querySelectorAll('.landing-page section').length,
    removedSections: document.querySelectorAll('#how-it-works, #what-works-today, .doc-section').length,
    uniqueIds: new Set(Array.from(document.querySelectorAll('[id]')).map((element) => element.id)).size ===
      document.querySelectorAll('[id]').length,
    inlineHeights: Array.from(document.querySelectorAll<HTMLElement>('.landing-page .hero')).filter(
      (section) => section.style.height.length > 0,
    ).length,
  }));
  assert.equal(anchors.sectionCount, 1, 'landing renders one hero section only');
  assert.equal(anchors.removedSections, 0, 'removed landing sections stay absent');
  assert.equal(anchors.uniqueIds, true);
  assert.equal(anchors.inlineHeights, 0, 'landing hero does not rely on inline fixed heights');

  for (const width of LANDING_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(80);
    const report = await readLandingReport(page);
    const label = `${width}px landing`;
    assert.equal(report.documentWidth <= report.viewportWidth, true, `${label} does not overflow horizontally`);
    assert.equal(report.bodyWidth <= report.viewportWidth, true, `${label} body does not overflow horizontally`);
    assert.ok(
      Math.abs(report.heroMinHeight - (report.viewportHeight - report.navHeight)) <= 1,
      `${label}: hero min-height subtracts the measured navbar height (${report.heroMinHeight} vs ${report.viewportHeight - report.navHeight})`,
    );
    assert.ok(report.heroHeight >= report.heroMinHeight - 1, `${label}: hero keeps at least its remaining-viewport min-height`);
    assert.ok(
      Math.abs(report.heroHeight - report.heroExpectedHeight) <= 2,
      `${label}: hero grows from min-height and content without a fixed height (${report.heroHeight} vs ${report.heroExpectedHeight})`,
    );
    assert.ok(report.heroScrollHeight <= report.heroClientHeight + 1, `${label}: hero does not clip content`);
    assert.notEqual(report.heroOverflowY, 'hidden', `${label}: hero does not hide overflow`);
    assert.equal(report.heroContentInside, true, `${label}: hero content stays inside hero bounds`);
    assert.equal(report.headingInside, true, `${label}: hero heading stays visible inside the hero`);
    assert.ok(report.headingHeight > 0);
    assert.ok(report.heroPaddingTop >= 48 && report.heroPaddingTop <= 80, `${label}: hero keeps generous vertical padding`);
    assert.ok(Math.abs(report.heroPaddingTop - report.heroPaddingBottom) <= 1, `${label}: hero padding is even`);
    if (width >= 1280) {
      assert.ok(report.containerPaddingLeft >= 48 && report.containerPaddingLeft <= 64, `${label}: desktop gutter stays generous`);
      assert.ok(Math.abs(report.heroHeight - report.heroMinHeight) <= 1, `${label}: desktop hero fills the remaining viewport`);
      assert.ok(Math.abs(report.footerTop - report.viewportHeight) <= 1, `${label}: footer begins at the first viewport bottom`);
    } else {
      assert.ok(report.containerPaddingLeft >= 16 && report.containerPaddingLeft <= 48, `${label}: mobile/tablet gutter stays usable`);
    }
    assert.equal(report.footerAfterHero, true, `${label}: footer follows the hero without overlap`);
    assert.ok(['0px', 'auto', 'none'].includes(report.footerMinHeight), `${label}: footer has no artificial min-height`);
    assert.ok(report.footerHeight < report.viewportHeight, `${label}: footer stays shorter than one viewport`);
    if (width <= 414) {
      assert.ok(report.heroHeight > report.heroMinHeight + 20, `${label}: long mobile hero grows beyond min-height instead of clipping`);
    }
  }

  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto(`${server.baseUrl}/#what-works-today`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#what-works-today, #how-it-works, .doc-section').count(), 0, 'removed landing hashes do not create hidden sections');

  assert.deepEqual(errors, []);
  await context.close();
});

test('reduced motion keeps landing scrolling instant and the footer reachable', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing-reduced-motion');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
  await page.locator('.site-footer').evaluate((element) => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.waitForTimeout(40);
  const footer = await page.locator('.site-footer').boundingBox();
  assert.ok(footer && footer.y >= -1 && footer.y < 812, 'footer scrolls into view under reduced motion');
  assert.equal(await page.locator('.landing-page section').count(), 1);
  assert.deepEqual(errors, []);
  await context.close();
});

test('public and signed-in section spacing roughly doubles outside related controls and scales for mobile', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'section-spacing');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  const landingDesktop = await page.evaluate(() => {
    const hero = document.querySelector('.landing-page .hero') as HTMLElement;
    const container = hero.querySelector(':scope > .container') as HTMLElement;
    return {
      heroPaddingTop: parseFloat(getComputedStyle(hero).paddingTop),
      gutter: parseFloat(getComputedStyle(container).paddingLeft),
    };
  });
  assert.ok(landingDesktop.heroPaddingTop >= 64 && landingDesktop.heroPaddingTop <= 80, 'landing hero keeps generous vertical padding');
  assert.ok(landingDesktop.gutter >= 48 && landingDesktop.gutter <= 64, 'landing hero keeps generous horizontal gutters');

  await page.goto(`${server.baseUrl}/docs`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  const docsDesktop = await page.evaluate(() => {
    const sections = document.querySelector('.docs-sections') as HTMLElement;
    const article = document.querySelector('.docs-article') as HTMLElement;
    const pageElement = document.querySelector('.docs-page') as HTMLElement;
    const pager = document.querySelector('.docs-pager') as HTMLElement | null;
    return {
      sectionsGap: parseFloat(getComputedStyle(sections).rowGap),
      articleGap: parseFloat(getComputedStyle(article).rowGap),
      pageBottom: parseFloat(getComputedStyle(pageElement).paddingBottom),
      pagerTop: pager ? parseFloat(getComputedStyle(pager).marginTop) : 0,
    };
  });
  assert.ok(docsDesktop.sectionsGap >= 60 && docsDesktop.sectionsGap <= 80, `docs section gap doubled at desktop (${docsDesktop.sectionsGap})`);
  assert.ok(docsDesktop.articleGap >= 44 && docsDesktop.articleGap <= 56, 'docs head-to-content gap grows without excess');
  assert.equal(docsDesktop.pageBottom, 96, 'docs page bottom breathing room doubles from 48px to 96px');
  assert.ok(docsDesktop.pagerTop >= 60 && docsDesktop.pagerTop <= 68, 'docs pager separation grows from 40px to 64px');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  const docsMobile = await page.evaluate(() => {
    const sections = document.querySelector('.docs-sections') as HTMLElement;
    const pageElement = document.querySelector('.docs-page') as HTMLElement;
    return {
      sectionsGap: parseFloat(getComputedStyle(sections).rowGap),
      pageBottom: parseFloat(getComputedStyle(pageElement).paddingBottom),
    };
  });
  assert.ok(docsMobile.sectionsGap >= 48 && docsMobile.sectionsGap <= 56, 'mobile docs sections keep readable separation');
  assert.equal(docsMobile.pageBottom, 96);

  await page.setViewportSize({ width: 1280, height: 900 });
  await devSignIn(page, 'spacing.audit@example.test', 'Spacing Audit');
  const dashboardDesktop = await page.evaluate(() => {
    const overview = document.querySelector('.overview-grid') as HTMLElement;
    const sections = Array.from(document.querySelectorAll('.app-main .dash-section')) as HTMLElement[];
    const first = sections[0] as HTMLElement;
    const second = sections[1] as HTMLElement;
    const firstRect = first.getBoundingClientRect();
    const secondRect = second.getBoundingClientRect();
    const formGrid = document.querySelector('.app-main .form-grid') as HTMLElement;
    const formPanel = document.querySelector('.app-main .form-panel') as HTMLElement;
    return {
      overviewTop: parseFloat(getComputedStyle(overview).marginTop),
      sectionMargin: parseFloat(getComputedStyle(first).marginTop),
      sectionGap: secondRect.top - firstRect.bottom,
      sectionOrder: sections.length,
      formGridGap: parseFloat(getComputedStyle(formGrid).rowGap),
      formPanelGap: parseFloat(getComputedStyle(formPanel).rowGap),
    };
  });
  assert.equal(dashboardDesktop.overviewTop, 48, 'dashboard overview separation doubles from 20px to 48px again');
  assert.equal(dashboardDesktop.sectionMargin, 48, 'dashboard section separation doubles from 24px to 48px at desktop');
  assert.ok(Math.abs(dashboardDesktop.sectionGap - 48) <= 1, `dashboard sections have a 48px gap (${dashboardDesktop.sectionGap})`);
  assert.ok(dashboardDesktop.sectionOrder >= 4);
  assert.equal(dashboardDesktop.formGridGap, 16, 'related form grid spacing stays compact');
  assert.ok(dashboardDesktop.formPanelGap >= 16 && dashboardDesktop.formPanelGap <= 20, 'related form control spacing stays compact');

  await page.locator('#group-name').fill('Spacing House');
  await page.getByRole('button', { name: 'Create private group' }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Spacing House' }).waitFor({ state: 'visible' });
  const groupUrl = page.url();
  const groupDesktop = await page.evaluate(() => {
    const head = document.querySelector('.page-head') as HTMLElement;
    const sections = Array.from(document.querySelectorAll('.app-main .dash-section')) as HTMLElement[];
    const first = sections[0] as HTMLElement;
    const second = sections[1] as HTMLElement;
    return {
      headTop: parseFloat(getComputedStyle(head).paddingTop),
      headBottom: parseFloat(getComputedStyle(head).paddingBottom),
      sectionGap: second.getBoundingClientRect().top - first.getBoundingClientRect().bottom,
    };
  });
  assert.ok(groupDesktop.headTop >= 56 && groupDesktop.headTop <= 64, 'page head top spacing grows gently');
  assert.ok(groupDesktop.headBottom >= 40 && groupDesktop.headBottom <= 48, 'page head bottom spacing grows gently');
  assert.ok(Math.abs(groupDesktop.sectionGap - 48) <= 1, 'group sections keep the doubled 48px desktop gap');

  for (const [path, label] of [
    ['/app/providers', 'providers'],
    ['/app/tools', 'tools'],
  ] as const) {
    await page.goto(`${server.baseUrl}${path}`);
    await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    const spacing = await page.evaluate(() => {
      const sections = Array.from(document.querySelectorAll('.app-main .dash-section')) as HTMLElement[];
      return sections.map((section) => ({
        marginTop: parseFloat(getComputedStyle(section).marginTop),
        gapToNext: section.nextElementSibling && (section.nextElementSibling as HTMLElement).classList.contains('dash-section')
          ? (section.nextElementSibling as HTMLElement).getBoundingClientRect().top - section.getBoundingClientRect().bottom
          : null,
      }));
    });
    assert.ok(spacing.length >= 2, `${label} exposes multiple distinct sections`);
    for (const section of spacing) {
      assert.equal(section.marginTop, 48, `${label} section spacing is doubled at desktop`);
      if (section.gapToNext !== null) assert.ok(Math.abs(section.gapToNext - 48) <= 1);
    }
  }

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await page.goto(`${server.baseUrl}/app/tools`);
  await page.getByRole('heading', { name: 'Coding tools' }).waitFor({ state: 'visible' });
  const toolsMobile = await page.evaluate(() => {
    const sections = Array.from(document.querySelectorAll('.app-main .dash-section')) as HTMLElement[];
    return sections.map((section) => parseFloat(getComputedStyle(section).marginTop));
  });
  assert.ok(toolsMobile.length >= 2);
  for (const margin of toolsMobile) assert.equal(margin, 40, 'mobile section separation doubles from 20px to 40px');

  await page.goto(`${server.baseUrl}/docs`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  const docsAtMobile = await page.evaluate(() => {
    const sections = document.querySelector('.docs-sections') as HTMLElement;
    return parseFloat(getComputedStyle(sections).rowGap);
  });
  assert.ok(docsAtMobile >= 48 && docsAtMobile <= 56);

  await page.goto(groupUrl);
  await page.locator('#main h1').waitFor({ state: 'visible' });
  const groupMobile = await page.evaluate(() => {
    const sections = Array.from(document.querySelectorAll('.app-main .dash-section')) as HTMLElement[];
    const first = sections[0] as HTMLElement;
    const second = sections[1] as HTMLElement;
    return {
      marginTop: parseFloat(getComputedStyle(first).marginTop),
      gap: second.getBoundingClientRect().top - first.getBoundingClientRect().bottom,
    };
  });
  assert.equal(groupMobile.marginTop, 40);
  assert.ok(Math.abs(groupMobile.gap - 40) <= 1);
  await assertNoOverflow(page, 320, 'spaced group mobile');
  await assertNoOverflow(page, 375, 'spaced group mobile');

  const signedOutContext = await browser.newContext({ viewport: { width: 375, height: 900 } });
  const signedOutPage = await signedOutContext.newPage();
  await signedOutPage.goto(`${server.baseUrl}/signin`);
  await signedOutPage.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  const authMobile = await signedOutPage.evaluate(() => {
    const wrap = document.querySelector('.auth-wrap') as HTMLElement;
    return parseFloat(getComputedStyle(wrap).paddingTop);
  });
  assert.ok(authMobile >= 48, 'auth panel keeps generous top spacing on mobile');
  await signedOutContext.close();

  assert.deepEqual(errors, []);
  await context.close();
});
