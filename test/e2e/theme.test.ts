import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';

let browser: Browser;
let server: RunningServer;

const THEME_KEY = 'family-gateway-theme';
const THEME_COLORS = { light: '#fcfaf7', dark: '#0a0e1a' } as const;
const ROUTES = ['/', '/signin', '/docs', '/docs/getting-started', '/docs/providers', '/docs/coding-tools', '/docs/privacy-and-security'];
const WIDTHS = [320, 375, 414, 768, 1280];

interface ThemeSnapshot {
  theme: string | null;
  preference: string | null;
  darkClass: boolean;
  colorScheme: string;
  bodyBackground: string;
  metaThemeColor: string | null;
  stored: string | null;
}

interface ContrastPair {
  fg: string;
  bg: string;
  kind: 'text' | 'non-text';
  ratio: number;
}

interface ContrastElement {
  selector: string;
  text: string;
  ratio: number;
}

interface ContrastReport {
  pairs: ContrastPair[];
  elements: ContrastElement[];
}

interface BorderAuditElement {
  tag: string;
  selector: string;
  text: string;
  borderWidth: number;
  borderOwn: number;
  borderParent: number;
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

async function readTheme(page: Page): Promise<ThemeSnapshot> {
  return page.evaluate((key) => {
    const root = document.documentElement;
    const meta = document.querySelector('meta[name="theme-color"]');
    const style = getComputedStyle(document.body);
    return {
      theme: root.dataset.theme ?? null,
      preference: root.dataset.themePreference ?? null,
      darkClass: root.classList.contains('dark'),
      colorScheme: getComputedStyle(root).colorScheme,
      bodyBackground: style.backgroundColor,
      metaThemeColor: meta?.getAttribute('content') ?? null,
      stored: window.localStorage.getItem(key),
    };
  }, THEME_KEY);
}

async function selectDesktopTheme(page: Page, label: 'Light' | 'Dark' | 'System'): Promise<void> {
  await page.getByTestId('theme-menu-trigger').click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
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

async function auditContrast(page: Page, label: string): Promise<void> {
  const report: ContrastReport = await page.evaluate(() => {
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
      const fg = rgba(foreground);
      const bg = rgba(background);
      const fgLum = luminance(fg);
      const bgLum = luminance(bg);
      return (Math.max(fgLum, bgLum) + 0.05) / (Math.min(fgLum, bgLum) + 0.05);
    };
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px';
    document.body.appendChild(probe);
    const tokenPairs: Array<[string, string, 'text' | 'non-text']> = [
      ['--color-ink', '--color-paper', 'text'],
      ['--color-ink', '--color-card', 'text'],
      ['--color-ink-2', '--color-paper', 'text'],
      ['--color-ink-2', '--color-card', 'text'],
      ['--color-ink-3', '--color-paper', 'text'],
      ['--color-ink-3', '--color-card', 'text'],
      ['--color-ink-3', '--color-paper-2', 'text'],
      ['--color-accent-ink', '--color-accent', 'text'],
      ['--color-secondary-ink', '--color-secondary-fill', 'text'],
      ['--color-accent-strong', '--color-accent-soft', 'text'],
      ['--color-accent-strong', '--color-paper', 'text'],
      ['--color-warn', '--color-warn-soft', 'text'],
      ['--color-danger', '--color-danger-soft', 'text'],
      ['--color-positive', '--color-positive-soft', 'text'],
      ['--color-control-border', '--color-card', 'non-text'],
      ['--color-control-border', '--color-paper', 'non-text'],
      ['--color-focus', '--color-paper', 'non-text'],
      ['--color-focus', '--color-card', 'non-text'],
      ['--color-accent-bright', '--color-paper', 'non-text'],
    ];
    const pairs = tokenPairs.map(([fg, bg, kind]) => {
      probe.style.color = `var(${fg})`;
      probe.style.backgroundColor = `var(${bg})`;
      const style = getComputedStyle(probe);
      return { fg, bg, kind, ratio: ratio(style.color, style.backgroundColor) };
    });
    probe.remove();

    const effectiveBackground = (element: Element): string => {
      let current: Element | null = element;
      while (current) {
        const value = getComputedStyle(current).backgroundColor;
        if (rgba(value)[3] > 0) return value;
        current = current.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const selectors: Array<[string, string]> = [
      ['pageLede', '.page-lede, .hero-lede, .docs-lede'],
      ['navLink', '.nav-link:not([aria-current="page"])'],
      ['navCta', '.nav-cta'],
      ['primaryButton', '[data-slot="button"][data-variant="default"]:not(:disabled)'],
      ['secondaryButton', '[data-slot="button"][data-variant="secondary"]:not(:disabled)'],
      ['outlineButton', '[data-slot="button"][data-variant="outline"]:not(:disabled)'],
      ['warnAlert', '.alert--warn'],
      ['accentAlert', '.alert--accent'],
      ['badges', '[data-slot="badge"]:not([data-variant="ghost"]):not([data-variant="link"])'],
      ['mutedText', '.muted, .stat-card__meta, .ledger-row__meta, .page-privacy'],
    ];
    const elements: ContrastElement[] = selectors.flatMap(([selector, query]) =>
      Array.from(document.querySelectorAll(query)).flatMap((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) return [];
        if (element.closest('.sr-only')) return [];
        const background = effectiveBackground(element);
        return [
          {
            selector,
            text: (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 44),
            ratio: ratio(style.color, background),
          },
        ];
      }),
    );
    return { pairs, elements };
  });

  for (const pair of report.pairs) {
    const minimum = pair.kind === 'non-text' ? 3 : 4.5;
    assert.ok(pair.ratio >= minimum, `${label}: ${pair.fg} on ${pair.bg} contrast ${pair.ratio.toFixed(2)}:1, expected ${minimum}:1`);
  }
  for (const element of report.elements) {
    assert.ok(
      element.ratio >= 4.5,
      `${label}: ${element.selector} "${element.text}" contrast ${element.ratio.toFixed(2)}:1, expected at least 4.5:1`,
    );
  }
}

async function assertControlBorderContrast(
  page: Page,
  label: string,
  expectations: { requireDropdownMenu?: boolean; requireSelectMenu?: boolean; requireThemeOption?: boolean } = {},
): Promise<BorderAuditElement[]> {
  const report: BorderAuditElement[] = await page.evaluate(() => {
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
    const effectiveBackground = (element: Element | null): string => {
      let current = element;
      while (current) {
        const value = getComputedStyle(current).backgroundColor;
        if (rgba(value)[3] > 0) return value;
        current = current.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const selectors = [
      'input:not([type="hidden"]):not(:disabled)',
      'textarea:not(:disabled)',
      'select:not(:disabled)',
      '[data-slot="select-trigger"]:not([data-disabled])',
      '[data-testid="theme-menu-trigger"]',
      '.menu-toggle',
      '.docs-menu-toggle',
      '.theme-option',
      '[data-slot="dropdown-menu-content"]',
      '[data-slot="select-content"]',
    ];
    const elements = Array.from(
      new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector)))),
    );
    return elements.flatMap((element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) return [];
      if ((element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true') return [];
      if (
        element.tagName === 'SELECT' &&
        (element.getAttribute('aria-hidden') === 'true' || (element as HTMLElement).tabIndex < 0 || style.opacity === '0')
      ) {
        return [];
      }
      if (element.closest('.sr-only')) return [];
      const borderColor = style.borderTopColor;
      const ownBackground = effectiveBackground(element);
      const parentBackground = effectiveBackground(element.parentElement);
      return [
        {
          tag: element.tagName.toLowerCase(),
          selector: `${element.getAttribute('data-slot') ?? element.className ?? ''}`.slice(0, 48),
          text: (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 36),
          borderWidth: parseFloat(style.borderTopWidth),
          borderOwn: ratio(borderColor, ownBackground),
          borderParent: ratio(borderColor, parentBackground),
        },
      ];
    });
  });
  assert.ok(report.length > 0, `${label}: expected visible interactive controls to audit`);
  if (expectations.requireDropdownMenu) {
    assert.ok(
      report.some((element) => element.selector.startsWith('dropdown-menu-content')),
      `${label}: visible dropdown menu content must be measured, got ${report.map((element) => element.selector).join(', ')}`,
    );
  }
  if (expectations.requireSelectMenu) {
    assert.ok(
      report.some((element) => element.selector.startsWith('select-content')),
      `${label}: visible select menu content must be measured, got ${report.map((element) => element.selector).join(', ')}`,
    );
  }
  if (expectations.requireThemeOption) {
    assert.ok(
      report.some((element) => element.selector.includes('theme-option')),
      `${label}: visible theme options must be measured, got ${report.map((element) => element.selector).join(', ')}`,
    );
  }
  for (const element of report) {
    assert.ok(element.borderWidth >= 1, `${label}: ${element.tag} ${element.selector} has a visible border`);
    assert.ok(
      element.borderOwn >= 3,
      `${label}: ${element.tag} ${element.selector} "${element.text}" border contrast against its own surface is ${element.borderOwn.toFixed(2)}:1, expected at least 3:1`,
    );
    assert.ok(
      element.borderParent >= 3,
      `${label}: ${element.tag} ${element.selector} "${element.text}" border contrast against its surrounding surface is ${element.borderParent.toFixed(2)}:1, expected at least 3:1`,
    );
  }
  return report;
}

test('system default follows the browser color scheme live and stays in sync across tabs', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const first = await context.newPage();
  const errors = collectPageErrors(first, 'system');
  await first.goto(`${server.baseUrl}/`);
  await first.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  const light = await readTheme(first);
  assert.equal(light.theme, 'light');
  assert.equal(light.preference, 'system');
  assert.equal(light.darkClass, false);
  assert.equal(light.colorScheme, 'light');
  assert.equal(light.metaThemeColor, THEME_COLORS.light);
  assert.equal(light.stored, null);

  await first.emulateMedia({ colorScheme: 'dark' });
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  const dark = await readTheme(first);
  assert.equal(dark.theme, 'dark');
  assert.equal(dark.preference, 'system');
  assert.equal(dark.darkClass, true);
  assert.equal(dark.colorScheme, 'dark');
  assert.equal(dark.metaThemeColor, THEME_COLORS.dark);
  assert.equal(dark.stored, null);
  assert.notEqual(dark.bodyBackground, light.bodyBackground, 'dark and light themes paint distinct full-bleed canvas surfaces');

  await first.emulateMedia({ colorScheme: 'light' });
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'light');

