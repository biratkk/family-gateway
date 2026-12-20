import type { Config, OpenCodePilotTierAlias } from '../config.ts';
import type { AppContext } from '../context.ts';
import type { Db } from '../db/app-db.ts';
import { rowOrder } from '../db/app-db.ts';
import { decryptSecret, newId, randomToken, sha256Hex } from '../lib/crypto.ts';
import { AppError, badRequest, conflict, notFound, unauthorized } from '../lib/errors.ts';
import { requireTrimmedString } from '../lib/validate.ts';
import { recordAudit } from './audit.ts';
import { cancelOpenCodeCallsForCredential } from '../opencode/active-calls.ts';

export const OPENCODE_PILOT_EXPERIMENTAL_WARNING =
  'Experimental self-hosted pilot. OpenRouter and model provider terms may not authorize proxying access through another service. Confirm the terms for your connection and model before enabling it. Family Gateway uses only your own active OpenRouter API key, never shares allowances, never uses subscriptions, and never falls back to another model or connection. Your own OpenRouter account can incur charges for these calls; Family Gateway provides no spending limit or billing guarantee.';

export const OPENCODE_PILOT_BILLING_NOTICE =
  'Calls use your own OpenRouter API key and can incur charges on your account. The output cap is a requested provider parameter, not a spending limit or bill guarantee; provider billing and model behavior are authoritative.';

export const OPENCODE_PILOT_CANCELLATION_NOTICE =
  'Revoking a credential or disconnecting the provider blocks new calls immediately. Family Gateway only attempts to cancel already active calls where it can; cancellation is best effort. Tokens, generation, or charges OpenRouter or the model provider already incurred cannot be undone.';

const OPENCODE_TOKEN_PREFIX = 'fgw_oc_';
const OPENCODE_TOKEN_PREFIX_LENGTH = OPENCODE_TOKEN_PREFIX.length + 6;

export interface OpenCodePilotInfo {
  enabled: boolean;
  experimental: true;
  tierAlias: OpenCodePilotTierAlias | null;
  modelSlug: string | null;
  maxOutputTokens: number;
  baseUrl: string;
  warning: string;
  billingNotice: string;
  cancellationNotice: string;
}

