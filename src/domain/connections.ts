import type { AppContext } from '../context.ts';
import type { Db } from '../db/app-db.ts';
import { rowOrder } from '../db/app-db.ts';
import { decryptSecret, encryptSecret, maskSecret, newId } from '../lib/crypto.ts';
import { badRequest, conflict, notFound } from '../lib/errors.ts';
import { requireTrimmedString } from '../lib/validate.ts';
import { verifierFor } from '../providers/index.ts';
import { OPENROUTER_BALANCE_PROVENANCE } from '../providers/openrouter.ts';
import type { VerificationSnapshot } from '../providers/types.ts';
import { recordAudit } from './audit.ts';
import { cancelOpenCodeCallsForConnection } from '../opencode/active-calls.ts';
import { notify } from './notifications.ts';
import {
  isProviderId,
  providerInfo,
  type ConnectionUsage,
  type ProviderId,
  type SharingCapability,
  type TrackingCapability,
} from './providers.ts';

export interface ConnectionView {
  id: string;
  provider: ProviderId;
  providerName: string;
  label: string;
  status: 'active' | 'revoked';
  credentialHint: string;
  capabilityLabel: string;
  sharing: { capability: SharingCapability; summary: string; reason: string };
  tracking: { capability: TrackingCapability; summary: string; reason: string };
  usage: ConnectionUsage;
  note: string;
  createdAt: string;
  verifiedAt: string | null;
  revokedAt: string | null;
}

interface ConnectionRow {
  id: string;
  user_id: string;
  provider: ProviderId;
  label: string;
  credential_ciphertext: string;
  credential_iv: string;
  credential_tag: string;
  credential_hint: string;
  status: 'active' | 'revoked';
  provider_limit_units: number | null;
  provider_used_units: number | null;
  provider_remaining_units: number | null;
  provider_reset_at: string | null;
  provider_limit_source: 'reported' | 'unknown';
  provider_meta_json: string | null;
  refresh_version: number;
  created_at: string;
  verified_at: string | null;
  revoked_at: string | null;
}

const CONNECTION_COLUMNS = `
  id, user_id, provider, label, credential_ciphertext, credential_iv, credential_tag, credential_hint, status,
  provider_limit_units, provider_used_units, provider_remaining_units, provider_reset_at, provider_limit_source,
  provider_meta_json, refresh_version, created_at, verified_at, revoked_at
`;

