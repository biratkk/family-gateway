import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const FEATURE_TITLES = [
  'Start a private group',
  'Connect your AI providers',
  'See your OpenRouter usage',
];

const FEATURE_BODIES = [
  'Create a private group and invite people by email. Only current members can see group content. Owners manage invitations, revoke unused links, and remove members.',
  'Add Anthropic, OpenAI, or OpenRouter API keys. Keys are encrypted at rest, and you can disconnect a key at any time. The full key is never returned to the browser, logged, or shown to other members. Only a short hint and label are visible.',
  'See the spend and limits that OpenRouter reports. Missing spend stays unknown, and usage records store amounts, not prompts or replies.',
];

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

async function readCarouselState(page: Page) {
  return page.evaluate(() => {
    const carousel = document.querySelector('.feature-carousel') as HTMLElement;
    const track = document.querySelector('#available-features-track') as HTMLElement;
    const status = carousel.querySelector('.feature-carousel__status') as HTMLElement;
    const slides = Array.from(track.querySelectorAll<HTMLElement>('.today-feature'));
    const trackRect = track.getBoundingClientRect();
    const visibleSlides = slides
      .map((slide, index) => {
        const rect = slide.getBoundingClientRect();
        const overlap = Math.max(0, Math.min(rect.right, trackRect.right) - Math.max(rect.left, trackRect.left));
        return { index, overlap, width: rect.width, left: rect.left, right: rect.right };
      })
      .filter((slide) => slide.overlap > slide.width * 0.5);
    const active = document.activeElement as HTMLElement | null;
    return {
      viewportWidth: document.documentElement.clientWidth,
      documentWidth: document.documentElement.scrollWidth,
      pageScrollX: window.scrollX,
      pageScrollY: window.scrollY,
      trackClientWidth: track.clientWidth,
      trackScrollWidth: track.scrollWidth,
      trackScrollLeft: track.scrollLeft,
      trackLeft: trackRect.left,
      trackRight: trackRect.right,
      overflowX: getComputedStyle(track).overflowX,
      scrollSnapType: getComputedStyle(track).scrollSnapType,
      statusText: status.innerText.trim(),
      statusLive: status.getAttribute('aria-live'),
      statusVisible: status.getBoundingClientRect().width > 0 && status.getBoundingClientRect().height > 0,
      visibleSlides,
      slideWidths: slides.map((slide) => slide.getBoundingClientRect().width),
      slideLabels: slides.map((slide) => slide.getAttribute('aria-label')),
      slideRoles: slides.map((slide) => slide.getAttribute('role')),
      slideRoleDescriptions: slides.map((slide) => slide.getAttribute('aria-roledescription')),
      hiddenSlides: slides.map((slide) => slide.getAttribute('aria-hidden')),
      activeElementLabel: active?.getAttribute('aria-label') ?? null,
      activeElementTag: active?.tagName ?? null,
    };
  });
}

async function readControlPresentation(page: Page, label: string) {
  return page.locator(`.feature-carousel__control[aria-label="${label}"]`).evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const parent = element.parentElement as HTMLElement;
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    const rgba = (value: string): [number, number, number, number] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = '#000000';
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const data = Array.from(context.getImageData(0, 0, 1, 1).data);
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
    const effectiveBackground = (node: Element): string => {
      let current: Element | null = node;
      while (current) {
        const value = getComputedStyle(current).backgroundColor;
        if (rgba(value)[3] > 0) return value;
        current = current.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const surrounding = effectiveBackground(parent);
    const buttonBackground = style.backgroundColor;
    return {
      tag: element.tagName,
      variant: element.getAttribute('data-variant'),
      width: rect.width,
      height: rect.height,
      radiusTopLeft: style.borderTopLeftRadius,
      radiusTopRight: style.borderTopRightRadius,
      radiusBottomRight: style.borderBottomRightRadius,
      radiusBottomLeft: style.borderBottomLeftRadius,
      borderWidth: parseFloat(style.borderTopWidth),
      borderColor: style.borderTopColor,
      backgroundColor: buttonBackground,
      color: style.color,
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      boxShadow: style.boxShadow,
      active: document.activeElement === element,
      fillContrast: buttonBackground === 'rgba(0, 0, 0, 0)' ? 1 : ratio(buttonBackground, surrounding),
      iconContrast: ratio(style.color, buttonBackground === 'rgba(0, 0, 0, 0)' ? surrounding : buttonBackground),
      surrounding,
    };
  });
}

