import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const MOBILE_WIDTHS = [320, 375, 414, 768];
const ALL_WIDTHS = [...MOBILE_WIDTHS, 900, 1024, 1280];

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

test('landing follows the left-aligned editorial format with positive, truthful marketing copy', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await page.goto(`${server.baseUrl}/`);
  const heading = page.getByRole('heading', { level: 1, name: 'Manage AI access for your family' });
  await heading.waitFor({ state: 'visible' });

  const hero = await page.evaluate(() => {
    const title = document.querySelector('.hero-title') as HTMLElement;
    const lede = document.querySelector('.hero-lede') as HTMLElement;
    const eyebrow = document.querySelector('.hero-eyebrow') as HTMLElement;
    const cta = document.querySelector('.hero-actions [data-slot="button"]') as HTMLElement;
    const secondary = document.querySelector('.hero-actions a[href="#what-works-today"]') as HTMLAnchorElement;
    const secondaryStyle = getComputedStyle(secondary);
    const titleStyle = getComputedStyle(title);
    const ledeRect = lede.getBoundingClientRect();
    return {
      titleAlign: titleStyle.textAlign,
      titleWeight: Number(titleStyle.fontWeight),
      titleSize: parseFloat(titleStyle.fontSize),
      titleFont: titleStyle.fontFamily,
      ctaBackground: getComputedStyle(cta).backgroundColor,
      ledeAlign: getComputedStyle(lede).textAlign,
      ledeWidth: ledeRect.width,
      ledeText: lede.innerText.trim(),
      eyebrowBackground: getComputedStyle(eyebrow).backgroundColor,
      ctaRadius: parseFloat(getComputedStyle(cta).borderTopLeftRadius),
      ctaHeight: cta.getBoundingClientRect().height,
      ctaShadow: getComputedStyle(cta).boxShadow,
      secondaryTag: secondary.tagName,
      secondarySlot: secondary.getAttribute('data-slot'),
      secondaryVariant: secondary.getAttribute('data-variant'),
      secondaryRadius: parseFloat(secondaryStyle.borderTopLeftRadius),
      secondaryHref: secondary.getAttribute('href'),
      secondaryHeight: secondary.getBoundingClientRect().height,
      secondaryBackground: secondaryStyle.backgroundColor,
      secondaryColor: secondaryStyle.color,
      secondaryText: secondary.innerText.trim().replace(/\s+/g, ' '),
      secondaryHasArrow: Boolean(secondary.querySelector('svg')),
    };
  });
  assert.equal(hero.titleAlign, 'left');
  assert.equal(hero.titleWeight, 600, 'hero title uses the Inter display weight from the Exploremiam reference');
  assert.ok(hero.titleSize >= 60, 'hero title is a large editorial display');
  assert.match(hero.titleFont, /Inter/, 'hero title uses the Inter display family');
  assert.equal(hero.ledeAlign, 'left');
  assert.ok(hero.ledeWidth <= 620, 'hero lede stays short and focused');
  assert.equal(sentenceCount(hero.ledeText), 1, 'hero lede is one concise sentence');
  assert.match(hero.ledeText, /private group/i, 'hero lede highlights private groups');
  assert.match(hero.ledeText, /OpenRouter spend and limits/i, 'hero lede highlights OpenRouter usage');
  assert.equal(hero.eyebrowBackground, 'rgba(0, 0, 0, 0)', 'eyebrow is quiet text, not a pill');
  assert.equal(hero.ctaRadius, 12, 'primary hero action uses the 12px rounded-xl button radius');
  assert.ok(hero.ctaHeight >= 44, 'primary hero action is at least 44px tall');
  assert.equal(hero.ctaShadow.includes('inset'), false, 'hero CTA has no decorative inset shadow');
  assert.equal(hero.secondaryTag, 'A');
  assert.equal(hero.secondarySlot, 'button');
  assert.equal(hero.secondaryVariant, 'secondary', 'secondary hero action uses the dark-slate filled secondary variant');
  assert.equal(hero.secondaryRadius, 12, 'secondary hero action uses the 12px rounded-xl button radius');
  assert.equal(hero.secondaryHref, '#what-works-today');
  assert.ok(hero.secondaryHeight >= 44, 'secondary hero action keeps a 44px target');
  assert.notEqual(hero.secondaryBackground, 'rgba(0, 0, 0, 0)');
  assert.notEqual(hero.secondaryBackground, hero.ctaBackground, 'secondary action is dark slate, distinct from the emerald primary CTA');
  assert.notEqual(hero.secondaryColor, hero.secondaryBackground, 'secondary action uses near-white text on the dark-slate fill');
  assert.equal(hero.secondaryText, 'See what we offer');
  assert.equal(hero.secondaryHasArrow, true);
  assert.equal(await page.locator('.hero-foot, .hero-foot [data-slot="badge"]').count(), 0, 'hero removes the repeated gating notice');
  const heroText = await page.locator('.hero').innerText();
  assert.equal(heroText.includes('Sharing is gated'), false);
  assert.equal(heroText.includes('no verified provider-supported member-sharing mechanism'), false);

  assert.equal(await page.locator('.specimen-grid, .preview-panel').count(), 0, 'the bulky hero status mosaic is removed');
  const heroLogos = page.locator('.hero-providers .hero-provider');
  assert.equal(await heroLogos.count(), 2, 'hero shows only small provider logos');
  const heroLogoData = await page.locator('.hero-providers img').evaluateAll((images) =>
    images.map((image) => {
      const wrapper = image.closest('.hero-provider') as HTMLElement;
      const style = getComputedStyle(wrapper);
      const rect = wrapper.getBoundingClientRect();
      return {
        alt: image.getAttribute('alt'),
        src: image.getAttribute('src'),
        loaded: (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
        width: rect.width,
        height: rect.height,
        radius: style.borderTopLeftRadius,
      };
    }),
  );
  assert.deepEqual(heroLogoData.map((logo) => logo.alt), ['Anthropic', 'OpenAI']);
  assert.equal(heroLogoData.some((logo) => /google/i.test(logo.src ?? '')), false, 'hero logos are local, not Google-hosted');
  for (const logo of heroLogoData) {
    assert.match(logo.src ?? '', /^\/brand\/providers\//, `${logo.alt} uses a local brand asset`);
    assert.equal(logo.loaded, true, `${logo.alt} logo loads`);
    assert.ok(logo.width <= 32 && logo.height <= 32, `${logo.alt} logo is very small`);
    assert.equal(logo.radius, '50%', `${logo.alt} logo is circular`);
  }
  const heroLayout = await page.evaluate(() => {
    const section = document.querySelector('.hero') as HTMLElement;
    const content = document.querySelector('.landing-hero') as HTMLElement;
    const copy = document.querySelector('.landing-hero__copy') as HTMLElement;
    const title = document.querySelector('.hero-title') as HTMLElement;
    const illustration = document.querySelector('.hero-illustration') as HTMLElement;
    const sectionRect = section.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const copyRect = copy.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    const illustrationRect = illustration.getBoundingClientRect();
    return {
      sectionCenter: sectionRect.left + sectionRect.width / 2,
      contentLeft: contentRect.left,
      contentRight: contentRect.right,
      copyLeft: copyRect.left,
      copyRight: copyRect.right,
      titleLeft: titleRect.left,
      titleRight: titleRect.right,
      illustrationLeft: illustrationRect.left,
      illustrationRight: illustrationRect.right,
      illustrationCenter: illustrationRect.left + illustrationRect.width / 2,
      sectionVerticalCenter: sectionRect.top + sectionRect.height / 2,
      contentVerticalCenter: contentRect.top + contentRect.height / 2,
    };
  });
  assert.ok(Math.abs(heroLayout.copyLeft - heroLayout.contentLeft) <= 2, 'hero copy is anchored to the left edge');
  assert.ok(Math.abs(heroLayout.titleLeft - heroLayout.copyLeft) <= 2, 'hero title is left aligned');
  assert.ok(heroLayout.titleRight <= heroLayout.copyRight + 1, 'hero title stays inside the left copy column');
  assert.ok(heroLayout.illustrationLeft >= heroLayout.copyRight, 'hero illustration sits to the right of the copy on desktop');
  assert.ok(heroLayout.illustrationRight <= heroLayout.contentRight + 1, 'hero illustration stays inside the hero content width');
  assert.ok(Math.abs(heroLayout.illustrationCenter - heroLayout.sectionCenter) > 40, 'hero illustration is not horizontally centered');
  assert.ok(Math.abs(heroLayout.sectionVerticalCenter - heroLayout.contentVerticalCenter) <= 4, 'hero content is vertically centered');

  const sectionReport = await page.evaluate(() => {
    const sections = Array.from(document.querySelectorAll('.landing-page .doc-section')) as HTMLElement[];
    return sections.map((section) => {
      const head = section.querySelector('.landing-section__head') as HTMLElement;
      const before = getComputedStyle(section, '::before');
      const stage = section.querySelector('.stage') as HTMLElement | null;
      const stageStyle = stage ? getComputedStyle(stage) : null;
      const heading = section.querySelector('.doc-title') as HTMLElement;
      const lede = section.querySelector('.doc-lede') as HTMLElement | null;
      return {
        id: section.id || section.getAttribute('aria-labelledby'),
        headAlign: getComputedStyle(head).textAlign,
        titleAlign: getComputedStyle(heading).textAlign,
        ledeAlign: lede ? getComputedStyle(lede).textAlign : null,
        titleLeft: heading.getBoundingClientRect().left,
        containerLeft: (section.querySelector(':scope > .container') as HTMLElement).getBoundingClientRect().left,
        dividerHeight: before.height,
        dividerWidth: parseFloat(before.width),
        sectionWidth: section.getBoundingClientRect().width,
        hasStage: Boolean(stage),
        stageBackground: stageStyle?.backgroundColor,
        stageBorderWidth: stageStyle?.borderTopWidth,
        stageRadius: stageStyle?.borderTopLeftRadius,
        stagePaddingTop: stageStyle?.paddingTop,
      };
    });
  });
  assert.equal(sectionReport.length, 2, 'two editorial sections follow the hero');
  for (const section of sectionReport) {
    assert.equal(section.headAlign, 'left', `${section.id} section text is left aligned`);
    assert.equal(section.titleAlign, 'left', `${section.id} heading is left aligned`);
    if (section.id !== 'how-it-works') {
      assert.equal(section.ledeAlign, 'left', `${section.id} lede is left aligned`);
    }
    const container = await page.locator(`#${section.id} > .container`).evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { left: rect.left + parseFloat(style.paddingLeft) };
    });
    assert.ok(Math.abs(section.titleLeft - container.left) <= 2, `${section.id} heading starts at the left content edge`);
    assert.equal(section.dividerHeight, '1px', `${section.id} is separated by a 1px hairline`);
    assert.ok(section.dividerWidth < section.sectionWidth, `${section.id} hairline is inset from the canvas edge`);
    assert.equal(section.hasStage, true, `${section.id} keeps its structural stage wrapper`);
    assert.equal(section.stageBackground, 'rgba(0, 0, 0, 0)', `${section.id} wrapper has no grey background`);
    assert.equal(section.stageBorderWidth, '0px', `${section.id} wrapper has no outer border`);
    assert.equal(section.stageRadius, '0px', `${section.id} wrapper has no outer frame radius`);
    assert.equal(section.stagePaddingTop, '0px', `${section.id} wrapper adds no outer frame padding`);
  }

  const how = page.locator('#how-it-works');
  assert.equal(await how.locator('.stage-panel, .steps').count(), 0, 'the old request panel and step list are removed');
  assert.equal(await how.locator('.flow-diagram .flow-step').count(), 4, 'the request flow diagram has four semantic steps');
  assert.equal((await how.locator('#how-title').innerText()).trim(), 'How does this work?');
  assert.equal((await how.locator('.flow-eyebrow').innerText()).trim(), 'Planned', 'planned flow carries one discreet label');
  const howLede = (await how.locator('.doc-lede').innerText()).trim();
  assert.equal(howLede, 'Sharing unused AI allowance (the AI usage available on a plan) is planned. You can set up your group now, but you cannot share allowance yet.');
  assert.equal(sentenceCount(howLede), 2, 'planned flow explanation stays concise');
  const howTextRemoved = await how.innerText();
  assert.equal(howTextRemoved.includes('How sharing could work'), false, 'removed flow paragraph copy is absent');
  assert.equal(/one request, one provider, one week/i.test(howTextRemoved), false, 'removed flow promise copy is absent');
  assert.equal(howTextRemoved.includes('A request is a promise, not a transfer'), false, 'old flow heading is removed');
  assert.equal(await how.locator('.alert').count(), 0, 'negative sharing warning alert is removed from marketing');
  assert.equal(await how.getByRole('link', { name: 'Sharing availability and details in Docs' }).getAttribute('href'), '/docs/sharing');
  assert.equal((await how.locator('header .doc-lede').count()), 1, 'planned flow keeps one explanation paragraph');
  assert.equal(await how.locator('input, textarea, select, [role="button"], .flow-step button, .flow-step a').count(), 0, 'planned flow offers no request controls');

  assert.equal(await page.locator('#provider-status, .landing-provider').count(), 0, 'negative provider status cards are removed');
  const footerLinkHeights = await page.locator('.site-footer .footer-links a').evaluateAll((links) =>
    links.map((link) => link.getBoundingClientRect().height),
  );
  assert.ok(footerLinkHeights.length >= 6);
  for (const height of footerLinkHeights) assert.ok(height >= 44, 'footer documentation links are at least 44px tall');

  const todaySection = page.locator('section[aria-labelledby="today-title"]');
  assert.equal(await todaySection.locator('.today-feature').count(), 3, 'three available offer cards are shown');
  assert.equal((await todaySection.locator('#today-title').innerText()).trim(), 'What we offer');
  assert.equal(
    (await todaySection.locator('.doc-lede').innerText()).trim(),
    'Private groups, connected provider keys, and OpenRouter usage are ready to use.',
  );
  const todayBodies = await todaySection.locator('.today-feature').evaluateAll((cards) =>
    cards.map((card) => ({
      title: (card.querySelector('.today-feature__title') as HTMLElement).innerText.trim(),
      body: (card.querySelector('.today-feature__body') as HTMLElement).innerText.trim(),
      checks: card.querySelectorAll('.lucide-check').length,
    })),
  );
  assert.deepEqual(
    todayBodies.map((card) => card.title),
    ['Start a private group', 'Connect your AI providers', 'See your OpenRouter usage'],
  );
  for (const card of todayBodies) {
    assert.equal(card.checks, 1, `${card.title} shows a check`);
    assert.ok(sentenceCount(card.body) >= 2 && sentenceCount(card.body) <= 4, `${card.title} card explains itself concisely`);
  }
  const introReport = await todaySection.evaluate((section) => {
    const head = section.querySelector('.landing-section__head') as HTMLElement;
    const lede = head.querySelector('.doc-lede') as HTMLElement;
    const links = head.querySelector('.provider-doc-links') as HTMLElement;
    const ledeRect = lede.getBoundingClientRect();
    const linksRect = links.getBoundingClientRect();
    return {
      nextClass: lede.nextElementSibling?.className ?? '',
      linksInHead: links.parentElement === head,
      gap: linksRect.top - ledeRect.bottom,
      linksText: Array.from(links.querySelectorAll('a')).map((link) => (link.querySelector('span:not(.sr-only)') as HTMLElement | null)?.innerText.trim() ?? ''),
    };
  });
  assert.equal(introReport.nextClass, 'provider-doc-links', 'provider docs links come directly after the intro sentence');
  assert.equal(introReport.linksInHead, true, 'provider docs links sit in the offer header');
  assert.ok(introReport.gap >= 0 && introReport.gap <= 32, `provider docs links sit directly beneath the intro sentence (gap ${introReport.gap}px)`);
  assert.deepEqual(introReport.linksText, ['Read Anthropic docs', 'Read OpenAI docs', 'Read OpenRouter docs']);
  const todayText = await todaySection.innerText();
  for (const expected of [
    'Create a private group and invite people by email. Only current members can see group content. Owners manage invitations, revoke unused links, and remove members.',
    'Add Anthropic, OpenAI, or OpenRouter API keys. Keys are encrypted at rest, and you can disconnect a key at any time. The full key is never returned to the browser, logged, or shown to other members. Only a short hint and label are visible.',
    'See the spend and limits that OpenRouter reports. Missing spend stays unknown, and usage records store amounts, not prompts or replies.',
    'Current availability and details in Docs',
    'Read Anthropic docs',
    'Read OpenAI docs',
    'Read OpenRouter docs',
  ]) {
    assert.ok(todayText.includes(expected), `offer section copy is positive and current: ${expected}`);
  }
  for (const unavailable of ['Allowance requests and sharing', 'Coding tool connections', 'Partial', 'OpenRouter only', 'Gated', 'Opt-in pilot', 'Usage tracking']) {
    assert.equal(todayText.includes(unavailable), false, `unavailable feature/status is not shown: ${unavailable}`);
  }
  assert.equal(todayText.includes('SQLite'), false, 'landing capability cards avoid SQLite-only deletion claims');
  assert.equal(await todaySection.locator('.lucide-check').count(), 3, 'no unavailable feature is ticked');
  const landingDocLinks = await todaySection.locator('.provider-doc-links a').evaluateAll((links) =>
    links.map((link) => ({ height: link.getBoundingClientRect().height, target: link.getAttribute('target') })),
  );
  assert.equal(landingDocLinks.length, 3);
  for (const link of landingDocLinks) {
    assert.equal(link.target, '_blank');
    assert.ok(link.height >= 44, 'landing provider docs link is at least 44px tall');
  }

  assert.equal(await page.locator('#house-rules, .landing-rule').count(), 0, 'house rules are merged into What we offer');
  assert.equal(await page.locator('#what-works-today .landing-closing').count(), 0, 'the closing sign-in/compare panel is removed');

  const bodyText = await page.locator('body').innerText();
  for (const expected of [
    'Manage AI access for your family',
    'Create a private group, connect your AI providers, and see the OpenRouter spend and limits that OpenRouter reports.',
    'Private groups and OpenRouter usage today; allowance sharing is planned.',
    'Planned',
    'How does this work?',
    'What we offer',
    'Start a private group',
    'Connect your AI providers',
    'See your OpenRouter usage',
    'Read Anthropic docs',
    'Read OpenAI docs',
    'Read OpenRouter docs',
    'Sharing availability and details in Docs',
    'Current availability and details in Docs',
    'Sharing stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists.',
  ]) {
    assert.ok(bodyText.includes(expected), `landing marketing copy is positive and truthful: ${expected}`);
  }
  for (const removed of [
    'Sharing is gated',
    'Family Gateway has no verified provider-supported member-sharing mechanism yet.',
    'Sharing is not switched on.',
    'What each provider supports in Family Gateway',
    'Sharing not supported',
    'Sharing not verified',
    'Usage tracking only',
    'Usage tracking not available yet',
    'Allowance requests and sharing',
    'Coding tool connections',
    'Opt-in pilot',
    'Partial',
    'OpenRouter only',
    'Gated',
    'What works today, plainly',
    'What works today',
    'House rules',
    'A request is a promise, not a transfer',
    'Share the AI usage you don’t need',
    'Here is what runs today, and what stays off until Family Gateway verifies member sharing.',
    'Start where the ground is solid.',
    'Compare providers',
    'How sharing could work',
    'How a request would work',
    'Groups are visible only to their current members, and invitation details stay with the owner.',
    'Provider keys are encrypted at rest and never returned to the browser, logged, or shown to other members.',
    'Sign-in: Google OpenID Connect',
    'Provider keys encrypted at rest',
    'Balances shown in the provider’s own units',
    'How sharing could work',
    'one request, one provider, one week',
    'The removed flow paragraph.',
  ]) {
    assert.equal(bodyText.includes(removed), false, `retired or negative landing copy is removed: ${removed}`);
  }
  for (const foreign of ['Fonting', 'A home for your fonts', 'Download for Mac', '$79', 'Geoform', 'onepagelove']) {
    assert.equal(bodyText.includes(foreign), false, `landing does not copy reference brand/copy: ${foreign}`);
  }

  const styleAudit = await page.evaluate(() => {
    const selectors = ['.hero-actions [data-slot="button"]', '.flow-step', '.today-feature'];
    const elements = selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector)));
    const headings = Array.from(document.querySelectorAll('.landing-page h1, .landing-page h2, .landing-page h3'));
    return {
      insetShadows: elements.filter((element) => getComputedStyle(element).boxShadow.includes('inset')).length,
      heavyHeadings: headings.filter((element) => Number(getComputedStyle(element).fontWeight) > 600).length,
      smallNegativeTracking: Array.from(document.querySelectorAll('.landing-page *'))
        .filter((element) => {
          const style = getComputedStyle(element);
          const size = parseFloat(style.fontSize);
          const tracking = parseFloat(style.letterSpacing);
          return size < 40 && Number.isFinite(tracking) && tracking < 0;
        })
        .map((element) => element.className),
      decorations: elements.flatMap((element) => {
        const style = getComputedStyle(element);
        const left = parseFloat(style.borderLeftWidth);
        const top = parseFloat(style.borderTopWidth);
        const right = parseFloat(style.borderRightWidth);
        const bottom = parseFloat(style.borderBottomWidth);
        return left > 1 || left !== top || left !== right || left !== bottom ? [{ selector: element.className, left, top, right, bottom }] : [];
      }),
    };
  });
  assert.equal(styleAudit.insetShadows, 0, 'landing cards and buttons carry no decorative inset shadows');
  assert.equal(styleAudit.heavyHeadings, 0, 'landing headings stay at 600 or below');
  assert.deepEqual(styleAudit.smallNegativeTracking, [], 'small landing text carries no negative letter-spacing');
  assert.deepEqual(styleAudit.decorations, [], 'landing cards use consistent hairline borders, not decorative left edges');

  await page.getByRole('link', { name: 'See what we offer' }).click();
  await page.waitForFunction(() => window.location.hash === '#what-works-today');
  await page.getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#what-works-today .provider-doc-links a').first().getAttribute('target'), '_blank');
  await page.getByRole('link', { name: 'Sharing availability and details in Docs' }).click();
  await page.waitForURL(/\/docs\/sharing$/);
  await page.getByRole('heading', { level: 1, name: 'Sharing availability', exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('link', { name: 'Sign in to start a group' }).click();
  await page.waitForURL(/\/signin$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  await page.goto(`${server.baseUrl}/#what-works-today`);
  await page.waitForFunction(() => {
    const target = document.getElementById('what-works-today');
    if (!target) return false;
    const rect = target.getBoundingClientRect();
    return Math.abs(rect.top) <= 4;
  });
  const todayTarget = await page.locator('#what-works-today').boundingBox();
  assert.ok(todayTarget && todayTarget.height >= 500);

  assert.deepEqual(errors, []);
  await context.close();
});

test('landing format fits 320, 375, 414, 768 and desktop with left-aligned content and usable controls', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  for (const width of ALL_WIDTHS) {
    await assertNoOverflow(page, width, 'landing');
    const cta = page.getByRole('link', { name: 'Sign in to start a group' });
    assert.equal(await cta.isVisible(), true, `hero CTA visible at ${width}px`);
    const box = await cta.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, `hero CTA fits at ${width}px`);
    assert.ok(box && box.height >= 44, `hero CTA tap target at ${width}px`);
    const secondaryBox = await page.locator('.hero-actions a[href="#what-works-today"]').boundingBox();
    assert.ok(secondaryBox && secondaryBox.height >= 44, `hero secondary action target at ${width}px`);
    const titleSize = await page.locator('.hero-title').evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    assert.ok(titleSize >= 36, `hero title stays legible at ${width}px`);
    assert.equal(await page.locator('.hero-providers img').count(), 2, `hero shows two provider logos at ${width}px`);
    const logoWidths = await page.locator('.hero-provider').evaluateAll((providers) =>
      providers.map((provider) => provider.getBoundingClientRect().width),
    );
    for (const logoWidth of logoWidths) assert.ok(logoWidth <= 32, `hero logo stays small at ${width}px`);
    assert.equal(await page.locator('.landing-provider').count(), 0, `negative provider cards stay removed at ${width}px`);
    assert.equal(await page.locator('.today-feature .lucide-check').count(), 3, `available features remain checked at ${width}px`);

    if (width < 900) {
      const signIn = await page.locator('.site-nav .nav-cta').boundingBox();
      const menu = await page.locator('.site-nav .menu-toggle').boundingBox();
      assert.ok(signIn && signIn.width >= 44 && signIn.height >= 44, `header Sign in is 44px+ at ${width}px`);
      assert.ok(menu && menu.width >= 44 && menu.height >= 44, `header menu control is 44px+ at ${width}px`);
    }
  }

  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#site-menu').getByRole('link', { name: 'How it works' }).click();
  await page.waitForFunction(() => window.location.hash === '#how-it-works');
  assert.equal(await page.getByRole('button', { name: 'Open menu' }).getAttribute('aria-expanded'), 'false');

  assert.deepEqual(errors, []);
  await context.close();
});

