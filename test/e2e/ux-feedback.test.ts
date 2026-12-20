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
  await page.getByRole('heading', { name: 'Your ledger' }).waitFor({ state: 'visible' });
}

interface RadiusOffender {
  element: string;
  pseudo: string;
  corner: string;
  radius: string;
}

async function auditFourPxRadii(page: Page, label: string): Promise<number> {
  const result = await page.evaluate(() => {
    const corners = [
      'borderTopLeftRadius',
      'borderTopRightRadius',
      'borderBottomRightRadius',
      'borderBottomLeftRadius',
    ] as const;

    const allowsCircular = (element: Element, pseudo: string): boolean => {
      if (pseudo === '') return element.matches('.status-dot');
      if (pseudo === '::before') return element.matches('[data-slot="badge"], .hero-eyebrow');
      return false;
    };

    const describe = (element: Element): string => {
      const className = element.getAttribute('class') ?? '';
      return `${element.tagName.toLowerCase()}.${className.replace(/\s+/g, '.').slice(0, 48)}`;
    };

    const offenders: RadiusOffender[] = [];
    const inspect = (element: Element, style: CSSStyleDeclaration, pseudo: string): void => {
      const circularAllowed = allowsCircular(element, pseudo);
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
        if (Math.abs(px - 4) <= 0.05) continue;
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
    `${label} uses the 4px radius everywhere except circular status dots: ${JSON.stringify(result.offenders)}`,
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
  assert.ok(circles.dotRadius, `${label} shows a semantic status dot`);
  assert.equal(circles.dotRadius, '50%', `${label} status dot stays circular`);
  assert.equal(circles.badgeDotRadius, '50%', `${label} badge status dot stays circular`);
  assert.equal(circles.badgeDotWidth, circles.badgeDotHeight, `${label} badge status dot is square before rounding`);
}

async function assertElementRadii(
  page: Page,
  selectors: Array<{ selector: string; corner?: string }>,
  label: string,
): Promise<void> {
  for (const entry of selectors) {
    const corner = entry.corner ?? 'borderTopLeftRadius';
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
      assert.equal(value, '4px', `${label}: ${entry.selector} ${corner} is ${value}, expected 4px`);
    }
  }
}

async function assertLandingProviderCards(page: Page, label: string): Promise<void> {
  const cards = await page.locator('.landing-provider').evaluateAll((elements) =>
    elements.map((card) => {
      const cardRect = card.getBoundingClientRect();
      const title = card.querySelector('.landing-provider__name') as HTMLElement;
      const titleRect = title.getBoundingClientRect();
      const badgesRow = card.querySelector('.landing-provider__badges') as HTMLElement;
      const badgesRect = badgesRow.getBoundingClientRect();
      const cardStyle = getComputedStyle(card);
      const contentLeft =
        cardRect.left + parseFloat(cardStyle.borderLeftWidth) + parseFloat(cardStyle.paddingLeft);
      const contentRight =
        cardRect.right - parseFloat(cardStyle.borderRightWidth) - parseFloat(cardStyle.paddingRight);
      const badges = Array.from(badgesRow.querySelectorAll('[data-slot="badge"]')) as HTMLElement[];
      return {
        name: title.innerText.trim(),
        titleBottom: titleRect.bottom,
        titleLeft: titleRect.left,
        badgesTop: badgesRect.top,
        badgesLeft: badgesRect.left,
        contentLeft,
        contentRight,
        cardBorderWidth: parseFloat(cardStyle.borderTopWidth),
        cardBorderStyle: cardStyle.borderTopStyle,
        cardBorderColor: cardStyle.borderTopColor,
        cardRadius: parseFloat(cardStyle.borderTopLeftRadius),
        badges: badges.map((badge) => {
          const style = getComputedStyle(badge);
          const rect = badge.getBoundingClientRect();
          return {
            text: badge.innerText.trim(),
            fontSize: parseFloat(style.fontSize),
            height: rect.height,
            left: rect.left,
            right: rect.right,
            radius: parseFloat(style.borderTopLeftRadius),
          };
        }),
      };
    }),
  );
  assert.equal(cards.length, 3, `${label}: provider ledger shows three cards`);
  for (const card of cards) {
    assert.ok(
      card.badgesTop - card.titleBottom >= 4,
      `${label}: ${card.name} badges sit on a separate line below the title (gap ${card.badgesTop - card.titleBottom}px)`,
    );
    assert.ok(Math.abs(card.badgesLeft - card.titleLeft) <= 1, `${label}: ${card.name} badge row aligns with title`);
    assert.equal(card.cardBorderWidth, 1, `${label}: ${card.name} retains its own card border`);
    assert.equal(card.cardBorderStyle, 'solid');
    assert.notEqual(card.cardBorderColor, 'rgba(0, 0, 0, 0)');
    assert.equal(card.cardRadius, 4, `${label}: ${card.name} card uses 4px radius`);
    assert.equal(card.badges.length, 2, `${label}: ${card.name} keeps both status badges`);
    for (const badge of card.badges) {
      assert.ok(badge.height <= 20, `${label}: ${card.name} badge height is compact (${badge.height}px)`);
      assert.equal(badge.fontSize, 11, `${label}: ${card.name} badge keeps readable compact 11px text`);
      assert.equal(badge.radius, 4, `${label}: ${card.name} badge uses 4px radius`);
      assert.ok(
        badge.left >= card.contentLeft - 0.5,
        `${label}: ${card.name} badge starts inside the card content box (${badge.left} < ${card.contentLeft})`,
      );
      assert.ok(
        badge.right <= card.contentRight + 0.5,
        `${label}: ${card.name} badge "${badge.text}" fits the card content without spilling into padding (${badge.right} > ${card.contentRight})`,
      );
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
    const steps = document.querySelector('.landing-page .steps') as HTMLElement | null;
    const stepsStyle = steps ? getComputedStyle(steps) : null;
    const cards = ['.specimen-tile', '.stage-panel', '.landing-provider', '.today-card', '.landing-rule'];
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
  assert.equal(audit.stages.length, 4, `${label}: landing keeps four structural stage wrappers`);
  for (const stage of audit.stages) {
    assert.equal(stage.background, 'rgba(0, 0, 0, 0)', `${label}: card-group wrapper has no grey background`);
    assert.equal(stage.borderWidth, '0px', `${label}: card-group wrapper has no outer border`);
    assert.equal(stage.radius, '0px', `${label}: card-group wrapper has no outer frame radius`);
    assert.equal(stage.paddingTop, '0px', `${label}: card-group wrapper has no top frame padding`);
    assert.equal(stage.paddingRight, '0px', `${label}: card-group wrapper has no right frame padding`);
    assert.equal(stage.paddingBottom, '0px', `${label}: card-group wrapper has no bottom frame padding`);
    assert.equal(stage.paddingLeft, '0px', `${label}: card-group wrapper has no left frame padding`);
  }
  assert.ok(audit.steps, `${label}: request steps are present`);
  assert.equal(audit.steps?.background, 'rgba(0, 0, 0, 0)', `${label}: steps have no grey inner frame`);
  assert.equal(audit.steps?.borderWidth, '0px', `${label}: steps have no redundant outer border`);
  assert.ok(audit.cardBorders.length >= 12, `${label}: individual landing cards are measured`);
  for (const card of audit.cardBorders) {
    assert.equal(card.borderWidth, 1, `${label}: ${card.selector} keeps its useful 1px border`);
    assert.equal(card.borderStyle, 'solid', `${label}: ${card.selector} border is solid`);
    assert.notEqual(card.borderColor, 'rgba(0, 0, 0, 0)', `${label}: ${card.selector} border stays visible`);
    assert.equal(card.radius, 4, `${label}: ${card.selector} uses the 4px radius`);
  }
}

async function assertHeroOutlineAction(page: Page): Promise<void> {
  const link = page.getByRole('link', { name: 'Read the provider ledger', exact: true });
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
  assert.equal(details.variant, 'outline', 'hero secondary action uses the existing outline variant');
  assert.equal(details.href, '#provider-status');
  assert.equal(details.text, 'Read the provider ledger');
  assert.equal(details.hasArrow, true, 'hero outline action keeps its down arrow');
  assert.equal(details.radius, 4, 'hero outline action uses the 4px radius');
  assert.ok(details.height >= 44, `hero outline action is at least 44px tall (${details.height}px)`);
  assert.ok(details.width >= 44, `hero outline action is at least 44px wide (${details.width}px)`);
  assert.equal(details.borderWidth, 1, 'hero outline action keeps a 1px outline border');
  assert.equal(details.borderStyle, 'solid');
  assert.notEqual(details.borderColor, 'rgba(0, 0, 0, 0)');
  assert.notEqual(details.background, 'rgba(0, 0, 0, 0)');
  assert.ok(details.contrastRatio >= 4.5, `hero outline action text contrast is ${details.contrastRatio.toFixed(2)}:1`);
  assert.ok(
    details.borderContrastOwn >= 3,
    `hero outline action border contrast against its own background is ${details.borderContrastOwn.toFixed(2)}:1, expected at least 3:1`,
  );
  assert.ok(
    details.borderContrastSurrounding >= 3,
    `hero outline action border contrast against the surrounding surface is ${details.borderContrastSurrounding.toFixed(2)}:1, expected at least 3:1`,
  );

  const outlineBorderColors = await page.locator('[data-slot="button"][data-variant="outline"]').evaluateAll((buttons) =>
    buttons
      .filter((button) => {
        const style = getComputedStyle(button);
        const rect = button.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      })
      .map((button) => getComputedStyle(button).borderTopColor),
  );
  assert.ok(outlineBorderColors.length >= 2, 'landing renders shared outline buttons with a consistent border token');
  for (const color of outlineBorderColors) {
    assert.equal(color, details.borderColor, 'all shared outline buttons use the same control border colour');
  }

  let focused = false;
  for (let attempt = 0; attempt < 24 && !focused; attempt += 1) {
    await page.keyboard.press('Tab');
    focused = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      return Boolean(
        active &&
          active.getAttribute('data-slot') === 'button' &&
          active.getAttribute('data-variant') === 'outline' &&
          active.getAttribute('href') === '#provider-status',
      );
    });
  }
  assert.ok(focused, 'hero outline action is reachable by keyboard');
  const focus = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    const style = getComputedStyle(active);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineColor: style.outlineColor,
    };
  });
  assert.notEqual(focus.outlineStyle, 'none', 'hero outline action shows a keyboard focus outline');
  assert.ok(focus.outlineWidth >= 2, `hero outline action focus outline is visible (${focus.outlineWidth}px)`);
  assert.notEqual(focus.outlineColor, 'rgba(0, 0, 0, 0)');
}

