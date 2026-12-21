import { DOC_SEARCH_TEXT } from './docs-search-text.ts';

export type DocsNavGroup = 'Start' | 'Connections' | 'Help';

export interface DocPageMeta {
  slug: string;
  path: string;
  title: string;
  navLabel: string;
  summary: string;
  group: DocsNavGroup | null;
  headings: string[];
  keywords: string[];
}

export const DOC_PAGES: DocPageMeta[] = [
  {
    slug: '',
    path: '/docs',
    title: 'Family Gateway docs',
    navLabel: 'Overview',
    summary: 'How to sign in, create a private group, connect providers, and see what Family Gateway honestly supports today.',
    group: null,
    headings: ['Start here', 'What works today', 'Current limits'],
    keywords: [
      'documentation', 'help', 'guide', 'docs', 'overview', 'getting started', 'status', 'sharing',
      'Google', 'groups', 'invites', 'providers', 'PostgreSQL',
      'gated', 'off for now', 'read-only', 'OpenRouter only',
    ],
  },
  {
    slug: 'getting-started',
    path: '/docs/getting-started',
    title: 'Getting started',
    navLabel: 'Getting started',
    summary: 'Set up a Family Gateway account, start a private group, connect a provider key, and know what works today.',
    group: 'Start',
    headings: ['What Family Gateway does', 'Set up your account', 'What does not work yet'],
    keywords: [
      'start', 'setup', 'sign in', 'Google', 'groups', 'provider', 'API key', 'OpenRouter',
      'usage tracking', 'sharing', 'gated', 'works today', '2 to 60', 'seven days', 'encrypted',
      'verify', 'estimate', 'estimated', 'calculated', 'remaining', 'spend', 'limits', 'PostgreSQL', 'request form', 'read-only', 'subscriptions',
    ],
  },
  {
    slug: 'google-sign-in',
    path: '/docs/google-sign-in',
    title: 'Google sign in',
    navLabel: 'Google sign in',
    summary: 'How Google OpenID Connect sign-in works, what Family Gateway asks for, and how sign-out behaves.',
    group: 'Start',
    headings: ['How sign-in works', 'Sign out and switching accounts', 'If sign-in fails'],
    keywords: [
      'Google', 'OpenID Connect', 'OIDC', 'sign in', 'sign-in', 'sign out', 'sign-out',
      'scopes', 'openid email profile', 'session', 'cookie', 'HttpOnly', 'opaque', 'CSRF', 'account',
      'unverified email', 'verified email', 'returnTo', 'state', 'nonce', 'PKCE', 'rate limit',
      'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_ISSUER', 'OIDC_DISCOVERY_URL', 'OIDC_REDIRECT_URI',
      'APP_BASE_URL', '/auth/callback', '<APP_BASE_URL>/auth/callback', 'AUTH_DEV_MODE', 'AUTH_DEV_MODE=true',
      'NODE_ENV=production', 'expired', 'already used',
      'not configured', 'switch account', 'local development',
    ],
  },
  {
    slug: 'groups-and-invites',
    path: '/docs/groups-and-invites',
    title: 'Groups and invites',
    navLabel: 'Groups and invites',
    summary: 'Create a private group, invite people by email, accept an invitation, and manage membership.',
    group: 'Start',
    headings: ['Private by default', 'Create a group', 'Invite someone', 'Accept an invitation', 'Remove members and leave'],
    keywords: [
      'group', 'groups', 'invite', 'invites', 'invitation', 'email', 'owner', 'member', 'members',
      'token', 'single-use', 'expire', 'expired', 'revoke', 'revoked', 'remove', 'leave', 'delete group',
      'join', 'privacy', 'seven days', '2 to 60', 'pending', 'already a member', 'already accepted', 'email mismatch',
      'switch account', 'sign out and switch account', 'activity', 'owner-only', 'private',
    ],
  },
  {
    slug: 'providers',
    path: '/docs/providers',
    title: 'Provider connections',
    navLabel: 'Provider connections',
    summary: 'Connect Anthropic, OpenAI, or OpenRouter API keys, see supported tracking, and understand disconnect behavior.',
    group: 'Connections',
    headings: ['Before you connect', 'What each provider supports', 'Usage tracking on OpenRouter', 'Refresh and disconnect'],
    keywords: [
      'Anthropic', 'OpenAI', 'OpenRouter', 'provider', 'providers', 'API key', 'connect', 'verify',
      'encrypted', 'AES-256-GCM', 'usage tracking', 'limit', 'spend', 'estimated', 'calculated', 'unknown',
      'refresh', 'disconnect', 'shared', 'sharing not supported', 'sharing not verified',
      'OAuth', 'provider sign-in', 'owner-only', 'label', 'key hint', 'rejected', 'unreachable',
      'key endpoint', 'provider-reported limit', 'missing spend',
      'legacy', 'unverified', 'Refresh usage', 'WAL', 'replicas', 'backups', 'filesystem snapshots',
      'physical erasure', 'ciphertext', 'IV', 'tag', 'cleanup', 'best effort',
    ],
  },
  {
    slug: 'sharing',
    path: '/docs/sharing',
    title: 'Sharing availability',
    navLabel: 'Sharing availability',
    summary: 'Allowance sharing is not available today. Family Gateway has no verified provider-supported member-sharing mechanism, and no balance changes.',
    group: 'Connections',
    headings: ['Current status', 'What stays blocked', 'What happens on the group page'],
    keywords: [
      'sharing', 'allowance', 'gated', 'unavailable', 'unsupported', 'sharing_unsupported', '409',
      'request', 'approve', 'approval', 'decline', 'cancel', 'reserve', 'reservation', 'balance',
      'transfer', 'subscription', 'family', 'household', 'pooled login', 'pooled logins', 'fallback',
      'request form', 'notification', 'audit entry', 'read-only', 'sharing readiness', 'share record',
      'gateway limit', 'provider-reported', 'previously stored', 'expire', 'window', 'launch provider',
      'Anthropic', 'OpenAI', 'OpenRouter', 'no request form',
    ],
  },
  {
    slug: 'troubleshooting',
    path: '/docs/troubleshooting',
    title: 'Troubleshooting',
    navLabel: 'Troubleshooting',
    summary: 'Fix common sign-in, invitation, provider key, usage, problems.',
    group: 'Help',
    headings: ['Sign-in problems', 'Invitation problems', 'Provider connection problems', 'Allowance questions'],
    keywords: [
      'troubleshooting', 'error', 'problem', 'fix', 'sign-in failed', 'expired', 'invitation',
      'email mismatch', 'key rejected', 'unreachable', 'refresh failed', 'unknown', 'disabled',
      'PostgreSQL', 'rate limit', '429', 'not usable', 'sharing_unsupported', 'Google', 'sign in',
      'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_ISSUER', 'OIDC_DISCOVERY_URL', 'verified email',
      'wrong account', 'switch account', 'revoked', 'seven days', 'owner', 'Anthropic', 'OpenAI',
      'OpenRouter', 'limit unknown', 'spend unknown', 'missing spend', 'estimated', 'calculated',
      'disconnect', 'physical erasure', '409 sharing_unsupported', 'request form', 'approval',
      'revoked credential', 'charges', 'support', 'operator', 'group owner',
    ],
  },
  {
    slug: 'privacy-and-security',
    path: '/docs/privacy-and-security',
    title: 'Privacy and security',
    navLabel: 'Privacy and security',
    summary: 'How Family Gateway protects sign-in sessions, provider keys, group visibility, and usage records.',
    group: 'Help',
    headings: [
      'Sign-in and sessions',
      'Provider credentials',
      'Group and request visibility',
      'Deployment and retention',
    ],
    keywords: [
      'privacy', 'security', 'encryption', 'AES-256-GCM', 'secrets', 'logs', 'redaction', 'prompts',
      'responses', 'tool results', 'backups', 'retention', 'HTTPS', 'PostgreSQL', 'session', 'CSRF',
      'rate limit', 'key rotation', 'encryption key', 'openid email profile', 'nonce',
      'PKCE', 'HttpOnly', 'SameSite', 'opaque', 'AUTH_DEV_MODE', 'AUTH_DEV_MODE=true',
      'FAMILY_GATEWAY_ENCRYPTION_KEY', 'query strings', 'cookies', 'invite tokens',
      'authorization headers', 'API keys', 'CSRF tokens', 'prompts and responses',
      'ciphertext', 'IV', 'tag', 'WAL', 'replicas', 'snapshots', 'verify-full', 'owner-only',
      'disconnect', 'physical erasure', 'migration',
      'admin console', 'billing reconciliation', 'background job worker', 'operator',
      'system event', 'expiry', 'audit',
    ],
  },
];

