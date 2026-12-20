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
] as const;

export const POSTGRES_APP_SEQUENCES = POSTGRES_APP_TABLES.map((table) => `${table}_seq_seq`);
