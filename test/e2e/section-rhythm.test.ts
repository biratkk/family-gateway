import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const LANDING_SECTION_IDS = ['how-it-works', 'what-works-today', 'house-rules'];
const WIDTHS = [320, 375, 414, 768, 1280, 1440];

interface LandingSectionReport {
  className: string;
  id: string;
  minHeight: number;
  height: number;
  paddingTop: number;
  paddingBottom: number;
  containerPaddingLeft: number;
  expectedHeight: number;
  scrollHeight: number;
  clientHeight: number;
  overflowY: string;
  contentInside: boolean;
  headingInside: boolean;
  headingHeight: number;
  top: number;
  bottom: number;
}

interface LandingReport {
  viewportHeight: number;
  sections: LandingSectionReport[];
  footer: { height: number; minHeight: string; top: number };
  noOverlap: boolean;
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
    const sections = Array.from(
      document.querySelectorAll('.landing-page .hero, .landing-page .doc-section'),
    ) as HTMLElement[];
    const viewportHeight = window.innerHeight;
    const reports = sections.map((section) => {
      const rect = section.getBoundingClientRect();
      const style = getComputedStyle(section);
      const container = section.querySelector(':scope > .container') as HTMLElement;
      const containerRect = container.getBoundingClientRect();
      const containerStyle = getComputedStyle(container);
      const heading = section.querySelector('.hero-title, .doc-title') as HTMLElement;
      const headingRect = heading.getBoundingClientRect();
      const paddingTop = parseFloat(style.paddingTop);
      const paddingBottom = parseFloat(style.paddingBottom);
      return {
        className: section.className,
        id: section.id,
        minHeight: parseFloat(style.minHeight),
        height: rect.height,
        paddingTop,
        paddingBottom,
        containerPaddingLeft: parseFloat(containerStyle.paddingLeft),
        expectedHeight: Math.max(viewportHeight, paddingTop + paddingBottom + containerRect.height),
        scrollHeight: section.scrollHeight,
        clientHeight: section.clientHeight,
        overflowY: style.overflowY,
        contentInside: containerRect.top >= rect.top - 1 && containerRect.bottom <= rect.bottom + 1,
        headingInside:
          headingRect.height > 0 &&
          headingRect.top >= rect.top - 1 &&
          headingRect.bottom <= rect.bottom + 1 &&
          headingRect.left >= rect.left - 1 &&
          headingRect.right <= rect.right + 1,
        headingHeight: headingRect.height,
        top: rect.top + window.scrollY,
        bottom: rect.bottom + window.scrollY,
      };
    });
    const footer = document.querySelector('.site-footer') as HTMLElement;
    const footerRect = footer.getBoundingClientRect();
    const footerStyle = getComputedStyle(footer);
    const lastSection = sections[sections.length - 1];
    return {
      viewportHeight,
      sections: reports,
      footer: {
        height: footerRect.height,
        minHeight: footerStyle.minHeight,
        top: footerRect.top + window.scrollY,
      },
      noOverlap:
        sections.every((section, index) => {
          if (index === 0) return true;
          const previous = sections[index - 1] as HTMLElement;
          return section.getBoundingClientRect().top >= previous.getBoundingClientRect().bottom - 1;
        }) && (lastSection ? footerRect.top >= lastSection.getBoundingClientRect().bottom - 1 : false),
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

test('landing hero and every distinct section use full-viewport min-height without fixed clipping, overflow, or overlap', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing-height');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  const anchors = await page.evaluate(() => ({
    ids: Array.from(document.querySelectorAll('.landing-page .doc-section')).map((section) => section.id),
    uniqueIds: new Set(Array.from(document.querySelectorAll('[id]')).map((element) => element.id)).size ===
      document.querySelectorAll('[id]').length,
    inlineHeights: Array.from(
      document.querySelectorAll<HTMLElement>('.landing-page .hero, .landing-page .doc-section'),
    ).filter((section) => section.style.height.length > 0).length,
  }));
  assert.deepEqual(anchors.ids, LANDING_SECTION_IDS, 'all distinct landing sections expose hash anchors');
  assert.equal(anchors.uniqueIds, true);
  assert.equal(anchors.inlineHeights, 0, 'landing sections do not rely on inline fixed heights');

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(80);
    const report = await readLandingReport(page);
    assert.equal(report.sections.length, 4, 'landing has one hero and three distinct sections');
    assert.equal(report.documentWidth <= report.viewportWidth, true, `landing does not overflow at ${width}px`);
    assert.equal(report.bodyWidth <= report.viewportWidth, true, `landing body does not overflow at ${width}px`);
    assert.equal(report.noOverlap, true, `landing sections and footer do not overlap at ${width}px`);

    for (const section of report.sections) {
      const label = section.id || 'hero';
      assert.equal(section.minHeight, report.viewportHeight, `${width}px ${label} resolves min-height: 100svh to the viewport height`);
      assert.ok(section.height >= report.viewportHeight - 1, `${width}px ${label} is at least one viewport tall`);
      assert.ok(
        Math.abs(section.height - section.expectedHeight) <= 2,
        `${width}px ${label} grows from min-height/content without a fixed height (${section.height} vs ${section.expectedHeight})`,
      );
      assert.ok(section.scrollHeight <= section.clientHeight + 1, `${width}px ${label} does not clip its content`);
      assert.notEqual(section.overflowY, 'hidden', `${width}px ${label} does not hide overflow`);
      assert.equal(section.contentInside, true, `${width}px ${label} keeps content inside its bounds`);
      assert.equal(section.headingInside, true, `${width}px ${label} keeps its heading visible inside the section`);
      assert.ok(section.headingHeight > 0);
      if (section.className.includes('hero')) {
        assert.ok(section.paddingTop >= 48 && section.paddingTop <= 80, `${width}px hero keeps generous vertical padding`);
      } else {
        assert.ok(section.paddingTop >= 64 && section.paddingTop <= 112, `${width}px ${label} keeps generous section padding`);
        assert.ok(section.paddingBottom >= 64 && section.paddingBottom <= 112, `${width}px ${label} keeps generous bottom padding`);
      }
      if (width >= 1280) {
        assert.ok(section.containerPaddingLeft >= 48 && section.containerPaddingLeft <= 64, `${width}px ${label} keeps generous horizontal padding`);
      } else {
        assert.ok(section.containerPaddingLeft >= 16 && section.containerPaddingLeft <= 48, `${width}px ${label} keeps usable mobile gutters`);
      }
    }

    const footer = report.footer;
    assert.ok(['0px', 'auto', 'none'].includes(footer.minHeight), `${width}px footer has no artificial min-height`);
    assert.ok(footer.height < report.viewportHeight, `${width}px footer stays naturally shorter than a full viewport (${footer.height}px)`);
    if (width <= 414) {
      assert.ok(
        report.sections.some((section) => section.height > report.viewportHeight + 20),
        `${width}px long mobile content grows beyond min-height rather than being clipped`,
      );
    } else if (width >= 1280) {
      assert.ok(
        report.sections.some((section) => Math.abs(section.height - report.viewportHeight) <= 1),
        `${width}px short desktop sections settle at the viewport min-height`,
      );
      assert.ok(
        report.sections.every((section) => section.height <= report.viewportHeight + 120),
        `${width}px desktop sections do not create doubled empty bands`,
      );
    }
  }

  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const id of LANDING_SECTION_IDS) {
      await page.goto(`${server.baseUrl}/#${id}`);
      await page.locator(`#${id} h2`).waitFor({ state: 'visible' });
      await page.waitForFunction((targetId) => {
        const target = document.getElementById(targetId);
        if (!target) return false;
        const rect = target.getBoundingClientRect();
        return Math.abs(rect.top) <= 4;
      }, id);
      const target = await page.evaluate((targetId) => {
        const section = document.getElementById(targetId) as HTMLElement;
        const rect = section.getBoundingClientRect();
        const heading = section.querySelector('h2') as HTMLElement;
        const headingRect = heading.getBoundingClientRect();
        return {
          top: rect.top,
          height: rect.height,
          viewportHeight: window.innerHeight,
          headingTop: headingRect.top,
          headingBottom: headingRect.bottom,
          headingHeight: headingRect.height,
        };
      }, id);
      assert.ok(Math.abs(target.top) <= 4, `${id} hash anchor aligns to the top at ${width}px`);
      assert.ok(target.height >= target.viewportHeight - 1, `${id} keeps full-height section after hash navigation at ${width}px`);
      assert.ok(
        target.headingHeight > 0 && target.headingTop >= -1 && target.headingBottom <= target.viewportHeight + 1,
        `${id} heading is visible after hash navigation at ${width}px`,
      );
    }
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('reduced motion keeps landing hash navigation instant, visible, and full-height', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing-reduced-motion');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior), 'auto');
  await page.getByRole('link', { name: 'See what works today' }).click();
  await page.waitForFunction(() => window.location.hash === '#what-works-today');
  await page.waitForFunction(() => {
    const section = document.getElementById('what-works-today');
    if (!section) return false;
    const rect = section.getBoundingClientRect();
    return Math.abs(rect.top) <= 4;
  });
  const target = await page.evaluate(() => {
    const section = document.getElementById('what-works-today') as HTMLElement;
    const rect = section.getBoundingClientRect();
    const heading = section.querySelector('h2') as HTMLElement;
    const headingRect = heading.getBoundingClientRect();
    const motion = getComputedStyle(document.documentElement);
    return {
      height: rect.height,
      minHeight: parseFloat(getComputedStyle(section).minHeight),
      viewportHeight: window.innerHeight,
      headingTop: headingRect.top,
      headingBottom: headingRect.bottom,
      scrollBehavior: motion.scrollBehavior,
    };
  });
  assert.equal(target.scrollBehavior, 'auto');
  assert.equal(target.minHeight, target.viewportHeight);
  assert.ok(target.height >= target.viewportHeight - 1);
  assert.ok(target.headingTop >= 0 && target.headingBottom <= target.viewportHeight);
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
    const section = document.querySelector('.landing-page .doc-section') as HTMLElement;
    const hero = document.querySelector('.landing-page .hero') as HTMLElement;
    const container = section.querySelector(':scope > .container') as HTMLElement;
    return {
      sectionPaddingTop: parseFloat(getComputedStyle(section).paddingTop),
      sectionPaddingBottom: parseFloat(getComputedStyle(section).paddingBottom),
      heroPaddingTop: parseFloat(getComputedStyle(hero).paddingTop),
      gutter: parseFloat(getComputedStyle(container).paddingLeft),
    };
  });
  assert.ok(landingDesktop.sectionPaddingTop >= 96 && landingDesktop.sectionPaddingTop <= 112);
  assert.equal(landingDesktop.sectionPaddingTop, landingDesktop.sectionPaddingBottom);
  assert.ok(landingDesktop.heroPaddingTop >= 64 && landingDesktop.heroPaddingTop <= 80);
  assert.ok(landingDesktop.gutter >= 48 && landingDesktop.gutter <= 64);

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
    const landingSection = document.querySelector('.landing-page .doc-section') as HTMLElement | null;
    return {
      sectionsGap: parseFloat(getComputedStyle(sections).rowGap),
      pageBottom: parseFloat(getComputedStyle(pageElement).paddingBottom),
      landingPadding: landingSection ? parseFloat(getComputedStyle(landingSection).paddingTop) : null,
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