test('landing provider badges sit below titles, card-group frames are quiet, and the hero secondary action is an outline button', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'landing-ux');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { name: 'What each provider supports in Family Gateway' }).waitFor({ state: 'visible' });

  await assertHeroOutlineAction(page);
  await assertCircularStatusDots(page, 'landing desktop');
  await auditFourPxRadii(page, 'landing desktop');
  await assertElementRadii(
    page,
    [
      { selector: '.hero-actions [data-slot="button"]' },
      { selector: '.hero-actions a[data-variant="outline"]' },
      { selector: '.specimen-tile' },
      { selector: '.preview-chip' },
      { selector: '.stage-panel' },
      { selector: '.landing-provider' },
      { selector: '.today-card' },
      { selector: '.landing-rule' },
      { selector: '.site-nav .nav-cta' },
      { selector: '.landing-provider__badges [data-slot="badge"]' },
    ],
    'landing desktop',
  );

  for (const width of [320, 375, 768, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(60);
    const label = `landing ${width}px`;
    await assertLandingProviderCards(page, label);
    await assertLandingWrapperStyles(page, label);
    await auditFourPxRadii(page, label);
  }

  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .menu-toggle' },
      { selector: '#site-menu .nav-link' },
    ],
    'landing mobile menu',
  );
  await auditFourPxRadii(page, 'landing mobile menu');

  assert.deepEqual(errors, []);
  await context.close();
});

