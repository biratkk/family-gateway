import type { Db } from '../db/index.ts';
import { newId } from '../lib/crypto.ts';

export interface NotificationRecord {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export function notify(
  db: Db,
  input: { userId: string; kind: string; title: string; body: string; link?: string | null; at: string },
): void {
  db.prepare(
    'INSERT INTO notifications (id, user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(newId('ntf'), input.userId, input.kind, input.title, input.body, input.link ?? null, input.at);
}

function toRecord(row: NotificationRow): NotificationRecord {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    link: row.link,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

export function listNotifications(db: Db, userId: string, limit = 50): NotificationRecord[] {
  const rows = db
    .prepare(
      `SELECT id, kind, title, body, link, read_at, created_at FROM notifications
       WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(userId, limit) as unknown as NotificationRow[];
  return rows.map(toRecord);
}

export function countUnreadNotifications(db: Db, userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL')
    .get(userId) as { n: number };
  return row.n;
}

export function markNotificationRead(db: Db, userId: string, notificationId: string, at: string): boolean {
  const result = db
    .prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL')
    .run(at, notificationId, userId);
  const exists = db.prepare('SELECT 1 AS ok FROM notifications WHERE id = ? AND user_id = ?').get(notificationId, userId);
  return Boolean(exists) && result.changes >= 0;
}

export function markAllNotificationsRead(db: Db, userId: string, at: string): number {
  const result = db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(at, userId);
  return Number(result.changes);
}