function parseMeta(row: ConnectionRow): Record<string, unknown> {
  if (!row.provider_meta_json) return {};
  try {
    const parsed = JSON.parse(row.provider_meta_json) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function usageFor(row: ConnectionRow, meta: Record<string, unknown>): ConnectionUsage {
  const info = providerInfo(row.provider);
  const resetCadence = typeof meta.resetCadence === 'string' ? meta.resetCadence : null;
  if (info.tracking.capability !== 'supported') {
    return {
      providerLimitKnown: false,
      limitUnits: null,
      usedUnits: null,
      remainingUnits: null,
      remainingCalculated: false,
      needsRefresh: false,
      resetsAt: null,
      resetCadence: null,
      resetTimeEstimated: false,
      source: 'unknown',
      note: info.tracking.reason,
    };
  }
  if (meta.balanceProvenance !== OPENROUTER_BALANCE_PROVENANCE) {
    return {
      providerLimitKnown: false,
      limitUnits: null,
      usedUnits: null,
      remainingUnits: null,
      remainingCalculated: false,
      needsRefresh: true,
      resetsAt: null,
      resetCadence: null,
      resetTimeEstimated: false,
      source: 'unknown',
      note: 'This OpenRouter connection was saved without balance provenance. Stored usage is unverified and hidden until you refresh the connection.',
    };
  }
  if (row.provider_limit_source === 'reported' && row.provider_limit_units !== null) {
    const resetTimeEstimated = row.provider_reset_at !== null && meta.resetTimeEstimated === true;
    const remainingCalculated = row.provider_remaining_units !== null && meta.remainingCalculated === true;
    const noteParts = ['Limit reported by OpenRouter for this key.'];
    if (row.provider_used_units === null) {
      noteParts.push(
        row.provider_remaining_units === null
          ? 'OpenRouter did not report spend for this key, so spend and remaining balance are unknown.'
          : 'OpenRouter did not report spend for this key, so spend is unknown. The remaining balance is the amount OpenRouter reported.',
      );
    } else if (remainingCalculated) {
      noteParts.push(
        'Remaining is calculated by Family Gateway as the reported limit minus reported spend, because OpenRouter did not report a remaining balance.',
      );
    }
    if (resetTimeEstimated) {
      noteParts.push(
        `The reset time is estimated from the key’s ${resetCadence ?? 'reported'} reset cadence, not a time reported by OpenRouter.`,
      );
    } else {
      noteParts.push('OpenRouter did not report a reset cadence that Family Gateway can turn into a reset time.');
    }
    return {
      providerLimitKnown: true,
      limitUnits: row.provider_limit_units,
      usedUnits: row.provider_used_units,
      remainingUnits: row.provider_remaining_units,
      remainingCalculated,
      needsRefresh: false,
      resetsAt: row.provider_reset_at,
      resetCadence,
      resetTimeEstimated,
      source: 'provider_reported',
      note: noteParts.join(' '),
    };
  }
  return {
    providerLimitKnown: false,
    limitUnits: null,
    usedUnits: row.provider_used_units,
    remainingUnits: null,
    remainingCalculated: false,
    needsRefresh: false,
    resetsAt: null,
    resetCadence: null,
    resetTimeEstimated: false,
    source: 'unknown',
    note: 'OpenRouter reports no limit for this key. Spend to date is shown, but the remaining balance is unknown.',
  };
}

function toView(row: ConnectionRow): ConnectionView {
  const info = providerInfo(row.provider);
  const meta = parseMeta(row);
  return {
    id: row.id,
    provider: row.provider,
    providerName: info.name,
    label: row.label,
    status: row.status,
    credentialHint: row.credential_hint,
    capabilityLabel: info.capabilityLabel,
    sharing: info.sharing,
    tracking: info.tracking,
    usage: usageFor(row, meta),
    note: info.note,
    createdAt: row.created_at,
    verifiedAt: row.verified_at,
    revokedAt: row.revoked_at,
  };
}

async function getRow(db: Db, connectionId: string): Promise<ConnectionRow | undefined> {
  return db.get<ConnectionRow>(`SELECT ${CONNECTION_COLUMNS} FROM provider_connections WHERE id = ?`, [connectionId]);
}

async function getOwnedRow(db: Db, userId: string, connectionId: string): Promise<ConnectionRow> {
  const row = await getRow(db, connectionId);
  if (!row || row.user_id !== userId) throw notFound('That provider connection does not exist.');
  return row;
}

function validateApiKey(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('invalid_api_key', 'Enter the provider API key.');
  const trimmed = value.trim();
  if (trimmed.length < 8 || trimmed.length > 512 || !/^[\x21-\x7e]+$/.test(trimmed)) {
    throw badRequest('invalid_api_key', 'That does not look like a valid API key. Paste the key without spaces or line breaks.');
  }
  return trimmed;
}

export async function connectProvider(
  ctx: AppContext,
  userId: string,
  input: { provider?: unknown; apiKey?: unknown; label?: unknown },
): Promise<ConnectionView> {
  if (!isProviderId(input.provider)) throw badRequest('unknown_provider', 'Choose Anthropic, OpenAI, or OpenRouter.');
  const provider = input.provider;
  const info = providerInfo(provider);
  const apiKey = validateApiKey(input.apiKey);
  const label =
    input.label === undefined || input.label === null || input.label === ''
      ? `${info.name} key`
      : requireTrimmedString(input.label, 'Connection label', 1, 60);

  const snapshot: VerificationSnapshot = await verifierFor(provider)({
    apiKey,
    config: ctx.config,
    fetchImpl: ctx.fetchImpl,
    clock: ctx.clock,
  });

  const encrypted = encryptSecret(apiKey, ctx.config.encryptionKey);
  const id = newId('con');
  const now = ctx.clock.now().toISOString();
  return ctx.db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO provider_connections (
        id, user_id, provider, label, credential_ciphertext, credential_iv, credential_tag, credential_hint,
        status, sharing_capability, tracking_capability, provider_limit_units, provider_used_units,
        provider_remaining_units, provider_reset_at, provider_limit_source, provider_meta_json, created_at, verified_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        userId,
        provider,
        label,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
        maskSecret(apiKey),
        info.sharing.capability,
        info.tracking.capability,
        snapshot.providerLimitUnits,
        snapshot.providerUsedUnits,
        snapshot.providerRemainingUnits,
        snapshot.providerResetAt,
        snapshot.providerLimitSource,
        JSON.stringify(snapshot.meta),
        now,
        now,
      ],
    );
    await recordAudit(tx, {
      actorId: userId,
      action: 'provider.connected',
      subjectType: 'provider_connection',
      subjectId: id,
      metadata: { provider },
      at: now,
    });
    return toView((await getRow(tx, id))!);
  });
}

export async function listConnections(ctx: AppContext, userId: string): Promise<ConnectionView[]> {
  const rows = await ctx.db.all<ConnectionRow>(
    `SELECT ${CONNECTION_COLUMNS} FROM provider_connections WHERE user_id = ? ORDER BY created_at DESC, ${rowOrder(ctx.db, 'provider_connections')} DESC`,
    [userId],
  );
  return rows.map(toView);
}

export async function getConnection(ctx: AppContext, userId: string, connectionId: string): Promise<ConnectionView> {
  return toView(await getOwnedRow(ctx.db, userId, connectionId));
}

