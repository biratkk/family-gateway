import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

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

async function devSignIn(page: Page, user: { email: string; name: string }): Promise<void> {
  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await page.locator('#dev-email').fill(user.email);
  await page.locator('#dev-name').fill(user.name);
  await page.getByRole('button', { name: 'Sign in for development' }).click();
  await page.waitForURL(/\/app$/);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
}

interface RadiusOffender {
  element: string;
  pseudo: string;
  corner: string;
  radius: string;
}

async function auditRadii(page: Page, label: string): Promise<number> {
  const result = await page.evaluate(() => {
    const corners = [
      'borderTopLeftRadius',
      'borderTopRightRadius',
      'borderBottomRightRadius',
      'borderBottomLeftRadius',
    ] as const;

    const allowsCircular = (element: Element, pseudo: string): boolean => {
      if (pseudo === '') return element.matches('.status-dot, .hero-provider');
      if (pseudo === '::before') return element.matches('[data-slot="badge"], .hero-eyebrow');
      return false;
    };

    const isButtonLike = (element: Element, pseudo: string): boolean =>
      pseudo === '' &&
      element.matches(
        'button, [role="button"], [data-slot="button"], .nav-cta, .nav-link, .theme-option, .menu-toggle, .docs-menu-toggle, .docs-nav__link, .skip-link',
      );

    const isCarouselControl = (element: Element, pseudo: string): boolean =>
      pseudo === '' && element.matches('.feature-carousel__control');

    const describe = (element: Element): string => {
      const className = element.getAttribute('class') ?? '';
      return `${element.tagName.toLowerCase()}.${className.replace(/\s+/g, '.').slice(0, 48)}`;
    };

    const offenders: RadiusOffender[] = [];
    const inspect = (element: Element, style: CSSStyleDeclaration, pseudo: string): void => {
      const circularAllowed = allowsCircular(element, pseudo) || isCarouselControl(element, pseudo);
      const carouselControl = isCarouselControl(element, pseudo);
      const expected = isButtonLike(element, pseudo) ? 12 : 4;
      for (const corner of corners) {
        const raw = style[corner];
        if (raw.endsWith('%')) {
          const percent = Number.parseFloat(raw);
          if (percent === 0 || (circularAllowed && percent === 50)) continue;
          offenders.push({ element: describe(element), pseudo, corner, radius: raw });
          continue;
        }
        const px = Number.parseFloat(raw);
        if (!Number.isFinite(px) || Math.abs(px) <= 0.05) continue;
        if (carouselControl) {
          offenders.push({ element: describe(element), pseudo, corner, radius: raw });
          continue;
        }
        if (Math.abs(px - expected) <= 0.05) continue;
        offenders.push({ element: describe(element), pseudo, corner, radius: raw });
      }
    };

    let checked = 0;
    for (const element of Array.from(document.querySelectorAll('body *'))) {
      if (element.closest('.sr-only, .skip-link')) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      checked += 1;
      inspect(element, style, '');
      for (const pseudo of ['::before', '::after'] as const) {
        const pseudoStyle = getComputedStyle(element, pseudo);
        if (pseudoStyle.display === 'none' || pseudoStyle.visibility === 'hidden') continue;
        if (pseudoStyle.content === 'none' || pseudoStyle.content === 'normal') continue;
        if (pseudoStyle.width === '0px' || pseudoStyle.height === '0px') continue;
        inspect(element, pseudoStyle, pseudo);
      }
    }

    return { checked, offenders: offenders.slice(0, 20) };
  });
  assert.ok(result.checked >= 10, `${label} exposes measurable UI elements for the radius audit`);
  assert.deepEqual(
    result.offenders,
    [],
    `${label} uses 12px on buttons and button-styled controls, 4px on other surfaces, circular 44px carousel controls, and circles for status dots and provider logo badges: ${JSON.stringify(result.offenders)}`,
  );
  return result.checked;
}