test('representative controls, cards, navigation and menus use a 4px radius across pages and mobile', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'radius-ux');

  await page.goto(`${server.baseUrl}/signin`);
  await page.locator('#dev-email').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .nav-cta' },
      { selector: '.auth-panel .form-panel' },
      { selector: '#dev-email' },
      { selector: '#dev-name' },
      { selector: '.form-actions [data-slot="button"]' },
      { selector: '.alert' },
    ],
    'signin desktop',
  );
  await auditFourPxRadii(page, 'signin desktop');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#site-menu').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .menu-toggle' },
      { selector: '#site-menu .nav-link' },
      { selector: '#dev-email' },
      { selector: '.form-panel' },
    ],
    'signin mobile',
  );
  await auditFourPxRadii(page, 'signin mobile');
  await page.setViewportSize({ width: 1280, height: 900 });

  await devSignIn(page, { email: 'ux.feedback.radius@example.test', name: 'Radius Tester' });
  await assertElementRadii(
    page,
    [
      { selector: '.app-frame' },
      { selector: '.site-nav' },
      { selector: '.site-nav .nav-link' },
      { selector: '.site-nav .nav-link[aria-current="page"]' },
      { selector: '.site-nav .nav-actions [data-slot="button"]' },
      { selector: '.overview-panel' },
      { selector: '.stat-card' },
      { selector: '.dash-section' },
      { selector: '.form-panel' },
      { selector: '#group-name' },
      { selector: '.form-actions [data-slot="button"]' },
      { selector: '.alert' },
      { selector: '.empty-note' },
    ],
    'dashboard desktop',
  );
  await auditFourPxRadii(page, 'dashboard desktop');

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
      { selector: '.form-panel [data-slot="button"]' },
    ],
    'group desktop',
  );
  await auditFourPxRadii(page, 'group desktop');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.locator('#app-menu').waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.site-nav .menu-toggle' },
      { selector: '#app-menu .nav-link' },
      { selector: '.form-panel' },
      { selector: '#invite-email' },
      { selector: '[data-slot="badge"]' },
    ],
    'group mobile menu',
  );
  await auditFourPxRadii(page, 'group mobile menu');
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.provider-entry' },
      { selector: '.provider-disclosure' },
      { selector: '.provider-entry [data-slot="badge"]' },
      { selector: '.provider-entry .provider-doc-link' },
      { selector: '#connect-provider' },
      { selector: '#connect-label' },
      { selector: '#connect-key' },
      { selector: '.form-actions [data-slot="button"]' },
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
      { selector: '[data-slot="select-trigger"]' },
    ],
    'providers select menu',
  );
  await auditFourPxRadii(page, 'providers select menu');
  await page.keyboard.press('Escape');
  await selectContent.waitFor({ state: 'detached' });
  await auditFourPxRadii(page, 'providers desktop');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await assertElementRadii(
    page,
    [
      { selector: '.provider-entry' },
      { selector: '.provider-disclosure' },
      { selector: '#connect-provider' },
      { selector: '#connect-key' },
      { selector: '.form-actions [data-slot="button"]' },
    ],
    'providers mobile',
  );
  await auditFourPxRadii(page, 'providers mobile');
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
      { selector: '.btn-row [data-slot="button"]' },
    ],
    'tools desktop',
  );
  await auditFourPxRadii(page, 'tools desktop');
  await page.setViewportSize({ width: 375, height: 900 });
  await page.waitForTimeout(60);
  await assertElementRadii(
    page,
    [
      { selector: '.dash-section' },
      { selector: '.disclosure-panel' },
      { selector: '.ledger [data-slot="badge"]' },
      { selector: '.btn-row [data-slot="button"]' },
    ],
    'tools mobile',
  );
  await auditFourPxRadii(page, 'tools mobile');

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Your ledger' }).waitFor({ state: 'visible' });
  await assertElementRadii(
    page,
    [
      { selector: '.stat-card' },
      { selector: '.overview-panel' },
      { selector: '.ledger' },
      { selector: '#group-name' },
      { selector: '.form-actions [data-slot="button"]' },
    ],
    'dashboard mobile',
  );
  await auditFourPxRadii(page, 'dashboard mobile');

  assert.deepEqual(errors, []);
  await context.close();
});
