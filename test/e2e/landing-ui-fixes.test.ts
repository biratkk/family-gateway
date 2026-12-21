import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const MOBILE_WIDTHS = [320, 375, 414, 768];
const DESKTOP_WIDTHS = [1024, 1280, 1440];

before(async () => {
  server = await startE2EServer({
    AUTH_DEV_MODE: 'true',
    RATE_LIMIT_AUTH_PER_MINUTE: '250',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '350',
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
    const hero = query('.hero');
    const content = query('.landing-hero');
    const copy = query('.landing-hero__copy');
    const art = query('.hero-illustration');
    const availability = query('.hero-availability');
    const actions = query('.hero-actions');
    const eyebrow = query('.hero-eyebrow');
    const title = query('.hero-title');
    const lede = query('.hero-lede');
    const providers = query('.hero-providers');
    const buttons = Array.from(actions.querySelectorAll<HTMLElement>('[data-slot="button"]'));
    const heroRect = toRect(hero);
    const contentRect = toRect(content);
    const copyRect = toRect(copy);
    const artRect = toRect(art);
    const availabilityRect = toRect(availability);
    const actionsRect = toRect(actions);
    const buttonRects = buttons.map((button) => {
      const style = getComputedStyle(button);
      return {
        text: button.innerText.trim(),
        fontSize: parseFloat(style.fontSize),
        ...toRect(button),
      };
    });
    const insideViewport = (rect: { left: number; right: number; top: number; bottom: number }) =>
      rect.left >= -1 &&
      rect.right <= window.innerWidth + 1 &&
      rect.top >= -1 &&
      rect.bottom <= window.innerHeight + 1;
    const noTextOverflow = [eyebrow, title, lede, availability, actions].every(
      (element) => element.scrollWidth <= element.clientWidth + 1,
    );
    const buttonsOverlap = buttonRects.some((button, index) =>
      buttonRects.slice(index + 1).some((other) => intersects(button, other)),
    );
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      availabilityText: availability.innerText.trim(),
      availabilityRect,
      availabilityInside: insideViewport(availabilityRect),
      availabilityAboveActions: availabilityRect.bottom <= actionsRect.top,
      buttonRects,
      primaryInside: buttonRects[0] ? insideViewport(buttonRects[0]) : false,
      secondaryInside: buttonRects[1] ? insideViewport(buttonRects[1]) : false,
      buttonsInsideCopy: buttonRects.every((button) => button.left >= copyRect.left - 1 && button.right <= copyRect.right + 1),
      buttonsOverlap,
      fonts: {
        eyebrow: parseFloat(getComputedStyle(eyebrow).fontSize),
        title: parseFloat(getComputedStyle(title).fontSize),
        lede: parseFloat(getComputedStyle(lede).fontSize),
        availability: parseFloat(getComputedStyle(availability).fontSize),
      },
      overlapsArt: intersects(copyRect, artRect),
      artRect,
      artHorizontalInside: artRect.left >= -1 && artRect.right <= window.innerWidth + 1,
      providersInside: providers.getBoundingClientRect().right <= window.innerWidth + 1,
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
    };
  });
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

test('hero is left-aligned with the illustration on the right and only small accessible Anthropic and OpenAI logos', async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'hero');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1, name: 'Manage AI access for your family' }).waitFor({ state: 'visible' });

  assert.equal(await page.locator('.specimen-grid, .preview-panel, .landing-hero-layout').count(), 0, 'old hero status mosaic is removed');

  const providerList = page.getByRole('list', { name: 'Providers shown' });
  await providerList.waitFor({ state: 'visible' });
  assert.equal(await providerList.getByRole('listitem').count(), 2, 'hero logo list has exactly two providers for now');
  const anthropicLogo = page.getByRole('img', { name: 'Anthropic', exact: true });
  const openaiLogo = page.getByRole('img', { name: 'OpenAI', exact: true });
  assert.equal(await anthropicLogo.count(), 1, 'Anthropic logo is accessible by name');
  assert.equal(await openaiLogo.count(), 1, 'OpenAI logo is accessible by name');

  const logoReport = await page.locator('.hero-providers img').evaluateAll((images) =>
    images.map((image) => {
      const wrapper = image.closest('.hero-provider') as HTMLElement;
      const wrapperStyle = getComputedStyle(wrapper);
      const wrapperRect = wrapper.getBoundingClientRect();
      const imageRect = image.getBoundingClientRect();
      return {
        alt: image.getAttribute('alt'),
        src: image.getAttribute('src'),
        currentSrc: (image as HTMLImageElement).currentSrc,
        loaded: (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
        wrapperWidth: wrapperRect.width,
        wrapperHeight: wrapperRect.height,
        wrapperRadius: wrapperStyle.borderTopLeftRadius,
        imageWidth: imageRect.width,
        imageHeight: imageRect.height,
      };
    }),
  );
  assert.deepEqual(logoReport.map((logo) => logo.alt), ['Anthropic', 'OpenAI']);
  for (const logo of logoReport) {
    assert.match(logo.src ?? '', /^\/brand\/providers\//, `${logo.alt} uses a local brand asset`);
    assert.ok(logo.currentSrc.startsWith(server.baseUrl), `${logo.alt} loads from the local app origin`);
    assert.equal(logo.loaded, true, `${logo.alt} logo loads`);
    assert.ok(logo.wrapperWidth <= 32 && logo.wrapperHeight <= 32, `${logo.alt} logo circle is very small`);
    assert.equal(logo.wrapperWidth, logo.wrapperHeight, `${logo.alt} logo circle is round`);
    assert.equal(logo.wrapperRadius, '50%', `${logo.alt} logo is circular`);
    assert.ok(logo.imageWidth <= 22 && logo.imageHeight <= 22, `${logo.alt} mark inside the circle is very small`);
  }
  const heroMarkup = await page.locator('.hero').innerHTML();
  assert.equal(/google/i.test(heroMarkup), false, 'hero logos do not use Google-themed assets or hosts');
  const heroText = await page.locator('.hero').innerText();
  assert.equal((await page.locator('.hero-providers').innerText()).includes('OpenRouter'), false, 'hero logo strip shows only Anthropic and OpenAI for now');
  assert.match(heroText, /private group/i, 'hero lede highlights features that work today');
  assert.match(heroText, /OpenRouter spend and limits/i, 'hero lede highlights OpenRouter usage');
  assert.equal(heroText.includes('Sharing is gated'), false, 'hero does not lead with sharing caveats');
  assert.equal(heroText.includes('no verified provider-supported'), false, 'hero removes repeated negative notices');
  const logoHiddenStates = await page.locator('.hero-providers img').evaluateAll((images) =>
    images.map((image) => image.getAttribute('aria-hidden')),
  );
  assert.deepEqual(logoHiddenStates, [null, null], 'hero logos are accessible');
  assert.equal(await page.getByRole('link', { name: 'See what we offer' }).getAttribute('href'), '#what-works-today');
  const availability = page.locator('.hero-availability');
  assert.equal(
    (await availability.innerText()).trim(),
    'Private groups and OpenRouter usage today; sharing unused AI usage is planned.',
    'hero carries one quiet honest availability line near the CTA',
  );
  const availabilityLayout = await page.evaluate(() => {
    const actions = document.querySelector('.hero-actions') as HTMLElement;
    const line = document.querySelector('.hero-availability') as HTMLElement;
    const actionsRect = actions.getBoundingClientRect();
    const lineRect = line.getBoundingClientRect();
    return {
      gap: actionsRect.top - lineRect.bottom,
      aboveActions: lineRect.bottom <= actionsRect.top,
      top: lineRect.top,
      bottom: lineRect.bottom,
      viewportHeight: window.innerHeight,
      style: getComputedStyle(line).fontSize,
    };
  });
  assert.equal(availabilityLayout.aboveActions, true, 'availability line sits above the hero CTA');
  assert.ok(availabilityLayout.gap >= 0 && availabilityLayout.gap <= 32, 'availability line sits adjacent to the hero CTA');
  assert.ok(availabilityLayout.top >= 0 && availabilityLayout.bottom <= availabilityLayout.viewportHeight, 'availability line is visible in the first viewport');
  assert.ok(parseFloat(availabilityLayout.style) <= 14, 'availability line stays quiet and small');

  const geometry = await page.evaluate(() => {
    const section = document.querySelector('.hero') as HTMLElement;
    const content = document.querySelector('.landing-hero') as HTMLElement;
    const copy = document.querySelector('.landing-hero__copy') as HTMLElement;
    const title = document.querySelector('.hero-title') as HTMLElement;
    const lede = document.querySelector('.hero-lede') as HTMLElement;
    const actions = document.querySelector('.hero-actions') as HTMLElement;
    const providers = document.querySelector('.hero-providers') as HTMLElement;
    const illustration = document.querySelector('.hero-illustration') as HTMLElement;
    const sectionRect = section.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const copyRect = copy.getBoundingClientRect();
    const titleRect = title.getBoundingClientRect();
    const ledeRect = lede.getBoundingClientRect();
    const actionsRect = actions.getBoundingClientRect();
    const providersRect = providers.getBoundingClientRect();
    const illustrationRect = illustration.getBoundingClientRect();
    return {
      sectionCenter: sectionRect.left + sectionRect.width / 2,
      contentLeft: contentRect.left,
      contentRight: contentRect.right,
      copyLeft: copyRect.left,
      copyRight: copyRect.right,
      titleLeft: titleRect.left,
      ledeLeft: ledeRect.left,
      actionsLeft: actionsRect.left,
      providersLeft: providersRect.left,
      illustrationLeft: illustrationRect.left,
      illustrationRight: illustrationRect.right,
      illustrationCenter: illustrationRect.left + illustrationRect.width / 2,
      sectionVerticalCenter: sectionRect.top + sectionRect.height / 2,
      contentVerticalCenter: contentRect.top + contentRect.height / 2,
      contentInside:
        contentRect.left >= sectionRect.left - 1 &&
        contentRect.right <= sectionRect.right + 1 &&
        contentRect.top >= sectionRect.top - 1 &&
        contentRect.bottom <= sectionRect.bottom + 1,
      titleAlign: getComputedStyle(title).textAlign,
      ledeAlign: getComputedStyle(lede).textAlign,
      actionsJustify: getComputedStyle(actions).justifyContent,
      providersJustify: getComputedStyle(providers).justifyContent,
    };
  });
  assert.equal(geometry.contentInside, true, 'hero content stays inside the hero section');
  assert.ok(Math.abs(geometry.copyLeft - geometry.contentLeft) <= 2, 'hero copy starts at the left content edge');
  for (const [label, value] of [
    ['title', geometry.titleLeft],
    ['lede', geometry.ledeLeft],
    ['actions', geometry.actionsLeft],
    ['provider logos', geometry.providersLeft],
  ] as const) {
    assert.ok(Math.abs(value - geometry.copyLeft) <= 2, `hero ${label} is left aligned to the copy edge`);
  }
  assert.ok(geometry.illustrationLeft >= geometry.copyRight, 'hero illustration sits to the right of the copy on desktop');
  assert.ok(geometry.illustrationRight <= geometry.contentRight + 1, 'hero illustration stays inside the content bounds');
  assert.ok(
    Math.abs(geometry.illustrationCenter - geometry.sectionCenter) > 40,
    'hero illustration is placed to the right and never centered',
  );
  assert.equal(geometry.titleAlign, 'left');
  assert.equal(geometry.ledeAlign, 'left');
  assert.ok(['flex-start', 'start', 'flow-start'].includes(geometry.actionsJustify), `hero actions are left aligned (${geometry.actionsJustify})`);
  assert.ok(['flex-start', 'start', 'flow-start'].includes(geometry.providersJustify), `hero provider logos are left aligned (${geometry.providersJustify})`);
  assert.ok(
    Math.abs(geometry.sectionVerticalCenter - geometry.contentVerticalCenter) <= 4,
    `hero content is vertically centered evenly (${geometry.sectionVerticalCenter} vs ${geometry.contentVerticalCenter})`,
  );

  assert.equal(await page.locator('#provider-status, .landing-provider').count(), 0, 'negative provider status cards are removed from marketing');
  const bodyText = await page.locator('body').innerText();
  for (const removedNotice of [
    'Sharing is gated',
    'Sharing is not switched on.',
    'What each provider supports in Family Gateway',
    'Sharing not supported',
    'Sharing not verified',
    'Usage tracking only',
    'Usage tracking not available yet',
    'Allowance requests and sharing',
    'Coding tool connections',
  ]) {
    assert.equal(bodyText.includes(removedNotice), false, `marketing page removes repeated negative notice: ${removedNotice}`);
  }
  assert.ok(bodyText.includes('Sharing stays off in Family Gateway until'), 'footer retains the essential sharing disclosure');
  assert.ok(bodyText.includes('Read Anthropic docs') && bodyText.includes('Read OpenAI docs') && bodyText.includes('Read OpenRouter docs'));

  for (const viewport of [
    { width: 320, height: 568 },
    { width: 375, height: 812 },
    { width: 812, height: 375 },
  ]) {
    await assertNoOverflow(page, viewport.width, viewport.height, 'hero availability');
    await page.waitForTimeout(80);
    const mobileAvailability = await page.evaluate(() => {
      const actions = document.querySelector('.hero-actions') as HTMLElement;
      const line = document.querySelector('.hero-availability') as HTMLElement;
      const actionsRect = actions.getBoundingClientRect();
      const lineRect = line.getBoundingClientRect();
      return {
        gap: actionsRect.top - lineRect.bottom,
        aboveActions: lineRect.bottom <= actionsRect.top,
        left: lineRect.left,
        right: lineRect.right,
        top: lineRect.top,
        bottom: lineRect.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        text: line.innerText.trim(),
      };
    });
    const label = `${viewport.width}x${viewport.height}`;
    assert.equal(mobileAvailability.text, 'Private groups and OpenRouter usage today; sharing unused AI usage is planned.', `${label}: availability line is not hidden or removed`);
    assert.equal(mobileAvailability.aboveActions, true, `${label}: availability line sits above the hero CTA`);
    assert.ok(mobileAvailability.gap >= 0 && mobileAvailability.gap <= 32, `${label}: availability line sits adjacent to the CTA`);
    assert.ok(mobileAvailability.left >= 0 && mobileAvailability.right <= mobileAvailability.viewportWidth, `${label}: availability line fits horizontally`);
    assert.ok(mobileAvailability.top >= 0 && mobileAvailability.bottom <= mobileAvailability.viewportHeight, `${label}: availability line is visible in the first viewport`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('short landscape hero keeps the planned notice and primary CTA visible with readable text, scrollable extra content, and no overlap', async () => {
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
    await page.waitForTimeout(80);
    const report = await readHeroLayout(page);

    assert.equal(report.availabilityText, 'Private groups and OpenRouter usage today; sharing unused AI usage is planned.', `${label}: planned notice stays present`);
    assert.equal(report.availabilityInside, true, `${label}: planned notice sits inside the first viewport`);
    assert.equal(report.availabilityAboveActions, true, `${label}: planned notice stays above the actions`);
    assert.deepEqual(
      report.buttonRects.map((button) => button.text),
      ['Sign in to start a group', 'See what we offer'],
      `${label}: hero keeps both CTAs`,
    );
    assert.equal(report.primaryInside, true, `${label}: primary CTA sits inside the first viewport`);
    assert.equal(report.buttonsInsideCopy, true, `${label}: buttons stay inside the copy bounds without clipping`);
    assert.equal(report.buttonsOverlap, false, `${label}: buttons never overlap`);
    for (const button of report.buttonRects) {
      assert.ok(button.width >= 44 && button.height >= 44, `${label}: ${button.text} keeps a 44px target`);
      assert.ok(button.fontSize >= 14, `${label}: ${button.text} keeps readable button text (${button.fontSize}px)`);
    }
    assert.ok(report.fonts.title >= 28, `${label}: hero title stays readable (${report.fonts.title}px)`);
    assert.ok(report.fonts.lede >= 14, `${label}: hero lede keeps readable body text (${report.fonts.lede}px)`);
    assert.ok(report.fonts.availability >= 13, `${label}: planned notice keeps readable meta text (${report.fonts.availability}px)`);
    assert.ok(report.fonts.eyebrow >= 13, `${label}: hero eyebrow keeps readable meta text (${report.fonts.eyebrow}px)`);
    assert.equal(report.overlapsArt, false, `${label}: hero copy does not overlap the illustration`);
    assert.equal(report.artHorizontalInside, true, `${label}: hero illustration fits the viewport width`);
    assert.equal(report.providersInside, true, `${label}: provider logos fit the viewport width`);
    assert.equal(report.heroContentInside, true, `${label}: hero content stays inside the hero bounds`);
    assert.equal(report.noTextOverflow, true, `${label}: hero copy and controls do not clip their text`);
    assert.notEqual(report.heroOverflowY, 'hidden', `${label}: hero does not hide overflow`);
    assert.ok(report.heroScrollHeight <= report.heroClientHeight + 1, `${label}: hero grows or fits without clipping`);
    assert.ok(report.heroHeight >= report.viewportHeight - 1, `${label}: hero keeps at least full-viewport height`);
    assert.equal(report.pageScrollable, true, `${label}: page keeps natural vertical scroll`);

    const secondary = page.locator('.hero-actions a[href="#what-works-today"]');
    await secondary.scrollIntoViewIfNeeded();
    const secondaryBox = await secondary.boundingBox();
    assert.ok(
      secondaryBox &&
        secondaryBox.y >= -1 &&
        secondaryBox.y + secondaryBox.height <= viewport.height + 1 &&
        secondaryBox.x >= -1 &&
        secondaryBox.x + secondaryBox.width <= viewport.width + 1,
      `${label}: secondary CTA stays reachable by natural scroll`,
    );
    const illustration = page.locator('.hero-illustration');
    await illustration.scrollIntoViewIfNeeded();
    const illustrationBox = await illustration.boundingBox();
    assert.ok(
      illustrationBox &&
        illustrationBox.y >= -1 &&
        illustrationBox.y + illustrationBox.height <= viewport.height + 1 &&
        illustrationBox.x >= -1 &&
        illustrationBox.x + illustrationBox.width <= viewport.width + 1,
      `${label}: illustration stays reachable by natural scroll`,
    );
  }

  for (const width of [568, 639, 640, 667, 699, 700, 760, 761, 767, 768, 811, 812, 899, 900, 926, 1024, 1279, 1280]) {
    const label = `${width}x360 breakpoint sweep`;
    await assertNoOverflow(page, width, 360, label);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(40);
    const report = await readHeroLayout(page);
    assert.equal(report.availabilityInside, true, `${label}: planned notice stays in the first viewport`);
    assert.equal(report.primaryInside, true, `${label}: primary CTA stays in the first viewport`);
    assert.equal(report.overlapsArt, false, `${label}: copy never overlaps the illustration across breakpoint changes`);
    assert.equal(report.heroContentInside, true, `${label}: content stays inside the hero across breakpoint changes`);
    assert.equal(report.buttonsOverlap, false, `${label}: CTAs never overlap across breakpoint changes`);
    assert.equal(report.noTextOverflow, true, `${label}: text does not clip across breakpoint changes`);
    assert.equal(report.heroScrollHeight <= report.heroClientHeight + 1, true, `${label}: hero does not clip across breakpoint changes`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('landing hero and every section center vertically, keep text left aligned, and remain growable without overflow', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'centering');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  for (const width of DESKTOP_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(80);
    const report = await page.evaluate(() => {
      const sections = Array.from(document.querySelectorAll('.landing-page .hero, .landing-page .doc-section')) as HTMLElement[];
      return sections.map((section) => {
        const sectionRect = section.getBoundingClientRect();
        const container = section.querySelector(':scope > .container') as HTMLElement;
        const containerRect = container.getBoundingClientRect();
        const heading = section.querySelector('.hero-title, .doc-title') as HTMLElement;
        const headingRect = heading.getBoundingClientRect();
        const headingRange = document.createRange();
        headingRange.selectNodeContents(heading);
        const headingTextRect = headingRange.getBoundingClientRect();
        const containerStyle = getComputedStyle(container);
        const containerContentLeft = containerRect.left + parseFloat(containerStyle.paddingLeft);
        const style = getComputedStyle(section);
        const paddingTop = parseFloat(style.paddingTop);
        const paddingBottom = parseFloat(style.paddingBottom);
        return {
          id: section.id || 'hero',
          viewportHeight: window.innerHeight,
          minHeight: parseFloat(style.minHeight),
          height: sectionRect.height,
          sectionCenterY: sectionRect.top + sectionRect.height / 2,
          contentCenterY: containerRect.top + containerRect.height / 2,
          sectionCenterX: sectionRect.left + sectionRect.width / 2,
          headingCenterX: headingTextRect.left + headingTextRect.width / 2,
          headingLeft: headingTextRect.left,
          headingAlign: getComputedStyle(heading).textAlign,
          containerContentLeft,
          paddingTop,
          paddingBottom,
          inlineHeight: section.style.height,
          overflowY: style.overflowY,
          contentInside: containerRect.top >= sectionRect.top - 1 && containerRect.bottom <= sectionRect.bottom + 1,
          scrollHeight: section.scrollHeight,
          clientHeight: section.clientHeight,
        };
      });
    });
    assert.equal(report.length, 3, 'one hero and two sections are measured');
    for (const section of report) {
      assert.equal(section.minHeight, section.viewportHeight, `${width}px ${section.id} keeps full-viewport min-height`);
      assert.ok(section.height >= section.viewportHeight - 1, `${width}px ${section.id} fills at least the viewport`);
      assert.ok(
        Math.abs(section.sectionCenterY - section.contentCenterY) <= 4,
        `${width}px ${section.id} centers content vertically (${section.sectionCenterY} vs ${section.contentCenterY})`,
      );
      assert.ok(
        Math.abs(section.headingLeft - section.containerContentLeft) <= 2,
        `${width}px ${section.id} heading starts at the left content edge`,
      );
      assert.equal(section.headingAlign, 'left', `${width}px ${section.id} heading is left aligned`);
      assert.ok(
        Math.abs(section.sectionCenterX - section.headingCenterX) > 20,
        `${width}px ${section.id} heading is not horizontally centered`,
      );
      assert.ok(Math.abs(section.paddingTop - section.paddingBottom) <= 1, `${width}px ${section.id} has even vertical padding`);
      assert.equal(section.inlineHeight, '', `${width}px ${section.id} uses no inline fixed height`);
      assert.notEqual(section.overflowY, 'hidden', `${width}px ${section.id} does not clip content`);
      assert.equal(section.contentInside, true, `${width}px ${section.id} keeps content inside its bounds`);
      assert.ok(section.scrollHeight <= section.clientHeight + 1, `${width}px ${section.id} does not overflow vertically`);
    }
  }

  for (const width of MOBILE_WIDTHS) {
    await assertNoOverflow(page, width, 700, `landing ${width}px`);
    const report = await page.evaluate(() => {
      const sections = Array.from(document.querySelectorAll('.landing-page .hero, .landing-page .doc-section')) as HTMLElement[];
      return sections.map((section) => {
        const rect = section.getBoundingClientRect();
        const style = getComputedStyle(section);
        const paddingTop = parseFloat(style.paddingTop);
        const paddingBottom = parseFloat(style.paddingBottom);
        const container = section.querySelector(':scope > .container') as HTMLElement;
        const containerRect = container.getBoundingClientRect();
        return {
          id: section.id || 'hero',
          viewportHeight: window.innerHeight,
          minHeight: parseFloat(style.minHeight),
          height: rect.height,
          expectedHeight: Math.max(window.innerHeight, paddingTop + paddingBottom + containerRect.height),
          overflowY: style.overflowY,
          scrollHeight: section.scrollHeight,
          clientHeight: section.clientHeight,
          headingRect: (() => {
            const rect = (section.querySelector('.hero-title, .doc-title') as HTMLElement).getBoundingClientRect();
            return { left: rect.left, right: rect.right };
          })(),
        };
      });
    });
    for (const section of report) {
      assert.equal(section.minHeight, section.viewportHeight, `${width}px ${section.id} resolves min-height to the viewport`);
      assert.ok(
        Math.abs(section.height - section.expectedHeight) <= 2,
        `${width}px ${section.id} grows from content without a fixed height (${section.height} vs ${section.expectedHeight})`,
      );
      assert.notEqual(section.overflowY, 'hidden', `${width}px ${section.id} can grow naturally`);
      assert.ok(section.scrollHeight <= section.clientHeight + 1, `${width}px ${section.id} does not clip content`);
      assert.ok(section.headingRect.left >= -1 && section.headingRect.right <= width + 1, `${width}px ${section.id} heading fits horizontally`);
    }
    assert.ok(
      report.some((section) => section.height > section.viewportHeight + 20),
      `${width}px long mobile sections grow beyond the viewport minimum`,
    );
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('How does this work heading fits desktop and mobile without clipping', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'flow-heading');

  await page.goto(`${server.baseUrl}/`);
  const heading = page.locator('#how-title');
  await heading.waitFor({ state: 'visible' });
  assert.equal((await heading.innerText()).trim(), 'How does this work?');

  for (const width of DESKTOP_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(80);
    const measure = await heading.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const section = element.closest('.doc-section') as HTMLElement;
      const sectionRect = section.getBoundingClientRect();
      return {
        whiteSpace: style.whiteSpace,
        height: rect.height,
        lineHeight: parseFloat(style.lineHeight),
        fontSize: parseFloat(style.fontSize),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        left: rect.left,
        right: rect.right,
        sectionLeft: sectionRect.left,
        sectionRight: sectionRect.right,
        viewportWidth: document.documentElement.clientWidth,
      };
    });
    assert.equal(measure.whiteSpace, 'nowrap', `${width}px keeps the heading on one line`);
    assert.ok(
      measure.height <= measure.lineHeight * 1.25,
      `${width}px heading renders as a single line (${measure.height}px height, ${measure.lineHeight}px line-height)`,
    );
    assert.ok(measure.scrollWidth <= measure.clientWidth + 1, `${width}px heading does not overflow horizontally`);
    assert.ok(measure.left >= measure.sectionLeft - 1 && measure.right <= measure.sectionRight + 1, `${width}px heading stays inside its section`);
    assert.ok(measure.left >= -1 && measure.right <= measure.viewportWidth + 1, `${width}px heading stays inside the viewport`);
  }

  for (const width of MOBILE_WIDTHS) {
    await page.setViewportSize({ width, height: 700 });
    await page.waitForTimeout(80);
    await assertNoOverflow(page, width, 700, `flow heading ${width}px`);
    const measure = await heading.evaluate((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const section = element.closest('.doc-section') as HTMLElement;
      const sectionStyle = getComputedStyle(section);
      return {
        whiteSpace: style.whiteSpace,
        height: rect.height,
        lineHeight: parseFloat(style.lineHeight),
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        left: rect.left,
        right: rect.right,
        viewportWidth: document.documentElement.clientWidth,
        sectionScrollHeight: section.scrollHeight,
        sectionClientHeight: section.clientHeight,
        sectionOverflowY: sectionStyle.overflowY,
      };
    });
    assert.ok(measure.scrollWidth <= measure.clientWidth + 1, `${width}px heading does not overflow its box`);
    assert.ok(measure.left >= -1 && measure.right <= measure.viewportWidth + 1, `${width}px heading stays inside the viewport`);
    assert.notEqual(measure.sectionOverflowY, 'hidden', `${width}px section does not clip its heading`);
    assert.ok(measure.sectionScrollHeight <= measure.sectionClientHeight + 1, `${width}px heading is fully visible`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('request flow is an accessible planned diagram with decorative arrows and a discreet label', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'flow-diagram');

  await page.goto(`${server.baseUrl}/`);
  const section = page.locator('#how-it-works');
  await section.waitFor({ state: 'visible' });
  const sectionTag = await section.evaluate((element) => ({
    tag: element.tagName,
    labelledBy: element.getAttribute('aria-labelledby'),
  }));
  assert.equal(sectionTag.tag, 'SECTION');
  assert.equal(sectionTag.labelledBy, 'how-planned how-title');

  const plannedBadge = section.locator('#how-planned');
  assert.equal(await plannedBadge.getAttribute('data-slot'), 'badge');
  assert.equal((await plannedBadge.innerText()).trim(), 'Planned', 'the visible badge carries the how-planned id');
  assert.equal(await section.locator('.sr-only').count(), 0, 'the section name does not duplicate the visible Planned badge with hidden text');
  assert.equal(
    await page.getByRole('region', { name: /^Planned How does this work\?$/ }).count(),
    1,
    'planned flow section name uses the visible Planned badge with the heading',
  );
  assert.equal(await section.locator('.stage-panel, .steps').count(), 0, 'bulky request panel screenshot is removed');
  assert.equal((await section.innerText()).includes('How a request would work'), false);
  assert.equal(await section.locator('input, textarea, select, [role="button"], .flow-step button, .flow-step a').count(), 0, 'planned flow offers no approval or request controls');
  assert.equal((await section.innerText()).includes('Read-only'), false, 'old panel chrome is removed');
  assert.equal((await section.locator('#how-title').innerText()).trim(), 'How does this work?');

  const label = section.locator('.flow-eyebrow');
  assert.equal((await label.innerText()).trim(), 'Planned', 'flow is discreetly labelled Planned');
  assert.equal(await label.locator('[data-slot="badge"]').count(), 1);
  assert.equal(
    (await section.locator('.doc-lede').innerText()).trim(),
    'Sharing unused AI usage is planned. You can set up your group now, but sharing is not available yet.',
    'planned flow explains what visitors can set up now and what is still gated',
  );
  const removedFlowText = await section.innerText();
  assert.equal(removedFlowText.includes('How sharing could work'), false, 'removed flow paragraph copy is absent');
  assert.equal(/one request, one provider, one week/i.test(removedFlowText), false, 'removed flow promise copy is absent');
  assert.equal(removedFlowText.includes('A request is a promise, not a transfer'), false, 'old flow heading is absent');
  assert.equal(await section.getByRole('link', { name: 'Sharing availability and details in Docs' }).getAttribute('href'), '/docs/sharing');
  assert.equal(await section.locator('.alert').count(), 0, 'negative sharing warning alert is removed from marketing');
  const sectionText = await section.innerText();
  assert.equal(sectionText.includes('Sharing is not switched on.'), false);
  assert.equal(/\bsharing is (available|enabled)\b/i.test(sectionText), false, 'planned flow never claims sharing is available');
  assert.equal(/sharing works today/i.test(sectionText), false, 'planned flow never claims sharing works today');

  const diagram = section.getByRole('list', { name: 'Planned sharing request flow' });
  await diagram.waitFor({ state: 'visible' });
  assert.equal(await diagram.locator(':scope > li').count(), 4, 'flow diagram is a semantic ordered list of four steps');
  const stepTitles = await diagram.locator('.flow-step__title').allInnerTexts();
  assert.deepEqual(stepTitles, [
    'Check sharing readiness',
    'Recipient decides',
    'Reserve once, atomically',
    'Stop when access changes',
  ]);
  const stepHeadings = await diagram.locator('li h3').count();
  assert.equal(stepHeadings, 4, 'each flow step has its own heading');
  const stepsText = await diagram.innerText();
  assert.ok(stepsText.includes('before any request is recorded'));
  assert.ok(stepsText.includes('When sharing is on'), 'conditional future language stays explicit');
  assert.ok(stepsText.includes('Once a provider-supported sharing mechanism is verified'));
  assert.ok(stepsText.includes('When calls are routed'));
  assert.ok(stepsText.includes('no request form') === false, 'warning copy is not repeated in the flow list');

  const arrows = diagram.locator('.flow-step__arrow');
  assert.equal(await arrows.count(), 3, 'arrows appear only between the four steps');
  const arrowReport = await arrows.evaluateAll((elements) =>
    elements.map((element) => ({
      ariaHidden: element.getAttribute('aria-hidden'),
      svgAriaHidden: element.querySelector('svg')?.getAttribute('aria-hidden') ?? null,
      text: (element.textContent ?? '').trim(),
    })),
  );
  for (const arrow of arrowReport) {
    assert.equal(arrow.ariaHidden, 'true', 'flow arrow is hidden from assistive technology');
    assert.equal(arrow.svgAriaHidden, 'true', 'flow arrow icon is hidden from assistive technology');
    assert.equal(arrow.text, '', 'flow arrow has no accessible text');
  }
  assert.equal(await diagram.locator(':scope > li:last-child .flow-step__arrow').count(), 0, 'last step has no trailing arrow');

  const desktopLayout = await diagram.locator('.flow-step').evaluateAll((steps) =>
    steps.map((step) => {
      const rect = step.getBoundingClientRect();
      return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, width: rect.width };
    }),
  );
  assert.ok(desktopLayout.every((step) => Math.abs(step.top - desktopLayout[0]!.top) <= 1), 'desktop flow runs horizontally');
  assert.ok(desktopLayout.every((step, index) => index === 0 || step.left > desktopLayout[index - 1]!.left), 'desktop steps proceed left to right');
  const desktopArrows = await arrows.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, transform: getComputedStyle(element).transform };
    }),
  );
  for (const [index, arrow] of desktopArrows.entries()) {
    const previous = desktopLayout[index]!;
    const next = desktopLayout[index + 1]!;
    const center = arrow.left + (arrow.right - arrow.left) / 2;
    assert.ok(center > previous.right && center < next.left, `desktop arrow ${index + 1} sits between its steps`);
  }

  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(80);
  await assertNoOverflow(page, 375, 812, 'flow mobile');
  const mobileLayout = await diagram.locator('.flow-step').evaluateAll((steps) =>
    steps.map((step) => {
      const rect = step.getBoundingClientRect();
      return { top: rect.top, left: rect.left, right: rect.right, bottom: rect.bottom, width: rect.width };
    }),
  );
  assert.ok(mobileLayout.every((step, index) => index === 0 || step.top > mobileLayout[index - 1]!.bottom), 'mobile flow stacks vertically');
  assert.ok(mobileLayout.every((step) => Math.abs(step.left - mobileLayout[0]!.left) <= 1), 'mobile steps share one column');
  assert.ok(mobileLayout.every((step) => step.right <= 375 + 1), 'mobile flow steps fit the viewport');
  const mobileArrows = await arrows.evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { centerY: rect.top + rect.height / 2, transform: getComputedStyle(element).transform };
    }),
  );
  for (const [index, arrow] of mobileArrows.entries()) {
    const previous = mobileLayout[index]!;
    const next = mobileLayout[index + 1]!;
    assert.ok(arrow.centerY > previous.bottom && arrow.centerY < next.top, `mobile arrow ${index + 1} sits between stacked steps`);
    assert.notEqual(arrow.transform, 'none', 'mobile arrow rotates to point down');
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('Read provider docs links sit directly beneath the intro sentence, stay underlined, and expose keyboard focus', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'docs-links');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });
  const introLinks = await page.locator('#what-works-today .landing-section__head').evaluate((head) => {
    const lede = head.querySelector('.doc-lede') as HTMLElement;
    const list = head.querySelector('.provider-doc-links') as HTMLElement;
    const ledeRect = lede.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    return {
      sentence: lede.innerText.trim(),
      nextClass: lede.nextElementSibling?.className ?? '',
      gap: listRect.top - ledeRect.bottom,
      sameLeft: Math.abs(listRect.left - ledeRect.left) <= 2,
    };
  });
  assert.equal(introLinks.sentence, 'Private groups, connected provider keys, and OpenRouter usage are ready to use.');
  assert.equal(introLinks.nextClass, 'provider-doc-links', 'provider docs links are the direct next element after the sentence');
  assert.ok(introLinks.gap >= 0 && introLinks.gap <= 32, `provider docs links sit directly beneath the sentence (gap ${introLinks.gap}px)`);
  assert.equal(introLinks.sameLeft, true, 'provider docs links align with the sentence left edge');
  const links = page.locator('#what-works-today .provider-doc-links a');
  assert.equal(await links.count(), 3);
  const linkReport = await links.evaluateAll((elements) =>
    elements.map((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        text: (element.querySelector('span:not(.sr-only)') as HTMLElement | null)?.innerText.trim() ?? '',
        accessibleText: (element as HTMLElement).textContent?.trim().replace(/\s+/g, ' ') ?? '',
        ariaLabel: element.getAttribute('aria-label'),
        href: element.getAttribute('href'),
        target: element.getAttribute('target'),
        rel: element.getAttribute('rel'),
        decorationLine: style.textDecorationLine,
        decorationStyle: style.textDecorationStyle,
        height: rect.height,
      };
    }),
  );
  assert.deepEqual(linkReport.map((link) => link.text), ['Read Anthropic docs', 'Read OpenAI docs', 'Read OpenRouter docs']);
  for (const [index, link] of linkReport.entries()) {
    const expectedName = `${link.text} (opens in a new tab)`;
    assert.equal(link.ariaLabel, null, `${link.text} exposes its accessible name from visible text plus a visually hidden suffix`);
    assert.equal(link.accessibleText, expectedName, `${link.text} accessible name keeps the exact visible text`);
    assert.equal(
      await page.getByRole('link', { name: expectedName, exact: true }).count(),
      1,
      `${link.text} has accessible name "${expectedName}"`,
    );
    assert.ok(await links.nth(index).isVisible(), `${link.text} is visible`);
    assert.match(link.href ?? '', /^https:\/\//);
    assert.equal(link.target, '_blank');
    assert.match(link.rel ?? '', /noreferrer/);
    assert.match(link.decorationLine, /underline/, `${link.text} is underlined by default`);
    assert.equal(link.decorationStyle, 'solid');
    assert.ok(link.height >= 44, `${link.text} keeps a 44px target`);
  }

  const availabilityLink = page.locator('#what-works-today .today-docs__availability a');
  assert.equal(await availabilityLink.getAttribute('href'), '/docs');
  assert.equal((await availabilityLink.innerText()).trim(), 'Current availability and details in Docs');
  assert.match(await availabilityLink.evaluate((element) => getComputedStyle(element).textDecorationLine), /underline/);
  assert.equal(await page.locator('#what-works-today .provider-doc-links [aria-label]').count(), 0);
  const contentDocLinkNames = await page.locator('#how-it-works a, #what-works-today a').evaluateAll((links) =>
    links.map((link) => (link.getAttribute('aria-label') ?? link.textContent ?? '').trim().replace(/\s+/g, ' ')),
  );
  assert.equal(contentDocLinkNames.length, 5, 'landing content exposes five docs links');
  assert.equal(new Set(contentDocLinkNames).size, contentDocLinkNames.length, 'docs links have unique accessible names');
  assert.ok(contentDocLinkNames.includes('Read Anthropic docs (opens in a new tab)'));
  assert.ok(contentDocLinkNames.includes('Read OpenAI docs (opens in a new tab)'));
  assert.ok(contentDocLinkNames.includes('Read OpenRouter docs (opens in a new tab)'));
  assert.ok(contentDocLinkNames.includes('Sharing availability and details in Docs'));
  assert.ok(contentDocLinkNames.includes('Current availability and details in Docs'));

  const focusedLinks: Array<{ text: string; outlineStyle: string; outlineWidth: number; outlineColor: string; outlineOffset: number }> = [];
  for (let attempt = 0; attempt < 80 && focusedLinks.length < 3; attempt += 1) {
    await page.keyboard.press('Tab');
    const active = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element || !element.closest('#what-works-today .provider-doc-links')) return null;
      const style = getComputedStyle(element);
      return {
        text: (element.querySelector('span:not(.sr-only)') as HTMLElement | null)?.innerText.trim() ?? element.innerText.trim(),
        outlineStyle: style.outlineStyle,
        outlineWidth: parseFloat(style.outlineWidth),
        outlineColor: style.outlineColor,
        outlineOffset: parseFloat(style.outlineOffset),
      };
    });
    if (active) focusedLinks.push(active);
  }
  assert.deepEqual(
    focusedLinks.map((link) => link.text),
    ['Read Anthropic docs', 'Read OpenAI docs', 'Read OpenRouter docs'],
    'all provider docs links are reachable by keyboard Tab',
  );
  for (const link of focusedLinks) {
    assert.notEqual(link.outlineStyle, 'none', `${link.text} shows focus outline`);
    assert.ok(link.outlineWidth >= 2, `${link.text} focus outline is at least 2px`);
    assert.ok(link.outlineOffset >= 2, `${link.text} focus outline is offset from the link`);
    assert.equal(/rgba\(0, 0, 0, 0\)|transparent/.test(link.outlineColor), false, `${link.text} focus outline is visible`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('What we offer is a truthful merged feature list that ticks only available capabilities', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'offer');

  await page.goto(`${server.baseUrl}/`);
  const section = page.locator('#what-works-today');
  await section.waitFor({ state: 'visible' });
  assert.equal((await section.locator('h2').innerText()).trim(), 'What we offer');
  assert.equal(
    (await section.locator('.doc-lede').innerText()).trim(),
    'Private groups, connected provider keys, and OpenRouter usage are ready to use.',
  );
  const bodyText = await page.locator('body').innerText();
  assert.equal(bodyText.includes('What works today, plainly'), false);
  assert.equal(bodyText.includes(', plainly'), false);
  assert.equal(bodyText.includes('Here is what runs today, and what stays off until Family Gateway verifies member sharing.'), false);
  assert.equal(await section.locator('.today-grid, .today-card, .landing-rule').count(), 0, 'old card grid and separate house-rule cards are replaced');
  assert.equal(await page.locator('#house-rules').count(), 0, 'separate house rules section is removed');

  const list = section.getByRole('list', { name: 'Available features' });
  await list.waitFor({ state: 'visible' });
  assert.equal(await list.locator(':scope > li').count(), 3, 'three merged offer features are listed');
  const features = await list.locator('.today-feature').evaluateAll((items) =>
    items.map((item) => ({
      title: (item.querySelector('h3') as HTMLElement).innerText.trim(),
      body: (item.querySelector('.today-feature__body') as HTMLElement).innerText.trim(),
      checkIcons: item.querySelectorAll('.lucide-check').length,
      minusIcons: item.querySelectorAll('.lucide-minus').length,
      iconWrapperHidden: item.querySelector('.today-feature__icon')?.getAttribute('aria-hidden') ?? null,
      svgHidden: item.querySelector('.today-feature__icon svg')?.getAttribute('aria-hidden') ?? null,
    })),
  );
  assert.deepEqual(
    features.map((feature) => feature.title),
    ['Start a private group', 'Connect your AI providers', 'See your OpenRouter usage'],
  );
  for (const feature of features) {
    assert.equal(feature.checkIcons, 1, `${feature.title} shows a check icon`);
    assert.equal(feature.minusIcons, 0);
    assert.equal(feature.iconWrapperHidden, 'true');
    assert.equal(feature.svgHidden, 'true');
    assert.ok(feature.body.length > 0);
  }
  const featuresText = features.map((feature) => `${feature.title} ${feature.body}`).join(' ');
  assert.match(featuresText, /Create a private group and invite people by email\./);
  assert.match(featuresText, /Only current members can see group content\./);
  assert.match(featuresText, /Owners manage invitations, revoke unused links, and remove members\./);
  assert.match(featuresText, /Add Anthropic, OpenAI, or OpenRouter API keys\./);
  assert.match(featuresText, /Keys are encrypted at rest, and you can disconnect a key at any time\./);
  assert.match(featuresText, /The full key is never returned to the browser, logged, or shown to other members\./);
  assert.match(featuresText, /Only a short hint and label are visible\./);
  assert.match(featuresText, /See the spend and limits that OpenRouter reports\./);
  assert.match(featuresText, /Missing spend stays unknown, and usage records store amounts, not prompts or replies\./);
  assert.equal(/prompts or replies are never logged/i.test(featuresText), false, 'offer card avoids an unverified absolute log claim');
  const featuresSectionText = await section.innerText();
  assert.equal(featuresSectionText.includes('invitation details stay with the owner'), false, 'obsolete owner-only invitation visibility claim is removed');
  for (const unavailable of [
    'Allowance requests and sharing',
    'Coding tool connections',
    'Partial',
    'OpenRouter only',
    'Gated',
    'Opt-in pilot',
    'blocked while sharing stays gated',
    'unavailable on PostgreSQL',
    'Share allowance now',
  ]) {
    assert.equal(featuresSectionText.includes(unavailable), false, `unavailable feature/caveat is not shown: ${unavailable}`);
  }
  assert.equal(await section.locator('.lucide-check').count(), 3, 'no check is placed on an unavailable feature');
  assert.equal(await section.locator('.today-docs__availability a').getAttribute('href'), '/docs');
  assert.equal(await section.locator('.provider-doc-links a').count(), 3);

  assert.deepEqual(errors, []);
  await context.close();
});

