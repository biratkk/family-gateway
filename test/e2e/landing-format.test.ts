import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const ALL_WIDTHS = [320, 375, 414, 768, 900, 1024, 1280];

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

function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (/^Failed to load resource: the server responded with a status of [45]\d\d\b/.test(message.text())) return;
    errors.push(`console: ${message.text()}`);
  });
  return errors;
}

function sentenceCount(text: string): number {
  return (text.match(/[.!?](?:\s|$)/g) ?? []).length;
}

async function assertNoOverflow(page: Page, width: number, height: number, label: string): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(60);
  const result = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll('body *'))) {
      if (element.closest('.sr-only, .skip-link')) continue;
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

test('landing is only a navbar, split hero, and footer with exact family CTAs and truthful planned-sharing copy', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Manage AI access for your family' }).waitFor({ state: 'visible' });

  assert.equal(await page.locator('.landing-page section').count(), 1, 'landing renders only its hero section');
  for (const removed of [
    '#how-it-works',
    '#what-works-today',
    '.doc-section',
    '.feature-carousel',
    '.feature-carousel__control',
    '.today-feature',
    '.flow-step',
    '.flow-diagram',
    '.provider-doc-links',
    '[data-illustration="feature-undraw"]',
    '[data-illustration="planned-flow"]',
    'img[src*="invite-only_373f"]',
    'img[src*="plug-in_hy0z"]',
    'img[src*="analytics_6mru"]',
  ]) {
    assert.equal(await page.locator(removed).count(), 0, `removed landing content is absent: ${removed}`);
  }

  const hero = await page.evaluate(() => {
    const title = document.querySelector('.hero-title') as HTMLElement;
    const lede = document.querySelector('.hero-lede') as HTMLElement;
    const eyebrow = document.querySelector('.hero-eyebrow') as HTMLElement;
    const actions = document.querySelector('.hero-actions') as HTMLElement;
    const primary = actions.querySelector('[data-slot="button"]') as HTMLElement;
    const secondary = actions.querySelector('a[data-variant="secondary"]') as HTMLElement;
    const availability = document.querySelector('.hero-availability') as HTMLElement;
    const cue = document.querySelector('.hero-invite-cue') as HTMLElement;
    const titleStyle = getComputedStyle(title);
    const primaryStyle = getComputedStyle(primary);
    const secondaryStyle = getComputedStyle(secondary);
    return {
      titleAlign: titleStyle.textAlign,
      titleWeight: Number(titleStyle.fontWeight),
      titleSize: parseFloat(titleStyle.fontSize),
      titleFont: titleStyle.fontFamily,
      ledeAlign: getComputedStyle(lede).textAlign,
      ledeWidth: lede.getBoundingClientRect().width,
      ledeText: lede.innerText.trim(),
      eyebrowBackground: getComputedStyle(eyebrow).backgroundColor,
      eyebrowText: eyebrow.innerText.trim(),
      availabilityText: availability.innerText.trim(),
      cueText: cue.innerText.trim(),
      cuePlacement: cue.getBoundingClientRect().top >= actions.getBoundingClientRect().bottom,
      availabilityPlacement: availability.getBoundingClientRect().bottom <= actions.getBoundingClientRect().top,
      primaryText: primary.innerText.trim(),
      primaryBackground: primaryStyle.backgroundColor,
      primaryColor: primaryStyle.color,
      primaryRadius: parseFloat(primaryStyle.borderTopLeftRadius),
      primaryHeight: primary.getBoundingClientRect().height,
      primaryShadow: primaryStyle.boxShadow,
      primaryHref: primary.getAttribute('href'),
      secondaryText: secondary.innerText.trim(),
      secondaryBackground: secondaryStyle.backgroundColor,
      secondaryColor: secondaryStyle.color,
      secondaryRadius: parseFloat(secondaryStyle.borderTopLeftRadius),
      secondaryHeight: secondary.getBoundingClientRect().height,
      secondaryHref: secondary.getAttribute('href'),
      secondaryDescribedBy: secondary.getAttribute('aria-describedby'),
      secondaryHasIcon: Boolean(secondary.querySelector('svg')),
    };
  });

  assert.equal(hero.titleAlign, 'left');
  assert.equal(hero.titleWeight, 600, 'hero title uses Inter 600');
  assert.ok(hero.titleSize >= 60, 'hero title is a large editorial display');
  assert.match(hero.titleFont, /Inter/);
  assert.equal(hero.ledeAlign, 'left');
  assert.ok(hero.ledeWidth <= 620, 'hero lede stays short and focused');
  assert.equal(sentenceCount(hero.ledeText), 1, 'hero lede is one concise sentence');
  assert.match(hero.ledeText, /private group/i);
  assert.match(hero.ledeText, /OpenRouter spend and limits/i);
  assert.equal(hero.eyebrowText, 'Private AI usage for groups');
  assert.equal(hero.eyebrowBackground, 'rgba(0, 0, 0, 0)', 'eyebrow is quiet text, not a pill');
  assert.equal(hero.availabilityText, 'Private groups and OpenRouter usage today; sharing unused AI usage is planned.');
  assert.equal(hero.availabilityPlacement, true, 'planned-sharing notice sits directly above the actions');
  assert.equal(hero.cueText, 'Joining a family needs an invitation link from a group owner.');
  assert.equal(hero.cuePlacement, true, 'the invitation-only cue sits below the CTAs');
  assert.equal(hero.primaryText, 'Create a family');
  assert.equal(hero.secondaryText, 'Join a family');
  assert.equal(hero.primaryRadius, 12);
  assert.equal(hero.secondaryRadius, 12);
  assert.ok(hero.primaryHeight >= 44 && hero.secondaryHeight >= 44);
  assert.equal(hero.primaryShadow.includes('inset'), false);
  assert.notEqual(hero.primaryBackground, hero.secondaryBackground, 'CTA hierarchy uses distinct primary and secondary surfaces');
  assert.notEqual(hero.primaryColor, hero.primaryBackground);
  assert.notEqual(hero.secondaryColor, hero.secondaryBackground);
  assert.equal(hero.secondaryHasIcon, false, 'CTA labels remain plain text without extra icon text');
  assert.equal(hero.secondaryDescribedBy, 'join-family-cue', 'Join a family is described by the invitation cue');
  assert.equal(hero.primaryHref, '/signin?returnTo=%2Fapp%3Ffocus%3Dcreate-family');
  assert.equal(hero.secondaryHref, '/signin?returnTo=%2Fapp%3Ffocus%3Djoin-family');

  const logos = await page.locator('.hero-providers .hero-provider').evaluateAll((wrappers) =>
    wrappers.map((wrapper) => {
      const style = getComputedStyle(wrapper);
      const rect = wrapper.getBoundingClientRect();
      const image = wrapper.querySelector('img') as HTMLImageElement;
      return {
        alt: image.getAttribute('alt'),
        src: image.getAttribute('src'),
        loaded: image.complete && image.naturalWidth > 0,
        width: rect.width,
        height: rect.height,
        radius: style.borderTopLeftRadius,
      };
    }),
  );
  assert.deepEqual(logos.map((logo) => logo.alt), ['Anthropic', 'OpenAI']);
  for (const logo of logos) {
    assert.match(logo.src ?? '', /^\/brand\/providers\//);
    assert.equal(logo.loaded, true);
    assert.ok(logo.width <= 32 && logo.height <= 32);
    assert.equal(logo.radius, '50%');
  }

  const illustration = page.locator('.hero-illustration img');
  assert.equal(await illustration.count(), 1, 'hero keeps the single local hero illustration');
  assert.equal(await illustration.getAttribute('src'), '/illustrations/family-gateway-hero.svg');
  assert.equal(await illustration.getAttribute('alt'), 'Three people gather around a closed emerald gate with a small chip emblem.');
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('.hero-illustration img');
    return Boolean(image && image.complete && image.naturalWidth > 0);
  });
  const imageRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'image') imageRequests.push(request.url());
  });
  await page.reload();
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('.hero-illustration img');
    return Boolean(image && image.complete && image.naturalWidth > 0);
  });
  assert.equal(imageRequests.some((url) => /undraw/i.test(url)), false, 'landing requests no unDraw illustrations');
  assert.equal(imageRequests.some((url) => url.includes('family-gateway-hero.svg')), true, 'landing requests the local hero SVG');

  const bodyText = await page.locator('body').innerText();
  for (const expected of [
    'Manage AI access for your family',
    'Private AI usage for groups',
    'Create a private group, connect your AI providers, and see the OpenRouter spend and limits that OpenRouter reports.',
    'Private groups and OpenRouter usage today; sharing unused AI usage is planned.',
    'Create a family',
    'Join a family',
    'Joining a family needs an invitation link from a group owner.',
    'Sharing unused AI usage is planned but stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists.',
  ]) {
    assert.ok(bodyText.includes(expected), `landing keeps truthful copy: ${expected}`);
  }
  for (const removed of [
    'How does this work?',
    'What we offer',
    'Start a private group',
    'Read Anthropic docs',
    'See what we offer',
    'Sign in to start a group',
    'Open dashboard',
    'How sharing could work',
    'Sharing is gated',
    'Sharing is not switched on.',
  ]) {
    assert.equal(bodyText.includes(removed), false, `removed landing copy is absent: ${removed}`);
  }

  const navLinks = await page.locator('.site-nav .nav-links a').evaluateAll((links) =>
    links.map((link) => ({ text: (link.textContent ?? '').trim(), href: link.getAttribute('href') })),
  );
  assert.deepEqual(navLinks, [{ text: 'Docs', href: '/docs' }], 'public navbar drops the removed section link and keeps Docs');
  const footer = page.locator('.site-footer');
  await footer.scrollIntoViewIfNeeded();
  await footer.waitFor({ state: 'visible' });
  const footerReport = await footer.evaluate((element) => ({
    text: (element as HTMLElement).innerText,
    hrefs: Array.from(element.querySelectorAll('.footer-links a')).map((link) => link.getAttribute('href')),
    heights: Array.from(element.querySelectorAll('.footer-links a')).map((link) => link.getBoundingClientRect().height),
    colophons: element.querySelectorAll('.colophon').length,
  }));
  assert.deepEqual(footerReport.hrefs.slice(0, 4), ['/', '/docs', '/signin', '/app']);
  assert.equal(footerReport.hrefs.some((href) => href?.startsWith('#')), false, 'footer has no broken removed-section hash links');
  assert.equal(footerReport.colophons, 0);
  assert.ok(footerReport.heights.every((height) => height >= 44));
  assert.ok(footerReport.text.includes('Sharing unused AI usage is planned but stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists.'));
  assert.ok(footerReport.text.includes('Provider docs'));

  assert.deepEqual(errors, []);
  await context.close();
});