export const DOCS_HOME = DOC_PAGES[0];

export const DOC_NAV_GROUPS: Array<{ label: DocsNavGroup; pages: DocPageMeta[] }> = [
  { label: 'Start', pages: DOC_PAGES.filter((page) => page.group === 'Start') },
  { label: 'Connections', pages: DOC_PAGES.filter((page) => page.group === 'Connections') },
  { label: 'Help', pages: DOC_PAGES.filter((page) => page.group === 'Help') },
];

export function getDocPage(pathname: string): DocPageMeta | undefined {
  const normalized = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return DOC_PAGES.find((page) => page.path === normalized);
}

export function getDocNeighbors(page: DocPageMeta | undefined): {
  previous: DocPageMeta | null;
  next: DocPageMeta | null;
} {
  if (!page) return { previous: null, next: null };
  const index = DOC_PAGES.findIndex((item) => item.slug === page.slug);
  return {
    previous: index > 0 ? DOC_PAGES[index - 1] ?? null : null,
    next: index >= 0 && index < DOC_PAGES.length - 1 ? DOC_PAGES[index + 1] ?? null : null,
  };
}

function searchableText(page: DocPageMeta): string {
  return [
    page.title,
    page.navLabel,
    page.summary,
    page.headings.join(' '),
    page.keywords.join(' '),
    (DOC_SEARCH_TEXT[page.path] ?? []).join(' '),
  ].join(' ').toLowerCase();
}

export function searchDocs(query: string): DocPageMeta[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  return DOC_PAGES.filter((page) => {
    const haystack = searchableText(page);
    return terms.every((term) => haystack.includes(term));
  });
}
