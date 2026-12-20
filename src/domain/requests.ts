import type { AppContext } from '../context.ts';
import { inImmediateTransaction, type Db } from '../db/index.ts';
import { newId } from '../lib/crypto.ts';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors.ts';
import { weekWindow, type Clock } from '../lib/time.ts';
import { optionalTrimmedString, requireIntegerInRange, requireTrimmedString } from '../lib/validate.ts';
import { recordAudit } from './audit.ts';
import { requireMember } from './groups.ts';
import { notify } from './notifications.ts';
import { isProviderId, providerInfo, type ProviderId } from './providers.ts';

export type RequestStatus = 'pending' | 'approved' | 'declined' | 'canceled' | 'expired';

export interface RequestSummary {
  id: string;
  groupId: string;
  requesterId: string;
  requesterName: string;
  recipientId: string;
  recipientName: string;
  provider: ProviderId;
  providerName: string;
  percent: number;
  totalAllowanceUnits: number;
  requestedUnits: number;
  windowStart: string;
  windowEnd: string;
  status: RequestStatus;
  message: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  expiredAt: string | null;
}

interface RequestRow {
  id: string;
  group_id: string;
  requester_id: string;
  requester_name: string;
  recipient_id: string;
  recipient_name: string;
  provider: ProviderId;
  percent: number;
  total_allowance_units: number;
  requested_units: number;
  window_start: string;
  window_end: string;
  status: RequestStatus;
  message: string | null;
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  expired_at: string | null;
}

const REQUEST_SELECT = `
  SELECT r.id, r.group_id, r.requester_id, ru.name AS requester_name,
         r.recipient_id, cu.name AS recipient_name, r.provider, r.percent,
         r.total_allowance_units, r.requested_units, r.window_start, r.window_end,
         r.status, r.message, r.created_at, r.decided_at, r.decided_by, r.expired_at
  FROM requests r
  JOIN users ru ON ru.id = r.requester_id
  JOIN users cu ON cu.id = r.recipient_id
`;

function toSummary(row: RequestRow): RequestSummary {
  return {
    id: row.id,
    groupId: row.group_id,
    requesterId: row.requester_id,
    requesterName: row.requester_name,
    recipientId: row.recipient_id,
    recipientName: row.recipient_name,
    provider: row.provider,
    providerName: providerInfo(row.provider).name,
    percent: row.percent,
    totalAllowanceUnits: row.total_allowance_units,
    requestedUnits: row.requested_units,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    status: row.status,
    message: row.message,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    expiredAt: row.expired_at,
  };
}

function readRequest(db: Db, requestId: string): RequestRow | undefined {
  return db.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).get(requestId) as RequestRow | undefined;
}

export function calculateRequestedUnits(totalAllowanceUnits: number, percent: number): number {
  if (!Number.isInteger(totalAllowanceUnits) || totalAllowanceUnits <= 0) return 0;
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) return 0;
  return Math.floor((totalAllowanceUnits * percent) / 100);
}

export function expireStaleRequests(db: Db, now: Date): number {
  const nowIso = now.toISOString();
  const stale = db
    .prepare("SELECT id, group_id, requester_id, recipient_id, provider FROM requests WHERE status = 'pending' AND window_end <= ?")
    .all(nowIso) as unknown as Array<{
    id: string;
    group_id: string;
    requester_id: string;
    recipient_id: string;
    provider: ProviderId;
  }>;
  if (stale.length === 0) return 0;
  return inImmediateTransaction(db, () => {
    for (const request of stale) {
      const updated = db
        .prepare(
          "UPDATE requests SET status = 'expired', expired_at = ? WHERE id = ? AND status = 'pending'",
        )
        .run(nowIso, request.id);
      if (Number(updated.changes) === 0) continue;
      recordAudit(db, {
        groupId: request.group_id,
        actorId: null,
        action: 'request.expired',
        subjectType: 'request',
        subjectId: request.id,
        metadata: { provider: request.provider },
        at: nowIso,
      });
      notify(db, {
        userId: request.requester_id,
        kind: 'request.expired',
        title: 'Your request expired',
        body: 'The usage window ended before the recipient answered. Send a new request for the current window if you still need usage.',
        link: `/app/groups/${request.group_id}`,
        at: nowIso,
      });
      notify(db, {
        userId: request.recipient_id,
        kind: 'request.expired',
        title: 'A request expired unanswered',
        body: 'The usage window ended, so the pending request expired without changing any balance.',
        link: `/app/groups/${request.group_id}`,
        at: nowIso,
      });
    }
    return stale.length;
  });
}

