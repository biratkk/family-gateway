import { ApiError } from './api.ts';
import type { SessionResponse, SessionUser } from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidSession(): ApiError {
  return new ApiError(
    502,
    'invalid_session_response',
    'Family Gateway returned an unexpected session response. Try again.',
  );
}

function parseUser(value: unknown): SessionUser | null {
  if (value === null) return null;
  if (!isRecord(value)) throw invalidSession();
  const { id, email, name, avatarUrl } = value;
  if (
    typeof id !== 'string' ||
    typeof email !== 'string' ||
    typeof name !== 'string' ||
    (avatarUrl !== null && typeof avatarUrl !== 'string')
  ) {
    throw invalidSession();
  }
  return { id, email, name, avatarUrl };
}

export function parseSessionResponse(payload: unknown): SessionResponse {
  if (!isRecord(payload)) throw invalidSession();
  const { authenticated, user, csrfToken, auth } = payload;
  if (
    typeof authenticated !== 'boolean' ||
    (csrfToken !== null && typeof csrfToken !== 'string') ||
    !isRecord(auth) ||
    typeof auth.google !== 'boolean' ||
    typeof auth.devMode !== 'boolean'
  ) {
    throw invalidSession();
  }
  const parsedUser = parseUser(user);
  if (authenticated && !parsedUser) throw invalidSession();
  return {
    authenticated,
    user: parsedUser,
    csrfToken,
    auth: { google: auth.google, devMode: auth.devMode },
  };
}