  const second = await context.newPage();
  const secondErrors = collectPageErrors(second, 'system-second');
  await second.goto(`${server.baseUrl}/signin`);
  await second.locator('#dev-email').waitFor({ state: 'visible' });
  assert.equal((await readTheme(second)).theme, 'light', 'a second tab starts in the browser\u2019s current light scheme');

  await selectDesktopTheme(first, 'Dark');
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await second.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal((await readTheme(second)).stored, 'dark', 'an explicit preference syncs to other open tabs');
  assert.equal((await readTheme(second)).metaThemeColor, THEME_COLORS.dark);

  await second.emulateMedia({ colorScheme: 'light' });
  assert.equal((await readTheme(first)).theme, 'dark', 'an explicit dark choice ignores browser scheme changes');

  await selectDesktopTheme(first, 'System');
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await second.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  assert.equal((await readTheme(second)).stored, 'system');
  assert.equal((await readTheme(second)).metaThemeColor, THEME_COLORS.light);

  await first.emulateMedia({ colorScheme: 'dark' });
  await first.waitForFunction(() => document.documentElement.dataset.theme === 'dark');

  assert.deepEqual(errors, []);
  assert.deepEqual(secondErrors, []);
  await context.close();
});

test('desktop theme menu switches light, dark, and system with keyboard access and reload persistence', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'desktop-theme');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });

  const trigger = page.getByTestId('theme-menu-trigger');
  assert.equal(await trigger.isVisible(), true);
  const triggerBox = await trigger.boundingBox();
  assert.ok(triggerBox && triggerBox.width >= 44 && triggerBox.height >= 44, 'theme trigger meets the 44px target');
  assert.equal(await trigger.evaluate((element) => getComputedStyle(element).borderTopLeftRadius), '12px');
  assert.match((await trigger.getAttribute('aria-label')) ?? '', /Theme: System \(light\)\. Change theme/);

  await trigger.focus();
  await page.keyboard.press('Enter');
  const menu = page.locator('[data-slot="dropdown-menu-content"]');
  await menu.waitFor({ state: 'visible' });
  assert.equal(await menu.evaluate((element) => getComputedStyle(element).borderTopLeftRadius), '4px');
  const items = page.getByRole('menuitemradio');
  assert.equal(await items.count(), 3);
  assert.deepEqual(await items.allInnerTexts(), ['Light', 'Dark', 'System']);
  const itemBoxes = await items.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().height));
  for (const height of itemBoxes) assert.ok(height >= 44, 'theme menu items meet the 44px target');
  assert.equal(await page.getByRole('menuitemradio', { name: 'System', exact: true }).getAttribute('aria-checked'), 'true');

  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'menuitemradio');
  const activeBefore = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim());
  assert.equal(activeBefore, 'Light');
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => (document.activeElement as HTMLElement | null)?.textContent?.trim() === 'Dark');
  const activeAfterArrow = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim());
  assert.equal(activeAfterArrow, 'Dark', 'arrow keys move through theme choices');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'theme-menu-trigger');
  const dark = await readTheme(page);
  assert.equal(dark.preference, 'dark');
  assert.equal(dark.stored, 'dark');
  assert.equal(dark.darkClass, true);
  assert.equal(dark.colorScheme, 'dark');
  assert.equal(dark.metaThemeColor, THEME_COLORS.dark);
  assert.equal(await menu.count(), 0, 'selecting a theme closes the menu');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('[data-testid="theme-menu-trigger"]')), true);

  await page.reload();
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  const reloaded = await readTheme(page);
  assert.equal(reloaded.theme, 'dark');
  assert.equal(reloaded.preference, 'dark');
  assert.equal(reloaded.stored, 'dark');
  assert.equal(reloaded.metaThemeColor, THEME_COLORS.dark);

  await selectDesktopTheme(page, 'Light');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  const light = await readTheme(page);
  assert.equal(light.preference, 'light');
  assert.equal(light.stored, 'light');
  assert.equal(light.darkClass, false);
  assert.equal(light.metaThemeColor, THEME_COLORS.light);

  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal((await readTheme(page)).theme, 'light', 'explicit light ignores a dark browser scheme');

  await selectDesktopTheme(page, 'System');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  const system = await readTheme(page);
  assert.equal(system.preference, 'system');
  assert.equal(system.stored, 'system');
  assert.equal(system.metaThemeColor, THEME_COLORS.dark);

  assert.deepEqual(errors, []);
  await context.close();
});

