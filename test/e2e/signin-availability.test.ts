import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { startE2EServer } from '../helpers/e2e-server.ts';

type SessionMode =
  | 'unavailable-404'
  | 'service-unavailable'
  | 'html-200'
  | 'malformed-200'
  | 'no-oidc'
  | 'google-enabled';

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

async function mockSession(context: BrowserContext, mode: () => SessionMode) {
  await context.route('**/api/session', async (route) => {
    const current = mode();
    if (current === 'unavailable-404') return route.fulfill({ status: 404, body: 'Not found' });
    if (current === 'service-unavailable') {
      return route.fulfill({
        status: 503,
        json: { error: { code: 'service_unavailable', message: 'The sign-in service is unavailable.' } },
      });
    }
    if (current === 'html-200') return route.fulfill({ contentType: 'text/html', body: '<html></html>' });
    if (current === 'malformed-200') return route.fulfill({ json: { ok: true } });
    return route.fulfill({
      json: {
        authenticated: false,
        user: null,
        csrfToken: null,
        auth: { google: current === 'google-enabled', devMode: false },
      },
    });
  });
}

async function assertGoogleButtonMark(page: Page, baseUrl: string, label: string, controlRole: 'button' | 'link'): Promise<void> {
  const control = page.getByRole(controlRole, { name: 'Continue with Google', exact: true });
  await control.waitFor({ state: 'visible' });
  const report = await control.evaluate((element) => {
    const img = element.querySelector('.google-signin-button__mark img') as HTMLImageElement | null;
    const mark = element.querySelector('.google-signin-button__mark') as HTMLElement | null;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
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
    const markBackground = mark ? getComputedStyle(mark).backgroundColor : null;
    return {
      radius: style.borderTopLeftRadius,
      height: rect.height,
      imageCount: element.querySelectorAll('img').length,
      imgSrc: img?.getAttribute('src') ?? null,
      imgAlt: img?.getAttribute('alt') ?? null,
      imgLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
      imgCurrentSrc: img?.currentSrc ?? null,
      markBackground,
      markLuminance: markBackground ? luminance(rgba(markBackground)) : null,
    };
  });
  assert.equal(report.imageCount, 1, `${label}: Google button carries one official logo image`);
  assert.equal(report.imgSrc, '/brand/google/g-logo.png', `${label}: Google logo uses the local official asset`);
  assert.equal(report.imgAlt, 'Google', `${label}: Google logo keeps accessible alt text`);
  assert.equal(report.imgLoaded, true, `${label}: Google logo loads`);
  assert.ok(report.imgCurrentSrc?.startsWith(baseUrl), `${label}: Google logo loads from the app origin`);
  if (controlRole === 'link') {
    assert.equal(report.markBackground, 'rgb(255, 255, 255)', `${label}: enabled Google logo stays on a white tile`);
  } else {
    assert.ok(
      report.markLuminance !== null && report.markLuminance > 0.85,
      `${label}: disabled Google logo tile stays light enough for the standard-colour G`,
    );
  }
  assert.equal(report.radius, '12px', `${label}: Google button keeps the 12px button radius`);
  assert.ok(report.height >= 44, `${label}: Google button keeps a 44px target`);
}

async function readGoogleButtonPresentation(page: Page) {
  return page.evaluate(() => {
    const element = document.querySelector('.google-signin-button') as HTMLElement;
    const panel = element.closest('.form-panel') as HTMLElement;
    const mark = element.querySelector('.google-signin-button__mark') as HTMLElement;
    const img = element.querySelector('img') as HTMLImageElement;
    const style = getComputedStyle(element);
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
    const panelBackground = getComputedStyle(panel).backgroundColor;
    const markBackground = getComputedStyle(mark).backgroundColor;
    return {
      tag: element.tagName,
      disabled: element instanceof HTMLButtonElement ? element.disabled : false,
      hasDisabledAttribute: element.hasAttribute('disabled'),
      radius: style.borderTopLeftRadius,
      height: element.getBoundingClientRect().height,
      background: style.backgroundColor,
      color: style.color,
      borderColor: style.borderTopColor,
      opacity: style.opacity,
      cursor: style.cursor,
      panelBackground,
      markBackground,
      textContrast: ratio(style.color, style.backgroundColor),
      borderContrast: ratio(style.borderTopColor, panelBackground),
      markLuminance: luminance(rgba(markBackground)),
      imgAlt: img.getAttribute('alt'),
      imgSrc: img.getAttribute('src'),
      imgLoaded: img.complete && img.naturalWidth > 0,
      imgFilter: getComputedStyle(img).filter,
      imgOpacity: Number.parseFloat(getComputedStyle(img).opacity),
      ariaLabel: element.getAttribute('aria-label'),
      ariaDescribedBy: element.getAttribute('aria-describedby'),
    };
  });
}

