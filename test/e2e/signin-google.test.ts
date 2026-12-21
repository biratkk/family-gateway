import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockOidcProvider, type MockOidcProvider } from '../helpers/mock-oidc.ts';

let browser: Browser;
let server: RunningServer;
let oidc: MockOidcProvider;

before(async () => {
  oidc = await startMockOidcProvider();
  server = await startE2EServer({
    AUTH_DEV_MODE: 'false',
    OIDC_ISSUER: oidc.issuer,
    OIDC_CLIENT_ID: oidc.clientId,
    OIDC_CLIENT_SECRET: oidc.clientSecret,
    OIDC_DISCOVERY_URL: `${oidc.issuer}/.well-known/openid-configuration`,
    RATE_LIMIT_AUTH_PER_MINUTE: '300',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '400',
  });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.stop();
  await oidc?.close();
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

async function assertGoogleButtonKeyboardFocus(page: Page, label: string): Promise<void> {
  let reached = false;
  for (let attempt = 0; attempt < 30 && !reached; attempt += 1) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      return Boolean(active && active.getAttribute('data-slot') === 'button' && active.getAttribute('aria-label') === 'Continue with Google');
    });
  }
  assert.equal(reached, true, `${label}: Continue with Google is reachable by keyboard Tab`);
  const focus = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    const style = getComputedStyle(active);
    return {
      radius: style.borderTopLeftRadius,
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      outlineColor: style.outlineColor,
      outlineOffset: parseFloat(style.outlineOffset),
    };
  });
  assert.equal(focus.radius, '12px', `${label}: focus keeps the 12px button radius`);
  assert.notEqual(focus.outlineStyle, 'none', `${label}: keyboard focus shows an outline`);
  assert.ok(focus.outlineWidth >= 2, `${label}: keyboard focus outline is visible`);
  assert.ok(focus.outlineOffset >= 2, `${label}: keyboard focus outline is offset`);
  assert.equal(/rgba\(0, 0, 0, 0\)|transparent/.test(focus.outlineColor), false, `${label}: focus outline colour is visible`);
}