test('stored theme is applied by the early boot script before React mounts without a CSP violation', async () => {
  const response = await fetch(`${server.baseUrl}/`);
  const html = await response.text();
  const csp = response.headers.get('content-security-policy') ?? '';
  assert.match(csp, /script-src 'self'/);
  assert.equal(csp.includes("script-src 'self' 'unsafe-inline'"), false, 'inline theme scripts are not needed');
  const bootIndex = html.indexOf('<script src="/theme-init.js"></script>');
  const moduleIndex = html.indexOf('<script type="module"');
  assert.ok(bootIndex >= 0, 'the built HTML loads the same-origin boot script');
  assert.ok(moduleIndex > bootIndex, 'the boot script runs before the application bundle');
  const boot = await fetch(`${server.baseUrl}/theme-init.js`);
  assert.equal(boot.status, 200);
  assert.match(boot.headers.get('content-type') ?? '', /javascript/);

  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await context.addInitScript((key) => {
    try {
      window.localStorage.setItem(key, 'dark');
    } catch {
      // Ignore storage errors before a document exists.
    }
  }, THEME_KEY);
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'no-flash');
  const releaseBundle = { run: () => {} };
  const bundleGate = new Promise<void>((resolve) => {
    releaseBundle.run = resolve;
  });
  let heldBundle = false;
  await page.route('**/assets/*.js', async (route) => {
    heldBundle = true;
    await bundleGate;
    await route.continue();
  });

  try {
    const navigation = page.goto(`${server.baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => {
        if (!document.body || document.documentElement.dataset.theme !== 'dark') return false;
        const background = getComputedStyle(document.body).backgroundColor;
        return document.styleSheets.length > 0 && background !== 'rgba(0, 0, 0, 0)';
      },
      null,
      { timeout: 10_000 },
    );
    assert.equal(heldBundle, true, 'the application bundle was still pending while the early theme was checked');
    const early = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      preference: document.documentElement.dataset.themePreference,
      darkClass: document.documentElement.classList.contains('dark'),
      colorScheme: document.documentElement.style.colorScheme,
      meta: document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? null,
      background: getComputedStyle(document.body).backgroundColor,
      appMounted: Boolean(document.querySelector('.app-frame')),
    }));
    assert.equal(early.theme, 'dark');
    assert.equal(early.preference, 'dark');
    assert.equal(early.darkClass, true);
    assert.equal(early.colorScheme, 'dark');
    assert.equal(early.meta, THEME_COLORS.dark);
    assert.equal(early.appMounted, false, 'the dark surface is painted before React mounts');
    releaseBundle.run();
    await navigation;
    await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    const mounted = await readTheme(page);
    assert.equal(mounted.theme, 'dark');
    assert.equal(mounted.bodyBackground, early.background, 'the first painted background matches the mounted app');
    assert.deepEqual(errors, [], 'the CSP allows the external boot script without console errors');
  } finally {
    releaseBundle.run();
    await context.close();
  }
});

test('mobile theme options are keyboard accessible, fit 320px and 375px, and persist across reload', async () => {
  const context = await browser.newContext({ viewport: { width: 320, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'mobile-theme');
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  assert.equal(await page.getByTestId('theme-menu-trigger').isVisible(), false, 'desktop menu trigger is hidden on mobile');
  assert.equal(await page.getByRole('group', { name: 'Theme' }).count(), 0, 'mobile theme options stay inside the menu');

  const menuButton = page.getByRole('button', { name: 'Open menu' });
  const menuBox = await menuButton.boundingBox();
  assert.ok(menuBox && menuBox.width >= 44 && menuBox.height >= 44);
  await menuButton.click();
  const sheet = page.locator('#site-menu');
  await sheet.waitFor({ state: 'visible' });
  const themeGroup = sheet.getByRole('group', { name: 'Theme' });
  await themeGroup.waitFor({ state: 'visible' });
  const options = themeGroup.getByRole('button');
  assert.deepEqual(await options.allInnerTexts(), ['Light', 'Dark', 'System']);
  assert.equal(await themeGroup.getByRole('button', { name: 'System', exact: true }).getAttribute('aria-pressed'), 'true');

  for (const width of [320, 375, 414]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(50);
    await assertNoOverflow(page, width, `mobile theme menu open ${width}`);
    for (const option of await options.all()) {
      const box = await option.boundingBox();
      assert.ok(box && box.width >= 44 && box.height >= 44, `${width}px theme option meets 44px target`);
      assert.equal(await option.evaluate((element) => getComputedStyle(element).borderTopLeftRadius), '12px');
      const icon = option.locator('svg').first();
      const iconBox = await icon.boundingBox();
      assert.ok(
        iconBox && iconBox.width >= 16 && iconBox.height >= 16,
        `${width}px ${await option.innerText()} theme icon keeps its 16px size, got ${iconBox?.width}x${iconBox?.height}`,
      );
      assert.equal(await icon.evaluate((element) => getComputedStyle(element).flexShrink), '0');
    }
  }
  await page.setViewportSize({ width: 320, height: 900 });

  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Open menu');
  await menuButton.click();
  await sheet.waitFor({ state: 'visible' });
  const darkButton = sheet.getByRole('button', { name: 'Dark', exact: true });
  await darkButton.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal(await darkButton.getAttribute('aria-pressed'), 'true');
  assert.equal(await sheet.getByRole('button', { name: 'System', exact: true }).getAttribute('aria-pressed'), 'false');
  let snapshot = await readTheme(page);
  assert.equal(snapshot.preference, 'dark');
  assert.equal(snapshot.stored, 'dark');
  assert.equal(snapshot.metaThemeColor, THEME_COLORS.dark);
  assert.equal(await sheet.isVisible(), true, 'choosing a theme keeps the mobile menu open');

  await page.reload();
  await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
  snapshot = await readTheme(page);
  assert.equal(snapshot.theme, 'dark');
  assert.equal(snapshot.preference, 'dark');
  assert.equal(snapshot.stored, 'dark');

  await page.setViewportSize({ width: 375, height: 900 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  await sheet.waitFor({ state: 'visible' });
  assert.equal(await sheet.getByRole('button', { name: 'Dark', exact: true }).getAttribute('aria-pressed'), 'true');
  await sheet.getByRole('button', { name: 'Light', exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  snapshot = await readTheme(page);
  assert.equal(snapshot.preference, 'light');
  assert.equal(snapshot.stored, 'light');
  assert.equal(snapshot.metaThemeColor, THEME_COLORS.light);
  assert.deepEqual(errors, []);
  await context.close();
});

test('light and dark themes follow the verified Exploremiam direction while keeping warnings semantic', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const page = await context.newPage();
    const errors = collectPageErrors(page, `direction-${theme}`);
    await page.goto(`${server.baseUrl}/`);
    await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    const report = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context2d = canvas.getContext('2d')!;
      const toRgb = (value: string): number[] => {
        context2d.clearRect(0, 0, 1, 1);
        context2d.fillStyle = '#000000';
        context2d.fillStyle = value;
        context2d.fillRect(0, 0, 1, 1);
        return Array.from(context2d.getImageData(0, 0, 1, 1).data.slice(0, 3));
      };
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px';
      document.body.appendChild(probe);
      const token = (name: string): number[] => {
        probe.style.color = `var(${name})`;
        probe.style.backgroundColor = `var(${name})`;
        return toRgb(getComputedStyle(probe).backgroundColor);
      };
      const styleOf = (selector: string) => {
        const element = document.querySelector(selector) as HTMLElement | null;
        if (!element) throw new Error(`Missing element ${selector}`);
        const style = getComputedStyle(element);
        return { background: toRgb(style.backgroundColor), color: toRgb(style.color) };
      };
      const title = document.querySelector('.hero-title') as HTMLElement;
      const docTitle = document.querySelector('.doc-title') as HTMLElement;
      const result = {
        titleFont: getComputedStyle(title).fontFamily,
        titleWeight: Number(getComputedStyle(title).fontWeight),
        docTitleFont: getComputedStyle(docTitle).fontFamily,
        docTitleWeight: Number(getComputedStyle(docTitle).fontWeight),
        accent: token('--color-accent'),
        accentInk: token('--color-accent-ink'),
        secondaryFill: token('--color-secondary-fill'),
        secondaryInk: token('--color-secondary-ink'),
        warnSoft: token('--color-warn-soft'),
        dangerSoft: token('--color-danger-soft'),
        secondaryButton: styleOf('.hero-actions [data-slot="button"][data-variant="secondary"]'),
        warnBadge: styleOf('.flow-eyebrow [data-slot="badge"]'),
      };
      probe.remove();
      return result;
    });
    assert.match(report.titleFont, /Inter/, `${theme}: landing hero uses Inter`);
    assert.equal(report.titleWeight, 600, `${theme}: landing hero uses weight 600`);
    assert.match(report.docTitleFont, /Inter/, `${theme}: landing section headings use Inter`);
    assert.equal(report.docTitleWeight, 600, `${theme}: landing section headings use weight 600`);
    assert.deepEqual(report.secondaryButton.background, report.secondaryFill, `${theme}: secondary buttons use dark-slate fill`);
    assert.deepEqual(report.secondaryButton.color, report.secondaryInk, `${theme}: secondary buttons use near-white text`);
    assert.deepEqual(report.warnBadge.background, report.warnSoft, `${theme}: warning badges keep the warning surface`);
    assert.notDeepEqual(report.warnBadge.background, report.accent, `${theme}: warning badges never use emerald`);

    await page.goto(`${server.baseUrl}/docs`);
    await page.getByRole('heading', { level: 1, name: 'Family Gateway docs', exact: true }).waitFor({ state: 'visible' });
    const docsBadges = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context2d = canvas.getContext('2d')!;
      const toRgb = (value: string): number[] => {
        context2d.clearRect(0, 0, 1, 1);
        context2d.fillStyle = '#000000';
        context2d.fillStyle = value;
        context2d.fillRect(0, 0, 1, 1);
        return Array.from(context2d.getImageData(0, 0, 1, 1).data.slice(0, 3));
      };
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px';
      document.body.appendChild(probe);
      const token = (name: string): number[] => {
        probe.style.backgroundColor = `var(${name})`;
        return toRgb(getComputedStyle(probe).backgroundColor);
      };
      const styleOf = (selector: string) => {
        const element = document.querySelector(selector) as HTMLElement | null;
        if (!element) throw new Error(`Missing element ${selector}`);
        const style = getComputedStyle(element);
        return { background: toRgb(style.backgroundColor), color: toRgb(style.color) };
      };
      const result = {
        accent: token('--color-accent'),
        accentInk: token('--color-accent-ink'),
        warnSoft: token('--color-warn-soft'),
        dangerSoft: token('--color-danger-soft'),
        defaultBadge: styleOf('.docs-status-row [data-slot="badge"][data-variant="default"]'),
        warnBadge: styleOf('.docs-status-row [data-slot="badge"][data-variant="outline"]'),
        destructiveBadge: styleOf('.docs-status-row [data-slot="badge"][data-variant="destructive"]'),
      };
      probe.remove();
      return result;
    });
    assert.deepEqual(docsBadges.defaultBadge.background, docsBadges.accent, `${theme}: default badges use solid emerald`);
    assert.deepEqual(docsBadges.defaultBadge.color, docsBadges.accentInk, `${theme}: default badge text uses accent ink`);
    assert.deepEqual(docsBadges.warnBadge.background, docsBadges.warnSoft, `${theme}: warning badges keep the warning surface`);
    assert.notDeepEqual(docsBadges.warnBadge.background, docsBadges.accent, `${theme}: warning badges never use emerald`);
    assert.deepEqual(docsBadges.destructiveBadge.background, docsBadges.dangerSoft, `${theme}: destructive badges keep the danger surface`);
    assert.notDeepEqual(docsBadges.destructiveBadge.background, docsBadges.accent, `${theme}: destructive badges never use emerald`);

    await page.goto(`${server.baseUrl}/docs/providers`);
    await page.getByRole('heading', { level: 1, name: 'Provider connections', exact: true }).waitFor({ state: 'visible' });
    const secondaryBadgeReport = await page.evaluate(() => {
      const element = document.querySelector('.docs-status-row [data-slot="badge"][data-variant="secondary"]') as HTMLElement | null;
      if (!element) throw new Error('Missing secondary badge');
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const context2d = canvas.getContext('2d')!;
      const toRgb = (value: string): number[] => {
        context2d.clearRect(0, 0, 1, 1);
        context2d.fillStyle = '#000000';
        context2d.fillStyle = value;
        context2d.fillRect(0, 0, 1, 1);
        return Array.from(context2d.getImageData(0, 0, 1, 1).data.slice(0, 3));
      };
      const probe = document.createElement('div');
      probe.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px';
      document.body.appendChild(probe);
      probe.style.backgroundColor = 'var(--color-secondary-fill)';
      const fillRgb = toRgb(getComputedStyle(probe).backgroundColor);
      probe.style.backgroundColor = 'var(--color-secondary-ink)';
      probe.style.color = 'var(--color-secondary-ink)';
      const inkRgb = toRgb(getComputedStyle(probe).color);
      probe.remove();
      const style = getComputedStyle(element);
      return {
        background: toRgb(style.backgroundColor),
        color: toRgb(style.color),
        fillRgb,
        inkRgb,
      };
    });
    assert.deepEqual(secondaryBadgeReport.background, secondaryBadgeReport.fillRgb, `${theme}: secondary badges use dark-slate fill`);
    assert.deepEqual(secondaryBadgeReport.color, secondaryBadgeReport.inkRgb, `${theme}: secondary badges use near-white text`);
    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('interactive controls, theme toggles, and menus keep 3:1 border contrast on actual surfaces in both themes', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const page = await context.newPage();
    const errors = collectPageErrors(page, `control-borders-${theme}`);

    await page.goto(`${server.baseUrl}/`);
    await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} landing`);
    await page.getByTestId('theme-menu-trigger').click();
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} theme menu`, { requireDropdownMenu: true });
    await page.keyboard.press('Escape');
    await page.locator('[data-slot="dropdown-menu-content"]').waitFor({ state: 'hidden' });

    await page.setViewportSize({ width: 375, height: 900 });
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.locator('#site-menu').waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} mobile menu`, { requireThemeOption: true });
    await page.keyboard.press('Escape');
    await page.locator('#site-menu').waitFor({ state: 'hidden' });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${server.baseUrl}/signin`);
    await page.locator('#dev-email').waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} signin inputs`);

    await page.goto(`${server.baseUrl}/docs`);
    await page.locator('#main h1').waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} docs search`);

    await page.setViewportSize({ width: 768, height: 900 });
    await page.locator('.docs-menu-toggle').waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} docs mobile menu toggle`);

    await page.setViewportSize({ width: 1280, height: 900 });
    await devSignIn(page, `borders.${theme}@example.test`, `Borders ${theme}`);
    await assertControlBorderContrast(page, `${theme} dashboard`);

    await page.goto(`${server.baseUrl}/app/providers`);
    await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} providers form`);
    await page.locator('#connect-provider').click();
    await page.locator('[data-slot="select-content"]').waitFor({ state: 'visible' });
    await assertControlBorderContrast(page, `${theme} select menu`, { requireSelectMenu: true });
    await page.keyboard.press('Escape');
    await page.locator('[data-slot="select-content"]').waitFor({ state: 'detached' });

    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('light and dark theme tokens and representative surfaces meet contrast requirements', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const page = await context.newPage();
    const errors = collectPageErrors(page, `contrast-${theme}`);

    await page.goto(`${server.baseUrl}/`);
    await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
    assert.equal((await readTheme(page)).theme, theme);
    await auditContrast(page, `${theme} landing`);

    await page.goto(`${server.baseUrl}/docs/providers`);
    await page.getByRole('heading', { level: 1, name: 'Provider connections', exact: true }).waitFor({ state: 'visible' });
    await auditContrast(page, `${theme} docs`);

    await devSignIn(page, `contrast.${theme}@example.test`, `Contrast ${theme}`);
    await page.locator('#group-name').fill(`Contrast ${theme} House`);
    await page.getByRole('button', { name: 'Create private group' }).click();
    await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
    await page.getByRole('heading', { level: 1, name: `Contrast ${theme} House` }).waitFor({ state: 'visible' });
    await auditContrast(page, `${theme} group`);

    await page.goto(`${server.baseUrl}/app`);
    await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
    await auditContrast(page, `${theme} dashboard`);

    assert.deepEqual(errors, []);
    await context.close();
  }
});

test('both themes switch cleanly and fit public and signed-in routes at every responsive width', async () => {
  for (const theme of ['light', 'dark'] as const) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
    const page = await context.newPage();
    const errors = collectPageErrors(page, `routes-${theme}`);

    for (const route of ROUTES) {
      await page.goto(`${server.baseUrl}${route}`);
      await page.locator('#main h1').waitFor({ state: 'visible' });
      const snapshot = await readTheme(page);
      assert.equal(snapshot.theme, theme, `${route} resolves the ${theme} theme`);
      assert.equal(snapshot.metaThemeColor, THEME_COLORS[theme], `${route} updates theme-color`);
      for (const width of WIDTHS) {
        await assertNoOverflow(page, width, `${theme} ${route}`);
      }
    }

    await devSignIn(page, `routes.${theme}@example.test`, `Routes ${theme}`);
    await page.locator('#group-name').fill(`Routes ${theme} House`);
    await page.getByRole('button', { name: 'Create private group' }).click();
    await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
    const groupUrl = page.url();

    for (const route of ['/app', '/app/providers', '/app/tools']) {
      await page.goto(`${server.baseUrl}${route}`);
      await page.locator('#main h1').waitFor({ state: 'visible' });
      assert.equal((await readTheme(page)).theme, theme, `${route} resolves the ${theme} theme`);
      for (const width of WIDTHS) {
        await assertNoOverflow(page, width, `${theme} ${route}`);
      }
    }
    await page.goto(groupUrl);
    await page.locator('#main h1').waitFor({ state: 'visible' });
    for (const width of WIDTHS) {
      await assertNoOverflow(page, width, `${theme} group`);
    }

    assert.deepEqual(errors, []);
    await context.close();
  }
});