test('former house rules stay truthful inside What we offer, the closing panel stays removed, and footer disclosures stay intact', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'offer-disclosures');

  await page.goto(`${server.baseUrl}/`);
  const section = page.locator('#what-works-today');
  await section.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#house-rules, .landing-rule, .landing-rules__list').count(), 0, 'separate house rules section stays removed');
  assert.equal(await section.locator('.landing-closing, .landing-rules__stage, .rules-illustration, img[src*="security-on_3ykb"]').count(), 0, 'no closing panel or shield illustration returns');

  const cards = await section.locator('.today-feature').evaluateAll((items) =>
    items.map((item) => ({
      title: (item.querySelector('h3') as HTMLElement).innerText.trim(),
      body: (item.querySelector('.today-feature__body') as HTMLElement).innerText.trim(),
      icons: item.querySelectorAll('svg.lucide').length,
      iconHidden: item.querySelector('.today-feature__icon')?.getAttribute('aria-hidden') ?? null,
      svgHidden: item.querySelector('.today-feature__icon svg')?.getAttribute('aria-hidden') ?? null,
      iconSize: (() => {
        const svg = item.querySelector('svg');
        if (!svg) return null;
        const rect = svg.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
      })(),
    })),
  );
  assert.deepEqual(cards.map((card) => card.title), ['Start a private group', 'Connect your AI providers', 'See your OpenRouter usage']);
  for (const card of cards) {
    assert.equal(card.icons, 1, `${card.title} uses one existing lucide check icon`);
    assert.equal(card.iconHidden, 'true');
    assert.equal(card.svgHidden, 'true');
    assert.ok(card.iconSize && card.iconSize.width >= 16 && card.iconSize.height >= 16 && card.iconSize.width <= 24);
  }
  assert.ok(cards[0]?.body.includes('Only current members can see group content'));
  assert.ok(cards[0]?.body.includes('Owners manage invitations, revoke unused links, and remove members'));
  assert.ok(cards[1]?.body.includes('Keys are encrypted at rest'));
  assert.ok(cards[1]?.body.includes('The full key is never returned to the browser, logged, or shown to other members'));
  assert.ok(cards[1]?.body.includes('Only a short hint and label are visible'));
  assert.ok(cards[2]?.body.includes('See the spend and limits that OpenRouter reports'));
  assert.ok(cards[2]?.body.includes('usage records store amounts, not prompts or replies'));

  const bodyText = await page.locator('body').innerText();
  assert.equal(bodyText.includes('Start where the ground is solid.'), false);
  assert.equal(bodyText.includes('Compare providers'), false);
  assert.equal(bodyText.includes('Sharing is gated'), false, 'hero removes the repeated sharing gate notice');
  assert.equal(bodyText.includes('Sharing is not switched on.'), false, 'flow removes the repeated warning alert');
  assert.equal(bodyText.includes('House rules'), false, 'former house rules heading is gone');
  assert.ok(bodyText.includes('Planned'), 'flow keeps a discreet Planned label');
  assert.equal(bodyText.includes('How sharing could work'), false, 'removed how-sharing-could-work paragraph is absent');
  assert.equal(/one request, one provider, one week/i.test(bodyText), false, 'removed flow promise paragraph is absent');
  assert.ok(bodyText.includes('How does this work?'), 'planned flow heading and steps remain');
  assert.ok(bodyText.includes('Sharing unused AI usage is planned. You can set up your group now, but sharing is not available yet.'));

  const footer = page.locator('.site-footer');
  await footer.waitFor({ state: 'visible' });
  const footerReport = await footer.evaluate((element) => ({
    text: (element as HTMLElement).innerText,
    colophonCount: element.querySelectorAll('.colophon').length,
    brandLoaded: (() => {
      const logo = element.querySelector('.brand-mark') as HTMLImageElement | null;
      return Boolean(logo && logo.complete && logo.naturalWidth > 0);
    })(),
    brandSrc: element.querySelector('.brand-mark')?.getAttribute('src') ?? null,
    linkHeights: Array.from(element.querySelectorAll('.footer-links a')).map((link) => link.getBoundingClientRect().height),
  }));
  for (const removedClaim of [
    'Sign-in: Google OpenID Connect',
    'Provider keys encrypted at rest',
    'Balances shown in the provider’s own units',
  ]) {
    assert.equal(footerReport.text.includes(removedClaim), false, `footer claim is removed: ${removedClaim}`);
  }
  assert.equal(footerReport.colophonCount, 0, 'colophon row is removed');
  assert.equal(footerReport.brandSrc, '/brand/family-gateway-mark.png');
  assert.equal(footerReport.brandLoaded, true, 'footer keeps the real Family Gateway mark');
  assert.ok(footerReport.linkHeights.length >= 6);
  for (const height of footerReport.linkHeights) assert.ok(height >= 44, 'footer links keep 44px targets');
  assert.ok(footerReport.text.includes('Provider docs'), 'footer provider docs column remains');
  assert.ok(footerReport.text.includes('A private workspace for sharing AI usage allowances inside a group.'));
  assert.ok(footerReport.text.includes('Sharing stays off in Family Gateway until a verified provider-supported member-sharing mechanism exists.'));

  assert.deepEqual(errors, []);
  await context.close();
});