async function focusControlByKeyboard(page: Page, label: string): Promise<void> {
  let focused = false;
  for (let attempt = 0; attempt < 80 && !focused; attempt += 1) {
    await page.keyboard.press('Tab');
    focused = await page.evaluate((name) => {
      const active = document.activeElement as HTMLElement | null;
      return Boolean(active && active.classList.contains('feature-carousel__control') && active.getAttribute('aria-label') === name);
    }, label);
  }
  assert.equal(focused, true, `${label} is reachable by keyboard Tab`);
}

test('available features carousel is single-card, accessible, keyboard-controlled, scroll-synced, and never autoplays', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'carousel');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });

  const carousel = page.getByRole('region', { name: 'Available features', exact: true });
  await carousel.waitFor({ state: 'visible' });
  assert.equal(await carousel.getAttribute('aria-roledescription'), 'carousel');
  assert.match((await carousel.getAttribute('aria-describedby')) ?? '', /feature-carousel-help/);

  const track = carousel.getByRole('list', { name: 'Available features', exact: true });
  await track.waitFor({ state: 'visible' });
  assert.equal(await track.getAttribute('id'), 'available-features-track');
  assert.equal(await track.getAttribute('tabindex'), '0', 'the track is keyboard focusable for arrow keys');

  const slides = track.locator(':scope > li.today-feature');
  assert.equal(await slides.count(), 3, 'the carousel has three feature cards');
  assert.deepEqual(
    await slides.locator('.today-feature__title').allInnerTexts(),
    FEATURE_TITLES,
    'the carousel preserves the merged available feature titles',
  );
  assert.deepEqual(
    await slides.locator('.today-feature__body').allInnerTexts(),
    FEATURE_BODIES,
    'the carousel preserves the truthful merged feature copy',
  );
  assert.equal(await slides.locator('.lucide-check').count(), 3, 'each available feature keeps its check icon');

  const previousButton = carousel.getByRole('button', { name: 'Previous feature', exact: true });
  const nextButton = carousel.getByRole('button', { name: 'Next feature', exact: true });
  await previousButton.waitFor({ state: 'visible' });
  await nextButton.waitFor({ state: 'visible' });
  assert.equal(await previousButton.getAttribute('aria-controls'), 'available-features-track');
  assert.equal(await nextButton.getAttribute('aria-controls'), 'available-features-track');
  assert.equal(await previousButton.getAttribute('type'), 'button');
  assert.equal(await nextButton.getAttribute('type'), 'button');
  for (const [label, button] of [
    ['Previous feature', previousButton],
    ['Next feature', nextButton],
  ] as const) {
    const box = await button.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, `${label} keeps a 44px target`);
    assert.ok(box && Math.abs(box.width - box.height) <= 1, `${label} is a square circular target`);
    assert.equal(await button.getAttribute('data-variant'), 'ghost', `${label} uses the ghost button variant`);
    const presentation = await readControlPresentation(page, label);
    assert.equal(presentation.radiusTopLeft, '50%', `${label} is fully circular`);
    assert.equal(presentation.radiusTopRight, '50%', `${label} is fully circular`);
    assert.equal(presentation.radiusBottomRight, '50%', `${label} is fully circular`);
    assert.equal(presentation.radiusBottomLeft, '50%', `${label} is fully circular`);
    assert.equal(presentation.borderWidth, 0, `${label} has no border`);
    assert.equal(presentation.boxShadow, 'none', `${label} has no ring while unfocused`);
    assert.equal(presentation.backgroundColor, 'rgba(0, 0, 0, 0)', `${label} is ghost/transparent while unfocused`);
  }

  const initial = await readCarouselState(page);
  assert.equal(initial.statusText, 'Feature 1 of 3', 'a visible position indicator starts at the first feature');
  assert.equal(initial.statusLive, 'polite', 'the position indicator is a polite live region');
  assert.equal(initial.statusVisible, true, 'the position indicator is visible');
  assert.equal(initial.overflowX, 'auto', 'the track uses native horizontal scrolling for swipe and trackpad gestures');
  assert.match(initial.scrollSnapType, /x mandatory/, 'the track snaps to one card at a time');
  assert.equal(initial.documentWidth <= initial.viewportWidth, true, 'the carousel does not cause page-level horizontal scrolling');
  assert.equal(initial.visibleSlides.length, 1, 'exactly one feature card is visible at a time');
  assert.equal(initial.visibleSlides[0]?.index, 0);
  assert.ok(Math.abs(initial.slideWidths[0]! - initial.trackClientWidth) <= 1, 'the active card equals the track width');
  for (const width of initial.slideWidths) {
    assert.ok(Math.abs(width - initial.trackClientWidth) <= 1, 'every slide is one full track width');
  }
  assert.ok(initial.trackScrollWidth >= initial.trackClientWidth * 3 - 4, 'all three cards sit in the horizontal track');
  assert.deepEqual(initial.slideRoles, ['group', 'group', 'group']);
  assert.deepEqual(initial.slideRoleDescriptions, ['slide', 'slide', 'slide']);
  assert.deepEqual(initial.slideLabels, [
    '1 of 3: Start a private group',
    '2 of 3: Connect your AI providers',
    '3 of 3: See your OpenRouter usage',
  ]);
  assert.deepEqual(initial.hiddenSlides, [null, 'true', 'true'], 'only the active slide is exposed to assistive technology');
  assert.equal(await track.evaluate((element) => element.scrollLeft), 0);

  await page.waitForTimeout(1500);
  const idle = await readCarouselState(page);
  assert.equal(idle.statusText, 'Feature 1 of 3', 'the carousel never autoplays');
  assert.equal(idle.trackScrollLeft, 0, 'the track stays on the first card without interaction');

  await page.locator('#what-works-today').scrollIntoViewIfNeeded();
  const scrollBefore = await page.evaluate(() => window.scrollY);

  await nextButton.focus();
  await page.keyboard.press('Enter');
  const second = await readCarouselState(page);
  assert.equal(second.statusText, 'Feature 2 of 3', 'Enter on Next feature advances one card');
  assert.equal(second.visibleSlides.length, 1);
  assert.equal(second.visibleSlides[0]?.index, 1);
  assert.deepEqual(second.hiddenSlides, ['true', null, 'true']);
  assert.equal(second.activeElementLabel, 'Next feature', 'focus stays on the Next feature button');
  assert.equal(second.pageScrollY, scrollBefore, 'advancing never scrolls the page vertically');
  assert.equal(second.pageScrollX, 0, 'advancing never scrolls the page horizontally');

  await page.keyboard.press('Space');
  const third = await readCarouselState(page);
  assert.equal(third.statusText, 'Feature 3 of 3', 'Space on Next feature advances one card');
  assert.equal(third.visibleSlides[0]?.index, 2);
  assert.equal(third.activeElementLabel, 'Next feature');
  assert.equal(third.pageScrollY, scrollBefore);

  await page.keyboard.press('Enter');
  const wrapped = await readCarouselState(page);
  assert.equal(wrapped.statusText, 'Feature 1 of 3', 'Next feature wraps from the last card to the first');
  assert.equal(wrapped.visibleSlides[0]?.index, 0);
  assert.equal(wrapped.activeElementLabel, 'Next feature', 'wrapping keeps focus on Next feature');

  await previousButton.focus();
  await page.keyboard.press('Enter');
  const previousWrapped = await readCarouselState(page);
  assert.equal(previousWrapped.statusText, 'Feature 3 of 3', 'Previous feature wraps from the first card to the last');
  assert.equal(previousWrapped.visibleSlides[0]?.index, 2);
  assert.equal(previousWrapped.activeElementLabel, 'Previous feature', 'focus stays on Previous feature');
  assert.equal(previousWrapped.pageScrollY, scrollBefore);

  await track.focus();
  await page.keyboard.press('ArrowRight');
  const arrowRight = await readCarouselState(page);
  assert.equal(arrowRight.statusText, 'Feature 1 of 3', 'ArrowRight on the track advances and wraps');
  assert.equal(arrowRight.activeElementTag, 'UL', 'track focus stays on the track');
  assert.equal(arrowRight.pageScrollY, scrollBefore, 'ArrowRight does not scroll the page');

  await page.keyboard.press('ArrowRight');
  const arrowSecond = await readCarouselState(page);
  assert.equal(arrowSecond.statusText, 'Feature 2 of 3', 'ArrowRight moves forward one card');
  await page.keyboard.press('ArrowLeft');
  const arrowBack = await readCarouselState(page);
  assert.equal(arrowBack.statusText, 'Feature 1 of 3', 'ArrowLeft moves back one card');
  assert.equal(arrowBack.pageScrollY, scrollBefore, 'ArrowLeft does not scroll the page');

  await nextButton.focus();
  await page.keyboard.press('ArrowRight');
  const arrowFromButton = await readCarouselState(page);
  assert.equal(arrowFromButton.statusText, 'Feature 2 of 3', 'arrow keys work while focus is on a control');
  assert.equal(arrowFromButton.activeElementLabel, 'Next feature', 'arrow navigation does not move focus away from the control');
  assert.equal(arrowFromButton.pageScrollY, scrollBefore, 'arrow navigation never scrolls the page');

  await track.evaluate((element) => {
    element.scrollTo({ left: element.clientWidth * 2, behavior: 'auto' });
  });
  await page.waitForFunction(() => {
    const status = document.querySelector('.feature-carousel__status');
    return status?.textContent?.trim() === 'Feature 3 of 3';
  });
  const scrolled = await readCarouselState(page);
  assert.equal(scrolled.statusText, 'Feature 3 of 3', 'native horizontal scroll updates the visible position indicator');
  assert.equal(scrolled.visibleSlides.length, 1);
  assert.equal(scrolled.visibleSlides[0]?.index, 2);
  assert.deepEqual(scrolled.hiddenSlides, ['true', 'true', null]);
  assert.equal(scrolled.documentWidth <= scrolled.viewportWidth, true, 'scrolling the track does not overflow the page');

  for (const width of [320, 375, 414, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(120);
    const state = await readCarouselState(page);
    const label = `${width}px`;
    assert.equal(state.viewportWidth, width);
    assert.equal(state.documentWidth <= state.viewportWidth, true, `${label}: carousel adds no page horizontal overflow`);
    assert.equal(state.statusText, 'Feature 3 of 3', `${label}: active position survives responsive resize`);
    assert.equal(state.statusVisible, true, `${label}: position indicator stays visible`);
    assert.equal(state.visibleSlides.length, 1, `${label}: one card is visible`);
    assert.equal(state.visibleSlides[0]?.index, 2, `${label}: the active card stays aligned after resize`);
    assert.ok(state.visibleSlides[0]!.left >= state.trackLeft - 1 && state.visibleSlides[0]!.right <= state.trackRight + 1);
    assert.ok(Math.abs(state.slideWidths[2]! - state.trackClientWidth) <= 1, `${label}: active card stays one track wide`);
    assert.ok(state.trackLeft >= -1 && state.trackRight <= width + 1, `${label}: track fits the viewport`);
    assert.equal(state.pageScrollX, 0);
    for (const selector of ['.feature-carousel__controls [aria-label="Previous feature"]', '.feature-carousel__controls [aria-label="Next feature"]']) {
      const box = await page.locator(selector).boundingBox();
      assert.ok(box && box.x >= -1 && box.x + box.width <= width + 1, `${label}: ${selector} fits the viewport`);
      assert.ok(box && box.width >= 44 && box.height >= 44, `${label}: ${selector} keeps its 44px target`);
    }
    const controlsBox = await page.locator('.feature-carousel__controls').boundingBox();
    assert.ok(controlsBox && controlsBox.x >= -1 && controlsBox.x + controlsBox.width <= width + 1, `${label}: carousel controls fit the viewport`);
  }

  assert.deepEqual(errors, []);
  await context.close();
});