async function assertCircularStatusDots(page: Page, label: string): Promise<void> {
  const circles = await page.evaluate(() => {
    const dot = document.querySelector('.status-dot') as HTMLElement | null;
    const badge = document.querySelector('[data-slot="badge"]') as HTMLElement | null;
    const dotStyle = dot ? getComputedStyle(dot) : null;
    const badgeDotStyle = badge ? getComputedStyle(badge, '::before') : null;
    return {
      dotRadius: dotStyle?.borderTopLeftRadius ?? null,
      dotWidth: dot ? dot.getBoundingClientRect().width : 0,
      dotHeight: dot ? dot.getBoundingClientRect().height : 0,
      badgeDotRadius: badgeDotStyle?.borderTopLeftRadius ?? null,
      badgeDotWidth: badgeDotStyle?.width ?? null,
      badgeDotHeight: badgeDotStyle?.height ?? null,
    };
  });
  if (circles.dotRadius) {
    assert.equal(circles.dotRadius, '50%', `${label} status dot stays circular`);
    assert.equal(circles.dotWidth, circles.dotHeight, `${label} status dot is square before rounding`);
  }
  assert.equal(circles.badgeDotRadius, '50%', `${label} badge status dot stays circular`);
  assert.equal(circles.badgeDotWidth, circles.badgeDotHeight, `${label} badge status dot is square before rounding`);
}

async function assertElementRadii(
  page: Page,
  selectors: Array<{ selector: string; corner?: string; radius?: number }>,
  label: string,
): Promise<void> {
  for (const entry of selectors) {
    const corner = entry.corner ?? 'borderTopLeftRadius';
    const expected = `${entry.radius ?? 4}px`;
    const values = await page.evaluate(
      ({ selector, property }) => {
        return Array.from(document.querySelectorAll(selector))
          .filter((element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          })
          .map((element) => getComputedStyle(element)[property as 'borderTopLeftRadius']);
      },
      { selector: entry.selector, property: corner },
    );
    assert.ok(values.length > 0, `${label}: expected at least one visible ${entry.selector}`);
    for (const value of values) {
      assert.equal(value, expected, `${label}: ${entry.selector} ${corner} is ${value}, expected ${expected}`);
    }
  }
}

async function assertLandingWrapperStyles(page: Page, label: string): Promise<void> {
  const audit = await page.evaluate(() => {
    const stages = Array.from(document.querySelectorAll('.landing-page .stage')).map((element) => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        borderWidth: style.borderTopWidth,
        radius: style.borderTopLeftRadius,
        paddingTop: style.paddingTop,
        paddingRight: style.paddingRight,
        paddingBottom: style.paddingBottom,
        paddingLeft: style.paddingLeft,
      };
    });
    const steps = document.querySelector('.landing-page .flow-diagram') as HTMLElement | null;
    const stepsStyle = steps ? getComputedStyle(steps) : null;
    const cards = ['.flow-step', '.today-feature'];
    const cardBorders = cards.flatMap((selector) =>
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
    return {
      stages,
      steps: stepsStyle
        ? { background: stepsStyle.backgroundColor, borderWidth: stepsStyle.borderTopWidth }
        : null,
      cardBorders,
    };
  });
  assert.equal(audit.stages.length, 2, `${label}: landing keeps two structural stage wrappers`);
  for (const stage of audit.stages) {
    assert.equal(stage.background, 'rgba(0, 0, 0, 0)', `${label}: card-group wrapper has no grey background`);
    assert.equal(stage.borderWidth, '0px', `${label}: card-group wrapper has no outer border`);
    assert.equal(stage.radius, '0px', `${label}: card-group wrapper has no outer frame radius`);
    assert.equal(stage.paddingTop, '0px', `${label}: card-group wrapper has no top frame padding`);
    assert.equal(stage.paddingRight, '0px', `${label}: card-group wrapper has no right frame padding`);
    assert.equal(stage.paddingBottom, '0px', `${label}: card-group wrapper has no bottom frame padding`);
    assert.equal(stage.paddingLeft, '0px', `${label}: card-group wrapper has no left frame padding`);
  }
  assert.ok(audit.steps, `${label}: request flow diagram is present`);
  assert.equal(audit.steps?.background, 'rgba(0, 0, 0, 0)', `${label}: flow diagram has no grey inner frame`);
  assert.equal(audit.steps?.borderWidth, '0px', `${label}: flow diagram has no redundant outer border`);
  assert.ok(audit.cardBorders.length >= 7, `${label}: individual landing cards are measured`);
  for (const card of audit.cardBorders) {
    assert.equal(card.borderWidth, 1, `${label}: ${card.selector} keeps its useful 1px border`);
    assert.equal(card.borderStyle, 'solid', `${label}: ${card.selector} border is solid`);
    assert.notEqual(card.borderColor, 'rgba(0, 0, 0, 0)', `${label}: ${card.selector} border stays visible`);
    assert.equal(card.radius, 4, `${label}: ${card.selector} uses the 4px radius`);
  }
}