export async function refreshConnection(
  ctx: AppContext,
  userId: string,
  connectionId: string,
): Promise<ConnectionView> {
  const row = await getOwnedRow(ctx.db, userId, connectionId);
  if (row.status !== 'active') throw conflict('connection_revoked', 'This provider connection was disconnected.');
  const apiKey = decryptSecret(
    { ciphertext: row.credential_ciphertext, iv: row.credential_iv, tag: row.credential_tag },
    ctx.config.encryptionKey,
  );
  const snapshot = await verifierFor(row.provider)({
    apiKey,
    config: ctx.config,
    fetchImpl: ctx.fetchImpl,
    clock: ctx.clock,
  });
  const now = ctx.clock.now().toISOString();
  return ctx.db.transaction(async (tx) => {
    const updated = await tx.run(
      `UPDATE provider_connections SET
        provider_limit_units = ?, provider_used_units = ?, provider_remaining_units = ?, provider_reset_at = ?,
        provider_limit_source = ?, provider_meta_json = ?, verified_at = ?, refresh_version = refresh_version + 1
       WHERE id = ? AND user_id = ? AND status = 'active' AND refresh_version = ?`,
      [
        snapshot.providerLimitUnits,
        snapshot.providerUsedUnits,
        snapshot.providerRemainingUnits,
        snapshot.providerResetAt,
        snapshot.providerLimitSource,
        JSON.stringify(snapshot.meta),
        now,
        row.id,
        userId,
        row.refresh_version,
      ],
    );
    if (updated.changes === 0) {
      const current = await getRow(tx, row.id);
      if (!current || current.user_id !== userId) throw notFound('That provider connection does not exist.');
      if (current.status !== 'active') {
        throw conflict('connection_revoked', 'This provider connection was disconnected.');
      }
      throw conflict(
        'refresh_superseded',
        'A newer refresh already updated this connection. Refresh again to see the latest snapshot.',
      );
    }
    return toView((await getRow(tx, row.id))!);
  });
}

export async function disconnectProvider(
  ctx: AppContext,
  userId: string,
  connectionId: string,
): Promise<{ connection: ConnectionView; revokedShares: number; canceledRequests: number }> {
  const now = ctx.clock.now().toISOString();
  const result = await ctx.db.transaction(async (tx) => {
    const row = await getOwnedRow(tx, userId, connectionId);
    if (row.status !== 'active') throw conflict('connection_revoked', 'This provider connection is already disconnected.');
    const info = providerInfo(row.provider);
    await tx.run(
      `UPDATE provider_connections
       SET status = 'revoked', revoked_at = ?,
           credential_ciphertext = '', credential_iv = '', credential_tag = ''
       WHERE id = ?`,
      [now, row.id],
    );
    await tx.run('UPDATE gateway_credentials SET revoked_at = ? WHERE connection_id = ? AND revoked_at IS NULL', [
      now,
      row.id,
    ]);

    const activeShares = await tx.all<{ id: string; requester_id: string }>(
      "SELECT id, requester_id FROM shares WHERE recipient_connection_id = ? AND status = 'active'",
      [row.id],
    );
    await tx.run(
      "UPDATE shares SET status = 'revoked', updated_at = ? WHERE recipient_connection_id = ? AND status = 'active'",
      [now, row.id],
    );
    const pendingRequests = await tx.all<{ id: string; requester_id: string }>(
      "SELECT id, requester_id FROM requests WHERE recipient_connection_id = ? AND status = 'pending'",
      [row.id],
    );
    await tx.run(
      "UPDATE requests SET status = 'canceled', decided_at = ?, decided_by = ? WHERE recipient_connection_id = ? AND status = 'pending'",
      [now, userId, row.id],
    );

    const notified = new Set<string>();
    for (const share of activeShares) {
      if (notified.has(share.requester_id)) continue;
      notified.add(share.requester_id);
      await notify(tx, {
        userId: share.requester_id,
        kind: 'share.revoked',
        title: `Shared ${info.name} allowance stopped`,
        body: 'The provider connection behind this shared allowance ended, so no more calls can use it.',
        link: '/app',
        at: now,
      });
    }
    for (const request of pendingRequests) {
      await notify(tx, {
        userId: request.requester_id,
        kind: 'request.canceled',
        title: 'A request was canceled',
        body: `The recipient disconnected their ${info.name} connection, so the pending request was canceled.`,
        link: '/app',
        at: now,
      });
    }
    await recordAudit(tx, {
      actorId: userId,
      action: 'provider.disconnected',
      subjectType: 'provider_connection',
      subjectId: row.id,
      metadata: { provider: row.provider, revokedShares: activeShares.length, canceledRequests: pendingRequests.length },
      at: now,
    });
    return {
      connection: toView((await getRow(tx, row.id))!),
      revokedShares: activeShares.length,
      canceledRequests: pendingRequests.length,
    };
  });
  cancelOpenCodeCallsForConnection(ctx.db, connectionId, 'connection_disconnected');
  await ctx.db.cleanupAfterSecretRemoval?.();
  return result;
}