function sharingUnsupportedError(provider: ProviderId): AppError {
  const info = providerInfo(provider);
  return new AppError(
    409,
    'sharing_unsupported',
    `${info.name} has not been verified as supporting allowance sharing between Family Gateway members. ` +
      `${info.sharing.reason} Nothing was sent, and no balance changed.`,
  );
}

export function createRequest(
  ctx: AppContext,
  groupId: string,
  requesterId: string,
  input: { recipientId?: unknown; provider?: unknown; percent?: unknown; message?: unknown },
): RequestSummary {
  requireMember(ctx.db, groupId, requesterId);
  const recipientId = requireTrimmedString(input.recipientId, 'Recipient', 1, 80);
  if (!isProviderId(input.provider)) throw badRequest('unknown_provider', 'Choose Anthropic, OpenAI, or OpenRouter.');
  const provider = input.provider;
  const percent = requireIntegerInRange(input.percent, 'Percentage', 1, 100);
  const message = optionalTrimmedString(input.message, 'Message', 240);
  if (recipientId === requesterId) throw badRequest('self_request', 'You cannot request allowance from yourself.');
  requireMember(ctx.db, groupId, recipientId);

  const recipient = ctx.db.prepare('SELECT id, name FROM users WHERE id = ?').get(recipientId) as
    | { id: string; name: string }
    | undefined;
  if (!recipient) throw notFound('That person is not in this group.');

  const info = providerInfo(provider);
  if (info.sharing.capability !== 'supported') {
    throw sharingUnsupportedError(provider);
  }

  const connection = ctx.db
    .prepare(
      `SELECT id, sharing_capability FROM provider_connections
       WHERE user_id = ? AND provider = ? AND status = 'active'
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(recipientId, provider) as { id: string; sharing_capability: string } | undefined;
  if (!connection) {
    throw conflict(
      'no_eligible_connection',
      `${recipient.name} has not connected an active ${info.name} key to Family Gateway, so there is no allowance to request. Nothing was sent.`,
    );
  }
  if (connection.sharing_capability !== 'supported') {
    throw sharingUnsupportedError(provider);
  }

  const now = ctx.clock.now();
  expireStaleRequests(ctx.db, now);
  const window = weekWindow(now);
  const allowance = ctx.db
    .prepare('SELECT total_units FROM gateway_allowances WHERE connection_id = ? AND window_start = ?')
    .get(connection.id, window.start) as { total_units: number } | undefined;
  if (!allowance || allowance.total_units <= 0) {
    throw conflict(
      'allowance_unknown',
      `There is no confirmed gateway limit for ${recipient.name}’s ${info.name} connection in this usage window, so the amount to request cannot be calculated.`,
    );
  }
  const requestedUnits = calculateRequestedUnits(allowance.total_units, percent);
  if (requestedUnits <= 0) {
    throw badRequest('invalid_amount', 'That percentage works out to less than one unit of usage. Choose a larger percentage.');
  }

  const nowIso = now.toISOString();
  return inImmediateTransaction(ctx.db, () => {
    const duplicate = ctx.db
      .prepare(
        `SELECT id FROM requests
         WHERE group_id = ? AND requester_id = ? AND recipient_id = ? AND provider = ? AND window_start = ?
           AND status = 'pending'`,
      )
      .get(groupId, requesterId, recipientId, provider, window.start);
    if (duplicate) {
      throw conflict('request_pending', 'You already have a pending request to that member for this provider and window.');
    }
    const id = newId('req');
    ctx.db
      .prepare(
        `INSERT INTO requests (id, group_id, requester_id, recipient_id, recipient_connection_id, provider, percent,
          total_allowance_units, requested_units, window_start, window_end, status, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        id,
        groupId,
        requesterId,
        recipientId,
        connection.id,
        provider,
        percent,
        allowance.total_units,
        requestedUnits,
        window.start,
        window.end,
        message,
        nowIso,
      );
    const requester = ctx.db.prepare('SELECT name FROM users WHERE id = ?').get(requesterId) as { name: string };
    recordAudit(ctx.db, {
      groupId,
      actorId: requesterId,
      action: 'request.created',
      subjectType: 'request',
      subjectId: id,
      metadata: { provider, percent },
      at: nowIso,
    });
    notify(ctx.db, {
      userId: recipientId,
      kind: 'request.created',
      title: `${requester.name} requested ${percent}% of your ${info.name} allowance`,
      body: 'Open the group to review the request. Nothing changes until you approve it.',
      link: `/app/groups/${groupId}`,
      at: nowIso,
    });
    return toSummary(readRequest(ctx.db, id)!);
  });
}