async function assertHeroSecondaryAction(page: Page): Promise<void> {
  const link = page.getByRole('link', { name: 'See what we offer', exact: true });
  await link.waitFor({ state: 'visible' });
  const details = await link.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    const toRgb = (value: string): [number, number, number] => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = '#000000';
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      const data = Array.from(context.getImageData(0, 0, 1, 1).data);
      return [(data[0] ?? 0) / 255, (data[1] ?? 0) / 255, (data[2] ?? 0) / 255];
    };
    const luminance = ([r, g, b]: [number, number, number]): number => {
      const channel = (value: number) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrastRatioBetween = (a: [number, number, number], b: [number, number, number]): number => {
      const la = luminance(a);
      const lb = luminance(b);
      return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
    };
    const ownBackground = toRgb(style.backgroundColor);
    const border = toRgb(style.borderTopColor);
    let surroundingBackground = toRgb(style.backgroundColor);
    let surrounding: Element | null = element.parentElement;
    while (surrounding) {
      const surroundingValue = getComputedStyle(surrounding).backgroundColor;
      const rgba = (() => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = '#000000';
        context.fillStyle = surroundingValue;
        context.fillRect(0, 0, 1, 1);
        return Array.from(context.getImageData(0, 0, 1, 1).data);
      })();
      if ((rgba[3] ?? 0) > 0) {
        surroundingBackground = toRgb(surroundingValue);
        break;
      }
      surrounding = surrounding.parentElement;
    }
    const contrastRatio = contrastRatioBetween(toRgb(style.color), ownBackground);
    const borderContrastOwn = contrastRatioBetween(border, ownBackground);
    const borderContrastSurrounding = contrastRatioBetween(border, surroundingBackground);
    return {
      tag: element.tagName,
      slot: element.getAttribute('data-slot'),
      variant: element.getAttribute('data-variant'),
      href: element.getAttribute('href'),
      text: (element as HTMLElement).innerText.trim().replace(/\s+/g, ' '),
      hasArrow: Boolean(element.querySelector('svg')),
      radius: parseFloat(style.borderTopLeftRadius),
      height: rect.height,
      width: rect.width,
      borderWidth: parseFloat(style.borderTopWidth),
      borderStyle: style.borderTopStyle,
      borderColor: style.borderTopColor,
      background: style.backgroundColor,
      contrastRatio,
      borderContrastOwn,
      borderContrastSurrounding,
    };
  });
  assert.equal(details.tag, 'A');
  assert.equal(details.slot, 'button', 'hero secondary action is a shadcn Button');
  assert.equal(details.variant, 'secondary', 'hero secondary action uses the dark-slate filled secondary variant');
  assert.equal(details.href, '#what-works-today');
  assert.equal(details.text, 'See what we offer');
  assert.equal(details.hasArrow, true, 'hero secondary action keeps its down arrow');
  assert.equal(details.radius, 12, 'hero secondary action uses the 12px radius');
  assert.ok(details.height >= 44, `hero secondary action is at least 44px tall (${details.height}px)`);
  assert.ok(details.width >= 44, `hero secondary action is at least 44px wide (${details.width}px)`);
  assert.notEqual(details.background, 'rgba(0, 0, 0, 0)');
  assert.ok(details.contrastRatio >= 4.5, `hero secondary action text contrast is ${details.contrastRatio.toFixed(2)}:1`);

  const secondaryButtonBackgrounds = await page
    .locator('[data-slot="button"][data-variant="secondary"]')
    .evaluateAll((buttons) =>
      buttons
        .filter((button) => {
          const style = getComputedStyle(button);
          const rect = button.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        })
        .map((button) => getComputedStyle(button).backgroundColor),
    );
  assert.ok(secondaryButtonBackgrounds.length >= 1, 'landing renders the shared dark-slate secondary hero action');
  for (const color of secondaryButtonBackgrounds) {
    assert.equal(color, details.background, 'all shared secondary buttons use the same dark-slate fill');
  }

  let focused = false;
  for (let attempt = 0; attempt < 24 && !focused; attempt += 1) {
    await page.keyboard.press('Tab');
    focused = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      return Boolean(
        active &&
          active.getAttribute('data-slot') === 'button' &&
          active.getAttribute('data-variant') === 'secondary' &&
          active.getAttribute('href') === '#what-works-today',
      );
    });
  }
  assert.ok(focused, 'hero secondary action is reachable by keyboard');
  const focus = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    const style = getComputedStyle(active);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineColor: style.outlineColor,
    };
  });
  assert.notEqual(focus.outlineStyle, 'none', 'hero secondary action shows a keyboard focus outline');
  assert.ok(focus.outlineWidth >= 2, `hero secondary action focus outline is visible (${focus.outlineWidth}px)`);
  assert.notEqual(focus.outlineColor, 'rgba(0, 0, 0, 0)');
}