async function readNamedButtonPresentation(page: Page, name: string) {
  return page.getByRole('button', { name, exact: true }).evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      text: (element as HTMLElement).innerText.trim(),
      disabled: (element as HTMLButtonElement).disabled,
      background: style.backgroundColor,
      color: style.color,
      borderColor: style.borderTopColor,
      opacity: style.opacity,
      radius: style.borderTopLeftRadius,
      height: element.getBoundingClientRect().height,
    };
  });
}

async function assertDisabledGoogleState(
  page: Page,
  baseUrl: string,
  label: string,
  enabled: Awaited<ReturnType<typeof readGoogleButtonPresentation>>,
) {
  const control = page.getByRole('button', { name: 'Continue with Google', exact: true });
  await control.waitFor({ state: 'visible' });
  assert.equal(await control.isDisabled(), true, `${label}: Google button keeps its native disabled state`);
  const disabled = await readGoogleButtonPresentation(page);
  assert.equal(disabled.tag, 'BUTTON');
  assert.equal(disabled.disabled, true, `${label}: disabled property is true`);
  assert.equal(disabled.hasDisabledAttribute, true, `${label}: disabled attribute remains present`);
  assert.equal(disabled.radius, '12px', `${label}: disabled Google button keeps the 12px radius`);
  assert.ok(disabled.height >= 44, `${label}: disabled Google button keeps a 44px target`);
  assert.equal(disabled.opacity, '1', `${label}: disabled styling does not rely on opacity washout`);
  assert.equal(disabled.cursor, 'not-allowed', `${label}: disabled cursor is explicit`);
  assert.equal(disabled.imgAlt, 'Google', `${label}: disabled Google logo keeps accessible alt text`);
  assert.equal(disabled.imgSrc, '/brand/google/g-logo.png', `${label}: disabled Google logo remains local`);
  assert.equal(disabled.imgLoaded, true, `${label}: disabled Google logo loads`);
  assert.match(disabled.imgFilter, /grayscale\(1\)/, `${label}: disabled Google logo is muted to greyscale`);
  assert.ok(disabled.imgOpacity > 0 && disabled.imgOpacity <= 0.6, `${label}: disabled Google logo has reduced opacity (${disabled.imgOpacity})`);
  assert.equal(disabled.ariaLabel, 'Continue with Google', `${label}: accessible name stays Continue with Google`);
  assert.equal(disabled.ariaDescribedBy, 'google-signin-unavailable', `${label}: disabled button is described by the status label`);
  const status = page.locator('#google-signin-unavailable');
  await status.waitFor({ state: 'visible' });
  assert.equal((await status.innerText()).trim(), 'Unavailable', `${label}: short visible Unavailable status is shown`);
  assert.equal(await status.evaluate((element) => Boolean(element.closest('button, a'))), false, `${label}: Unavailable status sits outside the button accessible name`);
  assert.equal(await page.locator('#google-signin-unavailable').count(), 1, `${label}: only one Unavailable status is shown`);
  assert.notEqual(disabled.background, enabled.background, `${label}: disabled surface differs from enabled`);
  assert.notEqual(disabled.color, enabled.color, `${label}: disabled text colour differs from enabled`);
  assert.notEqual(disabled.borderColor, enabled.borderColor, `${label}: disabled border differs from enabled`);
  assert.ok(
    disabled.textContrast >= 4.5,
    `${label}: disabled text contrast is ${disabled.textContrast.toFixed(2)}:1`,
  );
  assert.ok(
    disabled.borderContrast >= 3,
    `${label}: disabled border contrast is ${disabled.borderContrast.toFixed(2)}:1`,
  );
  assert.ok(
    disabled.markLuminance > 0.85,
    `${label}: disabled Google logo tile stays light (${disabled.markBackground})`,
  );
  await assertGoogleButtonMark(page, baseUrl, label, 'button');
  return disabled;
}

