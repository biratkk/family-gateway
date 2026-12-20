import type { Db } from '../db/app-db.ts';
import { rowOrder } from '../db/app-db.ts';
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

export async function notify(
  db: Db,
  input: { userId: string; kind: string; title: string; body: string; link?: string | null; at: string },
): Promise<void> {
  await db.run(
    'INSERT INTO notifications (id, user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [newId('ntf'), input.userId, input.kind, input.title, input.body, input.link ?? null, input.at],
  );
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

export async function listNotifications(db: Db, userId: string, limit = 50): Promise<NotificationRecord[]> {
  const rows = await db.all<NotificationRow>(
    `SELECT id, kind, title, body, link, read_at, created_at FROM notifications
     WHERE user_id = ? ORDER BY created_at DESC, ${rowOrder(db, 'notifications')} DESC LIMIT ?`,
    [userId, limit],
  );
  return rows.map(toRecord);
}

export async function countUnreadNotifications(db: Db, userId: string): Promise<number> {
  const row = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL',
    [userId],
  );
  return row?.n ?? 0;
}

export async function markNotificationRead(
  db: Db,
  userId: string,
  notificationId: string,
  at: string,
): Promise<boolean> {
  const result = await db.run(
    'UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL',
    [at, notificationId, userId],
  );
  const exists = await db.get('SELECT 1 AS ok FROM notifications WHERE id = ? AND user_id = ?', [
    notificationId,
    userId,
  ]);
  return Boolean(exists) && result.changes >= 0;
}

export async function markAllNotificationsRead(db: Db, userId: string, at: string): Promise<number> {
  const result = await db.run(
    'UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL',
    [at, userId],
  );
  return result.changes;
}