test('dark theme switches provider logos to official dark variants and keeps every landing fix intact', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'dark');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  const readLogos = () =>
    page.locator('.hero-providers img').evaluateAll((images) =>
      images.map((image) => ({
        alt: image.getAttribute('alt'),
        src: image.getAttribute('src'),
        loaded: (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0,
      })),
    );

  const lightLogos = await readLogos();
  assert.deepEqual(lightLogos.map((logo) => logo.src), [
    '/brand/providers/anthropic-symbol-slate.svg',
    '/brand/providers/openai-blossom-black.svg',
  ]);
  assert.ok(lightLogos.every((logo) => logo.loaded));

  await page.getByTestId('theme-menu-trigger').click();
  await page.getByRole('menuitemradio', { name: 'Dark', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForFunction(() => {
    const images = Array.from(document.querySelectorAll<HTMLImageElement>('.hero-providers img'));
    return images.length === 2 && images.every((image) => image.complete && image.naturalWidth > 0);
  });
  const darkLogos = await readLogos();
  assert.deepEqual(darkLogos.map((logo) => logo.src), [
    '/brand/providers/anthropic-symbol-ivory.svg',
    '/brand/providers/openai-blossom-white.svg',
  ]);
  assert.ok(darkLogos.every((logo) => logo.loaded), 'dark theme logos load');
  assert.deepEqual(darkLogos.map((logo) => logo.alt), ['Anthropic', 'OpenAI']);

  const darkState = await page.evaluate(() => {
    const heroProvider = document.querySelector('.hero-provider') as HTMLElement;
    const flowStep = document.querySelector('.flow-step') as HTMLElement;
    const todayFeature = document.querySelector('.today-feature') as HTMLElement;
    const flowTitle = document.querySelector('#how-title') as HTMLElement;
    const flowTitleRect = flowTitle.getBoundingClientRect();
    const flowTitleStyle = getComputedStyle(flowTitle);
    return {
      theme: document.documentElement.dataset.theme,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      providerRadius: getComputedStyle(heroProvider).borderTopLeftRadius,
      providerWidth: heroProvider.getBoundingClientRect().width,
      cardRadii: [flowStep, todayFeature].map((card) => getComputedStyle(card).borderTopLeftRadius),
      cardBackgrounds: [flowStep, todayFeature].map((card) => getComputedStyle(card).backgroundColor),
      todayChecks: document.querySelectorAll('.today-feature .lucide-check').length,
      ruleSections: document.querySelectorAll('#house-rules, .landing-rule').length,
      arrows: document.querySelectorAll('.flow-step__arrow[aria-hidden="true"]').length,
      flowTitleOneLine: flowTitleRect.height <= parseFloat(flowTitleStyle.lineHeight) * 1.25,
      footerText: (document.querySelector('.site-footer') as HTMLElement).innerText,
      closingPanel: document.querySelectorAll('.landing-closing').length,
      providerCards: document.querySelectorAll('.landing-provider').length,
      plannedLabel: (document.querySelector('.flow-eyebrow') as HTMLElement).innerText.trim(),
    };
  });
  assert.equal(darkState.theme, 'dark');
  assert.notEqual(darkState.bodyBackground, 'rgb(252, 250, 247)');
  assert.equal(darkState.providerRadius, '50%');
  assert.ok(darkState.providerWidth <= 32);
  assert.deepEqual(darkState.cardRadii, ['4px', '4px']);
  assert.equal(new Set(darkState.cardBackgrounds).size, 1, 'landing cards share one dark surface token');
  assert.equal(darkState.todayChecks, 3, 'each available offer feature is ticked in dark theme');
  assert.equal(darkState.ruleSections, 0, 'no separate house rules section remains in dark theme');
  assert.equal(darkState.arrows, 3);
  assert.equal(darkState.flowTitleOneLine, true);
  assert.equal(darkState.closingPanel, 0);
  assert.equal(darkState.providerCards, 0, 'negative provider status cards stay removed in dark theme');
  assert.equal(darkState.plannedLabel, 'Planned');
  assert.equal(darkState.footerText.includes('Sign-in: Google OpenID Connect'), false);

  await assertNoOverflow(page, 1280, 900, 'dark landing desktop');
  await assertNoOverflow(page, 375, 812, 'dark landing mobile');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(80);
  await page.getByTestId('theme-menu-trigger').click();
  await page.getByRole('menuitemradio', { name: 'Light', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>('.hero-providers img');
    return Boolean(image && image.complete && image.naturalWidth > 0 && image.getAttribute('src')?.includes('slate'));
  });
  assert.deepEqual((await readLogos()).map((logo) => logo.src), [
    '/brand/providers/anthropic-symbol-slate.svg',
    '/brand/providers/openai-blossom-black.svg',
  ]);

  assert.deepEqual(errors, []);
  await context.close();
});

test('landing links and the signed-in provider, tools, and docs pages still work end to end', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'regression');

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  await page.getByRole('link', { name: 'See what we offer' }).click();
  await page.waitForFunction(() => window.location.hash === '#what-works-today');
  await page.locator('#what-works-today').waitFor({ state: 'visible' });
  await page.locator('#what-works-today').getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });

  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('link', { name: 'Sign in to start a group' }).click();
  await page.waitForURL(/\/signin$/);
  await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });

  await devSignIn(page, { email: 'landing.ui.fixes@example.test', name: 'Landing Fixes' });
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { level: 1, name: 'Provider connections', exact: true }).waitFor({ state: 'visible' });
  const providersText = await page.locator('body').innerText();
  for (const provider of ['Anthropic', 'OpenAI', 'OpenRouter']) {
    assert.ok(providersText.includes(provider), `providers page keeps ${provider} functionality`);
  }
  const providerDocsLinks = page.locator('.provider-entry a[aria-label$="(opens in a new tab)"]');
  assert.equal(await providerDocsLinks.count(), 3, 'providers page keeps all three docs links');

  await page.goto(`${server.baseUrl}/app/tools`);
  await page.getByRole('heading', { level: 1, name: 'Coding tools', exact: true }).waitFor({ state: 'visible' });
  await page.goto(`${server.baseUrl}/docs`);
  await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });

  assert.deepEqual(errors, []);
  await context.close();
});

