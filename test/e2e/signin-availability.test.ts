import assert from 'node:assert/strict';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { chromium, type Page } from 'playwright';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const CLIENT_DIST = join(REPO_ROOT, 'dist/client');
const HTML_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

type SessionMode =
  | 'unavailable-404'
  | 'proxy-unconfigured'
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

async function freePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not allocate a port.');
  const port = address.port;
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
  return port;
}

function sendSession(response: ServerResponse, mode: SessionMode): void {
  if (mode === 'unavailable-404') {
    response.writeHead(404, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=0, must-revalidate',
    });
    response.end('The page could not be found\n\nNOT_FOUND\n');
    return;
  }
  if (mode === 'proxy-unconfigured') {
    const body = JSON.stringify({
      error: { code: 'proxy_not_configured', message: 'The gateway proxy is not configured.' },
    });
    response.writeHead(503, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(body)),
    });
    response.end(body);
    return;
  }
  if (mode === 'html-200') {
    const html = '<!doctype html><html><body><div id="root">SPA fallback</div></body></html>';
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(html)),
    });
    response.end(html);
    return;
  }
  if (mode === 'malformed-200') {
    const body = JSON.stringify({ ok: true });
    response.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': String(Buffer.byteLength(body)),
    });
    response.end(body);
    return;
  }
  const body = JSON.stringify({
    authenticated: false,
    user: null,
    csrfToken: null,
    auth: { google: mode === 'google-enabled', devMode: false },
  });
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
  });
  response.end(body);
}

function serveClient(request: IncomingMessage, response: ServerResponse, mode: () => SessionMode): void {
  const rawUrl = request.url ?? '/';
  const pathname = rawUrl.split('?')[0] ?? '/';
  if (pathname === '/api/session' || pathname === '/api/health' || pathname.startsWith('/auth/')) {
    if (pathname === '/api/session') {
      sendSession(response, mode());
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('The page could not be found');
    return;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400).end('bad request');
    return;
  }
  const candidate = resolve(CLIENT_DIST, ...decoded.split('/').filter(Boolean));
  const withinRoot = candidate === CLIENT_DIST || candidate.startsWith(CLIENT_DIST + sep);
  let isFile = false;
  try {
    isFile = withinRoot && existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    isFile = false;
  }
  const looksLikeAsset = decoded.startsWith('/assets/') || decoded.startsWith('/fonts/') || extname(decoded) !== '';
  if (looksLikeAsset && !isFile) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
    return;
  }
  const filePath = isFile ? candidate : join(CLIENT_DIST, 'index.html');
  const isHtml = extname(filePath) === '.html';
  const headers: Record<string, string> = {
    'content-type': CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
    'x-frame-options': 'DENY',
  };
  if (isHtml) {
    headers['cache-control'] = 'no-store';
    headers['content-security-policy'] = HTML_CSP;
  } else if (decoded.startsWith('/assets/')) {
    headers['cache-control'] = 'public, max-age=31536000, immutable';
  } else if (decoded.startsWith('/fonts/')) {
    headers['cache-control'] = 'public, max-age=604800';
  }
  response.writeHead(200, headers);
  createReadStream(filePath).pipe(response);
}

async function assertGoogleButtonMark(page: Page, baseUrl: string, label: string, controlRole: 'button' | 'link'): Promise<void> {
  const control = page.getByRole(controlRole, { name: 'Continue with Google', exact: true });
  await control.waitFor({ state: 'visible' });
  const report = await control.evaluate((element) => {
    const img = element.querySelector('.google-signin-button__mark img') as HTMLImageElement | null;
    const mark = element.querySelector('.google-signin-button__mark') as HTMLElement | null;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      radius: style.borderTopLeftRadius,
      height: rect.height,
      imageCount: element.querySelectorAll('img').length,
      imgSrc: img?.getAttribute('src') ?? null,
      imgAlt: img?.getAttribute('alt') ?? null,
      imgLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
      imgCurrentSrc: img?.currentSrc ?? null,
      markBackground: mark ? getComputedStyle(mark).backgroundColor : null,
    };
  });
  assert.equal(report.imageCount, 1, `${label}: Google button carries one official logo image`);
  assert.equal(report.imgSrc, '/brand/google/g-logo.png', `${label}: Google logo uses the local official asset`);
  assert.equal(report.imgAlt, 'Google', `${label}: Google logo keeps accessible alt text`);
  assert.equal(report.imgLoaded, true, `${label}: Google logo loads`);
  assert.ok(report.imgCurrentSrc?.startsWith(baseUrl), `${label}: Google logo loads from the app origin`);
  assert.equal(report.markBackground, 'rgb(255, 255, 255)', `${label}: Google logo stays on a white tile`);
  assert.equal(report.radius, '12px', `${label}: Google button keeps the 12px button radius`);
  assert.ok(report.height >= 44, `${label}: Google button keeps a 44px target`);
}

test('sign-in page distinguishes an unavailable backend from unconfigured Google OIDC', { timeout: 60_000 }, async () => {
  assert.ok(existsSync(join(CLIENT_DIST, 'index.html')), 'run npm run build before this E2E test');
  let mode: SessionMode = 'unavailable-404';
  const port = await freePort();
  const server = createServer((request, response) => serveClient(request, response, () => mode));
  await new Promise<void>((resolveListen) => server.listen(port, '127.0.0.1', () => resolveListen()));
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await chromium.launch();
  try {
    const liveLike = await fetch(`${baseUrl}/api/session`);
    assert.equal(liveLike.status, 404, 'simulates the static-only deployment where /api/session is a Vercel 404');

    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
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

    mode = 'proxy-unconfigured';
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByTestId('backend-error-detail').filter({ hasText: 'The gateway proxy is not configured.' }).waitFor({ state: 'visible' });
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
  } finally {
    await browser.close();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
});
