import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { startE2EServer, type RunningServer } from '../helpers/e2e-server.ts';
import { startMockUpstream, type MockUpstream } from '../helpers/mock-upstream.ts';

let browser: Browser;
let server: RunningServer;
let upstream: MockUpstream;

const dateTimeFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'UTC',
});

before(async () => {
  upstream = await startMockUpstream();
  server = await startE2EServer({
    AUTH_DEV_MODE: 'true',
    OPENROUTER_BASE_URL: `${upstream.baseUrl}/openrouter`,
    ANTHROPIC_BASE_URL: `${upstream.baseUrl}/anthropic`,
    OPENAI_BASE_URL: `${upstream.baseUrl}/openai`,
    RATE_LIMIT_AUTH_PER_MINUTE: '200',
    RATE_LIMIT_MUTATIONS_PER_MINUTE: '300',
  });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await server?.stop();
  await upstream?.close();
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

function sentenceCount(text: string): number {
  return (text.match(/[.!?](?:\s|$)/g) ?? []).length;
}

function formatExpectedDateTime(iso: string): string {
  return `${dateTimeFormatter.format(new Date(iso))} UTC`;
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

async function createGroup(page: Page, name: string): Promise<string> {
  await page.locator('#group-name').fill(name);
  await page.getByRole('button', { name: 'Create private group' }).click();
  await page.waitForURL(/\/app\/groups\/grp_[^/]+$/);
  await page.getByRole('heading', { level: 1, name }).waitFor({ state: 'visible' });
  const match = new URL(page.url()).pathname.match(/\/app\/groups\/([^/]+)$/);
  assert.ok(match?.[1]);
  return match[1];
}

async function createInvite(page: Page, email: string): Promise<string> {
  const section = page.locator('section[aria-labelledby="invite-title"]');
  await section.locator('#invite-email').fill(email);
  await section.getByRole('button', { name: 'Create invitation' }).click();
  await section.getByText(`Invitation link for ${email}`).waitFor({ state: 'visible' });
  const value = await section.locator('#invite-link').inputValue();
  return new URL(value).pathname;
}

async function chooseOption(page: Page, triggerSelector: string, optionName: string): Promise<void> {
  await page.locator(triggerSelector).click();
  await page.getByRole('option', { name: optionName, exact: true }).click();
}

async function connectOpenRouter(page: Page, label: string, key: string): Promise<void> {
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await chooseOption(page, '#connect-provider', 'OpenRouter');
  await page.locator('#connect-label').fill(label);
  await page.locator('#connect-key').fill(key);
  await page.getByRole('button', { name: 'Verify and connect' }).click();
  await page.locator('article.ledger-row').filter({ hasText: label }).waitFor({ state: 'visible' });
}

async function assertNoOverflow(page: Page, width: number, label: string): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(60);
  const result = await page.evaluate(() => {
    const viewport = document.documentElement.clientWidth;
    const offenders: string[] = [];
    for (const element of Array.from(document.querySelectorAll('body *'))) {
      if (element.closest('.sr-only, .skip-link')) continue;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (element.closest('pre')) continue;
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

async function assertFlatSurfaces(page: Page, selector: string, label: string, minimum = 1): Promise<void> {
  const surfaces = await page.locator(selector).evaluateAll((elements) =>
    elements
      .filter((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      })
      .map((element) => {
        const style = getComputedStyle(element);
        return {
          background: style.backgroundColor,
          borderWidth: style.borderTopWidth,
          borderStyle: style.borderTopStyle,
          paddingTop: style.paddingTop,
          paddingRight: style.paddingRight,
          paddingBottom: style.paddingBottom,
          paddingLeft: style.paddingLeft,
          radius: parseFloat(style.borderTopLeftRadius),
        };
      }),
  );
  assert.ok(surfaces.length >= minimum, `${label}: expected at least ${minimum} visible ${selector}, found ${surfaces.length}`);
  for (const surface of surfaces) {
    assert.equal(surface.background, 'rgba(0, 0, 0, 0)', `${label}: ${selector} has no grey background`);
    assert.equal(surface.borderWidth, '0px', `${label}: ${selector} has no outer border`);
    assert.notEqual(surface.borderStyle, 'dashed', `${label}: ${selector} has no dashed outer border`);
    assert.equal(surface.paddingTop, '0px', `${label}: ${selector} has no outer top padding`);
    assert.equal(surface.paddingRight, '0px', `${label}: ${selector} has no outer right padding`);
    assert.equal(surface.paddingBottom, '0px', `${label}: ${selector} has no outer bottom padding`);
    assert.equal(surface.paddingLeft, '0px', `${label}: ${selector} has no outer left padding`);
    assert.equal(surface.radius, 4, `${label}: ${selector} keeps the 4px radius`);
  }
}

interface WindowBadgeAudit {
  text: string;
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
  whiteSpace: string;
  overflowX: string;
  overflowY: string;
  textAlign: string;
  lineHeight: number;
  fontSize: number;
  radius: number;
  lineCount: number;
  maxLineRight: number;
  contentRight: number;
  color: string;
  background: string;
  borderColor: string;
  rect: { left: number; right: number; width: number; height: number };
  container: { left: number; right: number; width: number };
}

async function assertWindowBadgesFitAndWrap(page: Page, label: string): Promise<WindowBadgeAudit[]> {
  const badges = await page.evaluate(() => {
    const container = document.querySelector('.dashboard-windows') as HTMLElement;
    const containerRect = container.getBoundingClientRect();
    return Array.from(container.querySelectorAll('[data-slot="badge"]')).map((element) => {
      const badge = element as HTMLElement;
      const style = getComputedStyle(badge);
      const rect = badge.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(badge);
      const rects = Array.from(range.getClientRects()).filter((line) => line.width > 0 && line.height > 0);
      const lineTops = new Set(rects.map((line) => Math.round(line.top)));
      const maxLineRight = rects.reduce((maximum, line) => Math.max(maximum, line.right), rect.left);
      return {
        text: badge.innerText.trim(),
        scrollWidth: badge.scrollWidth,
        clientWidth: badge.clientWidth,
        scrollHeight: badge.scrollHeight,
        clientHeight: badge.clientHeight,
        whiteSpace: style.whiteSpace,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
        textAlign: style.textAlign,
        lineHeight: parseFloat(style.lineHeight),
        fontSize: parseFloat(style.fontSize),
        radius: parseFloat(style.borderTopLeftRadius),
        lineCount: lineTops.size,
        maxLineRight,
        contentRight: rect.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
        color: style.color,
        background: style.backgroundColor,
        borderColor: style.borderTopColor,
        rect: { left: rect.left, right: rect.right, width: rect.width, height: rect.height },
        container: { left: containerRect.left, right: containerRect.right, width: containerRect.width },
      };
    });
  });
  assert.equal(badges.length, 2, `${label}: renders both usage window badges`);
  for (const badge of badges) {
    assert.ok(
      badge.scrollWidth <= badge.clientWidth,
      `${label}: badge "${badge.text}" scrollWidth ${badge.scrollWidth} must not exceed clientWidth ${badge.clientWidth}`,
    );
    assert.ok(
      badge.scrollHeight <= badge.clientHeight,
      `${label}: badge "${badge.text}" scrollHeight ${badge.scrollHeight} must not exceed clientHeight ${badge.clientHeight}`,
    );
    assert.equal(badge.whiteSpace, 'normal', `${label}: badge text can wrap: ${badge.text}`);
    assert.equal(badge.overflowX, 'visible', `${label}: badge does not clip horizontally: ${badge.text}`);
    assert.equal(badge.overflowY, 'visible', `${label}: badge does not clip vertically: ${badge.text}`);
    assert.equal(badge.textAlign, 'left', `${label}: badge text is left aligned: ${badge.text}`);
    assert.ok(badge.lineHeight >= badge.fontSize * 1.25, `${label}: badge line-height is readable: ${badge.lineHeight}`);
    assert.equal(badge.radius, 4, `${label}: badge keeps the 4px radius`);
    assert.ok(badge.lineCount >= 1, `${label}: badge text has measurable lines`);
    assert.ok(
      badge.maxLineRight <= badge.contentRight + 1,
      `${label}: badge text stays inside its content box without clipping (${badge.maxLineRight} > ${badge.contentRight})`,
    );
    assert.ok(
      badge.rect.left >= badge.container.left - 1 && badge.rect.right <= badge.container.right + 1,
      `${label}: badge fits within the Usage windows group: ${badge.text}`,
    );
    assert.notEqual(badge.color, badge.background, `${label}: badge text remains distinct from its background`);
    assert.notEqual(badge.color, 'rgba(0, 0, 0, 0)', `${label}: badge text colour is preserved`);
    assert.notEqual(badge.background, 'rgba(0, 0, 0, 0)', `${label}: badge background is preserved`);
    assert.notEqual(badge.borderColor, 'rgba(0, 0, 0, 0)', `${label}: badge border colour is preserved`);
  }
  return badges;
}

function withDatabase<T>(fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(server.databasePath);
  try {
    db.exec('PRAGMA busy_timeout = 5000;');
    return fn(db);
  } finally {
    db.close();
  }
}

test('logged-in pages drop redundant grey frames, keep concise truthful copy, and preserve status and focus affordances', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'logged-in-surfaces');
  await devSignIn(page, { email: 'surfaces.owner@example.test', name: 'Surface Owner' });

  const dashboardHeader = await page.locator('.dashboard-windows').innerText();
  assert.match(dashboardHeader, /Daily usage window/);
  assert.match(dashboardHeader, /Weekly window limit/);
  assert.ok(
    (await page.locator('.page-head .page-lede').innerText()).trim() ===
      'Your groups, provider connections, requests, and notifications in one place.',
    'dashboard intro is one concise sentence with no invented reset time',
  );
  assert.equal(sentenceCount((await page.locator('.page-head .page-lede').innerText()).trim()), 1);
  assert.equal((await page.locator('.overview-panel').innerText()).includes('Window resets'), false);
  const dashboardLedes = await page.locator('.app-main .section-lede').evaluateAll((elements) =>
    elements.map((element) => (element as HTMLElement).innerText.trim().replace(/\s+/g, ' ')),
  );
  assert.ok(dashboardLedes.length >= 4);
  for (const lede of dashboardLedes) {
    assert.equal(sentenceCount(lede), 1, `dashboard section lede should be one sentence: ${lede}`);
  }
  await assertFlatSurfaces(page, '.app-main .form-panel', 'dashboard create-group panel', 1);
  await assertFlatSurfaces(page, '.app-main .empty-note', 'dashboard empty states', 3);
  await assertFlatSurfaces(page, '.allowance-empty', 'allowance overview empty state', 1);
  const dashboardWarning = await page.locator('.alert--warn').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, borderWidth: style.borderTopWidth };
  });
  assert.notEqual(dashboardWarning.background, 'rgba(0, 0, 0, 0)', 'gating status alert keeps a meaningful background');
  assert.equal(dashboardWarning.borderWidth, '1px', 'gating status alert keeps a meaningful border');

  const groupId = await createGroup(page, 'Surface House');
  assert.ok(groupId);
  assert.equal(await page.locator('.page-head .page-privacy').count(), 1);
  const privacyLayout = await page.evaluate(() => {
    const head = document.querySelector('.page-head') as HTMLElement;
    const lede = document.querySelector('.page-head .page-lede') as HTMLElement;
    const privacy = document.querySelector('.page-head .page-privacy') as HTMLElement;
    const privacyStyle = getComputedStyle(privacy);
    const ledeStyle = getComputedStyle(lede);
    const privacyRect = privacy.getBoundingClientRect();
    const ledeRect = lede.getBoundingClientRect();
    const headRect = head.getBoundingClientRect();
    return {
      privacyText: privacy.innerText.trim().replace(/\s+/g, ' '),
      ledeText: lede.innerText.trim().replace(/\s+/g, ' '),
      headWidth: headRect.width,
      privacyWidth: privacyRect.width,
      privacyTop: privacyRect.top,
      ledeBottom: ledeRect.bottom,
      privacyFont: parseFloat(privacyStyle.fontSize),
      ledeFont: parseFloat(ledeStyle.fontSize),
      privacyColor: privacyStyle.color,
      ledeColor: ledeStyle.color,
    };
  });
  const expectedPrivacy =
    'Only current members can see this group and its activity. Requests are visible only to current members who sent or received them. One member never sees another member’s prompts, responses, or unrelated usage.';
  assert.equal(privacyLayout.privacyText, expectedPrivacy, 'privacy statement keeps all essential truth');
  assert.equal(privacyLayout.ledeText.includes('Only current members'), false, 'privacy statement is on its own line');
  assert.ok(privacyLayout.privacyWidth >= privacyLayout.headWidth - 1, 'privacy statement spans the full content width');
  assert.ok(privacyLayout.privacyTop >= privacyLayout.ledeBottom, 'privacy statement sits below the group metadata');
  assert.ok(privacyLayout.privacyFont < privacyLayout.ledeFont, 'privacy statement is smaller than the page lede');
  assert.notEqual(privacyLayout.privacyColor, privacyLayout.ledeColor, 'privacy statement is muted');
  assert.equal(sentenceCount(privacyLayout.privacyText), 3);

  const groupLedes = await page.locator('.app-main .section-lede').evaluateAll((elements) =>
    elements.map((element) => (element as HTMLElement).innerText.trim().replace(/\s+/g, ' ')),
  );
  assert.ok(groupLedes.length >= 4);
  for (const lede of groupLedes) {
    assert.equal(sentenceCount(lede), 1, `group section lede should be one sentence: ${lede}`);
  }
  const bodyText = await page.locator('body').innerText();
  assert.ok(bodyText.includes('No request can be sent from this group yet.'), 'critical gating warning stays inline');
  assert.ok(bodyText.includes('Approval, reservation, and balance changes remain gated'), 'gating consequence stays explicit');
  assert.equal(bodyText.includes('Sharing is off for every provider until one verifies a supported allowance-sharing mechanism. This read-only'), false);
  assert.equal(bodyText.includes('Only the group owner can invite people. An invitation is tied to the email address, works once'), false);
  assert.ok(
    bodyText.includes('Only the group owner can invite someone; each invitation is tied to their email, works once, and expires after seven days or when revoked.'),
    'invite guidance is a concise single sentence',
  );
  const inviteTitle = page.locator('section[aria-labelledby="invite-title"]');
  assert.equal(sentenceCount((await inviteTitle.locator('.section-lede').innerText()).trim()), 1);
  await assertFlatSurfaces(page, '[data-testid="sharing-readiness"]', 'group sharing readiness panel', 1);
  await assertFlatSurfaces(page, 'section[aria-labelledby="invite-title"] .form-panel', 'group invite form', 1);
  await assertFlatSurfaces(page, '.app-main .empty-note', 'group requests empty state', 1);
  const readinessLedger = await page.locator('[data-testid="sharing-readiness"] .ledger').evaluate((element) => {
    const style = getComputedStyle(element);
    return { borderWidth: style.borderTopWidth, radius: style.borderTopLeftRadius };
  });
  assert.equal(readinessLedger.borderWidth, '1px', 'readiness provider list keeps its functional outline');
  assert.equal(readinessLedger.radius, '4px');
  await page.locator('#invite-email').focus();
  const inputFocus = await page.locator('#invite-email').evaluate((element) => {
    const style = getComputedStyle(element);
    return { outlineStyle: style.outlineStyle, boxShadow: style.boxShadow };
  });
  assert.ok(inputFocus.outlineStyle !== 'none' || inputFocus.boxShadow !== 'none', 'invite email field keeps a visible focus indicator');

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await assertFlatSurfaces(page, '.app-main .form-panel', 'providers connect form', 1);
  await assertFlatSurfaces(page, '.provider-disclosure', 'providers disclosure panel', 1);
  assert.equal(await page.locator('.provider-entry').count(), 3);
  const providerCard = await page.locator('.provider-entry').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { borderWidth: style.borderTopWidth, background: style.backgroundColor, radius: style.borderTopLeftRadius };
  });
  assert.equal(providerCard.borderWidth, '1px', 'provider capability cards keep their useful border');
  assert.notEqual(providerCard.background, 'rgba(0, 0, 0, 0)');
  assert.equal(providerCard.radius, '4px');
  assert.equal(await page.locator('#connect-provider').isVisible(), true, 'provider select stays functional');
  assert.equal(await page.locator('#connect-label').isVisible(), true, 'provider label input stays functional');
  assert.equal(await page.locator('#connect-key').isVisible(), true, 'provider key input stays functional');

  await page.goto(`${server.baseUrl}/app/tools`);
  await page.getByRole('heading', { name: 'Coding tools' }).waitFor({ state: 'visible' });
  await assertFlatSurfaces(page, '.disclosure-panel', 'tools disclosure panel', 1);
  const toolSection = await page.locator('.dash-section').first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { borderWidth: style.borderTopWidth, background: style.backgroundColor, radius: style.borderTopLeftRadius };
  });
  assert.equal(toolSection.borderWidth, '1px', 'tool sections keep their functional card border');
  assert.notEqual(toolSection.background, 'rgba(0, 0, 0, 0)');
  assert.equal(toolSection.radius, '4px');
  assert.deepEqual(errors, []);
  await context.close();
});