test('public metadata and footer describe current features and planned sharing without false claims', async () => {
  const expectedDescription =
    'Family Gateway supports private groups, provider connections, and OpenRouter usage. Sharing unused AI usage is planned.';
  const expectedFooter =
    'Private groups, provider connections, and OpenRouter usage for your family. Sharing unused AI usage is planned but stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists.';
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);

  for (const path of ['/', '/signin', '/docs']) {
    await page.goto(`${server.baseUrl}${path}`);
    await page.getByRole('heading', { level: 1 }).first().waitFor({ state: 'visible' });
    const metaDescription = await page.locator('meta[name="description"]').getAttribute('content');
    assert.equal(metaDescription, expectedDescription, `${path}: meta description states current features and planned sharing`);
    assert.equal(/allowance/i.test(metaDescription ?? ''), false, `${path}: meta description avoids allowance jargon`);
    assert.equal(/private workspace for sharing|sharing AI usage allowances/i.test(metaDescription ?? ''), false, `${path}: meta description makes no false sharing claim`);
    assert.equal(/\bledger\b/i.test(metaDescription ?? ''), false, `${path}: meta description avoids the banned term`);

    const footerText = (await page.locator('.site-footer .footer-note').innerText()).trim().replace(/\s+/g, ' ');
    assert.equal(footerText, expectedFooter, `${path}: footer note states current features and planned sharing`);
    assert.equal(/allowance/i.test(footerText), false, `${path}: footer avoids allowance jargon`);
    assert.equal(/\bledger\b/i.test(footerText), false, `${path}: footer avoids the banned term`);
    assert.equal(
      /(?:private workspace for sharing|sharing AI usage allowances|sharing works today|sharing is (?:available|enabled))/i.test(footerText),
      false,
      `${path}: footer makes no false sharing claim`,
    );
    assert.ok(footerText.includes('Sharing unused AI usage is planned'));
    assert.ok(footerText.includes('stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists'));
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('landing format fits narrow and desktop widths without overflow, clipping, or removed sections', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  for (const width of ALL_WIDTHS) {
    await assertNoOverflow(page, width, 900, 'landing');
    const cta = page.getByRole('link', { name: 'Create a family', exact: true });
    assert.equal(await cta.isVisible(), true, `Create a family stays visible at ${width}px`);
    const box = await cta.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `Create a family fits at ${width}px`);
    assert.ok(box && box.height >= 44, `Create a family keeps a 44px target at ${width}px`);
    const join = page.getByRole('link', { name: 'Join a family', exact: true });
    const joinBox = await join.boundingBox();
    assert.ok(joinBox && joinBox.x >= 0 && joinBox.x + joinBox.width <= width + 1, `Join a family fits at ${width}px`);
    assert.ok(joinBox && joinBox.height >= 44, `Join a family keeps a 44px target at ${width}px`);
    const titleSize = await page.locator('.hero-title').evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    assert.ok(titleSize >= 36, `hero title stays legible at ${width}px`);
    assert.equal(await page.locator('.landing-page section').count(), 1, `only the hero section exists at ${width}px`);
    assert.equal(await page.locator('.feature-carousel, .today-feature, .flow-step, .provider-doc-links').count(), 0, `removed sections stay absent at ${width}px`);
    const illustrationBox = await page.locator('.hero-illustration img').boundingBox();
    assert.ok(illustrationBox && illustrationBox.width >= 200 && illustrationBox.height >= 100, `hero illustration stays meaningful at ${width}px`);
    assert.ok(illustrationBox.x >= -1 && illustrationBox.x + illustrationBox.width <= width + 1, `hero illustration fits at ${width}px`);
    const copyOverflow = await page.evaluate(() => {
      const elements = Array.from(document.querySelectorAll<HTMLElement>('.hero-eyebrow, .hero-title, .hero-lede, .hero-availability, .hero-invite-cue, .hero-actions'));
      return elements.filter((element) => element.scrollWidth > element.clientWidth + 1).length;
    });
    assert.equal(copyOverflow, 0, `hero copy fits its box at ${width}px`);
    if (width < 900) {
      const signIn = await page.locator('.site-nav .nav-cta').boundingBox();
      const menu = await page.locator('.site-nav .menu-toggle').boundingBox();
      assert.ok(signIn && signIn.width >= 44 && signIn.height >= 44, `header Sign in is 44px+ at ${width}px`);
      assert.ok(menu && menu.width >= 44 && menu.height >= 44, `header menu control is 44px+ at ${width}px`);
    }
  }

  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  assert.deepEqual(await page.locator('#site-menu .nav-link').allInnerTexts(), ['Docs']);
  await page.locator('#site-menu').getByRole('link', { name: 'Docs' }).click();
  await page.waitForURL(/\/docs$/);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});