test('landing shows the original GPT-6.2 Sol hero SVG and three local unDraw feature illustrations with meaningful alt text, loaded assets, and light or dark art plates', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'illustrations');
  const imageRequests: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'image') imageRequests.push(request.url());
  });
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  const expectedAssets = {
    hero: '/illustrations/family-gateway-hero.svg',
    features: [
      '/illustrations/undraw/invite-only_373f.svg',
      '/illustrations/undraw/plug-in_hy0z.svg',
      '/illustrations/undraw/analytics_6mru.svg',
    ],
  };
  const heroResponse = await page.request.get(`${server.baseUrl}${expectedAssets.hero}`);
  assert.equal(heroResponse.status(), 200, 'the original GPT-6.2 Sol hero SVG is served locally');
  assert.match(heroResponse.headers()['content-type'] ?? '', /image\/svg\+xml/);
  const heroSvg = await heroResponse.text();
  assert.match(heroSvg, /<svg[\s>]/, 'the hero illustration is an SVG');
  assert.match(heroSvg, /<title[^>]*>A private gateway<\/title>/, 'the GPT-6.2 Sol hero SVG keeps its embedded title');
  assert.match(heroSvg, /Three people gather in a courtyard around a closed emerald gate with a small chip emblem\./, 'the GPT-6.2 Sol hero SVG keeps its embedded description');
  assert.equal(/<script|<foreignObject|onload=|href="https?:|url\(https?:/i.test(heroSvg), false, 'the GPT-6.2 Sol hero SVG contains no script or remote reference');
  assert.equal(/#6c63ff/i.test(heroSvg), false, 'the hero illustration is not the unDraw hero asset');
  for (const asset of expectedAssets.features) {
    const response = await page.request.get(`${server.baseUrl}${asset}`);
    assert.equal(response.status(), 200, `${asset} is served locally`);
    assert.match(response.headers()['content-type'] ?? '', /image\/svg\+xml/);
    const body = await response.text();
    assert.match(body, /<svg[\s>]/, `${asset} is an SVG`);
    assert.match(body, /#008256/i, `${asset} uses the local recoloured unDraw accent`);
    assert.equal(/#6c63ff/i.test(body), false, `${asset} replaces the original unDraw accent`);
    assert.equal(/<script|<foreignObject|onload=|href="https?:|url\(https?:/i.test(body), false, `${asset} contains no script or remote reference`);
  }
  for (const retained of ['security-on_3ykb.svg', 'online-community_3o0l.svg', 'private-files_m2bw.svg']) {
    const response = await page.request.get(`${server.baseUrl}/illustrations/undraw/${retained}`);
    assert.equal(response.status(), 200, `the retained ${retained} asset remains available locally without UI reference`);
  }

  const waitForIllustrations = async () => {
    await page.waitForFunction(() => {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('img[data-illustration]'));
      return images.length === 4 && images.every((image) => image.complete && image.naturalWidth > 0);
    });
  };

  for (const width of [320, 375, 414, 768, 1024, 1280, 1440]) {
    await assertNoOverflow(page, width, 900, `illustrations ${width}px`);
    await waitForIllustrations();
    const report = await page.evaluate(() => {
      const sections = [
        { id: 'hero', selector: '.hero' },
        { id: 'how-it-works', selector: '#how-it-works' },
        { id: 'what-works-today', selector: '#what-works-today' },
      ];
      return sections.map(({ id, selector }) => {
        const section = document.querySelector(selector) as HTMLElement;
        const sectionRect = section.getBoundingClientRect();
        const illustrations = Array.from(section.querySelectorAll<HTMLElement>('[data-illustration]'));
        return {
          id,
          illustrationCount: illustrations.length,
          items: illustrations.map((element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            const image = element.tagName === 'IMG' ? (element as HTMLImageElement) : null;
            const figure = element.closest('figure') as HTMLElement | null;
            return {
              tag: element.tagName,
              kind: element.getAttribute('data-illustration'),
              visible:
                style.display !== 'none' &&
                style.visibility !== 'hidden' &&
                parseFloat(style.opacity) > 0.5 &&
                rect.width > 0 &&
                rect.height > 0,
              width: rect.width,
              height: rect.height,
              left: rect.left,
              right: rect.right,
              top: rect.top + window.scrollY,
              bottom: rect.bottom + window.scrollY,
              sectionTop: sectionRect.top + window.scrollY,
              sectionBottom: sectionRect.bottom + window.scrollY,
              src: element.getAttribute('src'),
              currentSrc: image?.currentSrc ?? null,
              loaded: Boolean(image && image.complete && image.naturalWidth > 0),
              alt: element.getAttribute('alt'),
              ariaHidden: element.getAttribute('aria-hidden'),
              figureDisplay: figure ? getComputedStyle(figure).display : null,
              figureBackground: figure ? getComputedStyle(figure).backgroundColor : null,
              svgParts: element.querySelectorAll('svg path, svg circle, svg rect, svg polyline, svg line').length,
            };
          }),
        };
      });
    });

    const byId = Object.fromEntries(report.map((section) => [section.id, section]));
    const hero = byId.hero?.items.find((item) => item.kind === 'hero-sol');
    assert.ok(hero, `${width}px: hero illustration exists`);
    assert.equal(hero.tag, 'IMG');
    assert.equal(hero.visible, true, `${width}px: hero illustration is visible`);
    assert.equal(hero.loaded, true, `${width}px: hero illustration loads`);
    assert.equal(hero.src, expectedAssets.hero);
    assert.ok(hero.currentSrc?.startsWith(server.baseUrl), `${width}px: hero illustration loads from the app origin`);
    assert.ok(hero.width >= 240 && hero.height >= 120, `${width}px: hero illustration has meaningful size (${hero.width}x${hero.height})`);
    assert.ok(hero.left >= -1 && hero.right <= width + 1, `${width}px: hero illustration fits horizontally`);
    assert.ok(hero.top >= hero.sectionTop - 1 && hero.bottom <= hero.sectionBottom + 1, `${width}px: hero illustration stays inside the hero`);
    assert.equal(hero.alt, 'Three people gather around a closed emerald gate with a small chip emblem.', `${width}px: hero illustration keeps the suggested meaningful alt text`);
    assert.equal(hero.ariaHidden, null, `${width}px: hero illustration is exposed to assistive technology`);
    assert.equal(hero.figureDisplay, 'block', `${width}px: hero illustration has a rendered figure plate`);

    const flow = byId['how-it-works']?.items.find((item) => item.kind === 'planned-flow');
    assert.ok(flow, `${width}px: planned flow diagram exists`);
    assert.equal(flow.visible, true, `${width}px: planned flow is visible`);
    assert.equal(byId['how-it-works']?.illustrationCount, 1);
    assert.ok(flow.width >= 240 && flow.height >= 140, `${width}px: planned flow has meaningful size (${flow.width}x${flow.height})`);
    assert.ok(flow.left >= -1 && flow.right <= width + 1, `${width}px: planned flow fits horizontally`);
    assert.ok(flow.top >= flow.sectionTop - 1 && flow.bottom <= flow.sectionBottom + 1, `${width}px: planned flow stays inside its section`);
    assert.ok(flow.svgParts >= 4, `${width}px: planned flow keeps its functional SVG icons and arrows`);

    const features = byId['what-works-today']?.items ?? [];
    assert.equal(features.length, 3, `${width}px: every offer feature has an unDraw illustration`);
    assert.deepEqual(
      features.map((feature) => feature.src),
      expectedAssets.features,
      `${width}px: each feature uses its relevant local unDraw asset`,
    );
    for (const feature of features) {
      assert.equal(feature.kind, 'feature-undraw');
      assert.equal(feature.tag, 'IMG');
      assert.equal(feature.visible, true, `${width}px: feature illustration is present`);
      assert.equal(feature.loaded, true, `${width}px: feature illustration loads`);
      assert.ok(feature.currentSrc?.startsWith(server.baseUrl), `${width}px: feature illustration loads locally`);
      assert.ok(feature.width >= 80 && feature.height >= 60, `${width}px: feature illustration has meaningful size (${feature.width}x${feature.height})`);
      assert.ok(feature.top >= feature.sectionTop - 1 && feature.bottom <= feature.sectionBottom + 1, `${width}px: feature illustration stays inside its section`);
      assert.equal(feature.alt, '', `${width}px: feature illustration is decorative beside its text`);
      assert.equal(feature.ariaHidden, 'true', `${width}px: feature illustration is hidden from assistive technology`);
    }
    const activeFeature = features[0]!;
    assert.ok(activeFeature.left >= -1 && activeFeature.right <= width + 1, `${width}px: active carousel card illustration stays inside the viewport`);
  }

  assert.equal(imageRequests.length > 0, true, 'landing requests its local illustration images');
  assert.deepEqual(
    imageRequests.filter((url) => !url.startsWith(server.baseUrl)),
    [],
    'landing illustrations never load from an external host or tracker',
  );
  assert.equal(imageRequests.some((url) => /undraw\.co/i.test(url)), false, 'undraw.co is not hotlinked at runtime');
  for (const retained of ['security-on_3ykb.svg', 'online-community_3o0l.svg', 'private-files_m2bw.svg']) {
    assert.equal(imageRequests.some((url) => url.includes(retained)), false, `${retained} is retained but not requested by the landing page`);
  }
  assert.equal(await page.locator('.rules-illustration, img[data-illustration="rules-undraw"], img[src*="security-on_3ykb"], #house-rules').count(), 0, 'no house-rules shield or separate section remains');

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(80);
  const desktopAudit = await page.evaluate(() => {
    const plates = Array.from(
      document.querySelectorAll<HTMLElement>('.hero-illustration, .today-feature__art'),
    ).map((plate) => ({ className: plate.className, background: getComputedStyle(plate).backgroundColor }));
    const gradientOffenders = Array.from(document.querySelectorAll<HTMLElement>('.landing-page *')).filter((element) => {
      const elementStyle = getComputedStyle(element);
      const before = getComputedStyle(element, '::before');
      const after = getComputedStyle(element, '::after');
      return [elementStyle, before, after].some((candidate) => candidate.backgroundImage.includes('gradient'));
    }).length;
    const animatedIllustrations = Array.from(
      document.querySelectorAll<HTMLElement>('.hero-illustration, .today-feature__art'),
    ).filter((element) => {
      const style = getComputedStyle(element);
      return style.animationName !== 'none' || style.backgroundImage.includes('gradient');
    }).length;
    return { plates: plates.length, plateBackgrounds: plates.map((plate) => plate.background), gradientOffenders, animatedIllustrations };
  });
  assert.equal(desktopAudit.plates, 4, 'landing shows four local illustration plates: GPT-6.2 Sol hero and three unDraw features');
  assert.equal(new Set(desktopAudit.plateBackgrounds).size, 1, 'illustration plates share one fixed art surface');
  assert.equal(desktopAudit.gradientOffenders, 0, 'landing uses no gradient backgrounds');
  assert.equal(desktopAudit.animatedIllustrations, 0, 'illustration plates have no motion or gradient');

  for (const theme of ['light', 'dark'] as const) {
    const themeContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const themePage = await themeContext.newPage();
    const themeErrors = collectPageErrors(themePage, `illustration-contrast-${theme}`);
    await themePage.goto(`${server.baseUrl}/`);
    await themePage.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    assert.equal(await themePage.evaluate(() => document.documentElement.dataset.theme), theme);
    await themePage.waitForFunction(() => {
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('img[data-illustration]'));
      return images.length === 4 && images.every((image) => image.complete && image.naturalWidth > 0);
    });
    const contrastReport = await themePage.evaluate(() => {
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
      const linear = (channel: number): number => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      const luminance = ([r, g, b]: [number, number, number, number]): number =>
        0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
      const ratio = (foreground: string, background: string): number => {
        const fgLum = luminance(rgba(foreground));
        const bgLum = luminance(rgba(background));
        return (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
      };
      const plates = Array.from(
        document.querySelectorAll<HTMLElement>('.hero-illustration, .today-feature__art'),
      ).map((plate) => {
        const style = getComputedStyle(plate);
        return {
          backgroundLuminance: luminance(rgba(style.backgroundColor)),
          borderContrast: ratio(style.borderTopColor, style.backgroundColor),
        };
      });
      const images = Array.from(document.querySelectorAll<HTMLImageElement>('img[data-illustration]')).map((image) => ({
        loaded: image.complete && image.naturalWidth > 0,
        alt: image.getAttribute('alt') ?? '',
        hidden: image.getAttribute('aria-hidden') === 'true',
      }));
      return { plates, images };
    });
    assert.equal(contrastReport.plates.length, 4, `${theme}: all four art plates are measured`);
    for (const plate of contrastReport.plates) {
      assert.ok(plate.backgroundLuminance > 0.85, `${theme}: art plate stays light so illustration art remains legible`);
      assert.ok(plate.borderContrast > 1.05, `${theme}: art plate keeps a visible hairline boundary`);
    }
    assert.equal(contrastReport.images.length, 4, `${theme}: four illustration image elements are present`);
    assert.equal(contrastReport.images.every((image) => image.loaded), true, `${theme}: every illustration image loads`);
    assert.equal(contrastReport.images.filter((image) => !image.hidden && image.alt.length > 0).length, 1, `${theme}: hero keeps meaningful alt text`);
    assert.equal(contrastReport.images.filter((image) => image.hidden && image.alt === '').length, 3, `${theme}: feature illustrations stay decorative`);
    assert.deepEqual(themeErrors, []);
    await themeContext.close();
  }

  const reducedContext = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  const reducedPage = await reducedContext.newPage();
  const reducedErrors = collectPageErrors(reducedPage, 'illustration-reduced');
  await reducedPage.goto(`${server.baseUrl}/`);
  await reducedPage.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  await reducedPage.waitForFunction(() => {
    const images = Array.from(document.querySelectorAll<HTMLImageElement>('img[data-illustration]'));
    return images.length === 4 && images.every((image) => image.complete && image.naturalWidth > 0);
  });
  const reduced = await reducedPage.evaluate(() => {
    const illustrations = Array.from(document.querySelectorAll<HTMLElement>('[data-illustration]')).filter((element) => {
      const elementRect = element.getBoundingClientRect();
      const elementStyle = getComputedStyle(element);
      return elementRect.width > 0 && elementRect.height > 0 && elementStyle.display !== 'none' && elementStyle.visibility !== 'hidden';
    });
    const animated = Array.from(
      document.querySelectorAll<HTMLElement>('.hero-illustration, .today-feature__art'),
    ).filter((element) => getComputedStyle(element).animationName !== 'none');
    const gradients = Array.from(document.querySelectorAll<HTMLElement>('.landing-page *')).filter((element) =>
      getComputedStyle(element).backgroundImage.includes('gradient'),
    );
    return { illustrations: illustrations.length, animated: animated.length, gradients: gradients.length };
  });
  assert.ok(reduced.illustrations >= 5, 'all landing illustrations remain visible without motion');
  assert.equal(reduced.animated, 0, 'illustrations introduce no animation under reduced motion');
  assert.equal(reduced.gradients, 0, 'landing keeps no gradients under reduced motion');
  await assertNoOverflow(reducedPage, 320, 812, 'reduced motion illustrations');
  assert.deepEqual(reducedErrors, []);
  await reducedContext.close();

  assert.deepEqual(errors, []);
  await context.close();
});