test('carousel controls keep circular ghost styling, a high-contrast non-outline focus state, and forced-colors fallback in both themes', async () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1280, 375]) {
      const label = `${theme} ${width}px`;
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
      const page = await context.newPage();
      const errors = collectPageErrors(page, label);
      await page.goto(`${server.baseUrl}/`);
      await page.getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      await page.locator('#what-works-today').scrollIntoViewIfNeeded();

      const nextButton = page.locator('.feature-carousel__control[aria-label="Next feature"]');
      const unfocused = await readControlPresentation(page, 'Next feature');
      assert.equal(unfocused.radiusTopLeft, '50%', `${label}: control is fully circular`);
      assert.equal(unfocused.borderWidth, 0, `${label}: control has no border`);
      assert.equal(unfocused.backgroundColor, 'rgba(0, 0, 0, 0)', `${label}: control is ghost by default`);

      await nextButton.hover();
      await page.waitForTimeout(220);
      const hovered = await readControlPresentation(page, 'Next feature');
      assert.notEqual(hovered.backgroundColor, 'rgba(0, 0, 0, 0)', `${label}: hover shows a quiet surface`);
      assert.ok(hovered.fillContrast < 3, `${label}: hover stays quieter than focus (${hovered.fillContrast.toFixed(2)}:1)`);
      await page.mouse.move(0, 0);

      await nextButton.click();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(220);
      const clicked = await readControlPresentation(page, 'Next feature');
      assert.equal(clicked.active, true, `${label}: mouse click focuses the control`);
      assert.equal(clicked.backgroundColor, unfocused.backgroundColor, `${label}: mouse click leaves the control ghost without a focus fill`);
      assert.equal(clicked.color, unfocused.color, `${label}: mouse click keeps the default icon colour`);
      assert.equal(clicked.outlineStyle, 'none', `${label}: mouse click adds no outline`);
      assert.equal(clicked.boxShadow, 'none', `${label}: mouse click adds no ring`);
      assert.equal(clicked.borderWidth, 0, `${label}: mouse click keeps no border`);

      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await focusControlByKeyboard(page, 'Next feature');
      await page.waitForTimeout(220);
      const focused = await readControlPresentation(page, 'Next feature');
      assert.equal(focused.active, true, `${label}: keyboard focus reaches the control`);
      assert.equal(focused.outlineStyle, 'none', `${label}: focus uses no outline`);
      assert.equal(focused.outlineWidth, 0, `${label}: focus outline width is zero`);
      assert.equal(focused.boxShadow, 'none', `${label}: focus uses no ring or box-shadow`);
      assert.equal(focused.borderWidth, 0, `${label}: focus keeps no border`);
      assert.equal(focused.radiusTopLeft, '50%', `${label}: focus keeps the circular shape`);
      assert.notEqual(focused.backgroundColor, 'rgba(0, 0, 0, 0)', `${label}: focus fills the circle`);
      assert.notEqual(focused.backgroundColor, hovered.backgroundColor, `${label}: focus is stronger than hover`);
      assert.ok(focused.fillContrast >= 3, `${label}: focus fill contrast is ${focused.fillContrast.toFixed(2)}:1`);
      assert.ok(focused.iconContrast >= 4.5, `${label}: focused icon contrast is ${focused.iconContrast.toFixed(2)}:1`);
      assert.notEqual(focused.color, unfocused.color, `${label}: focus changes the icon colour`);
      assert.equal(focused.width >= 44 && focused.height >= 44, true, `${label}: focused control keeps its 44px target`);

      await page.emulateMedia({ forcedColors: 'active' });
      await page.reload();
      await page.getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });
      await page.locator('#what-works-today').scrollIntoViewIfNeeded();
      const forcedUnfocused = await readControlPresentation(page, 'Next feature');
      await page.locator('.feature-carousel__control[aria-label="Next feature"]').click();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(220);
      const forcedClicked = await readControlPresentation(page, 'Next feature');
      assert.equal(forcedClicked.active, true, `${label} forced-colors: mouse click focuses the control`);
      assert.equal(forcedClicked.backgroundColor, forcedUnfocused.backgroundColor, `${label} forced-colors: mouse click keeps the base fill`);
      assert.equal(forcedClicked.borderColor, forcedUnfocused.borderColor, `${label} forced-colors: mouse click keeps the base border`);
      assert.equal(forcedClicked.color, forcedUnfocused.color, `${label} forced-colors: mouse click keeps the base icon colour`);
      assert.equal(forcedClicked.outlineStyle, 'none', `${label} forced-colors: mouse click adds no outline`);
      assert.equal(forcedClicked.boxShadow, 'none', `${label} forced-colors: mouse click adds no ring`);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await focusControlByKeyboard(page, 'Next feature');
      await page.waitForTimeout(220);
      const forcedFocused = await readControlPresentation(page, 'Next feature');
      assert.equal(forcedFocused.active, true, `${label} forced-colors: control accepts keyboard focus`);
      assert.equal(forcedFocused.outlineStyle, 'none', `${label} forced-colors: fallback uses no outline`);
      assert.equal(forcedFocused.boxShadow, 'none', `${label} forced-colors: fallback uses no ring`);
      assert.ok(forcedFocused.borderWidth >= 1, `${label} forced-colors: fallback keeps a visible border`);
      assert.equal(
        forcedFocused.backgroundColor !== forcedUnfocused.backgroundColor || forcedFocused.borderColor !== forcedUnfocused.borderColor,
        true,
        `${label} forced-colors: focus changes surface or border visibly`,
      );
      assert.notEqual(forcedFocused.color, forcedUnfocused.color, `${label} forced-colors: focus changes icon colour`);
      assert.deepEqual(errors, [], `${label}: no page errors`);
      await context.close();
    }
  }
});
