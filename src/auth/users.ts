import type { Db } from '../db/app-db.ts';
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

export async function upsertOidcUser(db: Db, identity: OidcIdentity, clock: Clock): Promise<UserRecord> {
  return db.transaction(async (tx) => {
    const existing = await tx.get<{ id: string; email: string; name: string; avatar_url: string | null; created_at: string }>(
      'SELECT id, email, name, avatar_url, created_at FROM users WHERE oidc_issuer = ? AND oidc_subject = ?',
      [identity.issuer, identity.subject],
    );
    if (existing) {
      await tx.run(
        'UPDATE users SET email = ?, name = ?, avatar_url = ?, email_verified = 1 WHERE id = ?',
        [identity.email, identity.name, identity.avatarUrl, existing.id],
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
    await tx.run(
      `INSERT INTO users (id, oidc_issuer, oidc_subject, email, email_verified, name, avatar_url, created_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
      [id, identity.issuer, identity.subject, identity.email, identity.name, identity.avatarUrl, createdAt],
    );
    return { id, email: identity.email, name: identity.name, avatarUrl: identity.avatarUrl, createdAt };
  });
}
