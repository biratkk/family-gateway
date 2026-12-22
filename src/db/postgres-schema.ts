export const POSTGRES_MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    oidc_issuer TEXT NOT NULL,
    oidc_subject TEXT NOT NULL,
    email TEXT NOT NULL,
    email_verified INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    avatar_url TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (oidc_issuer, oidc_subject)
  );

  CREATE TABLE sessions (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user_idx ON sessions(user_id);

  CREATE TABLE oidc_states (
    seq BIGSERIAL,
    state_hash TEXT PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    nonce TEXT NOT NULL,
    return_to TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );

  CREATE TABLE groups (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE memberships (
    seq BIGSERIAL,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    joined_at TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE INDEX memberships_user_idx ON memberships(user_id);

  CREATE TABLE invitations (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    accepted_at TEXT,
    accepted_by TEXT
  );
  CREATE INDEX invitations_group_idx ON invitations(group_id);

  CREATE TABLE provider_connections (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    credential_ciphertext TEXT NOT NULL,
    credential_iv TEXT NOT NULL,
    credential_tag TEXT NOT NULL,
    credential_hint TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    sharing_capability TEXT NOT NULL,
    tracking_capability TEXT NOT NULL,
    provider_limit_units INTEGER,
    provider_used_units INTEGER,
    provider_remaining_units INTEGER,
    provider_reset_at TEXT,
    provider_limit_source TEXT NOT NULL DEFAULT 'unknown',
    provider_meta_json TEXT,
    created_at TEXT NOT NULL,
    verified_at TEXT,
    revoked_at TEXT
  );
  CREATE INDEX provider_connections_user_idx ON provider_connections(user_id);

  CREATE TABLE gateway_allowances (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    total_units INTEGER NOT NULL CHECK (total_units > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (connection_id, window_start)
  );

  CREATE TABLE requests (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    requester_id TEXT NOT NULL REFERENCES users(id),
    recipient_id TEXT NOT NULL REFERENCES users(id),
    recipient_connection_id TEXT NOT NULL REFERENCES provider_connections(id),
    provider TEXT NOT NULL,
    percent INTEGER NOT NULL CHECK (percent BETWEEN 1 AND 100),
    total_allowance_units INTEGER NOT NULL,
    requested_units INTEGER NOT NULL CHECK (requested_units > 0),
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'declined', 'canceled', 'expired')),
    message TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT,
    expired_at TEXT
  );
  CREATE INDEX requests_group_idx ON requests(group_id, created_at);
  CREATE INDEX requests_recipient_idx ON requests(recipient_id, status);
  CREATE INDEX requests_requester_idx ON requests(requester_id, created_at);
  CREATE UNIQUE INDEX requests_one_pending
    ON requests(group_id, requester_id, recipient_id, provider, window_start)
    WHERE status = 'pending';

  CREATE TABLE shares (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE REFERENCES requests(id),
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    requester_id TEXT NOT NULL REFERENCES users(id),
    recipient_id TEXT NOT NULL REFERENCES users(id),
    recipient_connection_id TEXT NOT NULL REFERENCES provider_connections(id),
    provider TEXT NOT NULL,
    window_start TEXT NOT NULL,
    window_end TEXT NOT NULL,
    granted_units INTEGER NOT NULL CHECK (granted_units > 0),
    reserved_units INTEGER NOT NULL DEFAULT 0 CHECK (reserved_units >= 0),
    spent_units INTEGER NOT NULL DEFAULT 0 CHECK (spent_units >= 0),
    status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'expired', 'exhausted')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (reserved_units + spent_units <= granted_units)
  );
  CREATE INDEX shares_requester_idx ON shares(requester_id, status);
  CREATE INDEX shares_recipient_idx ON shares(recipient_id, status);
  CREATE INDEX shares_request_idx ON shares(request_id);

  CREATE TABLE gateway_credentials (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tool TEXT NOT NULL CHECK (tool IN ('opencode', 't3code', 'pi', 'other')),
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    token_prefix TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );
  CREATE INDEX gateway_credentials_user_idx ON gateway_credentials(user_id);

  CREATE TABLE usage_events (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    credential_id TEXT REFERENCES gateway_credentials(id) ON DELETE SET NULL,
    share_id TEXT REFERENCES shares(id) ON DELETE SET NULL,
    provider TEXT,
    model TEXT,
    tier TEXT,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    reserved_units INTEGER,
    actual_units INTEGER,
    cost_source TEXT NOT NULL CHECK (cost_source IN ('provider_reported', 'gateway_estimate')),
    status TEXT NOT NULL CHECK (status IN ('completed', 'failed', 'rejected')),
    error_code TEXT,
    latency_ms INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX usage_events_user_idx ON usage_events(user_id, created_at);
  CREATE INDEX usage_events_share_idx ON usage_events(share_id);

  CREATE TABLE notifications (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    link TEXT,
    read_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX notifications_user_idx ON notifications(user_id, created_at);

  CREATE TABLE audit_events (
    seq BIGSERIAL,
    id TEXT PRIMARY KEY,
    group_id TEXT,
    actor_id TEXT,
    action TEXT NOT NULL,
    subject_type TEXT,
    subject_id TEXT,
    metadata_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX audit_events_group_idx ON audit_events(group_id, created_at);
  `,
  `
  ALTER TABLE provider_connections ADD COLUMN refresh_version INTEGER NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE gateway_credentials ADD COLUMN connection_id TEXT REFERENCES provider_connections(id) ON DELETE CASCADE;
  ALTER TABLE gateway_credentials ADD COLUMN model_slug TEXT;
  ALTER TABLE gateway_credentials ADD COLUMN tier_alias TEXT;
  CREATE INDEX gateway_credentials_connection_idx ON gateway_credentials(connection_id);
  `,
  `CREATE TABLE rate_limit_windows (
    key text PRIMARY KEY,
    expires_at bigint NOT NULL,
    entries jsonb NOT NULL DEFAULT '[]'::jsonb
  );
  CREATE INDEX rate_limit_windows_expiry_idx ON rate_limit_windows (expires_at);`,
];

export const POSTGRES_APP_TABLES = [
  'users',
  'sessions',
  'oidc_states',
  'groups',
  'memberships',
  'invitations',
  'provider_connections',
  'gateway_allowances',
  'requests',
  'shares',
  'gateway_credentials',
  'usage_events',
  'notifications',
  'audit_events',
  'rate_limit_windows',
] as const;

export type PostgresAppTable = (typeof POSTGRES_APP_TABLES)[number];

export const POSTGRES_APP_SEQUENCES = POSTGRES_APP_TABLES.filter((table) => table !== 'rate_limit_windows').map((table) => `${table}_seq_seq`);

export interface PostgresColumnContract {
  type: 'bigint' | 'integer' | 'text' | 'jsonb';
  nullable: boolean;
}

const BIGINT_NOT_NULL: PostgresColumnContract = { type: 'bigint', nullable: false };
const INTEGER_NOT_NULL: PostgresColumnContract = { type: 'integer', nullable: false };
const INTEGER_NULLABLE: PostgresColumnContract = { type: 'integer', nullable: true };
const TEXT_NOT_NULL: PostgresColumnContract = { type: 'text', nullable: false };
const TEXT_NULLABLE: PostgresColumnContract = { type: 'text', nullable: true };

export const POSTGRES_REQUIRED_COLUMNS: Readonly<Record<PostgresAppTable, Readonly<Record<string, PostgresColumnContract>>>> = {
  users: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    oidc_issuer: TEXT_NOT_NULL,
    oidc_subject: TEXT_NOT_NULL,
    email: TEXT_NOT_NULL,
    email_verified: INTEGER_NOT_NULL,
    name: TEXT_NOT_NULL,
    avatar_url: TEXT_NULLABLE,
    created_at: TEXT_NOT_NULL,
  },
  sessions: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    user_id: TEXT_NOT_NULL,
    csrf_token: TEXT_NOT_NULL,
    created_at: TEXT_NOT_NULL,
    expires_at: TEXT_NOT_NULL,
    last_seen_at: TEXT_NOT_NULL,
  },
  oidc_states: {
    seq: BIGINT_NOT_NULL,
    state_hash: TEXT_NOT_NULL,
    code_verifier: TEXT_NOT_NULL,
    nonce: TEXT_NOT_NULL,
    return_to: TEXT_NOT_NULL,
    created_at: TEXT_NOT_NULL,
    expires_at: TEXT_NOT_NULL,
  },
  groups: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    name: TEXT_NOT_NULL,
    owner_id: TEXT_NOT_NULL,
    created_at: TEXT_NOT_NULL,
  },
  memberships: {
    seq: BIGINT_NOT_NULL,
    group_id: TEXT_NOT_NULL,
    user_id: TEXT_NOT_NULL,
    role: TEXT_NOT_NULL,
    joined_at: TEXT_NOT_NULL,
  },
  invitations: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    group_id: TEXT_NOT_NULL,
    email: TEXT_NOT_NULL,
    token_hash: TEXT_NOT_NULL,
    created_by: TEXT_NOT_NULL,
    created_at: TEXT_NOT_NULL,
    expires_at: TEXT_NOT_NULL,
    revoked_at: TEXT_NULLABLE,
    accepted_at: TEXT_NULLABLE,
    accepted_by: TEXT_NULLABLE,
  },
  provider_connections: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    user_id: TEXT_NOT_NULL,
    provider: TEXT_NOT_NULL,
    label: TEXT_NOT_NULL,
    credential_ciphertext: TEXT_NOT_NULL,
    credential_iv: TEXT_NOT_NULL,
    credential_tag: TEXT_NOT_NULL,
    credential_hint: TEXT_NOT_NULL,
    status: TEXT_NOT_NULL,
    sharing_capability: TEXT_NOT_NULL,
    tracking_capability: TEXT_NOT_NULL,
    provider_limit_units: INTEGER_NULLABLE,
    provider_used_units: INTEGER_NULLABLE,
    provider_remaining_units: INTEGER_NULLABLE,
    provider_reset_at: TEXT_NULLABLE,
    provider_limit_source: TEXT_NOT_NULL,
    provider_meta_json: TEXT_NULLABLE,
    created_at: TEXT_NOT_NULL,
    verified_at: TEXT_NULLABLE,
    revoked_at: TEXT_NULLABLE,
    refresh_version: INTEGER_NOT_NULL,
  },
  gateway_allowances: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    connection_id: TEXT_NOT_NULL,
    user_id: TEXT_NOT_NULL,
    window_start: TEXT_NOT_NULL,
    window_end: TEXT_NOT_NULL,
    total_units: INTEGER_NOT_NULL,
    created_at: TEXT_NOT_NULL,
    updated_at: TEXT_NOT_NULL,
  },
  requests: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    group_id: TEXT_NOT_NULL,
    requester_id: TEXT_NOT_NULL,
    recipient_id: TEXT_NOT_NULL,
    recipient_connection_id: TEXT_NOT_NULL,
    provider: TEXT_NOT_NULL,
    percent: INTEGER_NOT_NULL,
    total_allowance_units: INTEGER_NOT_NULL,
    requested_units: INTEGER_NOT_NULL,
    window_start: TEXT_NOT_NULL,
    window_end: TEXT_NOT_NULL,
    status: TEXT_NOT_NULL,
    message: TEXT_NULLABLE,
    created_at: TEXT_NOT_NULL,
    decided_at: TEXT_NULLABLE,
    decided_by: TEXT_NULLABLE,
    expired_at: TEXT_NULLABLE,
  },
  shares: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    request_id: TEXT_NOT_NULL,
    group_id: TEXT_NOT_NULL,
    requester_id: TEXT_NOT_NULL,
    recipient_id: TEXT_NOT_NULL,
    recipient_connection_id: TEXT_NOT_NULL,
    provider: TEXT_NOT_NULL,
    window_start: TEXT_NOT_NULL,
    window_end: TEXT_NOT_NULL,
    granted_units: INTEGER_NOT_NULL,
    reserved_units: INTEGER_NOT_NULL,
    spent_units: INTEGER_NOT_NULL,
    status: TEXT_NOT_NULL,
    created_at: TEXT_NOT_NULL,
    updated_at: TEXT_NOT_NULL,
  },
  gateway_credentials: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    user_id: TEXT_NOT_NULL,
    tool: TEXT_NOT_NULL,
    name: TEXT_NOT_NULL,
    token_hash: TEXT_NOT_NULL,
    token_prefix: TEXT_NOT_NULL,
    created_at: TEXT_NOT_NULL,
    last_used_at: TEXT_NULLABLE,
    revoked_at: TEXT_NULLABLE,
    connection_id: TEXT_NULLABLE,
    model_slug: TEXT_NULLABLE,
    tier_alias: TEXT_NULLABLE,
  },
  usage_events: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    user_id: TEXT_NOT_NULL,
    credential_id: TEXT_NULLABLE,
    share_id: TEXT_NULLABLE,
    provider: TEXT_NULLABLE,
    model: TEXT_NULLABLE,
    tier: TEXT_NULLABLE,
    prompt_tokens: INTEGER_NULLABLE,
    completion_tokens: INTEGER_NULLABLE,
    reserved_units: INTEGER_NULLABLE,
    actual_units: INTEGER_NULLABLE,
    cost_source: TEXT_NOT_NULL,
    status: TEXT_NOT_NULL,
    error_code: TEXT_NULLABLE,
    latency_ms: INTEGER_NULLABLE,
    created_at: TEXT_NOT_NULL,
  },
  notifications: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    user_id: TEXT_NOT_NULL,
    kind: TEXT_NOT_NULL,
    title: TEXT_NOT_NULL,
    body: TEXT_NOT_NULL,
    link: TEXT_NULLABLE,
    read_at: TEXT_NULLABLE,
    created_at: TEXT_NOT_NULL,
  },
  rate_limit_windows: {
    key: TEXT_NOT_NULL,
    expires_at: BIGINT_NOT_NULL,
    entries: { type: 'jsonb', nullable: false },
  },
  audit_events: {
    seq: BIGINT_NOT_NULL,
    id: TEXT_NOT_NULL,
    group_id: TEXT_NULLABLE,
    actor_id: TEXT_NULLABLE,
    action: TEXT_NOT_NULL,
    subject_type: TEXT_NULLABLE,
    subject_id: TEXT_NULLABLE,
    metadata_json: TEXT_NULLABLE,
    created_at: TEXT_NOT_NULL,
  },
};

export const POSTGRES_PRIMARY_KEYS: Readonly<Record<PostgresAppTable, readonly string[]>> = {
  users: ['id'],
  sessions: ['id'],
  oidc_states: ['state_hash'],
  groups: ['id'],
  memberships: ['group_id', 'user_id'],
  invitations: ['id'],
  provider_connections: ['id'],
  gateway_allowances: ['id'],
  requests: ['id'],
  shares: ['id'],
  gateway_credentials: ['id'],
  usage_events: ['id'],
  notifications: ['id'],
  audit_events: ['id'],
  rate_limit_windows: ['key'],
};

export interface PostgresUniqueContract {
  table: PostgresAppTable;
  columns: readonly string[];
}

export const POSTGRES_UNIQUE_CONSTRAINTS: readonly PostgresUniqueContract[] = [
  { table: 'users', columns: ['oidc_issuer', 'oidc_subject'] },
  { table: 'invitations', columns: ['token_hash'] },
  { table: 'gateway_allowances', columns: ['connection_id', 'window_start'] },
  { table: 'shares', columns: ['request_id'] },
  { table: 'gateway_credentials', columns: ['token_hash'] },
];

export interface PostgresForeignKeyContract {
  table: PostgresAppTable;
  columns: readonly string[];
  referencedTable: string;
  referencedColumns: readonly string[];
  onDelete: 'no_action' | 'cascade' | 'set_null';
}

export const POSTGRES_FOREIGN_KEYS: readonly PostgresForeignKeyContract[] = [
  { table: 'sessions', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'groups', columns: ['owner_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'memberships', columns: ['group_id'], referencedTable: 'groups', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'memberships', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'invitations', columns: ['group_id'], referencedTable: 'groups', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'invitations', columns: ['created_by'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'provider_connections', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'gateway_allowances', columns: ['connection_id'], referencedTable: 'provider_connections', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'gateway_allowances', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'requests', columns: ['group_id'], referencedTable: 'groups', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'requests', columns: ['requester_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'requests', columns: ['recipient_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'requests', columns: ['recipient_connection_id'], referencedTable: 'provider_connections', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'shares', columns: ['request_id'], referencedTable: 'requests', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'shares', columns: ['group_id'], referencedTable: 'groups', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'shares', columns: ['requester_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'shares', columns: ['recipient_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'shares', columns: ['recipient_connection_id'], referencedTable: 'provider_connections', referencedColumns: ['id'], onDelete: 'no_action' },
  { table: 'gateway_credentials', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'gateway_credentials', columns: ['connection_id'], referencedTable: 'provider_connections', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'usage_events', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'cascade' },
  { table: 'usage_events', columns: ['credential_id'], referencedTable: 'gateway_credentials', referencedColumns: ['id'], onDelete: 'set_null' },
  { table: 'usage_events', columns: ['share_id'], referencedTable: 'shares', referencedColumns: ['id'], onDelete: 'set_null' },
  { table: 'notifications', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'], onDelete: 'cascade' },
];

export const POSTGRES_CHECK_CONSTRAINTS: Readonly<Record<PostgresAppTable, readonly string[]>> = {
  users: [],
  sessions: [],
  oidc_states: [],
  groups: [],
  memberships: ["CHECK ((role = ANY (ARRAY['owner', 'member'])))"],
  invitations: [],
  provider_connections: ["CHECK ((status = ANY (ARRAY['active', 'revoked'])))"],
  gateway_allowances: ['CHECK ((total_units > 0))'],
  requests: [
    'CHECK (((percent >= 1) AND (percent <= 100)))',
    'CHECK ((requested_units > 0))',
    "CHECK ((status = ANY (ARRAY['pending', 'approved', 'declined', 'canceled', 'expired'])))",
  ],
  shares: [
    'CHECK (((reserved_units + spent_units) <= granted_units))',
    'CHECK ((granted_units > 0))',
    'CHECK ((reserved_units >= 0))',
    'CHECK ((spent_units >= 0))',
    "CHECK ((status = ANY (ARRAY['active', 'revoked', 'expired', 'exhausted'])))",
  ],
  gateway_credentials: ["CHECK ((tool = ANY (ARRAY['opencode', 't3code', 'pi', 'other'])))"],
  usage_events: [
    "CHECK ((cost_source = ANY (ARRAY['provider_reported', 'gateway_estimate'])))",
    "CHECK ((status = ANY (ARRAY['completed', 'failed', 'rejected'])))",
  ],
  notifications: [],
  audit_events: [],
  rate_limit_windows: [],
};

export interface PostgresIndexContract {
  table: PostgresAppTable;
  unique: boolean;
  predicate: string | null;
  keyColumns: readonly string[];
}

export const POSTGRES_INDEX_CONTRACT: Readonly<Record<string, PostgresIndexContract>> = {
  rate_limit_windows_expiry_idx: { table: 'rate_limit_windows', unique: false, predicate: null, keyColumns: ['expires_at'] },
  sessions_user_idx: { table: 'sessions', unique: false, predicate: null, keyColumns: ['user_id'] },
  memberships_user_idx: { table: 'memberships', unique: false, predicate: null, keyColumns: ['user_id'] },
  invitations_group_idx: { table: 'invitations', unique: false, predicate: null, keyColumns: ['group_id'] },
  provider_connections_user_idx: { table: 'provider_connections', unique: false, predicate: null, keyColumns: ['user_id'] },
  requests_group_idx: { table: 'requests', unique: false, predicate: null, keyColumns: ['group_id', 'created_at'] },
  requests_recipient_idx: { table: 'requests', unique: false, predicate: null, keyColumns: ['recipient_id', 'status'] },
  requests_requester_idx: { table: 'requests', unique: false, predicate: null, keyColumns: ['requester_id', 'created_at'] },
  requests_one_pending: {
    table: 'requests',
    unique: true,
    predicate: "(status = 'pending')",
    keyColumns: ['group_id', 'requester_id', 'recipient_id', 'provider', 'window_start'],
  },
  shares_requester_idx: { table: 'shares', unique: false, predicate: null, keyColumns: ['requester_id', 'status'] },
  shares_recipient_idx: { table: 'shares', unique: false, predicate: null, keyColumns: ['recipient_id', 'status'] },
  shares_request_idx: { table: 'shares', unique: false, predicate: null, keyColumns: ['request_id'] },
  gateway_credentials_user_idx: { table: 'gateway_credentials', unique: false, predicate: null, keyColumns: ['user_id'] },
  usage_events_user_idx: { table: 'usage_events', unique: false, predicate: null, keyColumns: ['user_id', 'created_at'] },
  usage_events_share_idx: { table: 'usage_events', unique: false, predicate: null, keyColumns: ['share_id'] },
  notifications_user_idx: { table: 'notifications', unique: false, predicate: null, keyColumns: ['user_id', 'created_at'] },
  audit_events_group_idx: { table: 'audit_events', unique: false, predicate: null, keyColumns: ['group_id', 'created_at'] },
  gateway_credentials_connection_idx: { table: 'gateway_credentials', unique: false, predicate: null, keyColumns: ['connection_id'] },
};

export const POSTGRES_REQUIRED_INDEXES = Object.keys(POSTGRES_INDEX_CONTRACT);