export interface OpenCodeCredentialView {
  id: string;
  tool: 'opencode';
  name: string;
  tokenPrefix: string;
  connectionId: string;
  connectionLabel: string | null;
  connectionStatus: 'active' | 'disconnected' | 'missing';
  modelSlug: string | null;
  tierAlias: string | null;
  status: 'active' | 'revoked';
  usable: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface OpenCodeCredentialSetup {
  baseUrl: string;
  providerId: 'family-gateway';
  model: string;
  experimental: true;
  warning: string;
}

export interface IssuedOpenCodeCredential {
  credential: OpenCodeCredentialView;
  token: string;
  setup: OpenCodeCredentialSetup;
}

export interface OpenCodeCaller {
  credentialId: string;
  userId: string;
  connectionId: string;
  tierAlias: string;
  modelSlug: string;
  providerApiKey: string;
}

interface CredentialRow {
  id: string;
  user_id: string;
  tool: string;
  name: string;
  token_prefix: string;
  connection_id: string | null;
  model_slug: string | null;
  tier_alias: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  connection_label: string | null;
  connection_status: 'active' | 'revoked' | null;
  connection_provider: string | null;
  connection_user_id: string | null;
}

interface CredentialAuthRow extends CredentialRow {
  credential_ciphertext: string | null;
  credential_iv: string | null;
  credential_tag: string | null;
}

const CREDENTIAL_SELECT = `
  SELECT gc.id, gc.user_id, gc.tool, gc.name, gc.token_prefix, gc.connection_id, gc.model_slug, gc.tier_alias,
         gc.created_at, gc.last_used_at, gc.revoked_at,
         pc.label AS connection_label, pc.status AS connection_status, pc.provider AS connection_provider,
         pc.user_id AS connection_user_id
  FROM gateway_credentials gc
  LEFT JOIN provider_connections pc ON pc.id = gc.connection_id
`;

export function opencodePilotInfo(config: Config, db?: Db): OpenCodePilotInfo {
  return {
    enabled: config.opencodePilot.enabled && db?.dialect !== 'postgres',
    experimental: true,
    tierAlias: config.opencodePilot.tierAlias,
    modelSlug: config.opencodePilot.modelSlug,
    maxOutputTokens: config.opencodePilot.maxOutputTokens,
    baseUrl: `${config.appBaseUrl}/api/tools/opencode/v1`,
    warning: OPENCODE_PILOT_EXPERIMENTAL_WARNING,
    billingNotice: OPENCODE_PILOT_BILLING_NOTICE,
    cancellationNotice: OPENCODE_PILOT_CANCELLATION_NOTICE,
  };
}

export function requireOpenCodePilotEnabled(config: Config, db?: Db): void {
  if (db?.dialect === 'postgres') {
    throw new AppError(
      403,
      'opencode_pilot_disabled',
      'The experimental OpenCode pilot is disabled and fails closed on PostgreSQL deployments.',
    );
  }
  if (!config.opencodePilot.enabled) {
    throw new AppError(
      403,
      'opencode_pilot_disabled',
      'The experimental OpenCode pilot is disabled. A self-hosting operator must explicitly enable it after confirming provider and model terms.',
    );
  }
}

function connectionStatusOf(row: CredentialRow): OpenCodeCredentialView['connectionStatus'] {
  if (!row.connection_id) return 'missing';
  if (row.connection_status === 'active') return 'active';
  if (row.connection_status === 'revoked') return 'disconnected';
  return 'missing';
}

function credentialUsable(row: CredentialRow, config: Config, db?: Db): boolean {
  const pilot = config.opencodePilot;
  return (
    db?.dialect !== 'postgres' &&
    pilot.enabled &&
    row.revoked_at === null &&
    row.tool === 'opencode' &&
    row.connection_status === 'active' &&
    row.connection_provider === 'openrouter' &&
    row.connection_user_id === row.user_id &&
    row.model_slug === pilot.modelSlug &&
    row.tier_alias === pilot.tierAlias
  );
}

function toView(row: CredentialRow, config: Config, db?: Db): OpenCodeCredentialView {
  return {
    id: row.id,
    tool: 'opencode',
    name: row.name,
    tokenPrefix: row.token_prefix,
    connectionId: row.connection_id ?? '',
    connectionLabel: row.connection_label,
    connectionStatus: connectionStatusOf(row),
    modelSlug: row.model_slug,
    tierAlias: row.tier_alias,
    status: row.revoked_at ? 'revoked' : 'active',
    usable: credentialUsable(row, config, db),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

async function getOwnedCredentialRow(db: Db, userId: string, credentialId: string): Promise<CredentialRow> {
  const row = await db.get<CredentialRow>(
    `${CREDENTIAL_SELECT} WHERE gc.id = ? AND gc.user_id = ? AND gc.tool = 'opencode'`,
    [credentialId, userId],
  );
  if (!row) throw notFound('That OpenCode credential does not exist.');
  return row;
}

export async function listOpenCodeCredentials(ctx: AppContext, userId: string): Promise<OpenCodeCredentialView[]> {
  const rows = await ctx.db.all<CredentialRow>(
    `${CREDENTIAL_SELECT} WHERE gc.user_id = ? AND gc.tool = 'opencode' ORDER BY gc.created_at DESC, ${rowOrder(ctx.db, 'gc')} DESC`,
    [userId],
  );
  return rows.map((row) => toView(row, ctx.config, ctx.db));
}

export async function issueOpenCodeCredential(
  ctx: AppContext,
  userId: string,
  input: { connectionId?: unknown; name?: unknown },
): Promise<IssuedOpenCodeCredential> {
  requireOpenCodePilotEnabled(ctx.config, ctx.db);
  const connectionId = requireTrimmedString(input.connectionId, 'OpenRouter connection', 1, 120);
  const name =
    input.name === undefined || input.name === null || input.name === ''
      ? 'OpenCode pilot'
      : requireTrimmedString(input.name, 'Credential name', 1, 60);
  const pilot = ctx.config.opencodePilot;
  const now = ctx.clock.now().toISOString();
  const token = `${OPENCODE_TOKEN_PREFIX}${randomToken(32)}`;
  const credentialId = newId('cred');

  const created = await ctx.db.transaction(async (tx) => {
    const connection = await tx.get<{
      id: string;
      user_id: string;
      provider: string;
      label: string;
      status: 'active' | 'revoked';
      credential_ciphertext: string;
    }>(
      `SELECT id, user_id, provider, label, status, credential_ciphertext
       FROM provider_connections WHERE id = ? AND user_id = ?`,
      [connectionId, userId],
    );
    if (!connection) throw notFound('That provider connection does not exist.');
    if (connection.provider !== 'openrouter') {
      throw badRequest(
        'openrouter_connection_required',
        'The OpenCode pilot only uses your own OpenRouter API connection.',
      );
    }
    if (connection.status !== 'active' || !connection.credential_ciphertext) {
      throw conflict(
        'connection_revoked',
        'That OpenRouter connection is disconnected. Reconnect it before issuing an OpenCode credential.',
      );
    }
    await tx.run(
      `INSERT INTO gateway_credentials (
        id, user_id, tool, name, token_hash, token_prefix, connection_id, model_slug, tier_alias, created_at
      ) VALUES (?, ?, 'opencode', ?, ?, ?, ?, ?, ?, ?)`,
      [
        credentialId,
        userId,
        name,
        sha256Hex(token),
        token.slice(0, OPENCODE_TOKEN_PREFIX_LENGTH),
        connection.id,
        pilot.modelSlug,
        pilot.tierAlias,
        now,
      ],
    );
    await recordAudit(tx, {
      actorId: userId,
      action: 'opencode.credential_issued',
      subjectType: 'gateway_credential',
      subjectId: credentialId,
      metadata: { connectionId: connection.id, tierAlias: pilot.tierAlias, modelSlug: pilot.modelSlug },
      at: now,
    });
    return toView(await getOwnedCredentialRow(tx, userId, credentialId), ctx.config, tx);
  });

  return {
    credential: created,
    token,
    setup: {
      baseUrl: `${ctx.config.appBaseUrl}/api/tools/opencode/v1`,
      providerId: 'family-gateway',
      model: pilot.tierAlias!,
      experimental: true,
      warning: OPENCODE_PILOT_EXPERIMENTAL_WARNING,
    },
  };
}

export async function revokeOpenCodeCredential(
  ctx: AppContext,
  userId: string,
  credentialId: string,
): Promise<OpenCodeCredentialView> {
  const now = ctx.clock.now().toISOString();
  const view = await ctx.db.transaction(async (tx) => {
    const row = await getOwnedCredentialRow(tx, userId, credentialId);
    if (!row.revoked_at) {
      await tx.run("UPDATE gateway_credentials SET revoked_at = ? WHERE id = ? AND user_id = ? AND tool = 'opencode'", [
        now,
        row.id,
        userId,
      ]);
      await recordAudit(tx, {
        actorId: userId,
        action: 'opencode.credential_revoked',
        subjectType: 'gateway_credential',
        subjectId: row.id,
        metadata: { connectionId: row.connection_id },
        at: now,
      });
    }
    return toView(await getOwnedCredentialRow(tx, userId, row.id), ctx.config, tx);
  });
  cancelOpenCodeCallsForCredential(ctx.db, credentialId, 'credential_revoked');
  return view;
}

function parseBearerToken(authorization: string | undefined): string {
  if (!authorization) {
    throw unauthorized('Provide a Family Gateway OpenCode credential as a Bearer token.');
  }
  const match = /^Bearer[ \t]+(\S+)$/i.exec(authorization);
  if (!match || match[1]!.length > 200) {
    throw new AppError(401, 'invalid_gateway_credential', 'That gateway credential is not valid or was revoked.');
  }
  return match[1]!;
}

function providerKeyForAuthRow(ctx: AppContext, row: CredentialAuthRow): string {
  if (row.revoked_at) {
    throw new AppError(403, 'credential_revoked', 'This gateway credential was revoked. Issue a new one from Family Gateway.');
  }
  if (row.connection_user_id !== row.user_id || row.connection_provider !== 'openrouter') {
    throw new AppError(403, 'invalid_gateway_credential', 'This gateway credential is not bound to a valid OpenRouter connection.');
  }
  if (row.connection_status !== 'active' || !row.credential_ciphertext) {
    throw new AppError(
      403,
      'connection_disconnected',
      'The OpenRouter connection behind this credential is disconnected. Reconnect it and issue a new OpenCode credential.',
    );
  }
  const pilot = ctx.config.opencodePilot;
  if (row.model_slug !== pilot.modelSlug || row.tier_alias !== pilot.tierAlias) {
    throw new AppError(
      403,
      'credential_outdated',
      'This credential was issued for different OpenCode pilot settings. Revoke it and issue a new one.',
    );
  }
  let providerApiKey: string;
  try {
    providerApiKey = decryptSecret(
      {
        ciphertext: row.credential_ciphertext,
        iv: row.credential_iv ?? '',
        tag: row.credential_tag ?? '',
      },
      ctx.config.encryptionKey,
    );
  } catch {
    throw new AppError(
      403,
      'connection_unavailable',
      'The OpenRouter connection behind this credential could not be used. Reconnect it and issue a new credential.',
    );
  }
  if (!providerApiKey) {
    throw new AppError(
      403,
      'connection_disconnected',
      'The OpenRouter connection behind this credential is disconnected. Reconnect it and issue a new OpenCode credential.',
    );
  }
  return providerApiKey;
}

export async function authenticateOpenCodeCredential(
  ctx: AppContext,
  authorization: string | undefined,
): Promise<OpenCodeCaller> {
  requireOpenCodePilotEnabled(ctx.config, ctx.db);
  const token = parseBearerToken(authorization);
  const row = await ctx.db.get<CredentialAuthRow>(
    `SELECT gc.id, gc.user_id, gc.tool, gc.name, gc.token_prefix, gc.connection_id, gc.model_slug, gc.tier_alias,
            gc.created_at, gc.last_used_at, gc.revoked_at,
            pc.label AS connection_label, pc.status AS connection_status, pc.provider AS connection_provider,
            pc.user_id AS connection_user_id, pc.credential_ciphertext, pc.credential_iv, pc.credential_tag
     FROM gateway_credentials gc
     LEFT JOIN provider_connections pc ON pc.id = gc.connection_id
     WHERE gc.token_hash = ?`,
    [sha256Hex(token)],
  );
  if (!row || row.tool !== 'opencode' || !row.connection_id) {
    throw new AppError(401, 'invalid_gateway_credential', 'That gateway credential is not valid or was revoked.');
  }
  const providerApiKey = providerKeyForAuthRow(ctx, row);
  const now = ctx.clock.now().toISOString();
  await ctx.db.run("UPDATE gateway_credentials SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL", [
    now,
    row.id,
  ]);
  return {
    credentialId: row.id,
    userId: row.user_id,
    connectionId: row.connection_id,
    tierAlias: row.tier_alias!,
    modelSlug: row.model_slug!,
    providerApiKey,
  };
}

export async function assertOpenCodeCallerStillActive(ctx: AppContext, caller: OpenCodeCaller): Promise<string> {
  requireOpenCodePilotEnabled(ctx.config, ctx.db);
  const row = await ctx.db.get<CredentialAuthRow>(
    `SELECT gc.id, gc.user_id, gc.tool, gc.name, gc.token_prefix, gc.connection_id, gc.model_slug, gc.tier_alias,
            gc.created_at, gc.last_used_at, gc.revoked_at,
            pc.label AS connection_label, pc.status AS connection_status, pc.provider AS connection_provider,
            pc.user_id AS connection_user_id, pc.credential_ciphertext, pc.credential_iv, pc.credential_tag
     FROM gateway_credentials gc
     LEFT JOIN provider_connections pc ON pc.id = gc.connection_id
     WHERE gc.id = ?`,
    [caller.credentialId],
  );
  if (
    !row ||
    row.tool !== 'opencode' ||
    !row.connection_id ||
    row.user_id !== caller.userId ||
    row.connection_id !== caller.connectionId
  ) {
    throw new AppError(
      403,
      'credential_revoked',
      'This gateway credential is no longer active before the call was sent. Issue a new one from Family Gateway.',
    );
  }
  return providerKeyForAuthRow(ctx, row);
}
