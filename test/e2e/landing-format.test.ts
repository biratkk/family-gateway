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
  const heading = page.getByRole('heading', { level: 1, name: 'Share the AI usage you don’t need' });
  await heading.waitFor({ state: 'visible' });

  const hero = await page.evaluate(() => {
    const title = document.querySelector('.hero-title') as HTMLElement;
    const lede = document.querySelector('.hero-lede') as HTMLElement;
    const eyebrow = document.querySelector('.hero-eyebrow') as HTMLElement;
    const cta = document.querySelector('.hero-actions [data-slot="button"]') as HTMLElement;
    const secondary = document.querySelector('.hero-actions a[href="#provider-status"]') as HTMLAnchorElement;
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
      secondaryBorderWidth: parseFloat(secondaryStyle.borderTopWidth),
      secondaryBorderStyle: secondaryStyle.borderTopStyle,
      secondaryBorderColor: secondaryStyle.borderTopColor,
      secondaryBackground: secondaryStyle.backgroundColor,
      secondaryColor: secondaryStyle.color,
      secondaryText: secondary.innerText.trim().replace(/\s+/g, ' '),
      secondaryHasArrow: Boolean(secondary.querySelector('svg')),
    };
  });
  assert.equal(hero.titleAlign, 'center');
  assert.equal(hero.titleWeight, 600, 'hero title uses the Inter display weight from the Exploremiam reference');
  assert.ok(hero.titleSize >= 60, 'hero title is a large editorial display');
  assert.match(hero.titleFont, /Inter/, 'hero title uses the Inter display family');
  assert.equal(hero.ledeAlign, 'center');
  assert.ok(hero.ledeWidth <= 620, 'hero lede stays short and focused');
  assert.equal(sentenceCount(hero.ledeText), 1, 'hero lede is one concise sentence');
  assert.equal(hero.eyebrowBackground, 'rgba(0, 0, 0, 0)', 'eyebrow is quiet text, not a pill');
  assert.equal(hero.ctaRadius, 4, 'primary hero action uses the 4px UI radius');
  assert.ok(hero.ctaHeight >= 44, 'primary hero action is at least 44px tall');
  assert.equal(hero.ctaShadow.includes('inset'), false, 'hero CTA has no decorative inset shadow');
  assert.equal(hero.secondaryTag, 'A');
  assert.equal(hero.secondarySlot, 'button');
  assert.equal(hero.secondaryVariant, 'secondary', 'secondary hero action uses the dark-slate filled secondary variant');
  assert.equal(hero.secondaryRadius, 4, 'secondary hero action uses the 4px UI radius');
  assert.equal(hero.secondaryHref, '#provider-status');
  assert.ok(hero.secondaryHeight >= 44, 'secondary hero action keeps a 44px target');
  assert.notEqual(hero.secondaryBackground, 'rgba(0, 0, 0, 0)');
  assert.notEqual(hero.secondaryBackground, hero.ctaBackground, 'secondary action is dark slate, distinct from the emerald primary CTA');
  assert.notEqual(hero.secondaryColor, hero.secondaryBackground, 'secondary action uses near-white text on the dark-slate fill');
  assert.equal(hero.secondaryText, 'Read the provider ledger');
  assert.equal(hero.secondaryHasArrow, true);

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
        wrapperTag: wrapper.tagName,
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
    const title = document.querySelector('.hero-title') as HTMLElement;
    const sectionRect = section.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    return {
      sectionCenter: sectionRect.left + sectionRect.width / 2,
      contentCenter: contentRect.left + contentRect.width / 2,
      titleCenter: titleRect.left + titleRect.width / 2,
      sectionVerticalCenter: sectionRect.top + sectionRect.height / 2,
      contentVerticalCenter: contentRect.top + contentRect.height / 2,
      columns: getComputedStyle(content).display,
    };
  });
  assert.ok(Math.abs(heroLayout.sectionCenter - heroLayout.contentCenter) <= 2, 'hero composition is horizontally centered');
  assert.ok(Math.abs(heroLayout.sectionCenter - heroLayout.titleCenter) <= 2, 'hero title is horizontally centered');
  assert.ok(Math.abs(heroLayout.sectionVerticalCenter - heroLayout.contentVerticalCenter) <= 4, 'hero content is vertically centered');

  const sectionReport = await page.evaluate(() => {
    const sections = Array.from(document.querySelectorAll('.landing-page .doc-section')) as HTMLElement[];
    return sections.map((section) => {
      const head = section.querySelector('.landing-section__head') as HTMLElement;
      const before = getComputedStyle(section, '::before');
      const stage = section.querySelector('.stage') as HTMLElement | null;
      const stageStyle = stage ? getComputedStyle(stage) : null;
      return {
        id: section.id || section.getAttribute('aria-labelledby'),
        headAlign: getComputedStyle(head).textAlign,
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
  assert.equal(sectionReport.length, 4, 'four editorial sections follow the hero');
  for (const section of sectionReport) {
    assert.equal(section.headAlign, 'center', `${section.id} heading is centered`);
    assert.equal(section.dividerHeight, '1px', `${section.id} is separated by a 1px hairline`);
    assert.ok(section.dividerWidth < section.sectionWidth, `${section.id} hairline is inset from the canvas edge`);
    if (section.id === 'house-rules') {
      assert.equal(section.hasStage, false, 'house rules no longer carry the removed closing panel stage');
    } else {
      assert.equal(section.hasStage, true, `${section.id} keeps its structural stage wrapper`);
      assert.equal(section.stageBackground, 'rgba(0, 0, 0, 0)', `${section.id} wrapper has no grey background`);
      assert.equal(section.stageBorderWidth, '0px', `${section.id} wrapper has no outer border`);
      assert.equal(section.stageRadius, '0px', `${section.id} wrapper has no outer frame radius`);
      assert.equal(section.stagePaddingTop, '0px', `${section.id} wrapper adds no outer frame padding`);
    }
  }

  const how = page.locator('#how-it-works');
  assert.equal(await how.locator('.stage-panel, .steps').count(), 0, 'the old request panel and step list are removed');
  assert.equal(await how.locator('.flow-diagram .flow-step').count(), 4, 'the request flow diagram has four semantic steps');
  assert.ok((await how.locator('.doc-lede').innerText()).includes('One request, one provider, one week'));
  assert.equal(sentenceCount((await how.locator('.doc-lede').innerText()).trim()), 1);
  assert.match(await how.locator('.alert').innerText(), /Sharing is not switched on\./);
  assert.match(await how.innerText(), /illustrative future flow/i);
  assert.match(await how.innerText(), /no request form and no balance changes/);

  const providerSection = page.locator('#provider-status');
  assert.equal(await providerSection.locator('.landing-provider').count(), 3);
  const providerCardLayout = await providerSection.locator('.landing-provider').evaluateAll((cards) =>
    cards.map((card) => {
      const title = card.querySelector('.landing-provider__name') as HTMLElement;
      const badgesRow = card.querySelector('.landing-provider__badges') as HTMLElement;
      const badges = Array.from(badgesRow.querySelectorAll('[data-slot="badge"]')) as HTMLElement[];
      const cardStyle = getComputedStyle(card);
      const titleRect = title.getBoundingClientRect();
      const badgesRect = badgesRow.getBoundingClientRect();
      return {
        name: title.innerText.trim(),
        titleBottom: titleRect.bottom,
        titleLeft: titleRect.left,
        badgesTop: badgesRect.top,
        badgesLeft: badgesRect.left,
        cardBorderWidth: parseFloat(cardStyle.borderTopWidth),
        cardBorderStyle: cardStyle.borderTopStyle,
        cardBorderColor: cardStyle.borderTopColor,
        cardRadius: parseFloat(cardStyle.borderTopLeftRadius),
        badges: badges.map((badge) => {
          const style = getComputedStyle(badge);
          return {
            text: badge.innerText.trim(),
            fontSize: parseFloat(style.fontSize),
            height: badge.getBoundingClientRect().height,
            radius: parseFloat(style.borderTopLeftRadius),
          };
        }),
      };
    }),
  );
  for (const card of providerCardLayout) {
    assert.ok(card.badgesTop >= card.titleBottom, `${card.name} badges start on a line below the provider title`);
    assert.ok(Math.abs(card.badgesLeft - card.titleLeft) <= 1, `${card.name} badge row aligns with the title edge`);
    assert.equal(card.cardBorderWidth, 1, `${card.name} keeps its own border`);
    assert.equal(card.cardBorderStyle, 'solid');
    assert.notEqual(card.cardBorderColor, 'rgba(0, 0, 0, 0)');
    assert.equal(card.cardRadius, 4, `${card.name} card uses the 4px UI radius`);
    assert.equal(card.badges.length, 2, `${card.name} card shows both status badges`);
    for (const badge of card.badges) {
      assert.ok(badge.height <= 20, `${card.name} badge is smaller than the default 24px badge: ${badge.text}`);
      assert.ok(badge.fontSize <= 11, `${card.name} badge uses compact 11px text: ${badge.text}`);
      assert.equal(badge.radius, 4, `${card.name} badge uses the 4px UI radius`);
    }
  }
  const landingCardBorders = await page.evaluate(() => {
    const selectors = ['.flow-step', '.landing-provider', '.today-feature', '.landing-rule'];
    return selectors.flatMap((selector) =>
      Array.from(document.querySelectorAll(selector)).map((element) => {
        const style = getComputedStyle(element);
        return {
          selector,
          borderWidth: parseFloat(style.borderTopWidth),
          borderStyle: style.borderTopStyle,
          borderColor: style.borderTopColor,
          radius: parseFloat(style.borderTopLeftRadius),
        };
      }),
    );
  });
  assert.ok(landingCardBorders.length >= 12);
  for (const card of landingCardBorders) {
    assert.equal(card.borderWidth, 1, `${card.selector} keeps a hairline border`);
    assert.equal(card.borderStyle, 'solid', `${card.selector} border stays visible`);
    assert.notEqual(card.borderColor, 'rgba(0, 0, 0, 0)', `${card.selector} border has a visible colour`);
    assert.equal(card.radius, 4, `${card.selector} uses the 4px UI radius`);
  }
  const landingStepsStyle = await page.locator('#how-it-works .flow-diagram').evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, borderWidth: style.borderTopWidth };
  });
  assert.equal(landingStepsStyle.background, 'rgba(0, 0, 0, 0)', 'request flow sits directly on the canvas without a grey frame');
  assert.equal(landingStepsStyle.borderWidth, '0px', 'request flow carries no redundant outer border');
  assert.match(await providerSection.locator('.landing-section__head .doc-lede').innerText(), /honest label/);
  assert.equal(sentenceCount((await providerSection.locator('.landing-section__head .doc-lede').innerText()).trim()), 1);
  const providerCardSentences = await providerSection.locator('.landing-provider').evaluateAll((cards) =>
    cards.map((card) => ({
      name: (card.querySelector('.landing-provider__name') as HTMLElement).innerText,
      lead: (card.querySelector('p') as HTMLElement).innerText.trim(),
      extraSentences: Array.from(card.querySelectorAll('p')).slice(1).map((paragraph) => (paragraph as HTMLElement).innerText.trim()),
    })),
  );
  for (const card of providerCardSentences) {
    assert.equal(sentenceCount(card.lead), 1, `${card.name} card uses one concise sentence`);
    assert.equal(card.extraSentences.filter((text) => text && !text.startsWith('Read ')).length, 0, `${card.name} card carries no extra explanatory copy`);
  }
  const openRouterLead = providerCardSentences.find((card) => card.name === 'OpenRouter')?.lead ?? '';
  for (const caveat of ['estimated resets', 'calculated remaining amounts', 'missing spend unknown instead of zero', 'keeps sharing off in Family Gateway until a provider-supported member-sharing mechanism is verified']) {
    assert.ok(openRouterLead.includes(caveat), `OpenRouter card condenses caveat: ${caveat}`);
  }
  assert.equal(openRouterLead.includes('SQLite'), false, 'OpenRouter card makes no SQLite-only claim');
  const landingDocLinks = await providerSection.locator('.landing-provider__docs a').evaluateAll((links) =>
    links.map((link) => link.getBoundingClientRect().height),
  );
  assert.equal(landingDocLinks.length, 3);
  for (const height of landingDocLinks) assert.ok(height >= 44, 'landing provider docs link is at least 44px tall');
  const footerLinkHeights = await page.locator('.site-footer .footer-links a').evaluateAll((links) =>
    links.map((link) => link.getBoundingClientRect().height),
  );
  assert.ok(footerLinkHeights.length >= 6);
  for (const height of footerLinkHeights) assert.ok(height >= 44, 'footer documentation links are at least 44px tall');

  const todaySection = page.locator('section[aria-labelledby="today-title"]');
  assert.equal(await todaySection.locator('.today-feature').count(), 6);
  assert.equal(await todaySection.locator('.doc-lede').count(), 0, 'the retired today paragraph is removed');
  assert.equal((await todaySection.locator('#today-title').innerText()).trim(), 'What works today');
  const todayBodies = await todaySection.locator('.today-feature').evaluateAll((cards) =>
    cards.map((card) => ({
      title: (card.querySelector('.today-feature__title') as HTMLElement).innerText,
      body: (card.querySelector('.today-feature__body') as HTMLElement).innerText.trim(),
    })),
  );
  for (const card of todayBodies) {
    assert.ok(sentenceCount(card.body) <= 1, `${card.title} card explains itself in one sentence`);
  }
  const todayText = await todaySection.innerText();
  for (const expected of [
    'Invite by email, revoke unused links, and remove members at once — only current members who sent or received a request can see it.',
    'Connect verified Anthropic, OpenAI, or OpenRouter keys, encrypted at rest and disconnected whenever you choose.',
    'OpenRouter spend and limits are read when reported, while missing spend stays unknown instead of becoming zero.',
    'Requesting or approving another member’s allowance is blocked while sharing stays gated.',
    'OpenCode is an opt-in experimental pilot, off by default and unavailable on PostgreSQL, while T3Code and Pi stay unavailable.',
    'Opt-in pilot',
  ]) {
    assert.ok(todayText.includes(expected), `today card copy is concise and current: ${expected}`);
  }
  assert.equal(todayText.includes('SQLite'), false, 'landing capability cards avoid SQLite-only deletion claims');

  const rulesSection = page.locator('section[aria-labelledby="rules-title"]');
  assert.equal(await rulesSection.locator('.landing-rule').count(), 3);
  assert.equal(await rulesSection.locator('.landing-rule svg').count(), 3, 'house rules show a lucide icon each');
  assert.equal(await rulesSection.locator('.landing-closing, .landing-rules__stage').count(), 0, 'the closing sign-in/compare panel is removed');
  assert.equal(await rulesSection.getByRole('link').count(), 0, 'house rules have no closing action links');
  const ruleData = await rulesSection.locator('.landing-rule').evaluateAll((rules) =>
    rules.map((rule) => ({
      title: (rule.querySelector('h3') as HTMLElement).innerText.trim(),
      body: (rule.querySelector('p') as HTMLElement).innerText.trim(),
    })),
  );
  const expectedRuleTitles = ['Credentials stay private', 'Prompts and responses stay out of the ledger', 'Decisions are recorded'];
  assert.deepEqual(ruleData.map((rule) => rule.title), expectedRuleTitles, 'house rule titles drop trailing punctuation');
  for (const rule of ruleData) {
    assert.ok(sentenceCount(rule.body) <= 1, `${rule.title} body is one concise sentence`);
    assert.equal(/[.!?]$/.test(rule.title), false, `${rule.title} heading has no trailing punctuation`);
  }
  const decisionRule = ruleData.find((rule) => rule.title === 'Decisions are recorded');
  assert.match(decisionRule?.body ?? '', /^Every request you decline or cancel records who decided and when\.$/, 'decision heading and copy qualify user-initiated actions');

  const bodyText = await page.locator('body').innerText();
  for (const expected of [
    'Sharing is gated',
    'Family Gateway has no verified provider-supported member-sharing mechanism yet.',
    'A quiet ledger for the AI allowance your household or group can honestly share.',
    'Sharing is not switched on.',
    'What each provider supports in Family Gateway',
    'Family Gateway never pools subscription logins.',
    'OpenRouter reports spend and key limits when it can, labels estimated resets and calculated remaining amounts, keeps missing spend unknown instead of zero, and keeps sharing off in Family Gateway until a provider-supported member-sharing mechanism is verified.',
    'What works today',
    'Invite by email, revoke unused links, and remove members at once — only current members who sent or received a request can see it.',
    'Connect verified Anthropic, OpenAI, or OpenRouter keys, encrypted at rest and disconnected whenever you choose.',
    'OpenRouter spend and limits are read when reported, while missing spend stays unknown instead of becoming zero.',
    'Requesting or approving another member’s allowance is blocked while sharing stays gated.',
    'OpenCode is an opt-in experimental pilot, off by default and unavailable on PostgreSQL, while T3Code and Pi stay unavailable.',
    'Credentials stay private',
    'Provider keys are encrypted at rest and never returned to the browser, logged, or shown to other members.',
    'Every request you decline or cancel records who decided and when.',
  ]) {
    assert.ok(bodyText.includes(expected), `landing copy retains honest limitation: ${expected}`);
  }
  for (const removed of [
    'What works today, plainly',
    'Here is what runs today, and what stays off until Family Gateway verifies member sharing.',
    'Start where the ground is solid.',
    'Compare providers',
    'Sign-in: Google OpenID Connect',
    'Provider keys encrypted at rest',
    'Balances shown in the provider’s own units',
  ]) {
    assert.equal(bodyText.includes(removed), false, `retired landing copy is removed: ${removed}`);
  }
  for (const moved of [
    'SQLite WAL cleanup',
    'reset time estimated from the key’s reset cadence and labelled as an estimate',
    'labelled as calculated',
    'Disconnecting clears the live stored credential',
    'Only current members who sent or received a request can see it.',
    'only current group members who sent or received a request can read it',
    'credentials stay private.',
  ]) {
    assert.equal(bodyText.includes(moved), false, `dense or retired landing copy stays off the landing: ${moved}`);
  }
  for (const foreign of ['Fonting', 'A home for your fonts', 'Download for Mac', '$79', 'Geoform', 'onepagelove']) {
    assert.equal(bodyText.includes(foreign), false, `landing does not copy reference brand/copy: ${foreign}`);
  }

  const styleAudit = await page.evaluate(() => {
    const selectors = ['.hero-actions [data-slot="button"]', '.flow-step', '.landing-provider', '.today-feature', '.landing-rule'];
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

  await page.getByRole('link', { name: 'Read the provider ledger' }).click();
  await page.waitForFunction(() => window.location.hash === '#provider-status');
  await page.getByRole('heading', { name: 'What each provider supports in Family Gateway' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('.landing-provider a').first().getAttribute('target'), '_blank');

  await page.getByRole('link', { name: 'Sign in to start a group' }).click();
  await page.waitForURL(/\/signin$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
  await page.goto(`${server.baseUrl}/#provider-status`);
  await page.waitForFunction(() => {
    const target = document.getElementById('provider-status');
    if (!target) return false;
    const rect = target.getBoundingClientRect();
    return Math.abs(rect.top) <= 4;
  });
  const providerTarget = await page.locator('#provider-status').boundingBox();
  assert.ok(providerTarget && providerTarget.height >= 500);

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
    const secondaryBox = await page.locator('.hero-actions a[href="#provider-status"]').boundingBox();
    assert.ok(secondaryBox && secondaryBox.height >= 44, `hero secondary action target at ${width}px`);
    const titleSize = await page.locator('.hero-title').evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    assert.ok(titleSize >= 36, `hero title stays legible at ${width}px`);

    assert.equal(await page.locator('.hero-providers img').count(), 2, `hero shows two provider logos at ${width}px`);
    const logoWidths = await page.locator('.hero-provider').evaluateAll((providers) =>
      providers.map((provider) => provider.getBoundingClientRect().width),
    );
    for (const logoWidth of logoWidths) assert.ok(logoWidth <= 32, `hero logo stays small at ${width}px`);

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
  await page.getByRole('heading', { name: 'Your ledger' }).waitFor({ state: 'visible' });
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
