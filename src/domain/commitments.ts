import type { Db } from '../db/index.ts';

export interface ReleasedCommitments {
  canceledRequests: number;
  revokedShares: number;
}

export function releaseMemberCommitments(db: Db, groupId: string, userId: string, at: string): ReleasedCommitments {
  const canceled = db
    .prepare(
      `UPDATE requests SET status = 'canceled', decided_at = ?, decided_by = NULL
       WHERE group_id = ? AND status = 'pending' AND (requester_id = ? OR recipient_id = ?)`,
    )
    .run(at, groupId, userId, userId);
  const revoked = db
    .prepare(
      `UPDATE shares SET status = 'revoked', updated_at = ?
       WHERE group_id = ? AND status = 'active' AND (requester_id = ? OR recipient_id = ?)`,
    )
    .run(at, groupId, userId, userId);
  return { canceledRequests: Number(canceled.changes), revokedShares: Number(revoked.changes) };
}