test('sign-in page distinguishes an unavailable backend from unconfigured Google OIDC', { timeout: 60_000 }, async () => {
  let mode: SessionMode = 'unavailable-404';
  const server = await startE2EServer({ AUTH_DEV_MODE: 'true' });
  const { baseUrl } = server;
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await mockSession(context, () => mode);
    const page = await context.newPage();
    const pageErrors = collectPageErrors(page);

    await page.goto(`${baseUrl}/signin`);
    await page.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
    const unavailable = page.getByTestId('backend-unavailable-alert');
    await unavailable.waitFor({ state: 'visible' });
    const unavailableText = await unavailable.textContent();
    assert.match(unavailableText ?? '', /backend is unavailable/i);
    assert.match(unavailableText ?? '', /backend availability problem, not a missing Google or OIDC configuration/i);
    assert.ok(!(await page.content()).includes('OIDC_CLIENT_ID'), 'must not blame OIDC configuration when the backend is unreachable');
    assert.ok(!(await page.content()).includes('Google sign-in is not configured on this server'));
    const disabledGoogle = page.getByRole('button', { name: 'Continue with Google', exact: true });
    assert.equal(await disabledGoogle.isDisabled(), true);
    await assertGoogleButtonMark(page, baseUrl, 'backend unavailable', 'button');

    mode = 'service-unavailable';
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByTestId('backend-error-detail').filter({ hasText: 'The sign-in service is unavailable.' }).waitFor({ state: 'visible' });
    await page.getByTestId('backend-unavailable-alert').waitFor({ state: 'visible' });
    assert.ok(!(await page.content()).includes('OIDC_CLIENT_ID'));
    assert.equal(await page.getByRole('button', { name: 'Continue with Google' }).isDisabled(), true);

    for (const malformedMode of ['html-200', 'malformed-200'] as const) {
      mode = malformedMode;
      await Promise.all([
        page.waitForResponse((response) => response.url().endsWith('/api/session')),
        page.getByRole('button', { name: 'Check again' }).click(),
      ]);
      await page
        .getByTestId('backend-error-detail')
        .filter({ hasText: 'Family Gateway returned an unexpected session response.' })
        .waitFor({ state: 'visible' });
      await page.getByTestId('backend-unavailable-alert').waitFor({ state: 'visible' });
      assert.ok(!(await page.content()).includes('OIDC_CLIENT_ID'), `${malformedMode} must not claim OIDC is unconfigured`);
      assert.ok(!(await page.content()).includes('Google sign-in is not configured on this server'));
      assert.equal(await page.getByRole('button', { name: 'Continue with Google' }).isDisabled(), true);
    }

    mode = 'no-oidc';
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByText(/Google sign-in is not configured on this server/).waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('backend-unavailable-alert').count(), 0);
    assert.ok((await page.content()).includes('OIDC_CLIENT_ID'));
    assert.equal(await page.getByRole('button', { name: 'Continue with Google', exact: true }).isDisabled(), true);
    await assertGoogleButtonMark(page, baseUrl, 'unconfigured OIDC', 'button');

    mode = 'google-enabled';
    await page.reload();
    const googleLink = page.getByRole('link', { name: 'Continue with Google', exact: true });
    await googleLink.waitFor({ state: 'visible' });
    assert.equal(await googleLink.getAttribute('href'), '/auth/google?returnTo=%2Fapp');
    await assertGoogleButtonMark(page, baseUrl, 'google enabled', 'link');
    assert.equal(await page.getByTestId('backend-unavailable-alert').count(), 0);
    assert.ok(!(await page.content()).includes('OIDC_CLIENT_ID'));
    assert.deepEqual(pageErrors, []);
    await context.close();

    for (const theme of ['light', 'dark'] as const) {
      mode = 'google-enabled';
      const themeContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme });
      await mockSession(themeContext, () => mode);
      const themePage = await themeContext.newPage();
      const themeErrors = collectPageErrors(themePage);
      await themePage.goto(`${baseUrl}/signin`);
      await themePage.getByRole('heading', { name: 'Sign in to Family Gateway' }).waitFor({ state: 'visible' });
      assert.equal(await themePage.evaluate(() => document.documentElement.dataset.theme), theme, `${theme}: theme applies`);
      const enabled = await readGoogleButtonPresentation(themePage);
      assert.equal(enabled.tag, 'A');
      assert.equal(enabled.disabled, false);
      assert.equal(enabled.radius, '12px');
      assert.ok(enabled.height >= 44);
      assert.equal(enabled.background, theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(19, 19, 20)');
      assert.equal(enabled.color, theme === 'light' ? 'rgb(31, 31, 31)' : 'rgb(227, 227, 227)');
      assert.equal(enabled.borderColor, theme === 'light' ? 'rgb(116, 119, 117)' : 'rgb(142, 145, 143)');
      assert.equal(enabled.opacity, '1');
      assert.equal(enabled.imgFilter, 'none', `${theme}: enabled Google logo is shown in full colour`);
      assert.equal(enabled.imgOpacity, 1, `${theme}: enabled Google logo is fully opaque`);
      assert.ok(enabled.textContrast >= 4.5, `${theme}: enabled Google text contrast is ${enabled.textContrast.toFixed(2)}:1`);
      assert.ok(enabled.borderContrast >= 3, `${theme}: enabled Google border contrast is ${enabled.borderContrast.toFixed(2)}:1`);
      assert.deepEqual(
        await themePage.locator('.google-signin-button img').evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0),
        true,
      );

      mode = 'no-oidc';
      await themePage.reload();
      await themePage.getByText(/Google sign-in is not configured on this server/).waitFor({ state: 'visible' });
      assert.equal(await themePage.getByTestId('backend-unavailable-alert').count(), 0, `${theme}: unconfigured OIDC is not shown as a backend outage`);
      assert.ok((await themePage.content()).includes('OIDC_CLIENT_ID'), `${theme}: unconfigured OIDC names the operator settings`);
      const noOidc = await assertDisabledGoogleState(themePage, baseUrl, `${theme} OIDC not configured`, enabled);
      if (theme === 'dark') {
        assert.notEqual(noOidc.background, 'rgb(19, 19, 20)', 'dark disabled surface is not the enabled dark Google surface');
        assert.notEqual(noOidc.color, 'rgb(227, 227, 227)', 'dark disabled text is not the enabled dark Google text');
        assert.notEqual(noOidc.borderColor, 'rgb(142, 145, 143)', 'dark disabled border is not the enabled dark Google border');
      }

      mode = 'unavailable-404';
      await themePage.reload();
      await themePage.getByTestId('backend-unavailable-alert').waitFor({ state: 'visible' });
      assert.match((await themePage.getByTestId('backend-unavailable-alert').textContent()) ?? '', /backend is unavailable/i);
      assert.ok(!(await themePage.content()).includes('OIDC_CLIENT_ID'), `${theme}: backend outage does not blame OIDC settings`);
      assert.ok(!(await themePage.content()).includes('Google sign-in is not configured on this server'), `${theme}: backend outage is distinct from unconfigured OIDC`);
      const unavailable = await assertDisabledGoogleState(themePage, baseUrl, `${theme} backend unavailable`, enabled);
      assert.equal(unavailable.background, noOidc.background, `${theme}: both disabled states share one disabled surface`);
      assert.equal(unavailable.color, noOidc.color, `${theme}: both disabled states share one disabled text colour`);
      assert.equal(unavailable.borderColor, noOidc.borderColor, `${theme}: both disabled states share one disabled border colour`);
      const checkAgain = await readNamedButtonPresentation(themePage, 'Check again');
      assert.equal(checkAgain.disabled, false, `${theme}: Check again stays enabled beside the disabled Google button`);
      assert.equal(checkAgain.radius, '12px');
      assert.ok(checkAgain.height >= 44);
      assert.notEqual(unavailable.background, checkAgain.background, `${theme}: disabled Google surface differs from adjacent enabled Check again`);
      assert.notEqual(unavailable.color, checkAgain.color, `${theme}: disabled Google text differs from adjacent enabled Check again`);
      assert.notEqual(unavailable.borderColor, checkAgain.borderColor, `${theme}: disabled Google border differs from adjacent enabled Check again`);
      if (theme === 'dark') {
        assert.match(unavailable.imgFilter, /grayscale\(1\)/, 'dark: disabled Google logo is greyscale');
        assert.ok(unavailable.imgOpacity <= 0.6, 'dark: disabled Google logo opacity is reduced');
        assert.ok(unavailable.textContrast >= 4.5, 'dark: disabled Google text keeps AA contrast');
        assert.ok(unavailable.borderContrast >= 3, 'dark: disabled Google boundary keeps 3:1 contrast');
      }
      assert.deepEqual(themeErrors, [], `${theme}: no page errors during disabled-state checks`);
      await themeContext.close();
    }
  } finally {
    await browser.close();
    await server.stop();
  }
});
