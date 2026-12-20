import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeLogUrl } from '../../src/lib/logging.ts';

test('request log URLs redact invite tokens and query strings', () => {
  assert.equal(sanitizeLogUrl('/invite/secret-token-123?returnTo=%2Fapp'), '/invite/[redacted]?[redacted]');
  assert.equal(sanitizeLogUrl('/invite/secret-token-123'), '/invite/[redacted]');
  assert.equal(sanitizeLogUrl('/api/invitations/secret-token-456'), '/api/invitations/[redacted]');
  assert.equal(sanitizeLogUrl('/api/invitations/secret-token-456/accept'), '/api/invitations/[redacted]/accept');
  assert.equal(sanitizeLogUrl('/auth/callback?code=secret-code&state=secret-state'), '/auth/callback?[redacted]');
  assert.equal(sanitizeLogUrl('/api/session?token=secret'), '/api/session?[redacted]');
  assert.equal(sanitizeLogUrl('/app/groups/grp_123'), '/app/groups/grp_123');
  assert.equal(sanitizeLogUrl(''), '/');
  assert.equal(sanitizeLogUrl('http://[bad'), '[unparseable-url]');
});
