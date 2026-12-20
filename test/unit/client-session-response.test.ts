import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError } from '../../client/src/lib/api.ts';
import { parseSessionResponse } from '../../client/src/lib/session-response.ts';

const VALID = {
  authenticated: false,
  user: null,
  csrfToken: null,
  auth: { google: true, devMode: false },
};

test('session response validation accepts well-formed authenticated and anonymous sessions', () => {
  assert.deepEqual(parseSessionResponse(VALID), VALID);
  const signedIn = {
    authenticated: true,
    user: { id: 'usr_1', email: 'ada@example.test', name: 'Ada', avatarUrl: null },
    csrfToken: 'csrf-token',
    auth: { google: true, devMode: false },
  };
  assert.deepEqual(parseSessionResponse(signedIn), signedIn);
});

test('session response validation rejects HTML, malformed, and incomplete 200 responses', () => {
  const invalidPayloads: unknown[] = [
    null,
    '<!doctype html><html><body><div id="root"></div></body></html>',
    {},
    { ...VALID, auth: null },
    { ...VALID, auth: { google: 'yes', devMode: false } },
    { ...VALID, authenticated: 'false' },
    { ...VALID, user: { id: 'usr_1' } },
    { ...VALID, authenticated: true, user: null },
    { ...VALID, csrfToken: 123 },
  ];
  for (const payload of invalidPayloads) {
    assert.throws(
      () => parseSessionResponse(payload),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === 'invalid_session_response' &&
        /unexpected session response/i.test(error.message),
      JSON.stringify(payload),
    );
  }
});