test('sign-in page uses the accessible official Google button with a local logo across themes and viewports', async () => {
  const localLogo = readFileSync(resolve(import.meta.dirname, '../../client/public/brand/google/g-logo.png'));
  const expectedHash = createHash('sha256').update(localLogo).digest('hex');
  const assetResponse = await fetch(`${server.baseUrl}/brand/google/g-logo.png`);
  assert.equal(assetResponse.status, 200, 'the official Google logo is served locally');
  assert.match(assetResponse.headers.get('content-type') ?? '', /image\/png/);
  const servedLogo = Buffer.from(await assetResponse.arrayBuffer());
  assert.equal(createHash('sha256').update(servedLogo).digest('hex'), expectedHash, 'the served logo matches the local official asset');
  assert.equal(servedLogo.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'the local Google logo is a valid PNG');

  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1280, 375]) {
      const label = `${theme} ${width}px signin`;
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
      const page = await context.newPage();
      const errors = collectPageErrors(page, label);
      const imageRequests: string[] = [];
      page.on('request', (request) => {
        if (request.resourceType() === 'image') imageRequests.push(request.url());
      });

      await page.goto(`${server.baseUrl}/signin`);
      await page.getByRole('heading', { name: 'Sign in to Family Gateway', exact: true }).waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme, `${label}: theme applies`);
      assert.equal(await page.locator('#dev-email').count(), 0, `${label}: production-like sign-in hides the development form`);

      const bodyText = await page.locator('body').innerText();
      assert.match(bodyText, /Use your Google account to open or create your Family Gateway account\./);
      assert.match(bodyText, /Only your name, email address, and basic profile are requested\./);
      assert.equal(bodyText.includes('Signing out of Family Gateway does not sign you out of Google.'), false, 'dense old paragraph is removed from the login page');
      assert.equal(/ledger/i.test(bodyText), false, 'login page contains no prohibited terminology');

      const googleLink = page.getByRole('link', { name: 'Continue with Google', exact: true });
      await googleLink.waitFor({ state: 'visible' });
      assert.equal(await googleLink.getAttribute('href'), '/auth/google?returnTo=%2Fapp');
      assert.equal(await googleLink.getAttribute('data-slot'), 'button', 'Google action uses the shared Button styling');
      assert.equal(await googleLink.evaluate((element) => element.tagName), 'A');

      await page.waitForFunction(() => {
        const image = document.querySelector<HTMLImageElement>('.google-signin-button img');
        return Boolean(image && image.complete && image.naturalWidth > 0);
      });
      const report = await page.evaluate((expectedTheme) => {
        const link = document.querySelector('.google-signin-button') as HTMLElement;
        const mark = link.querySelector('.google-signin-button__mark') as HTMLElement;
        const image = link.querySelector('.google-signin-button__mark img') as HTMLImageElement;
        const text = link.querySelector('span:not(.google-signin-button__mark)') as HTMLElement;
        const panel = link.closest('.form-panel') as HTMLElement;
        const style = getComputedStyle(link);
        const markStyle = getComputedStyle(mark);
        const rect = link.getBoundingClientRect();
        const markRect = mark.getBoundingClientRect();
        const imageRect = image.getBoundingClientRect();
        const textRect = text.getBoundingClientRect();
        const panelRect = panel.getBoundingClientRect();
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
        return {
          expectedTheme,
          radius: style.borderTopLeftRadius,
          width: rect.width,
          height: rect.height,
          left: rect.left,
          right: rect.right,
          background: style.backgroundColor,
          color: style.color,
          borderColor: style.borderTopColor,
          textContrast: ratio(style.color, style.backgroundColor),
          borderContrast: ratio(style.borderTopColor, panelBackground),
          markBackground: markStyle.backgroundColor,
          markWidth: markRect.width,
          markHeight: markRect.height,
          markRight: markRect.right,
          textLeft: textRect.left,
          textRight: textRect.right,
          textWidth: textRect.width,
          linkScrollWidth: link.scrollWidth,
          linkClientWidth: link.clientWidth,
          imageSrc: image.getAttribute('src'),
          imageAlt: image.getAttribute('alt'),
          imageLoaded: image.complete && image.naturalWidth > 0,
          imageWidth: imageRect.width,
          imageHeight: imageRect.height,
          imageObjectFit: getComputedStyle(image).objectFit,
          panelLeft: panelRect.left,
          panelRight: panelRect.right,
          viewportWidth: window.innerWidth,
          documentWidth: document.documentElement.scrollWidth,
        };
      }, theme);

      assert.equal(report.radius, '12px', `${label}: Google button keeps 12px rounded-xl corners`);
      assert.ok(report.height >= 44 && report.width >= 44, `${label}: Google button keeps a 44px target (${report.width}x${report.height})`);
      assert.ok(report.left >= report.panelLeft - 1 && report.right <= report.panelRight + 1, `${label}: Google button fits inside the panel`);
      assert.ok(report.left >= -1 && report.right <= width + 1, `${label}: Google button fits the viewport`);
      assert.equal(report.documentWidth <= report.viewportWidth, true, `${label}: sign-in page has no horizontal overflow`);
      assert.equal(report.imageSrc, '/brand/google/g-logo.png', `${label}: official Google G is local`);
      assert.equal(report.imageAlt, 'Google', `${label}: Google G keeps accessible alt text`);
      assert.equal(report.imageLoaded, true, `${label}: Google G loads`);
      assert.ok(report.imageWidth >= 16 && report.imageWidth <= 20, `${label}: Google G keeps its standard small size`);
      assert.ok(report.imageHeight >= 16 && report.imageHeight <= 20, `${label}: Google G keeps its standard small size`);
      assert.equal(report.imageObjectFit, 'contain', `${label}: Google G preserves its aspect ratio`);
      assert.equal(report.markBackground, 'rgb(255, 255, 255)', `${label}: Google G sits on a white tile`);
      assert.ok(report.markWidth >= 24 && report.markHeight >= 24, `${label}: Google mark tile is visible`);
      assert.ok(report.markRight <= report.textLeft + 1, `${label}: logo does not overlap the button label`);
      assert.equal(report.linkScrollWidth <= report.linkClientWidth + 1, true, `${label}: button label is not clipped`);
      assert.ok(report.textContrast >= 4.5, `${label}: button text contrast is ${report.textContrast.toFixed(2)}:1`);
      assert.ok(report.borderContrast >= 3, `${label}: button border contrast is ${report.borderContrast.toFixed(2)}:1`);
      if (theme === 'light') {
        assert.equal(report.background, 'rgb(255, 255, 255)', `${label}: light Google button uses official white fill`);
        assert.equal(report.color, 'rgb(31, 31, 31)', `${label}: light Google button uses official dark text`);
        assert.equal(report.borderColor, 'rgb(116, 119, 117)', `${label}: light Google button uses official stroke`);
      } else {
        assert.equal(report.background, 'rgb(19, 19, 20)', `${label}: dark Google button uses official dark fill`);
        assert.equal(report.color, 'rgb(227, 227, 227)', `${label}: dark Google button uses official light text`);
        assert.equal(report.borderColor, 'rgb(142, 145, 143)', `${label}: dark Google button uses official dark stroke`);
      }

      assert.deepEqual(
        imageRequests.filter((url) => !url.startsWith(server.baseUrl)),
        [],
        `${label}: sign-in images load only from the local app origin`,
      );
      assert.deepEqual(
        imageRequests.filter((url) => url.endsWith('/brand/google/g-logo.png')),
        [`${server.baseUrl}/brand/google/g-logo.png`],
        `${label}: exactly one local Google logo request is made`,
      );
      await assertGoogleButtonKeyboardFocus(page, label);
      assert.deepEqual(errors, [], `${label}: sign-in page has no errors`);
      await context.close();
    }
  }
});

