import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const MOBILE_WIDTHS = [320, 375, 414, 768];
const ALL_WIDTHS = [...MOBILE_WIDTHS, 1280];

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

test('landing follows the centered editorial format without copying the reference brand or inventing claims', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await page.goto(`${server.baseUrl}/`);
  const heading = page.getByRole('heading', { level: 1, name: /Share the AI usage you don’t need\./ });
  await heading.waitFor({ state: 'visible' });

  const hero = await page.evaluate(() => {
    const title = document.querySelector('.hero-title') as HTMLElement;
    const lede = document.querySelector('.hero-lede') as HTMLElement;
    const eyebrow = document.querySelector('.hero-eyebrow') as HTMLElement;
    const cta = document.querySelector('.hero-actions [data-slot="button"]') as HTMLElement;
    const link = document.querySelector('.hero-link') as HTMLAnchorElement;
    const titleStyle = getComputedStyle(title);
    const ledeRect = lede.getBoundingClientRect();
    return {
      titleAlign: titleStyle.textAlign,
      titleWeight: Number(titleStyle.fontWeight),
      titleSize: parseFloat(titleStyle.fontSize),
      titleFont: titleStyle.fontFamily,
      ledeAlign: getComputedStyle(lede).textAlign,
      ledeWidth: ledeRect.width,
      ledeText: lede.innerText.trim(),
      eyebrowBackground: getComputedStyle(eyebrow).backgroundColor,
      ctaRadius: parseFloat(getComputedStyle(cta).borderTopLeftRadius),
      ctaHeight: cta.getBoundingClientRect().height,
      ctaShadow: getComputedStyle(cta).boxShadow,
      linkTag: link.tagName,
      linkHref: link.getAttribute('href'),
      linkHeight: link.getBoundingClientRect().height,
      linkHasArrow: Boolean(link.querySelector('svg')),
      linkIsNotButton: !link.matches('[data-slot="button"]'),
    };
  });
  assert.equal(hero.titleAlign, 'center');
  assert.ok(hero.titleWeight >= 600 && hero.titleWeight <= 700, 'hero title uses a balanced display weight');
  assert.ok(hero.titleSize >= 60, 'hero title is a large editorial display');
  assert.match(hero.titleFont, /Manrope/);
  assert.equal(hero.ledeAlign, 'center');
  assert.ok(hero.ledeWidth <= 620, 'hero lede stays short and focused');
  assert.equal(sentenceCount(hero.ledeText), 1, 'hero lede is one concise sentence');
  assert.equal(hero.eyebrowBackground, 'rgba(0, 0, 0, 0)', 'eyebrow is quiet text, not a pill');
  assert.ok(hero.ctaRadius >= 24, 'primary hero action is a pill');
  assert.ok(hero.ctaHeight >= 44, 'primary hero action is at least 44px tall');
  assert.equal(hero.ctaShadow.includes('inset'), false, 'hero CTA has no decorative inset shadow');
  assert.equal(hero.linkTag, 'A');
  assert.equal(hero.linkHref, '#provider-status');
  assert.ok(hero.linkHeight >= 44, 'secondary hero link keeps a 44px target');
  assert.equal(hero.linkHasArrow, true);
  assert.equal(hero.linkIsNotButton, true, 'secondary action is a quiet text link with an arrow');

  const preview = page.getByRole('complementary', { name: 'Sharing readiness preview' });
  await preview.waitFor({ state: 'visible' });
  assert.equal(await preview.evaluate((element) => element.tagName), 'ASIDE');
  assert.equal(await preview.locator('.specimen-tile').count(), 6, 'hero specimen strip has six truthful tiles');
  for (const text of ['Anthropic', 'OpenAI', 'OpenRouter', 'Sharing not supported', 'Sharing not verified', 'Usage tracking only', 'Step 01', 'Step 02', 'Step 03']) {
    assert.ok((await preview.innerText()).includes(text), `specimen strip includes ${text}`);
  }
  const desktopTracks = await preview.locator('.specimen-grid').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
  assert.equal(desktopTracks, 6, 'specimen strip shows six columns on desktop');

  const sectionReport = await page.evaluate(() => {
    const sections = Array.from(document.querySelectorAll('.landing-page .doc-section')) as HTMLElement[];
    return sections.map((section) => {
      const head = section.querySelector('.landing-section__head') as HTMLElement;
      const before = getComputedStyle(section, '::before');
      const stage = section.querySelector('.stage') as HTMLElement | null;
      return {
        id: section.id || section.getAttribute('aria-labelledby'),
        headAlign: getComputedStyle(head).textAlign,
        dividerHeight: before.height,
        dividerWidth: parseFloat(before.width),
        sectionWidth: section.getBoundingClientRect().width,
        hasStage: Boolean(stage),
      };
    });
  });
  assert.equal(sectionReport.length, 4, 'four editorial sections follow the hero');
  for (const section of sectionReport) {
    assert.equal(section.headAlign, 'center', `${section.id} heading is centered`);
    assert.equal(section.dividerHeight, '1px', `${section.id} is separated by a 1px hairline`);
    assert.ok(section.dividerWidth < section.sectionWidth, `${section.id} hairline is inset from the canvas edge`);
    assert.equal(section.hasStage, true, `${section.id} contains a quiet stage`);
  }

  const how = page.locator('#how-it-works');
  assert.equal(await how.locator('.stage-panel .steps li').count(), 4);
  assert.ok((await how.locator('.landing-summary').innerText()).includes('One request, one provider, one week'));
  assert.equal(sentenceCount((await how.locator('.landing-summary').innerText()).trim()), 1);
  assert.match(await how.locator('.alert').innerText(), /Sharing is not switched on\./);

  const providerSection = page.locator('#provider-status');
  assert.equal(await providerSection.locator('.landing-provider').count(), 3);
  assert.match(await providerSection.locator('.landing-section__head .doc-lede').innerText(), /honest label/);
  assert.equal(sentenceCount((await providerSection.locator('.landing-section__head .doc-lede').innerText()).trim()), 1);
  const providerCardSentences = await providerSection.locator('.landing-provider').evaluateAll((cards) =>
    cards.map((card) => ({
      name: (card.querySelector('.landing-provider__name') as HTMLElement).innerText,
      lead: (card.querySelector('p') as HTMLElement).innerText.trim(),
      notes: Array.from(card.querySelectorAll('.landing-provider__notes li')).map((note) => (note as HTMLElement).innerText.trim()),
    })),
  );
  for (const card of providerCardSentences) {
    assert.equal(sentenceCount(card.lead), 1, `${card.name} card leads with one concise sentence`);
    for (const note of card.notes) assert.ok(sentenceCount(note) <= 1, `${card.name} caveat is one concise sentence`);
  }
  const openRouterNotes = providerCardSentences.find((card) => card.name === 'OpenRouter')?.notes ?? [];
  assert.equal(openRouterNotes.length, 3, 'OpenRouter keeps its three honest reporting caveats');

  const todaySection = page.locator('section[aria-labelledby="today-title"]');
  assert.equal(await todaySection.locator('.today-card').count(), 6);
  assert.equal(sentenceCount((await todaySection.locator('.doc-lede').innerText()).trim()), 1);
  const todayBodies = await todaySection.locator('.today-card').evaluateAll((cards) =>
    cards.map((card) => ({
      title: (card.querySelector('.today-card__title') as HTMLElement).innerText,
      body: (card.querySelector('.today-card__body') as HTMLElement).innerText.trim(),
    })),
  );
  for (const card of todayBodies) {
    assert.ok(sentenceCount(card.body) <= 2, `${card.title} card stays concise`);
    if (card.title !== 'Private groups and invitations') {
      assert.ok(sentenceCount(card.body) <= 1, `${card.title} card explains itself in one sentence`);
    }
  }

  const rulesSection = page.locator('section[aria-labelledby="rules-title"]');
  assert.equal(await rulesSection.locator('.landing-rule').count(), 3);
  assert.equal(await rulesSection.locator('.landing-closing').count(), 1);
  const ruleBodies = await rulesSection.locator('.landing-rule').evaluateAll((rules) =>
    rules.map((rule) => (rule.querySelector('p') as HTMLElement).innerText.trim()),
  );
  for (const body of ruleBodies) assert.ok(sentenceCount(body) <= 1, 'house rule body is one concise sentence');

  const bodyText = await page.locator('body').innerText();
  for (const expected of [
    'Sharing is gated',
    'No launch provider has verified allowance sharing between accounts yet.',
    'Sharing is not switched on.',
    'What each provider allows today.',
    'Family Gateway never pools subscription logins.',
    'reset time estimated from the key’s reset cadence and labelled as an estimate',
    'labelled as calculated',
    'Missing spend stays unknown instead of becoming zero',
    'Only current members who sent or received a request can see it.',
    'only current group members who sent or received a request can read it',
    'Requesting or approving another member’s allowance is blocked.',
    'Gateway credentials for T3Code, OpenCode, and Pi depend on routed calls.',
    'Credentials stay private.',
    'Disconnecting clears the live stored credential',
    'attempts SQLite WAL cleanup, retried later or after restart if blocked',
    'backups or snapshots may retain older copies until they expire',
  ]) {
    assert.ok(bodyText.includes(expected), `landing copy retains honest limitation: ${expected}`);
  }
  for (const foreign of ['Fonting', 'A home for your fonts', 'Download for Mac', '$79', 'Geoform', 'onepagelove']) {
    assert.equal(bodyText.includes(foreign), false, `landing does not copy reference brand/copy: ${foreign}`);
  }

  const styleAudit = await page.evaluate(() => {
    const selectors = ['.hero-actions [data-slot="button"]', '.specimen-tile', '.landing-provider', '.today-card', '.landing-rule', '.landing-closing [data-slot="button"]'];
    const elements = selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector)));
    const headings = Array.from(document.querySelectorAll('.landing-page h1, .landing-page h2, .landing-page h3'));
    return {
      insetShadows: elements.filter((element) => getComputedStyle(element).boxShadow.includes('inset')).length,
      heavyHeadings: headings.filter((element) => Number(getComputedStyle(element).fontWeight) > 700).length,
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
  assert.equal(styleAudit.heavyHeadings, 0, 'landing headings stay at 700 or below');
  assert.deepEqual(styleAudit.decorations, [], 'landing cards use consistent hairline borders, not decorative left edges');

  await page.getByRole('link', { name: 'Read the provider ledger' }).click();
  await page.waitForFunction(() => window.location.hash === '#provider-status');
  await page.getByRole('heading', { name: 'What each provider allows today.' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('.landing-provider a').first().getAttribute('target'), '_blank');

  await page.getByRole('link', { name: 'Sign in to start a group' }).click();
  await page.waitForURL(/\/signin$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway.' }).waitFor({ state: 'visible' });
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('link', { name: 'Compare providers' }).click();
  await page.waitForFunction(() => window.location.hash === '#provider-status');
  await page.waitForFunction(() => {
    const target = document.getElementById('provider-status');
    if (!target) return false;
    const rect = target.getBoundingClientRect();
    return rect.top < window.innerHeight && rect.bottom > 0;
  });
  const providerTarget = await page.locator('#provider-status').boundingBox();
  assert.ok(providerTarget && providerTarget.y < 900 && providerTarget.y + providerTarget.height > 0);

  assert.deepEqual(errors, []);
  await context.close();
});

test('landing format fits 320, 375, 414, 768 and desktop with stacked tiles and usable controls', async () => {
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
    const heroLinkBox = await page.locator('.hero-link').boundingBox();
    assert.ok(heroLinkBox && heroLinkBox.height >= 44, `hero secondary link target at ${width}px`);
    const titleSize = await page.locator('.hero-title').evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    assert.ok(titleSize >= 36, `hero title stays legible at ${width}px`);

    const tracks = await page.locator('.specimen-grid').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length);
    const expectedTracks = width <= 560 ? 2 : width <= 1024 ? 3 : 6;
    assert.equal(tracks, expectedTracks, `specimen grid uses ${expectedTracks} columns at ${width}px`);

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
