import type { Db } from '../db/app-db.ts';

export interface ReleasedCommitments {
  canceledRequests: number;
  revokedShares: number;
}

export async function releaseMemberCommitments(
  db: Db,
  groupId: string,
  userId: string,
  at: string,
): Promise<ReleasedCommitments> {
  const canceled = await db.run(
    `UPDATE requests SET status = 'canceled', decided_at = ?, decided_by = NULL
     WHERE group_id = ? AND status = 'pending' AND (requester_id = ? OR recipient_id = ?)`,
    [at, groupId, userId, userId],
  );
  const revoked = await db.run(
    `UPDATE shares SET status = 'revoked', updated_at = ?
     WHERE group_id = ? AND status = 'active' AND (requester_id = ? OR recipient_id = ?)`,
    [at, groupId, userId, userId],
  );
  return { canceledRequests: canceled.changes, revokedShares: revoked.changes };
}