async function devSignIn(page: Page, user: { email: string; name: string }): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
}

test('security and pilot disclosures live on product pages with accurate, media-neutral wording', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await devSignIn(page, { email: 'landing.disclosures@example.test', name: 'Disclosure Reader' });

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  const providerText = await page.locator('body').innerText();
  for (const expected of [
    'Key and disconnect notes',
    'Provider keys are verified before saving, encrypted at rest, and never returned by the API or written to logs.',
    'Disconnect is not physical erasure.',
    'database logs, old row versions, replicas, backups, and filesystem snapshots may retain older copies until they expire.',
    'Reset times estimated from the key’s reset cadence are labelled as estimates',
    'labelled as calculated',
    'missing spend stays unknown instead of becoming zero',
    'no reported limit leaves the balance unknown',
  ]) {
    assert.ok(providerText.includes(expected), `providers page preserves security or reporting disclosure: ${expected}`);
  }
  assert.equal(providerText.includes('SQLite WAL cleanup'), false, 'providers page makes no SQLite-only deletion claim');
  const docHeights = await page.locator('.provider-entry a[aria-label$="(opens in a new tab)"]').evaluateAll((links) =>
    links.map((link) => link.getBoundingClientRect().height),
  );
  assert.equal(docHeights.length, 3);
  for (const height of docHeights) assert.ok(height >= 44, 'providers page docs link is at least 44px tall');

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
    'Pilot calls use your own active OpenRouter connection and can incur charges on your own account.',
    'The configured output cap is a request parameter, not a spending limit or bill guarantee.',
    'Revoking a credential blocks new calls immediately, but Family Gateway only attempts to cancel calls already active; best-effort cancellation cannot undo charges already incurred.',
    'The pilot accepts only text content and function tools; images, audio, and files are refused.',
    'The pilot is disabled by default, requires explicit operator opt-in on SQLite, and fails closed on PostgreSQL deployments.',
  ]) {
    assert.ok(toolsText.includes(expected), `coding tools page preserves pilot disclosure: ${expected}`);
  }
  assert.equal(await page.locator('input, textarea, select').count(), 0, 'disabled pilot page exposes no credential form');

  for (const path of ['/app/providers', '/app/tools', '/app']) {
    await page.goto(`${server.baseUrl}${path}`);
    await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    const audit = await page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('.app-frame *'));
      return {
        heavy: all.filter((element) => Number(getComputedStyle(element).fontWeight) > 600).map((element) => element.className),
        smallNegativeTracking: all
          .filter((element) => {
            const style = getComputedStyle(element);
            const size = parseFloat(style.fontSize);
            const tracking = parseFloat(style.letterSpacing);
            return size < 40 && Number.isFinite(tracking) && tracking < 0;
          })
          .map((element) => element.className),
        trailingPeriodHeadings: Array.from(document.querySelectorAll('h1, h2, h3'))
          .map((heading) => (heading as HTMLElement).innerText.trim())
          .filter((text) => /[.!?]$/.test(text)),
      };
    });
    assert.deepEqual(audit.heavy, [], `${path} has no font weight above 600`);
    assert.deepEqual(audit.smallNegativeTracking, [], `${path} has no negative tracking on small text`);
    assert.deepEqual(audit.trailingPeriodHeadings, [], `${path} headings have no trailing punctuation`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});
