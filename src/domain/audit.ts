import type { Db } from '../db/app-db.ts';
import { rowOrder } from '../db/app-db.ts';
import { newId } from '../lib/crypto.ts';

export interface NewAuditEntry {
  groupId?: string | null;
  actorId?: string | null;
  action: string;
  subjectType?: string | null;
  subjectId?: string | null;
  metadata?: Record<string, unknown>;
  at: string;
}

export async function recordAudit(db: Db, entry: NewAuditEntry): Promise<void> {
  await db.run(
    `INSERT INTO audit_events (id, group_id, actor_id, action, subject_type, subject_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId('aud'),
      entry.groupId ?? null,
      entry.actorId ?? null,
      entry.action,
      entry.subjectType ?? null,
      entry.subjectId ?? null,
      entry.metadata ? JSON.stringify(entry.metadata) : null,
      entry.at,
    ],
  );
}

export interface AuditRecord {
  id: string;
  action: string;
  actorId: string | null;
  actorName: string | null;
  subjectType: string | null;
  subjectId: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
}

interface AuditRow {
  id: string;
  action: string;
  actor_id: string | null;
  actor_name: string | null;
  subject_type: string | null;
  subject_id: string | null;
  metadata_json: string | null;
  created_at: string;
}

export async function listGroupActivity(
  db: Db,
  groupId: string,
  viewerId: string,
  limit = 100,
): Promise<AuditRecord[]> {
  const rows = await db.all<AuditRow>(
    `SELECT a.id, a.action, a.actor_id, u.name AS actor_name, a.subject_type, a.subject_id, a.metadata_json, a.created_at
     FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id
     WHERE a.group_id = ? AND a.action NOT LIKE 'invitation.%'
       AND (
         (a.action NOT LIKE 'request.%' AND a.action NOT LIKE 'share.%')
         OR EXISTS (
           SELECT 1 FROM requests r
           WHERE a.action LIKE 'request.%' AND r.id = a.subject_id
             AND (r.requester_id = ? OR r.recipient_id = ?)
         )
         OR EXISTS (
           SELECT 1 FROM shares s
           WHERE a.action LIKE 'share.%' AND s.id = a.subject_id
             AND (s.requester_id = ? OR s.recipient_id = ?)
         )
       )
     ORDER BY a.created_at DESC, ${rowOrder(db, 'a')} DESC
     LIMIT ?`,
    [groupId, viewerId, viewerId, viewerId, viewerId, limit],
  );
  return rows.map((row) => ({
    id: row.id,
    action: row.action,
    actorId: row.actor_id,
    actorName: row.actor_name,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    metadata: row.metadata_json ? (JSON.parse(row.metadata_json) as Record<string, unknown>) : null,
    createdAt: row.created_at,
  }));
}