test('mock Google sign-in shows an actual OIDC error and retry succeeds across themes and viewports', async () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const width of [1280, 375]) {
      const label = `${theme} ${width}px`;
      const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
      const page = await context.newPage();
      const errors = collectPageErrors(page, label);
      const name = `Google ${theme} ${width}`;
      oidc.user = {
        sub: `google-signin-${theme}-${width}`,
        email: `google.${theme}.${width}@example.test`,
        email_verified: true,
        name,
      };
      oidc.tamperNonce = true;
      try {
        await page.goto(`${server.baseUrl}/signin`);
        await page.getByRole('heading', { name: 'Sign in to Family Gateway', exact: true }).waitFor({ state: 'visible' });
        const googleLink = page.getByRole('link', { name: 'Continue with Google', exact: true });
        await googleLink.waitFor({ state: 'visible' });
        await Promise.all([
          page.waitForURL(/\/signin\?error=signin$/),
          googleLink.click(),
        ]);
        const errorAlert = page.getByRole('alert').filter({ hasText: /Google did not return a verified email address/ });
        await errorAlert.waitFor({ state: 'visible' });
        assert.match((await errorAlert.innerText()).trim(), /Google did not return a verified email address, or the identity check failed\./);
        const retryLink = page.getByRole('link', { name: 'Continue with Google', exact: true });
        await retryLink.waitFor({ state: 'visible' });
        assert.equal(await retryLink.getAttribute('href'), '/auth/google?returnTo=%2Fapp', `${label}: retry keeps the sign-in endpoint`);
        await page.waitForFunction(() => {
          const image = document.querySelector<HTMLImageElement>('.google-signin-button img');
          return Boolean(image && image.complete && image.naturalWidth > 0);
        });
        const errorButton = await retryLink.evaluate((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return {
            radius: style.borderTopLeftRadius,
            height: rect.height,
            logoAlt: element.querySelector('img')?.getAttribute('alt') ?? null,
          };
        });
        assert.equal(errorButton.radius, '12px', `${label}: error state keeps the 12px Google button radius`);
        assert.ok(errorButton.height >= 44, `${label}: error state keeps the 44px Google button target`);
        assert.equal(errorButton.logoAlt, 'Google', `${label}: error state keeps the accessible Google logo`);

        oidc.tamperNonce = false;
        await Promise.all([
          page.waitForURL(/\/app$/),
          retryLink.click(),
        ]);
        await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
        await page.getByTestId('nav-user').waitFor({ state: 'attached' });
        assert.match((await page.getByTestId('nav-user').textContent()) ?? '', new RegExp(name));
        assert.equal(await page.getByRole('alert').filter({ hasText: /Google did not return a verified email address/ }).count(), 0);
        assert.deepEqual(errors, [], `${label}: mock Google error and success flow has no page errors`);
      } finally {
        oidc.tamperNonce = false;
        await context.close();
      }
    }
  }
});