export function listGroupRequests(ctx: AppContext, groupId: string, userId: string): RequestSummary[] {
  requireMember(ctx.db, groupId, userId);
  expireStaleRequests(ctx.db, ctx.clock.now());
  const rows = ctx.db
    .prepare(
      `${REQUEST_SELECT} WHERE r.group_id = ? AND (r.requester_id = ? OR r.recipient_id = ?)
       ORDER BY r.created_at DESC, r.rowid DESC`,
    )
    .all(groupId, userId, userId) as unknown as RequestRow[];
  return rows.map(toSummary);
}

export function listRequestsForUser(ctx: AppContext, userId: string): RequestSummary[] {
  expireStaleRequests(ctx.db, ctx.clock.now());
  const rows = ctx.db
    .prepare(
      `${REQUEST_SELECT}
       JOIN memberships m ON m.group_id = r.group_id AND m.user_id = ?
       WHERE r.requester_id = ? OR r.recipient_id = ?
       ORDER BY r.created_at DESC, r.rowid DESC`,
    )
    .all(userId, userId, userId) as unknown as RequestRow[];
  return rows.map(toSummary);
}

function decide(
  ctx: AppContext,
  groupId: string,
  requestId: string,
  actorId: string,
  action: 'canceled' | 'declined',
): RequestSummary {
  requireMember(ctx.db, groupId, actorId);
  const now = ctx.clock.now();
  expireStaleRequests(ctx.db, now);
  const nowIso = now.toISOString();
  return inImmediateTransaction(ctx.db, () => {
    const row = readRequest(ctx.db, requestId);
    if (!row || row.group_id !== groupId) throw notFound('That request does not exist in this group.');
    if (action === 'canceled' && row.requester_id !== actorId) {
      throw forbidden('Only the member who sent a request can cancel it.');
    }
    if (action === 'declined' && row.recipient_id !== actorId) {
      throw forbidden('Only the recipient can decline a request.');
    }
    if (row.status !== 'pending') {
      throw conflict('request_not_pending', `This request is already ${row.status}.`);
    }
    const updated = ctx.db
      .prepare("UPDATE requests SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending'")
      .run(action, nowIso, actorId, requestId);
    if (Number(updated.changes) === 0) throw conflict('request_not_pending', 'This request is no longer pending.');
    const otherId = action === 'canceled' ? row.recipient_id : row.requester_id;
    const link = `/app/groups/${groupId}`;
    recordAudit(ctx.db, {
      groupId,
      actorId,
      action: `request.${action}`,
      subjectType: 'request',
      subjectId: row.id,
      metadata: { provider: row.provider, percent: row.percent },
      at: nowIso,
    });
    notify(ctx.db, {
      userId: otherId,
      kind: `request.${action}`,
      title: action === 'canceled' ? 'A request was canceled' : 'Your request was declined',
      body:
        action === 'canceled'
          ? 'The requester withdrew their pending request. No balances changed.'
          : 'No allowance was shared and no balances changed. Ask them about a different percentage or provider.',
      link,
      at: nowIso,
    });
    return toSummary(readRequest(ctx.db, requestId)!);
  });
}

export function cancelRequest(ctx: AppContext, groupId: string, requestId: string, actorId: string): RequestSummary {
  return decide(ctx, groupId, requestId, actorId, 'canceled');
}

export function declineRequest(ctx: AppContext, groupId: string, requestId: string, actorId: string): RequestSummary {
  return decide(ctx, groupId, requestId, actorId, 'declined');
}