test('dashboard usage window badges show real provider data, freshness, and unavailable values', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'dashboard-windows');
  await devSignIn(page, { email: 'windows.owner@example.test', name: 'Window Owner' });

  const badgeText = async () => (await page.locator('.dashboard-windows').innerText()).replace(/\s+/g, ' ');
  const windowBadgeClasses = async () =>
    page.locator('.dashboard-windows [data-slot="badge"]').evaluateAll((nodes) =>
      nodes.map((node) => ({
        text: (node.textContent ?? '').replace(/\s+/g, ' ').trim(),
        className: node.className,
      })),
    );
  const assertExpiredWarning = async (prefix: string, warning: boolean) => {
    const badge = (await windowBadgeClasses()).find((item) => item.text.startsWith(prefix));
    assert.ok(badge, `missing ${prefix} badge`);
    if (warning) {
      assert.match(badge.className, /\bbadge--warn\b/, `${prefix} expired estimate uses the semantic warning badge`);
    } else {
      assert.doesNotMatch(badge.className, /\bbadge--warn\b/, `${prefix} fresh or refreshed window does not carry the warning badge`);
    }
  };
  const readProviderData = async () =>
    (await page.evaluate(async () => (await fetch('/api/providers')).json())) as {
      connections: Array<{
        label: string;
        verifiedAt: string | null;
        usage: { resetCadence: string | null; resetsAt: string | null; resetTimeEstimated: boolean };
      }>;
    };

  assert.equal(await page.getByRole('group', { name: 'Usage windows' }).count(), 1);
  assert.equal(await page.locator('.dashboard-windows [data-slot="badge"]').count(), 2);
  assert.equal(await badgeText(), 'Daily usage window: Not available Weekly window limit: Not available');
  assert.equal((await badgeText()).includes('$'), false, 'no amount is invented before a provider reports a limit');

  const dailyKey = 'sk-or-v1-daily-window-key-1234';
  const weeklyKey = 'sk-or-v1-weekly-window-key-5678';
  const dailyBody = { data: { label: 'Daily window key', limit: 10, limit_remaining: 4, usage: 6, limit_reset: 'daily' } };
  const weeklyBody = { data: { label: 'Weekly window key', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' } };
  upstream.openRouter = (request) => ({
    status: 200,
    body: request.authorization?.includes('daily-window-key') ? dailyBody : weeklyBody,
  });

  await connectOpenRouter(page, 'Daily window key', dailyKey);
  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const dailyData = await readProviderData();
  const dailyConnection = dailyData.connections.find((connection) => connection.label === 'Daily window key');
  assert.ok(dailyConnection?.usage.resetsAt);
  assert.equal(dailyConnection.usage.resetCadence, 'daily');
  assert.equal(dailyConnection.usage.resetTimeEstimated, true);
  const expectedDailyReset = `Estimated reset ${formatExpectedDateTime(dailyConnection.usage.resetsAt)}`;
  const dailyBadgeText = await badgeText();
  assert.ok(dailyBadgeText.includes(`Daily usage window: ${expectedDailyReset}`), `daily badge shows actual estimated reset: ${dailyBadgeText}`);
  assert.ok(dailyBadgeText.includes('Weekly window limit: Unknown'), 'a daily-only key does not imply a weekly limit');
  assert.equal(dailyBadgeText.includes('$10.00'), false, 'daily key amount is not shown as a weekly window limit');
  assert.equal((await page.locator('.overview-panel').innerText()).includes('Window resets'), false);
  await assertExpiredWarning('Daily usage window:', false);

  await connectOpenRouter(page, 'Weekly window key', weeklyKey);
  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const bothData = await readProviderData();
  const weeklyConnection = bothData.connections.find((connection) => connection.label === 'Weekly window key');
  assert.ok(weeklyConnection?.verifiedAt);
  const expectedWeeklyVerified = formatExpectedDateTime(weeklyConnection.verifiedAt);
  const bothText = await badgeText();
  assert.ok(bothText.includes(`Daily usage window: ${expectedDailyReset}`), 'daily badge keeps the real estimated reset');
  assert.ok(
    bothText.includes(`Weekly window limit: $20.00 provider-reported · last verified ${expectedWeeklyVerified}`),
    `weekly badge shows the real provider-reported limit with freshness context: ${bothText}`,
  );
  assert.equal(bothText.includes('$15.00'), false, 'weekly badge does not imply remaining balance as the limit');

  for (const width of [320, 375, 414, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(60);
    const audits = await assertWindowBadgesFitAndWrap(page, `fresh usage badges ${width}px`);
    if (width <= 414) {
      for (const badge of audits) {
        assert.ok(badge.lineCount >= 2, `fresh badge wraps into multiple readable lines at ${width}px: ${badge.text}`);
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  withDatabase((db) => {
    db.prepare('UPDATE provider_connections SET provider_reset_at = ?, verified_at = ? WHERE label = ?').run(
      '2020-01-01T00:00:00.000Z',
      '2020-01-01T00:00:00.000Z',
      'Daily window key',
    );
  });
  await page.reload();
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const staleDailyText = await badgeText();
  assert.ok(
    staleDailyText.includes('Daily usage window: Estimate expired · refresh to update · last verified Jan 1, 2020, 12:00 AM UTC'),
    `stale daily estimate shows expiry, refresh action, and last verified context: ${staleDailyText}`,
  );
  assert.equal(staleDailyText.includes('Daily usage window: Estimated reset'), false, 'expired daily estimate is not claimed as current');
  assert.ok(
    staleDailyText.includes(`Weekly window limit: $20.00 provider-reported · last verified ${expectedWeeklyVerified}`),
    'weekly badge keeps its fresh context while daily is stale',
  );
  await assertExpiredWarning('Daily usage window:', true);
  await assertExpiredWarning('Weekly window limit:', false);
  for (const width of [320, 375, 414, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(60);
    const audits = await assertWindowBadgesFitAndWrap(page, `stale daily usage badges ${width}px`);
    const staleDailyBadge = audits.find((badge) => badge.text.startsWith('Daily usage window:'));
    assert.ok(staleDailyBadge);
    if (width <= 414) {
      assert.ok(staleDailyBadge.lineCount >= 2, `stale daily badge wraps at ${width}px: ${staleDailyBadge.text}`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.getByRole('button', { name: 'Refresh Daily window key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Daily window key\./ }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const element = document.querySelector('.dashboard-windows');
    return Boolean(element && element.textContent?.includes('Daily usage window: Estimated reset'));
  });
  const refreshedDailyData = await readProviderData();
  const refreshedDaily = refreshedDailyData.connections.find((connection) => connection.label === 'Daily window key');
  assert.ok(refreshedDaily?.usage.resetsAt);
  assert.notEqual(refreshedDaily.usage.resetsAt, '2020-01-01T00:00:00.000Z');
  const refreshedDailyText = await badgeText();
  assert.ok(
    refreshedDailyText.includes(`Daily usage window: Estimated reset ${formatExpectedDateTime(refreshedDaily.usage.resetsAt)}`),
    `refresh replaces the stale daily estimate with a fresh one: ${refreshedDailyText}`,
  );
  assert.equal(refreshedDailyText.includes('Estimate expired'), false, 'refresh clears the expired estimate label');
  assert.equal(refreshedDailyText.includes('Jan 1, 2020'), false, 'refresh clears the stale last verified date');
  await assertExpiredWarning('Daily usage window:', false);

  withDatabase((db) => {
    db.prepare('UPDATE provider_connections SET provider_reset_at = ?, verified_at = ? WHERE label = ?').run(
      '2020-01-01T00:00:00.000Z',
      '2020-01-01T00:00:00.000Z',
      'Weekly window key',
    );
  });
  await page.reload();
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const staleWeeklyText = await badgeText();
  assert.ok(
    staleWeeklyText.includes(
      'Weekly window limit: $20.00 provider-reported · estimate expired · refresh to update · last verified Jan 1, 2020, 12:00 AM UTC',
    ),
    `stale weekly snapshot shows expiry, refresh action, and last verified context: ${staleWeeklyText}`,
  );
  assert.ok(staleWeeklyText.includes('Daily usage window: Estimated reset'), 'daily badge stays fresh while weekly is stale');
  await assertExpiredWarning('Weekly window limit:', true);
  await assertExpiredWarning('Daily usage window:', false);
  for (const width of [320, 375, 414, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(60);
    const audits = await assertWindowBadgesFitAndWrap(page, `stale weekly usage badges ${width}px`);
    const staleWeeklyBadge = audits.find((badge) => badge.text.startsWith('Weekly window limit:'));
    assert.ok(staleWeeklyBadge);
    assert.ok(staleWeeklyBadge.lineCount >= 2, `stale weekly badge wraps at ${width}px: ${staleWeeklyBadge.text}`);
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  await page.getByRole('button', { name: 'Refresh Weekly window key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Weekly window key\./ }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const element = document.querySelector('.dashboard-windows');
    const text = element?.textContent ?? '';
    return text.includes('Weekly window limit: $20.00 provider-reported · last verified') && !text.includes('estimate expired');
  });
  const refreshedWeeklyData = await readProviderData();
  const refreshedWeekly = refreshedWeeklyData.connections.find((connection) => connection.label === 'Weekly window key');
  assert.ok(refreshedWeekly?.verifiedAt);
  const refreshedWeeklyText = await badgeText();
  assert.ok(
    refreshedWeeklyText.includes(
      `Weekly window limit: $20.00 provider-reported · last verified ${formatExpectedDateTime(refreshedWeekly.verifiedAt)}`,
    ),
    `weekly refresh replaces stale context with fresh last verified context: ${refreshedWeeklyText}`,
  );
  assert.equal(refreshedWeeklyText.includes('estimate expired'), false);
  assert.equal(refreshedWeeklyText.includes('Jan 1, 2020'), false);
  await assertExpiredWarning('Weekly window limit:', false);

  for (const width of [320, 375, 414, 768, 1280]) {
    await assertNoOverflow(page, width, 'dashboard usage windows');
    await assertWindowBadgesFitAndWrap(page, `refreshed usage badges ${width}px`);
    const fits = await page.evaluate(() => {
      const header = document.querySelector('.page-head') as HTMLElement;
      const windows = document.querySelector('.dashboard-windows') as HTMLElement;
      const headerRect = header.getBoundingClientRect();
      const windowsRect = windows.getBoundingClientRect();
      return windowsRect.left >= headerRect.left - 1 && windowsRect.right <= headerRect.right + 1;
    });
    assert.equal(fits, true, `window badges fit the header at ${width}px`);
  }
  assert.deepEqual(errors, []);
  await context.close();

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'No limit window key', limit: null, limit_remaining: null, usage: 3.2, limit_reset: null } },
  });
  const noLimitContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const noLimitPage = await noLimitContext.newPage();
  const noLimitErrors = collectPageErrors(noLimitPage, 'dashboard-windows-no-limit');
  await devSignIn(noLimitPage, { email: 'windows.nolimit@example.test', name: 'No Limit Owner' });
  await connectOpenRouter(noLimitPage, 'No limit window key', 'sk-or-v1-no-limit-window-key-9012');
  await noLimitPage.goto(`${server.baseUrl}/app`);
  await noLimitPage.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const noLimitBadgeText = (await noLimitPage.locator('.dashboard-windows').innerText()).replace(/\s+/g, ' ');
  assert.equal(noLimitBadgeText, 'Daily usage window: Not available Weekly window limit: Unknown');
  assert.equal(noLimitBadgeText.includes('$'), false, 'unknown provider limit never shows an invented amount');
  assert.equal((await noLimitPage.locator('.page-head').innerText()).includes('resets'), false, 'no invented reset time is shown');
  assert.deepEqual(noLimitErrors, []);
  await noLimitContext.close();
});

test('dashboard usage badges wrap long fresh, stale, and multiple-connection values without clipping on mobile', async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'dashboard-windows-multi');
  await devSignIn(page, { email: 'windows.multi@example.test', name: 'Multi Window Owner' });

  const windowBadgeClasses = async () =>
    page.locator('.dashboard-windows [data-slot="badge"]').evaluateAll((nodes) =>
      nodes.map((node) => ({
        text: (node.textContent ?? '').replace(/\s+/g, ' ').trim(),
        className: node.className,
      })),
    );
  const responses: Record<string, unknown> = {
    'multi-daily-key-a': { label: 'Multi daily A', limit: 10, limit_remaining: 4, usage: 6, limit_reset: 'daily' },
    'multi-daily-key-b': { label: 'Multi daily B', limit: 12, limit_remaining: 5, usage: 7, limit_reset: 'daily' },
    'multi-weekly-key-a': { label: 'Multi weekly A', limit: 20, limit_remaining: 15, usage: 5, limit_reset: 'weekly' },
    'multi-weekly-key-b': { label: 'Multi weekly B', limit: 30, limit_remaining: 25, usage: 5, limit_reset: 'weekly' },
  };
  upstream.openRouter = (request) => {
    const authorization = request.authorization ?? '';
    const key = Object.keys(responses).find((candidate) => authorization.includes(candidate));
    assert.ok(key, `unexpected OpenRouter test key authorization: ${authorization}`);
    return { status: 200, body: { data: responses[key] } };
  };

  await connectOpenRouter(page, 'Multi daily A', 'sk-or-v1-multi-daily-key-a');
  await connectOpenRouter(page, 'Multi daily B', 'sk-or-v1-multi-daily-key-b');
  await connectOpenRouter(page, 'Multi weekly A', 'sk-or-v1-multi-weekly-key-a');
  await connectOpenRouter(page, 'Multi weekly B', 'sk-or-v1-multi-weekly-key-b');

  withDatabase((db) => {
    db.prepare('UPDATE provider_connections SET verified_at = ? WHERE label = ?').run(
      '2020-01-02T00:00:00.000Z',
      'Multi weekly B',
    );
  });
  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const freshMultiText = (await page.locator('.dashboard-windows').innerText()).replace(/\s+/g, ' ');
  assert.ok(freshMultiText.includes('Daily usage window: Estimated reset'), 'fresh multiple daily connections keep estimated reset');
  assert.ok(
    freshMultiText.includes('Weekly window limit: Reported limits vary by connection · last verified varies by connection'),
    `fresh multiple weekly connections show varying limits and freshness: ${freshMultiText}`,
  );
  for (const width of [320, 375, 414, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(60);
    const audits = await assertWindowBadgesFitAndWrap(page, `fresh multiple usage badges ${width}px`);
    if (width <= 414) {
      for (const badge of audits) {
        assert.ok(badge.lineCount >= 2, `fresh multiple badge wraps at ${width}px: ${badge.text}`);
      }
    }
  }

  withDatabase((db) => {
    db.prepare('UPDATE provider_connections SET provider_reset_at = ?, verified_at = ? WHERE label = ?').run(
      '2020-01-01T00:00:00.000Z',
      '2020-01-01T00:00:00.000Z',
      'Multi daily A',
    );
    db.prepare('UPDATE provider_connections SET provider_reset_at = ?, verified_at = ? WHERE label = ?').run(
      '2020-01-01T00:00:00.000Z',
      '2020-01-01T00:00:00.000Z',
      'Multi weekly A',
    );
  });
  await page.reload();
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const staleMultiText = (await page.locator('.dashboard-windows').innerText()).replace(/\s+/g, ' ');
  assert.ok(
    staleMultiText.includes('Daily usage window: Estimate expired · refresh to update · last verified varies by connection'),
    `stale multiple daily connections show expiry and varying freshness: ${staleMultiText}`,
  );
  assert.ok(
    staleMultiText.includes(
      'Weekly window limit: Reported limits vary by connection · estimate expired · refresh to update · last verified varies by connection',
    ),
    `stale multiple weekly connections show expiry and varying freshness: ${staleMultiText}`,
  );
  for (const prefix of ['Daily usage window:', 'Weekly window limit:']) {
    const badge = (await windowBadgeClasses()).find((item) => item.text.startsWith(prefix));
    assert.ok(badge, `missing ${prefix} badge`);
    assert.match(badge.className, /\bbadge--warn\b/, `stale multiple ${prefix} badge uses the warning style`);
  }
  for (const width of [320, 375, 414, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(60);
    await assertNoOverflow(page, width, 'multiple usage badges');
    const audits = await assertWindowBadgesFitAndWrap(page, `stale multiple usage badges ${width}px`);
    const staleDailyBadge = audits.find((badge) => badge.text.startsWith('Daily usage window:'));
    const staleWeeklyBadge = audits.find((badge) => badge.text.startsWith('Weekly window limit:'));
    assert.ok(staleDailyBadge);
    assert.ok(staleWeeklyBadge);
    if (width <= 414) {
      assert.ok(staleDailyBadge.lineCount >= 2, `stale multiple daily badge wraps at ${width}px: ${staleDailyBadge.text}`);
    }
    assert.ok(staleWeeklyBadge.lineCount >= 2, `stale multiple weekly badge wraps at ${width}px: ${staleWeeklyBadge.text}`);
  }
  assert.deepEqual(errors, []);
  await context.close();
});

test('expired snapshots warn on every usage surface, retain last verified figures, and distinguish mixed expired and unknown windows', async () => {
  const responses: Record<string, unknown> = {
    'stale-expired-key': { label: 'Expired daily key', limit: 20, limit_remaining: 12, usage: 8, limit_reset: 'daily' },
    'stale-fresh-key': { label: 'Fresh daily key', limit: 10, limit_remaining: 6, usage: 4, limit_reset: 'daily' },
    'stale-unknown-reset-key': { label: 'Unknown reset daily key', limit: 15, limit_remaining: 9, usage: 6, limit_reset: 'daily' },
  };
  upstream.openRouter = (request) => {
    const authorization = request.authorization ?? '';
    const key = Object.keys(responses).find((candidate) => authorization.includes(candidate));
    assert.ok(key, `unexpected OpenRouter test key authorization: ${authorization}`);
    return { status: 200, body: { data: responses[key] } };
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = collectPageErrors(page, 'stale-surfaces');
  await devSignIn(page, { email: 'stale.surfaces@example.test', name: 'Stale Surface Tester' });

  await connectOpenRouter(page, 'Expired daily key', 'sk-or-v1-stale-expired-key-1111');
  await connectOpenRouter(page, 'Fresh daily key', 'sk-or-v1-stale-fresh-key-2222');
  await connectOpenRouter(page, 'Unknown reset daily key', 'sk-or-v1-stale-unknown-reset-key-3333');

  withDatabase((db) => {
    db.prepare(
      'UPDATE provider_connections SET provider_reset_at = ?, verified_at = ? WHERE label = ?',
    ).run('2020-01-01T00:00:00.000Z', '2020-01-01T00:00:00.000Z', 'Expired daily key');
    db.prepare('UPDATE provider_connections SET provider_reset_at = NULL WHERE label = ?').run(
      'Unknown reset daily key',
    );
  });

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const headerText = (await page.locator('.dashboard-windows').innerText()).replace(/\s+/g, ' ');
  assert.match(
    headerText,
    /Daily usage window: Estimate expired · refresh to update · reset time unknown for other connections · last verified varies by connection/,
    `mixed expired + unknown daily windows must surface both conditions: ${headerText}`,
  );
  assert.match(headerText, /Weekly window limit: Unknown/);
  const windowBadgeAudit = await page.locator('.dashboard-windows [data-slot="badge"]').evaluateAll((nodes) =>
    nodes.map((node) => ({
      text: (node.textContent ?? '').replace(/\s+/g, ' ').trim(),
      className: node.className,
    })),
  );
  assert.match(
    windowBadgeAudit.find((badge) => badge.text.startsWith('Daily usage window:'))?.className ?? '',
    /\bbadge--warn\b/,
  );
  assert.doesNotMatch(
    windowBadgeAudit.find((badge) => badge.text.startsWith('Weekly window limit:'))?.className ?? '',
    /\bbadge--warn\b/,
  );

  const overview = page.locator('.overview-panel');
  const expiredOverview = overview.locator('.allowance-item').filter({ hasText: 'OpenRouter · Expired daily key' });
  const freshOverview = overview.locator('.allowance-item').filter({ hasText: 'OpenRouter · Fresh daily key' });
  const unknownOverview = overview.locator('.allowance-item').filter({ hasText: 'OpenRouter · Unknown reset daily key' });
  await expiredOverview.waitFor({ state: 'visible' });
  const expiredOverviewText = await expiredOverview.innerText();
  for (const expected of [
    'Estimate expired · refresh to update',
    'Last verified Jan 1, 2020',
    'stored figures are not current',
    '$12.00 last verified remaining',
    'Used $8.00',
    'Reported limit $20.00',
  ]) {
    assert.ok(expiredOverviewText.includes(expected), `expired overview row should include: ${expected} (got: ${expiredOverviewText})`);
  }
  assert.equal(await expiredOverview.locator('.badge--warn').count(), 1);
  assert.equal(await expiredOverview.locator('.allowance-meter__fill--stale').count(), 1);
  const freshOverviewText = await freshOverview.innerText();
  for (const expected of ['$6.00 remaining', 'Used $4.00', 'Reported limit $10.00']) {
    assert.ok(freshOverviewText.includes(expected), `fresh overview row should include: ${expected}`);
  }
  assert.equal(freshOverviewText.includes('Estimate expired'), false);
  assert.equal(await freshOverview.locator('.badge--warn').count(), 0);
  assert.equal(await freshOverview.locator('.allowance-meter__fill--stale').count(), 0);
  const unknownOverviewText = await unknownOverview.innerText();
  for (const expected of ['$9.00 remaining', 'Used $6.00', 'Reported limit $15.00']) {
    assert.ok(unknownOverviewText.includes(expected), `unknown-reset overview row should include: ${expected}`);
  }
  assert.equal(unknownOverviewText.includes('Estimate expired'), false, 'unknown reset time is not labelled expired');
  assert.equal(await unknownOverview.locator('.badge--warn').count(), 0);
  assert.equal(await unknownOverview.locator('.allowance-meter__fill--stale').count(), 0);

  const allowances = page.locator('section[aria-labelledby="allowances-title"]');
  const expiredRow = allowances.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Expired daily key' });
  const freshRow = allowances.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Fresh daily key' });
  const unknownRow = allowances.locator('article.ledger-row').filter({ hasText: 'OpenRouter · Unknown reset daily key' });
  const expiredRowText = await expiredRow.innerText();
  for (const expected of [
    'Estimate expired · refresh to update',
    'Last verified Jan 1, 2020',
    'stored figures are not current',
    'Last verified snapshot',
    '$12.00 remaining',
    '$8.00 used of $20.00',
    'Stored figures are stale and not current until you refresh.',
  ]) {
    assert.ok(expiredRowText.includes(expected), `expired dashboard row should include: ${expected} (got: ${expiredRowText})`);
  }
  assert.equal(expiredRowText.includes('Provider-reported limit'), false, 'stale figures are not labelled as a current provider-reported limit');
  assert.equal(await expiredRow.locator('.badge--warn').count(), 1);
  assert.equal(await expiredRow.locator('.allowance-meter__fill--stale').count(), 1);
  const freshRowText = await freshRow.innerText();
  for (const expected of ['Provider-reported limit', '$6.00 remaining', '$4.00 used of $10.00']) {
    assert.ok(freshRowText.includes(expected), `fresh dashboard row should include: ${expected}`);
  }
  assert.equal(freshRowText.includes('Estimate expired'), false);
  assert.equal(await freshRow.locator('.badge--warn').count(), 0);
  const unknownRowText = await unknownRow.innerText();
  for (const expected of ['Provider-reported limit', '$9.00 remaining', '$6.00 used of $15.00', 'Reset time unknown']) {
    assert.ok(unknownRowText.includes(expected), `unknown-reset dashboard row should include: ${expected}`);
  }
  assert.equal(unknownRowText.includes('Estimate expired'), false);
  assert.equal(await unknownRow.locator('.badge--warn').count(), 0);

  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  const expiredCard = page.locator('article.ledger-row').filter({ hasText: 'Expired daily key' });
  const freshCard = page.locator('article.ledger-row').filter({ hasText: 'Fresh daily key' });
  const unknownCard = page.locator('article.ledger-row').filter({ hasText: 'Unknown reset daily key' });
  await expiredCard.waitFor({ state: 'visible' });
  const expiredCardText = await expiredCard.innerText();
  for (const expected of [
    'Estimate expired · refresh to update',
    'Last verified Jan 1, 2020',
    'stored figures are stale and not current',
    'Limit: $20.00',
    'Used: $8.00',
    'Last verified remaining: $12.00',
    'Estimated reset Jan 1, 2020, 12:00 AM UTC expired',
    'Stored figures are from the last verified snapshot and are not current until you refresh.',
  ]) {
    assert.ok(expiredCardText.includes(expected), `expired provider card should include: ${expected} (got: ${expiredCardText})`);
  }
  assert.equal(expiredCardText.includes('Provider-reported limit'), false, 'expired provider card does not use the current green label');
  assert.equal(await expiredCard.locator('.badge--warn').count(), 1);
  assert.equal(await expiredCard.locator('.allowance-meter__fill--stale').count(), 1);
  const freshCardText = await freshCard.innerText();
  for (const expected of ['Provider-reported limit', 'Limit: $10.00', 'Used: $4.00', 'Remaining: $6.00', 'Estimated reset']) {
    assert.ok(freshCardText.includes(expected), `fresh provider card should include: ${expected}`);
  }
  assert.equal(freshCardText.includes('Estimate expired'), false);
  assert.equal(await freshCard.locator('.badge--warn').count(), 0);
  assert.equal(await freshCard.locator('.allowance-meter__fill--stale').count(), 0);
  const unknownCardText = await unknownCard.innerText();
  for (const expected of ['Provider-reported limit', 'Limit: $15.00', 'Used: $6.00', 'Remaining: $9.00', 'Reset time unknown']) {
    assert.ok(unknownCardText.includes(expected), `unknown-reset provider card should include: ${expected}`);
  }
  assert.equal(unknownCardText.includes('Estimate expired'), false);
  assert.equal(await unknownCard.locator('.badge--warn').count(), 0);
  const expiredBadgeBackground = await expiredCard.locator('.usage-warning-badge').evaluate((element) => getComputedStyle(element).backgroundColor);
  const freshBadgeBackground = await freshCard.locator('[data-slot="badge"]').filter({ hasText: 'Provider-reported limit' }).evaluate((element) => getComputedStyle(element).backgroundColor);
  assert.notEqual(expiredBadgeBackground, freshBadgeBackground, 'expired warning badge is not styled as the fresh green provider-reported badge');

  for (const width of [320, 375, 414, 768, 1280]) {
    await assertNoOverflow(page, width, `stale providers ${width}px`);
    const expiredBadgeFits = await expiredCard.locator('.usage-warning-badge').evaluate((element) => {
      const card = element.closest('article')!.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return {
        inside: rect.left >= card.left - 1 && rect.right <= card.right + 1,
        unclipped: element.scrollWidth <= element.clientWidth + 1,
      };
    });
    assert.deepEqual(expiredBadgeFits, { inside: true, unclipped: true });
  }
  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  for (const width of [320, 375, 414, 768, 1280]) {
    await assertNoOverflow(page, width, `stale dashboard ${width}px`);
    const expiredWarningFits = await page.locator('.overview-panel .usage-warning-badge').evaluate((element) => {
      const item = element.closest('.allowance-item')!.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return {
        inside: rect.left >= item.left - 1 && rect.right <= item.right + 1,
        unclipped: element.scrollWidth <= element.clientWidth + 1,
      };
    });
    assert.deepEqual(expiredWarningFits, { inside: true, unclipped: true });
    const expiredRowBadgeFits = await page.locator('section[aria-labelledby="allowances-title"] .usage-warning-badge').evaluate((element) => {
      const row = element.closest('article')!.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return {
        inside: rect.left >= row.left - 1 && rect.right <= row.right + 1,
        unclipped: element.scrollWidth <= element.clientWidth + 1,
      };
    });
    assert.deepEqual(expiredRowBadgeFits, { inside: true, unclipped: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  responses['stale-expired-key'] = { label: 'Expired daily key', limit: 30, limit_remaining: 25, usage: 5, limit_reset: 'daily' };
  await page.goto(`${server.baseUrl}/app/providers`);
  await page.getByRole('heading', { name: 'Provider connections' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Refresh Expired daily key' }).click();
  await page.getByRole('status').filter({ hasText: /Refreshed Expired daily key\./ }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const card = Array.from(document.querySelectorAll('article.ledger-row')).find((element) =>
      element.textContent?.includes('Expired daily key'),
    );
    return Boolean(card && card.textContent?.includes('Limit: $30.00'));
  });
  const refreshedCard = page.locator('article.ledger-row').filter({ hasText: 'Expired daily key' });
  const refreshedCardText = await refreshedCard.innerText();
  for (const expected of ['Provider-reported limit', 'Limit: $30.00', 'Used: $5.00', 'Remaining: $25.00', 'Last verified']) {
    assert.ok(refreshedCardText.includes(expected), `refreshed provider card should include: ${expected}`);
  }
  assert.equal(refreshedCardText.includes('Estimate expired'), false);
  assert.equal(refreshedCardText.includes('Jan 1, 2020'), false, 'refresh replaces the stale last verified timestamp');
  assert.equal(await refreshedCard.locator('.badge--warn').count(), 0);
  assert.equal(await refreshedCard.locator('.allowance-meter__fill--stale').count(), 0);

  await page.goto(`${server.baseUrl}/app`);
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor({ state: 'visible' });
  const refreshedHeaderText = (await page.locator('.dashboard-windows').innerText()).replace(/\s+/g, ' ');
  assert.equal(refreshedHeaderText.includes('Estimate expired'), false, 'refresh clears the expired window warning');
  assert.match(refreshedHeaderText, /Daily usage window: Reset time unknown/, 'remaining unknown-reset connection is still surfaced');
  const refreshedOverview = page.locator('.overview-panel .allowance-item').filter({ hasText: 'OpenRouter · Expired daily key' });
  const refreshedOverviewText = await refreshedOverview.innerText();
  for (const expected of ['$25.00 remaining', 'Used $5.00', 'Reported limit $30.00']) {
    assert.ok(refreshedOverviewText.includes(expected), `refreshed overview row should include: ${expected}`);
  }
  assert.equal(refreshedOverviewText.includes('Estimate expired'), false);
  assert.equal(await refreshedOverview.locator('.badge--warn').count(), 0);
  assert.equal(await refreshedOverview.locator('.allowance-meter__fill--stale').count(), 0);
  const refreshedRow = page
    .locator('section[aria-labelledby="allowances-title"] article.ledger-row')
    .filter({ hasText: 'OpenRouter · Expired daily key' });
  const refreshedRowText = await refreshedRow.innerText();
  for (const expected of ['Provider-reported limit', '$25.00 remaining', '$5.00 used of $30.00']) {
    assert.ok(refreshedRowText.includes(expected), `refreshed dashboard row should include: ${expected}`);
  }
  assert.equal(refreshedRowText.includes('Estimate expired'), false);
  assert.equal(refreshedRowText.includes('Jan 1, 2020'), false);
  assert.equal(await refreshedRow.locator('.badge--warn').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test('group activity is an accessible semantic table with real columns, privacy rules, responsive layout, and an empty state', async () => {
  const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const owner = await ownerContext.newPage();
  const ownerErrors = collectPageErrors(owner, 'activity-owner');
  await devSignIn(owner, { email: 'ivy.activity@example.test', name: 'Ivy Activity' });
  const groupId = await createGroup(owner, 'Audit House');
  const mayaInvite = await createInvite(owner, 'maya.activity@example.test');
  const theoInvite = await createInvite(owner, 'theo.activity@example.test');

  const mayaContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const maya = await mayaContext.newPage();
  const mayaErrors = collectPageErrors(maya, 'activity-maya');
  await devSignIn(maya, { email: 'maya.activity@example.test', name: 'Maya Activity' });
  await maya.goto(`${server.baseUrl}${mayaInvite}`);
  await maya.getByRole('button', { name: 'Join Audit House', exact: true }).click();
  await maya.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await maya.getByRole('heading', { level: 1, name: 'Audit House' }).waitFor({ state: 'visible' });

  const theoContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const theo = await theoContext.newPage();
  const theoErrors = collectPageErrors(theo, 'activity-theo');
  await devSignIn(theo, { email: 'theo.activity@example.test', name: 'Theo Activity' });
  await theo.goto(`${server.baseUrl}${theoInvite}`);
  await theo.getByRole('button', { name: 'Join Audit House', exact: true }).click();
  await theo.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await theo.getByRole('heading', { level: 1, name: 'Audit House' }).waitFor({ state: 'visible' });

  upstream.openRouter = () => ({
    status: 200,
    body: { data: { label: 'Activity key', limit: 20, limit_remaining: 16, usage: 4, limit_reset: 'weekly' } },
  });
  await connectOpenRouter(owner, 'Activity key', 'sk-or-v1-activity-key-1234');

  const message = 'Activity table privacy message.';
  withDatabase((db) => {
    const user = (email: string) =>
      (db.prepare('SELECT id FROM users WHERE email = ?').get(email) as { id: string }).id;
    const ivyId = user('ivy.activity@example.test');
    const mayaId = user('maya.activity@example.test');
    const connection = db
      .prepare("SELECT id FROM provider_connections WHERE user_id = ? AND status = 'active'")
      .get(ivyId) as { id: string };
    const requestId = 'req_e2e_activity_table';
    const createdAt = new Date().toISOString();
    db.prepare(
      `INSERT INTO requests (id, group_id, requester_id, recipient_id, recipient_connection_id, provider, percent,
        total_allowance_units, requested_units, window_start, window_end, status, message, created_at)
       VALUES (?, ?, ?, ?, ?, 'openrouter', 20, 20000000, 4000000, '2030-01-07T00:00:00.000Z', '2030-01-14T00:00:00.000Z',
         'pending', ?, ?)`,
    ).run(requestId, groupId, mayaId, ivyId, connection.id, message, createdAt);
    db.prepare(
      `INSERT INTO audit_events (id, group_id, actor_id, action, subject_type, subject_id, metadata_json, created_at)
       VALUES (?, ?, ?, 'request.created', 'request', ?, ?, ?)`,
    ).run(
      'aud_e2e_activity_table',
      groupId,
      mayaId,
      requestId,
      JSON.stringify({ provider: 'openrouter', percent: 20 }),
      createdAt,
    );
  });

  await owner.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await owner.getByRole('heading', { level: 1, name: 'Audit House' }).waitFor({ state: 'visible' });
  const activitySection = owner.locator('section[aria-labelledby="activity-title"]');
  await owner.getByRole('region', { name: 'Activity' }).waitFor({ state: 'visible' });
  const table = activitySection.getByRole('table', { name: 'Group activity, newest first' });
  await table.waitFor({ state: 'visible' });
  assert.equal(await table.locator('caption').innerText(), 'Group activity, newest first');
  assert.deepEqual(await table.getByRole('columnheader').allInnerTexts(), ['Time', 'Actor', 'Event', 'Details']);
  const headers = await table.locator('thead th').evaluateAll((elements) =>
    elements.map((element) => ({ scope: element.getAttribute('scope'), text: (element as HTMLElement).innerText.trim() })),
  );
  for (const header of headers) assert.equal(header.scope, 'col', `column header ${header.text} has scope=col`);

  const detail = await owner.evaluate(async (id) => {
    const response = await fetch(`/api/groups/${id}`);
    return (await response.json()) as {
      activity: Array<{ action: string; actorName: string | null; createdAt: string }>;
    };
  }, groupId);
  const rows = await table.locator('tbody tr').evaluateAll((elements) =>
    elements.map((element) => {
      const cells = Array.from(element.querySelectorAll('td'));
      return {
        timeIso: cells[0]?.querySelector('time')?.getAttribute('datetime') ?? '',
        timeText: cells[0]?.innerText.trim() ?? '',
        actor: cells[1]?.innerText.trim() ?? '',
        event: cells[2]?.innerText.trim() ?? '',
        details: cells[3]?.innerText.trim() ?? '',
      };
    }),
  );
  assert.equal(rows.length, detail.activity.length, 'table renders one row per real activity record');
  for (let index = 0; index < rows.length; index += 1) {
    assert.equal(rows[index]?.timeIso, detail.activity[index]?.createdAt, 'rows stay newest first and use real timestamps');
    assert.ok((rows[index]?.timeText ?? '').length > 0);
  }
  const createdRow = rows.find((row) => row.event === 'Created the group');
  assert.ok(createdRow, 'group creation appears as an event row');
  assert.equal(createdRow.actor, 'Ivy Activity');
  assert.equal(createdRow.details, 'Audit House');
  const joinedRows = rows.filter((row) => row.event === 'Joined the group');
  assert.equal(joinedRows.length, 2, 'both accepted members appear as join events');
  assert.deepEqual(joinedRows.map((row) => row.actor).sort(), ['Maya Activity', 'Theo Activity']);
  const requestRow = rows.find((row) => row.event === 'Sent an allowance request');
  assert.ok(requestRow, 'request party sees the request event');
  assert.equal(requestRow.actor, 'Maya Activity');
  assert.equal(requestRow.details, 'OpenRouter · 20%');

  const tableText = await table.innerText();
  assert.equal(tableText.toLowerCase().includes('invitation'), false, 'invitation details never appear in activity');
  assert.equal(tableText.includes('maya.activity@example.test'), false);
  assert.equal(tableText.includes('theo.activity@example.test'), false);
  const staticRow = await table.locator('tbody tr').first().evaluate((element) => ({
    tabIndex: (element as HTMLElement).tabIndex,
    focusables: element.querySelectorAll('a, button, input, select, textarea').length,
  }));
  assert.equal(staticRow.tabIndex, -1, 'activity rows stay static and are not extra tab stops');
  assert.equal(staticRow.focusables, 0);

  await maya.reload();
  await maya.getByRole('heading', { level: 1, name: 'Audit House' }).waitFor({ state: 'visible' });
  const mayaTable = maya.getByRole('table', { name: 'Group activity, newest first' });
  await mayaTable.waitFor({ state: 'visible' });
  const mayaTableText = await mayaTable.innerText();
  assert.ok(mayaTableText.includes('Sent an allowance request'), 'requesting member sees their request event');
  assert.ok(mayaTableText.includes('OpenRouter · 20%'));
  assert.equal(mayaTableText.includes(message), false, 'activity does not leak prompt or message content');

  await theo.reload();
  await theo.getByRole('heading', { level: 1, name: 'Audit House' }).waitFor({ state: 'visible' });
  const theoActivity = theo.locator('section[aria-labelledby="activity-title"]');
  const theoTable = theoActivity.getByRole('table', { name: 'Group activity, newest first' });
  await theoTable.waitFor({ state: 'visible' });
  const theoTableText = await theoTable.innerText();
  assert.equal(theoTableText.toLowerCase().includes('sent an allowance request'), false, 'unrelated member cannot see request activity');
  assert.equal(theoTableText.includes('OpenRouter · 20%'), false, 'unrelated member cannot see request details');
  assert.equal((await theoActivity.innerText()).includes(message), false);
  assert.ok(theoTableText.includes('Created the group'), 'unrelated member still sees shared group events');

  for (const width of [320, 375, 414, 768, 900, 1280]) {
    await owner.setViewportSize({ width, height: 900 });
    await owner.waitForTimeout(60);
    await assertNoOverflow(owner, width, 'group activity table');
    assert.equal(await owner.getByRole('table', { name: 'Group activity, newest first' }).count(), 1, `table stays accessible at ${width}px`);
    assert.equal(await owner.locator('.activity-table thead th').count(), 4);
    const layout = await owner.evaluate(() => {
      const tableElement = document.querySelector('.activity-table') as HTMLElement;
      const cell = document.querySelector('.activity-table tbody td') as HTMLElement;
      const row = document.querySelector('.activity-table tbody tr') as HTMLElement;
      return {
        tableDisplay: getComputedStyle(tableElement).display,
        cellDisplay: getComputedStyle(cell).display,
        rowDisplay: getComputedStyle(row).display,
        cellLabel: getComputedStyle(cell, '::before').content,
        cellDataLabel: cell.getAttribute('data-label'),
      };
    });
    if (width <= 819) {
      assert.notEqual(layout.tableDisplay, 'table', `mobile activity table switches to stacked rows at ${width}px`);
      assert.equal(layout.cellDisplay, 'grid');
      assert.equal(layout.rowDisplay, 'block');
      assert.ok(layout.cellLabel.includes('Time'), 'mobile cells show their data label');
      assert.equal(layout.cellDataLabel, 'Time');
    } else {
      assert.equal(layout.tableDisplay, 'table', `desktop activity table uses table layout at ${width}px`);
    }
  }

  await owner.setViewportSize({ width: 1280, height: 900 });
  const groupPattern = new RegExp(`/api/groups/${groupId}$`);
  const emptyActivityHandler = async (route: Route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { activity: unknown[] };
    body.activity = [];
    await route.fulfill({ response, json: body });
  };
  await owner.route(groupPattern, emptyActivityHandler);
  await owner.reload();
  await owner.getByRole('heading', { level: 1, name: 'Audit House' }).waitFor({ state: 'visible' });
  const emptySection = owner.locator('section[aria-labelledby="activity-title"]');
  await emptySection.getByText('Nothing has happened in this group yet.').waitFor({ state: 'visible' });
  assert.equal(await emptySection.getByRole('table').count(), 0, 'empty state renders no empty table');
  await owner.unroute(groupPattern, emptyActivityHandler);
  await assertFlatSurfaces(owner, 'section[aria-labelledby="activity-title"] .empty-note', 'activity empty state', 1);

  assert.deepEqual(ownerErrors, []);
  assert.deepEqual(mayaErrors, []);
  assert.deepEqual(theoErrors, []);
  await ownerContext.close();
  await mayaContext.close();
  await theoContext.close();
});

test('member roster row keeps clear hierarchy, responsive wrapping, named focusable actions, and 44px targets', async () => {
  const ownerContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const owner = await ownerContext.newPage();
  const ownerErrors = collectPageErrors(owner, 'roster-owner');
  await devSignIn(owner, { email: 'roster.owner@example.test', name: 'Roster Owner' });
  const groupId = await createGroup(owner, 'Roster House');
  const longName = 'Alexandria Cassandra Montgomery-Wellington';
  const longEmail = 'long.member.name.with.many.parts@example.test';
  const invitePath = await createInvite(owner, longEmail);

  const memberContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const member = await memberContext.newPage();
  const memberErrors = collectPageErrors(member, 'roster-member');
  await devSignIn(member, { email: longEmail, name: longName });
  await member.goto(`${server.baseUrl}${invitePath}`);
  await member.getByRole('heading', { name: 'Join Roster House' }).waitFor({ state: 'visible' });
  const acceptanceText = (await member.locator('.auth-panel .form-panel').innerText()).replace(/\s+/g, ' ');
  assert.ok(
    acceptanceText.includes(
      'Accepting adds you to Roster House. Group members can see each other’s names and group activity. Requests are visible only to the current members who sent or received them. Allowance sharing stays off in Family Gateway until a provider-supported member-sharing mechanism is verified.',
    ),
    `invite acceptance copy must limit request visibility to sender and recipient: ${acceptanceText}`,
  );
  assert.equal(
    acceptanceText.includes('members can see each other’s names and requests'),
    false,
    'invite copy must not claim all members can see each other’s requests',
  );
  await member.getByRole('button', { name: 'Join Roster House', exact: true }).click();
  await member.waitForURL(new RegExp(`/app/groups/${groupId}$`));
  await member.getByRole('heading', { level: 1, name: 'Roster House' }).waitFor({ state: 'visible' });

  await owner.goto(`${server.baseUrl}/app/groups/${groupId}`);
  await owner.getByRole('heading', { level: 1, name: 'Roster House' }).waitFor({ state: 'visible' });
  const expectedAvatar = await owner.evaluate(() => {
    const probe = document.createElement('div');
    document.body.appendChild(probe);
    probe.style.backgroundColor = 'var(--color-accent-soft)';
    probe.style.color = 'var(--color-accent-strong)';
    const style = getComputedStyle(probe);
    const result = { background: style.backgroundColor, color: style.color };
    probe.remove();
    return result;
  });

  const readRoster = async (page: Page) =>
    page.evaluate(() => {
      const section = document.querySelector('section[aria-labelledby="members-title"]') as HTMLElement;
      const ledger = section.querySelector('.ledger') as HTMLElement;
      const ledgerStyle = getComputedStyle(ledger);
      const rect = (element: Element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
      };
      const rows = Array.from(section.querySelectorAll('.member-row')).map((row) => {
        const avatar = row.querySelector('.avatar-tile') as HTMLElement;
        const nameLine = row.querySelector('.member-row__name-line') as HTMLElement;
        const name = row.querySelector('.member-row__name') as HTMLElement;
        const you = row.querySelector('.member-row__you') as HTMLElement | null;
        const identity = row.querySelector('.member-row__identity') as HTMLElement;
        const email = row.querySelector('.member-row__email') as HTMLElement;
        const meta = row.querySelector('.member-row__meta') as HTMLElement;
        const badge = meta.querySelector('[data-slot="badge"]') as HTMLElement;
        const joined = row.querySelector('.member-row__joined') as HTMLElement;
        const action = row.querySelector('.member-row__action') as HTMLElement | null;
        const rowStyle = getComputedStyle(row);
        const avatarStyle = getComputedStyle(avatar);
        const nameStyle = getComputedStyle(name);
        const emailStyle = getComputedStyle(email);
        const rowRect = rect(row);
        const rowStyleValue = getComputedStyle(row);
        const contentRight =
          rowRect.right - parseFloat(rowStyleValue.borderRightWidth) - parseFloat(rowStyleValue.paddingRight);
        return {
          name: name.innerText.trim(),
          you: you?.innerText.trim() ?? null,
          email: email.innerText.trim(),
          badge: badge.innerText.trim(),
          joined: joined.innerText.trim(),
          ordering: {
            nameLine: rect(nameLine),
            identity: rect(identity),
            email: rect(email),
            meta: rect(meta),
            badge: rect(badge),
            joined: rect(joined),
            avatar: rect(avatar),
            row: rowRect,
          },
          contentRight,
          rowBackground: rowStyle.backgroundColor,
          rowTabIndex: (row as HTMLElement).tabIndex,
          avatarBackground: avatarStyle.backgroundColor,
          avatarColor: avatarStyle.color,
          avatarRadius: parseFloat(avatarStyle.borderTopLeftRadius),
          nameLineHeight: parseFloat(nameStyle.lineHeight),
          emailLineHeight: parseFloat(emailStyle.lineHeight),
          nameScrollWidth: name.scrollWidth,
          nameClientWidth: name.clientWidth,
          emailScrollWidth: email.scrollWidth,
          emailClientWidth: email.clientWidth,
          actionLabel: action?.getAttribute('aria-label') ?? null,
          actionFocusable: action ? action.tabIndex >= 0 : false,
        };
      });
      return {
        ledger: {
          background: ledgerStyle.backgroundColor,
          borderWidth: parseFloat(ledgerStyle.borderTopWidth),
          borderStyle: ledgerStyle.borderTopStyle,
          radius: parseFloat(ledgerStyle.borderTopLeftRadius),
        },
        rows,
      };
    });

  const desktopRoster = await readRoster(owner);
  assert.notEqual(desktopRoster.ledger.background, 'rgba(0, 0, 0, 0)', 'roster keeps a white surface');
  assert.equal(desktopRoster.ledger.borderWidth, 1, 'roster keeps its 1px outline');
  assert.equal(desktopRoster.ledger.borderStyle, 'solid');
  assert.equal(desktopRoster.ledger.radius, 4, 'roster keeps 4px corners');
  assert.equal(desktopRoster.rows.length, 2);
  const ownerRow = desktopRoster.rows.find((row) => row.name === 'Roster Owner');
  const memberRow = desktopRoster.rows.find((row) => row.name === longName);
  assert.ok(ownerRow);
  assert.ok(memberRow);
  assert.equal(ownerRow.you, '(you)', 'current viewer has quiet (you) marker');
  assert.equal(ownerRow.badge, 'Owner', 'owner row shows quiet Owner badge');
  assert.equal(memberRow.you, null, 'other members do not have the (you) marker');
  assert.equal(memberRow.badge, 'Member');
  assert.match(ownerRow.joined, /^Joined [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} UTC$/);
  assert.match(memberRow.joined, /^Joined [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} UTC$/);
  for (const row of desktopRoster.rows) {
    assert.notEqual(row.rowBackground, 'rgba(0, 0, 0, 0)', 'roster row sits on white');
    assert.equal(row.avatarBackground, expectedAvatar.background, 'avatar keeps the blue-tinted background');
    assert.equal(row.avatarColor, expectedAvatar.color, 'avatar keeps the blue initial colour');
    assert.equal(row.avatarRadius, 4);
    assert.ok(row.ordering.email.top >= row.ordering.nameLine.bottom - 0.5, `${row.name} email is directly below the name`);
    assert.ok(row.ordering.email.top - row.ordering.nameLine.bottom <= 8, `${row.name} email spacing stays compact`);
    assert.ok(row.ordering.meta.left >= row.ordering.identity.right - 0.5, `${row.name} role and date sit on the right on desktop`);
    assert.ok(row.ordering.badge.bottom <= row.ordering.joined.top + 0.5, `${row.name} badge sits above the joined date`);
    assert.equal(row.rowTabIndex, -1, 'roster row itself is not a tab stop');
  }
  assert.equal(ownerRow.actionLabel, null, 'owner row has no remove action');
  assert.equal(memberRow.actionLabel, `Remove ${longName} from Roster House`);
  assert.equal(memberRow.actionFocusable, true, 'existing remove action remains keyboard focusable');

  const removeButton = owner.getByRole('button', { name: `Remove ${longName} from Roster House` });
  const removeBox = await removeButton.boundingBox();
  assert.ok(removeBox && removeBox.width >= 44 && removeBox.height >= 44, 'member remove action meets 44px touch target');

  let focusedRemove = false;
  for (let attempt = 0; attempt < 60 && !focusedRemove; attempt += 1) {
    await owner.keyboard.press('Tab');
    focusedRemove = await owner.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      return Boolean(active && active.classList.contains('member-row__action'));
    });
  }
  assert.ok(focusedRemove, 'member remove action is reachable by keyboard');
  const removeFocus = await owner.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    const style = getComputedStyle(active);
    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: parseFloat(style.outlineWidth),
      ariaLabel: active.getAttribute('aria-label'),
    };
  });
  assert.notEqual(removeFocus.outlineStyle, 'none', 'member remove action shows a visible focus outline');
  assert.ok(removeFocus.outlineWidth >= 2, 'member remove action focus outline is visible');
  assert.equal(removeFocus.ariaLabel, `Remove ${longName} from Roster House`);

  for (const width of [320, 375, 414, 640]) {
    await owner.setViewportSize({ width, height: 900 });
    await owner.waitForTimeout(60);
    await assertNoOverflow(owner, width, 'member roster');
    const mobileRoster = await readRoster(owner);
    const longMemberRow = mobileRoster.rows.find((row) => row.name === longName);
    assert.ok(longMemberRow, `long-name member row exists at ${width}px`);
    assert.ok(longMemberRow.ordering.meta.top >= longMemberRow.ordering.email.bottom - 0.5, `role/date move below email at ${width}px`);
    assert.ok(
      Math.abs(longMemberRow.ordering.meta.left - longMemberRow.ordering.email.left) <= 1,
      `role/date align under the email at ${width}px`,
    );
    assert.ok(longMemberRow.ordering.email.right <= longMemberRow.contentRight + 0.5, `email wraps inside the row at ${width}px`);
    assert.ok(longMemberRow.ordering.nameLine.right <= longMemberRow.contentRight + 0.5, `name wraps inside the row at ${width}px`);
    assert.ok(longMemberRow.nameScrollWidth <= longMemberRow.nameClientWidth + 1, `name does not overflow at ${width}px`);
    assert.ok(longMemberRow.emailScrollWidth <= longMemberRow.emailClientWidth + 1, `email does not overflow at ${width}px`);
    if (width === 320) {
      assert.ok(
        longMemberRow.ordering.nameLine.height > longMemberRow.nameLineHeight,
        'the long member name wraps on a narrow screen instead of clipping or hovering out',
      );
      assert.ok(
        longMemberRow.ordering.email.height > longMemberRow.emailLineHeight,
        'the long member email wraps on a narrow screen',
      );
    }
  }

  await member.reload();
  await member.getByRole('heading', { level: 1, name: 'Roster House' }).waitFor({ state: 'visible' });
  const memberView = await readRoster(member);
  const ownRow = memberView.rows.find((row) => row.name === longName);
  const otherRow = memberView.rows.find((row) => row.name === 'Roster Owner');
  assert.equal(ownRow?.you, '(you)', 'signed-in member sees (you) on their own row');
  assert.equal(otherRow?.you, null);
  assert.equal(ownRow?.actionLabel, null, 'non-owner members have no remove action');

  assert.deepEqual(ownerErrors, []);
  assert.deepEqual(memberErrors, []);
  await ownerContext.close();
  await memberContext.close();
});
