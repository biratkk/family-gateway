import type { Db } from '../db/index.ts';
import { randomToken, sha256Hex } from '../lib/crypto.ts';
import type { Clock } from '../lib/time.ts';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export interface SessionContext {
  sessionId: string;
  csrfToken: string;
  expiresAt: string;
  user: SessionUser;
}

interface SessionRow {
  id: string;
  csrf_token: string;
  expires_at: string;
  last_seen_at: string;
  user_id: string;
  email: string;
  name: string;
  avatar_url: string | null;
}

export interface CreatedSession {
  token: string;
  session: SessionContext;
}

export function createSession(db: Db, userId: string, clock: Clock, ttlHours: number): CreatedSession {
  const token = randomToken(32);
  const sessionId = sha256Hex(token);
  const csrfToken = randomToken(24);
  const now = clock.now();
  const expiresAt = new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString();
  db.prepare(
    'INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(sessionId, userId, csrfToken, now.toISOString(), expiresAt, now.toISOString());
  const user = db.prepare('SELECT id, email, name, avatar_url FROM users WHERE id = ?').get(userId) as
    | { id: string; email: string; name: string; avatar_url: string | null }
    | undefined;
  if (!user) throw new Error('Session user not found.');
  return {
    token,
    session: {
      sessionId,
      csrfToken,
      expiresAt,
      user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatar_url },
    },
  };
}

export function getSession(db: Db, token: string | undefined, clock: Clock): SessionContext | null {
  if (!token) return null;
  const sessionId = sha256Hex(token);
  const row = db
    .prepare(
      `SELECT s.id, s.csrf_token, s.expires_at, s.last_seen_at, u.id AS user_id, u.email, u.name, u.avatar_url
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`,
    )
    .get(sessionId) as SessionRow | undefined;
  if (!row) return null;
  const now = clock.now();
  if (Date.parse(row.expires_at) <= now.getTime()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
    return null;
  }
  if (now.getTime() - Date.parse(row.last_seen_at) > 5 * 60 * 1000) {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now.toISOString(), sessionId);
  }
  return {
    sessionId: row.id,
    csrfToken: row.csrf_token,
    expiresAt: row.expires_at,
    user: { id: row.user_id, email: row.email, name: row.name, avatarUrl: row.avatar_url },
  };
}

export function destroySession(db: Db, token: string | undefined): void {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sha256Hex(token));
}

export function purgeExpiredSessions(db: Db, clock: Clock): void {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(clock.now().toISOString());
}