test('landing marketing sections keep quiet wrappers, 4px surfaces, 12px buttons, and a dark-slate secondary hero action', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing-ux');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'What we offer', exact: true }).waitFor({ state: 'visible' });

  await assertHeroSecondaryAction(page);
  await assertCircularStatusDots(page, 'landing desktop');
  await auditRadii(page, 'landing desktop');
  await assertElementRadii(
    page,
    [
      { selector: '.hero-actions [data-slot="button"]', radius: 12 },
      { selector: '.hero-actions a[data-variant="secondary"]', radius: 12 },
      { selector: '.flow-step' },
      { selector: '.flow-eyebrow [data-slot="badge"]' },
      { selector: '.today-feature' },
      { selector: '.site-nav .nav-cta', radius: 12 },
    ],
    'landing desktop',
  );

  for (const width of [320, 375, 768, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(60);
    const label = `landing ${width}px`;
    assert.equal(await page.locator('.landing-provider').count(), 0, `${label}: negative provider cards stay removed`);
    assert.equal(await page.locator('.today-feature .lucide-check').count(), 3, `${label}: all three available features are checked`);
    await assertLandingWrapperStyles(page, label);
    await auditRadii(page, label);
  }

  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .menu-toggle', radius: 12 },
      { selector: '#site-menu .nav-link', radius: 12 },
    ],
    'landing mobile menu',
  );
  await auditRadii(page, 'landing mobile menu');

  assert.deepEqual(errors, []);
  await context.close();
});

