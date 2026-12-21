import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const FEATURE_TITLES = [
  'Private groups and invitations',
  'Visibility stays private',
  'Provider connections',
  'OpenRouter usage',
];

const FEATURE_BODIES = [
  'Create a private group, invite by email, revoke unused links, and remove members at once.',
  'Group content is visible to current members; only owners manage invitations and members.',
  'Connect verified Anthropic, OpenAI, or OpenRouter keys, encrypted at rest and disconnected whenever you choose.',
  'Read OpenRouter spend and limits when reported, with missing spend kept unknown instead of zero.',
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

test('available features carousel is single-card, accessible, keyboard-controlled, scroll-synced, and never autoplays', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'What works today', exact: true }).waitFor({ state: 'visible' });

  const carousel = page.getByRole('region', { name: 'Available features', exact: true });
  await carousel.waitFor({ state: 'visible' });
  assert.equal(await carousel.getAttribute('aria-roledescription'), 'carousel');
  assert.match((await carousel.getAttribute('aria-describedby')) ?? '', /feature-carousel-help/);

  const track = carousel.getByRole('list', { name: 'Available features', exact: true });
  await track.waitFor({ state: 'visible' });
  assert.equal(await track.getAttribute('id'), 'available-features-track');
  assert.equal(await track.getAttribute('tabindex'), '0', 'the track is keyboard focusable for arrow keys');

  const slides = track.locator(':scope > li.today-feature');
  assert.equal(await slides.count(), 4, 'the carousel has four feature cards');
  assert.deepEqual(
    await slides.locator('.today-feature__title').allInnerTexts(),
    FEATURE_TITLES,
    'the carousel preserves the honest available feature titles',
  );
  assert.deepEqual(
    await slides.locator('.today-feature__body').allInnerTexts(),
    FEATURE_BODIES,
    'the carousel preserves the honest available feature copy',
  );
  assert.equal(await slides.locator('.lucide-check').count(), 4, 'each available feature keeps its check icon');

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
    assert.equal(
      await button.evaluate((element) => getComputedStyle(element).borderTopLeftRadius),
      '12px',
      `${label} keeps the 12px button radius`,
    );
  }

  const initial = await readCarouselState(page);
  assert.equal(initial.statusText, 'Feature 1 of 4', 'a visible position indicator starts at the first feature');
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
  assert.ok(initial.trackScrollWidth >= initial.trackClientWidth * 4 - 4, 'all four cards sit in the horizontal track');
  assert.deepEqual(initial.slideRoles, ['group', 'group', 'group', 'group']);
  assert.deepEqual(initial.slideRoleDescriptions, ['slide', 'slide', 'slide', 'slide']);
  assert.deepEqual(initial.slideLabels, [
    '1 of 4: Private groups and invitations',
    '2 of 4: Visibility stays private',
    '3 of 4: Provider connections',
    '4 of 4: OpenRouter usage',
  ]);
  assert.deepEqual(initial.hiddenSlides, [null, 'true', 'true', 'true'], 'only the active slide is exposed to assistive technology');
  assert.equal(await track.evaluate((element) => element.scrollLeft), 0);

  await page.waitForTimeout(1500);
  const idle = await readCarouselState(page);
  assert.equal(idle.statusText, 'Feature 1 of 4', 'the carousel never autoplays');
  assert.equal(idle.trackScrollLeft, 0, 'the track stays on the first card without interaction');

  await page.locator('#what-works-today').scrollIntoViewIfNeeded();
  const scrollBefore = await page.evaluate(() => window.scrollY);

  await nextButton.focus();
  await page.keyboard.press('Enter');
  const second = await readCarouselState(page);
  assert.equal(second.statusText, 'Feature 2 of 4', 'Enter on Next feature advances one card');
  assert.equal(second.visibleSlides.length, 1);
  assert.equal(second.visibleSlides[0]?.index, 1);
  assert.deepEqual(second.hiddenSlides, ['true', null, 'true', 'true']);
  assert.equal(second.activeElementLabel, 'Next feature', 'focus stays on the Next feature button');
  assert.equal(second.pageScrollY, scrollBefore, 'advancing never scrolls the page vertically');
  assert.equal(second.pageScrollX, 0, 'advancing never scrolls the page horizontally');

  await page.keyboard.press('Space');
  const third = await readCarouselState(page);
  assert.equal(third.statusText, 'Feature 3 of 4', 'Space on Next feature advances one card');
  assert.equal(third.visibleSlides[0]?.index, 2);
  assert.equal(third.activeElementLabel, 'Next feature');
  assert.equal(third.pageScrollY, scrollBefore);

  await page.keyboard.press('Enter');
  const fourth = await readCarouselState(page);
  assert.equal(fourth.statusText, 'Feature 4 of 4');
  assert.equal(fourth.visibleSlides[0]?.index, 3);
  assert.equal(fourth.activeElementLabel, 'Next feature');
  assert.equal(fourth.pageScrollY, scrollBefore);

  await page.keyboard.press('Enter');
  const wrapped = await readCarouselState(page);
  assert.equal(wrapped.statusText, 'Feature 1 of 4', 'Next feature wraps from the last card to the first');
  assert.equal(wrapped.visibleSlides[0]?.index, 0);
  assert.equal(wrapped.activeElementLabel, 'Next feature', 'wrapping keeps focus on Next feature');

  await previousButton.focus();
  await page.keyboard.press('Enter');
  const previousWrapped = await readCarouselState(page);
  assert.equal(previousWrapped.statusText, 'Feature 4 of 4', 'Previous feature wraps from the first card to the last');
  assert.equal(previousWrapped.visibleSlides[0]?.index, 3);
  assert.equal(previousWrapped.activeElementLabel, 'Previous feature', 'focus stays on Previous feature');
  assert.equal(previousWrapped.pageScrollY, scrollBefore);

  await track.focus();
  await page.keyboard.press('ArrowRight');
  const arrowRight = await readCarouselState(page);
  assert.equal(arrowRight.statusText, 'Feature 1 of 4', 'ArrowRight on the track advances and wraps');
  assert.equal(arrowRight.activeElementTag, 'UL', 'track focus stays on the track');
  assert.equal(arrowRight.pageScrollY, scrollBefore, 'ArrowRight does not scroll the page');

  await page.keyboard.press('ArrowRight');
  const arrowSecond = await readCarouselState(page);
  assert.equal(arrowSecond.statusText, 'Feature 2 of 4', 'ArrowRight moves forward one card');
  await page.keyboard.press('ArrowLeft');
  const arrowBack = await readCarouselState(page);
  assert.equal(arrowBack.statusText, 'Feature 1 of 4', 'ArrowLeft moves back one card');
  assert.equal(arrowBack.pageScrollY, scrollBefore, 'ArrowLeft does not scroll the page');

  await nextButton.focus();
  await page.keyboard.press('ArrowRight');
  const arrowFromButton = await readCarouselState(page);
  assert.equal(arrowFromButton.statusText, 'Feature 2 of 4', 'arrow keys work while focus is on a control');
  assert.equal(arrowFromButton.activeElementLabel, 'Next feature', 'arrow navigation does not move focus away from the control');
  assert.equal(arrowFromButton.pageScrollY, scrollBefore, 'arrow navigation never scrolls the page');

  await track.evaluate((element) => {
    element.scrollTo({ left: element.clientWidth * 2, behavior: 'auto' });
  });
  await page.waitForFunction(() => {
    const status = document.querySelector('.feature-carousel__status');
    return status?.textContent?.trim() === 'Feature 3 of 4';
  });
  const scrolled = await readCarouselState(page);
  assert.equal(scrolled.statusText, 'Feature 3 of 4', 'native horizontal scroll updates the visible position indicator');
  assert.equal(scrolled.visibleSlides.length, 1);
  assert.equal(scrolled.visibleSlides[0]?.index, 2);
  assert.deepEqual(scrolled.hiddenSlides, ['true', 'true', null, 'true']);
  assert.equal(scrolled.documentWidth <= scrolled.viewportWidth, true, 'scrolling the track does not overflow the page');

  await nextButton.focus();
  await page.keyboard.press('Enter');
  const beforeResize = await readCarouselState(page);
  assert.equal(beforeResize.statusText, 'Feature 4 of 4');

  for (const width of [320, 375, 414, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(120);
    const state = await readCarouselState(page);
    const label = `${width}px`;
    assert.equal(state.viewportWidth, width);
    assert.equal(state.documentWidth <= state.viewportWidth, true, `${label}: carousel adds no page horizontal overflow`);
    assert.equal(state.statusText, 'Feature 4 of 4', `${label}: active position survives responsive resize`);
    assert.equal(state.statusVisible, true, `${label}: position indicator stays visible`);
    assert.equal(state.visibleSlides.length, 1, `${label}: one card is visible`);
    assert.equal(state.visibleSlides[0]?.index, 3, `${label}: the active card stays aligned after resize`);
    assert.ok(state.visibleSlides[0]!.left >= state.trackLeft - 1 && state.visibleSlides[0]!.right <= state.trackRight + 1);
    assert.ok(Math.abs(state.slideWidths[3]! - state.trackClientWidth) <= 1, `${label}: active card stays one track wide`);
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
