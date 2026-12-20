import type { Db } from '../db/index.ts';
import type { Clock } from '../lib/time.ts';
import { newId } from '../lib/crypto.ts';
import type { OidcIdentity } from './oidc.ts';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  createdAt: string;
}

export function upsertOidcUser(db: Db, identity: OidcIdentity, clock: Clock): UserRecord {
  const existing = db
    .prepare('SELECT id, email, name, avatar_url, created_at FROM users WHERE oidc_issuer = ? AND oidc_subject = ?')
    .get(identity.issuer, identity.subject) as
    | { id: string; email: string; name: string; avatar_url: string | null; created_at: string }
    | undefined;
  if (existing) {
    db.prepare('UPDATE users SET email = ?, name = ?, avatar_url = ?, email_verified = 1 WHERE id = ?').run(
      identity.email,
      identity.name,
      identity.avatarUrl,
      existing.id,
    );
    return {
      id: existing.id,
      email: identity.email,
      name: identity.name,
      avatarUrl: identity.avatarUrl,
      createdAt: existing.created_at,
    };
  }
  const id = newId('usr');
  const createdAt = clock.now().toISOString();
  db.prepare(
    `INSERT INTO users (id, oidc_issuer, oidc_subject, email, email_verified, name, avatar_url, created_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
  ).run(id, identity.issuer, identity.subject, identity.email, identity.name, identity.avatarUrl, createdAt);
  return { id, email: identity.email, name: identity.name, avatarUrl: identity.avatarUrl, createdAt };
}