test('representative controls, cards, navigation and menus use 4px surfaces with 12px buttons across pages and mobile', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'radius-ux');

  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .nav-cta', radius: 12 },
      { selector: '.auth-panel .form-panel' },
      { selector: '#dev-email' },
      { selector: '#dev-name' },
      { selector: '.form-actions [data-slot="button"]', radius: 12 },
      { selector: '.alert' },
    ],
    'signin desktop',
  );
  await auditRadii(page, 'signin desktop');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .menu-toggle', radius: 12 },
      { selector: '#site-menu .nav-link', radius: 12 },
      { selector: '#dev-email' },
      { selector: '.form-panel' },
    ],
    'signin mobile',
  );
  await auditRadii(page, 'signin mobile');
  await page.setViewportSize({ width: 1280, height: 900 });

  await devSignIn(page, { email: 'ux.feedback.radius@example.test', name: 'Radius Tester' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav' },
      { selector: '.site-nav .nav-link', radius: 12 },
      { selector: '.site-nav .nav-link[aria-current="page"]', radius: 12 },
      { selector: '.site-nav .nav-actions [data-slot="button"]', radius: 12 },
      { selector: '.overview-panel' },
      { selector: '.stat-card' },
      { selector: '.dash-section' },
      { selector: '.form-panel' },
      { selector: '#group-name' },
      { selector: '.form-actions [data-slot="button"]', radius: 12 },
      { selector: '.alert' },
      { selector: '.empty-note' },
    ],
    'dashboard desktop',
  );
  await auditRadii(page, 'dashboard desktop');

  await page.locator('#group-name').fill('Radius House');
  await page.getByRole('button', { name: 'Create private group' }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name: 'Radius House' }).waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.ledger' },
      { selector: '.ledger-row:first-child', corner: 'borderTopLeftRadius' },
      { selector: '.ledger-row:first-child', corner: 'borderTopRightRadius' },
      { selector: '.ledger-row:last-child', corner: 'borderBottomLeftRadius' },
      { selector: '.ledger-row:last-child', corner: 'borderBottomRightRadius' },
      { selector: '.avatar-tile' },
      { selector: '.dash-section' },
      { selector: '.form-panel' },
      { selector: '[data-slot="badge"]' },
      { selector: '#invite-email' },
      { selector: '.form-panel [data-slot="button"]', radius: 12 },
    ],
    'group desktop',
  );
  await auditRadii(page, 'group desktop');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#app-menu').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .menu-toggle', radius: 12 },
      { selector: '#app-menu .nav-link', radius: 12 },
      { selector: '.form-panel' },
      { selector: '#invite-email' },
      { selector: '[data-slot="badge"]' },
    ],
    'group mobile menu',
  );
  await auditRadii(page, 'group mobile menu');
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.provider-entry' },
      { selector: '.provider-disclosure' },
      { selector: '.provider-entry [data-slot="badge"]' },
      { selector: '.provider-entry .provider-doc-link', radius: 12 },
      { selector: '#connect-provider', radius: 12 },
      { selector: '#connect-label' },
      { selector: '#connect-key' },
      { selector: '.form-actions [data-slot="button"]', radius: 12 },
    ],
    'providers desktop',
  );
  await page.locator('#connect-provider').click();
  const selectContent = page.locator('[data-slot="select-content"]');
  await selectContent.waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '[data-slot="select-content"]' },
      { selector: '[data-slot="select-item"]' },
      { selector: '[data-slot="select-trigger"]', radius: 12 },
    ],
    'providers select menu',
  );
  await auditRadii(page, 'providers select menu');
  await page.keyboard.press('Escape');
  await selectContent.waitFor({ state: 'detached' });
  await auditRadii(page, 'providers desktop');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await assertElementRadii(
    page,
    [
      { selector: '.provider-entry' },
      { selector: '.provider-disclosure' },
      { selector: '#connect-provider', radius: 12 },
      { selector: '#connect-key' },
      { selector: '.form-actions [data-slot="button"]', radius: 12 },
    ],
    'providers mobile',
  );
  await auditRadii(page, 'providers mobile');
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.goto(`${server.baseUrl}/app/tools`);
  await page.getByRole('heading', { name: 'Coding tools' }).waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.dash-section' },
      { selector: '.ledger' },
      { selector: '.disclosure-panel' },
      { selector: '.ledger [data-slot="badge"]' },
      { selector: '.btn-row [data-slot="button"]', radius: 12 },
    ],
    'tools desktop',
  );
  await auditRadii(page, 'tools desktop');
  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await assertElementRadii(
    page,
    [
      { selector: '.dash-section' },
      { selector: '.disclosure-panel' },
      { selector: '.ledger [data-slot="badge"]' },
      { selector: '.btn-row [data-slot="button"]', radius: 12 },
    ],
    'tools mobile',
  );
  await auditRadii(page, 'tools mobile');

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.stat-card' },
      { selector: '.overview-panel' },
      { selector: '.ledger' },
      { selector: '#group-name' },
      { selector: '.form-actions [data-slot="button"]', radius: 12 },
    ],
    'dashboard mobile',
  );
  await auditRadii(page, 'dashboard mobile');

  assert.deepEqual(errors, []);
  await context.close();
});
