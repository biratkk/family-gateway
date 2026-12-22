# Deployment

Family Gateway runs as a single Next.js application with PostgreSQL. Deploy it to Vercel with a PostgreSQL database. There is no separate backend process, proxy function, SQLite file, or OpenCode pilot.

## Vercel project

1. Import the repository into Vercel.
2. Keep the project root at the repository root and select the Next.js framework preset.
3. Use `npm run build` as the build command; the script runs `NODE_ENV=production next build`.
4. Provision a PostgreSQL database (for example, Neon, Supabase, or another managed PostgreSQL service) and set its connection URL as `DATABASE_URL` for Production and Preview environments.

Production requires HTTPS for the application origin, OIDC endpoints, and provider endpoints. Non-loopback PostgreSQL in production uses verified TLS by default (`DATABASE_SSL_MODE=verify-full`). `require` is rejected in production, and `disable` is rejected for non-loopback hosts. If the provider uses a private CA, set `DATABASE_SSL_CA_PATH` to a readable PEM file or `DATABASE_SSL_CA_PEM` to PEM text; both require `verify-full`. Without a CA, system CAs are used. When connecting through a TCP proxy whose hostname is not in the database certificate (for example a Railway public proxy), set `DATABASE_SSL_SERVERNAME` to the hostname in the certificate; it requires `verify-full` and the CA must still validate the chain.

## Environment variables

Set these in Vercel for each environment:

| Variable | Notes |
| --- | --- |
| `DATABASE_URL` | Runtime PostgreSQL connection URL. Required. |
| `FAMILY_GATEWAY_ENCRYPTION_KEY` | Base64-encoded 32-byte key (`openssl rand -base64 32`). Required; keep it stable and backed up. |
| `APP_BASE_URL` | HTTPS production origin, for example `https://gateway.example.com`. |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Google OAuth web client credentials. Register `<APP_BASE_URL>/auth/callback` as an authorized redirect URI. |
| `OIDC_ISSUER` | Defaults to `https://accounts.google.com`. |
| `DATABASE_SSL_MODE` | Optional. Defaults to `verify-full` in production. |
| `DATABASE_SSL_CA_PATH`, `DATABASE_SSL_CA_PEM` | Optional CA for verified TLS. Set one, not both. |
| `DATABASE_SSL_SERVERNAME` | Optional certificate hostname override for proxy connections. Requires `verify-full`. |
| `DATABASE_MIGRATION_URL` | Optional migration-only URL for `npm run db:migrate`. Must target the same database name and schema as `DATABASE_URL`. |
| `DATABASE_MIGRATION_SSL_CA_PATH`, `DATABASE_MIGRATION_SSL_CA_PEM`, `DATABASE_MIGRATION_SSL_SERVERNAME` | Optional TLS settings for the migration connection only. |
| `DATABASE_SCHEMA` | Optional schema name; defaults to `public`. Migrations and runtime must use the same schema. |
| `SESSION_TTL_HOURS`, `MAX_BODY_BYTES`, `DATABASE_POOL_MAX`, `DATABASE_CONNECT_TIMEOUT_MS` | Optional limits with defaults in `.env.example`. |
| `RATE_LIMIT_AUTH_PER_MINUTE`, `RATE_LIMIT_MUTATIONS_PER_MINUTE` | Optional throttling limits. |

Keep `AUTH_DEV_MODE` unset or `false` in production. Requests fail configuration loading if `AUTH_DEV_MODE=true` with `NODE_ENV=production`.

## Migrations

The serving application does not apply migrations. Verify the schema separately before deploying code that changes it:

```sh
DATABASE_URL=postgresql://... npm run db:migrate
```

If the runtime role cannot run DDL, set `DATABASE_MIGRATION_URL` to an owner/migration connection and run `npm run db:migrate` with that variable set. The migration and runtime endpoints must resolve to the same PostgreSQL cluster and database name, and both use the same `DATABASE_SCHEMA`.

The repository CI workflow runs a dedicated `migrate` job against a PostgreSQL service and applies migrations with `npm run db:migrate`. For Vercel deployments, run the migration manually (or from your deployment pipeline) before promoting a release that needs new schema objects. The runtime checks the expected schema, constraints, indexes, migration history, and runtime grants on startup; it fails closed if the database is outdated.

Existing PostgreSQL installations can migrate in place. If an older deployment used SQLite, plan a separate data transfer before switching traffic; the migration command only updates PostgreSQL and no SQLite import tool is included.

## Runtime behavior

- Pages, API handlers, and auth routes run on Node.js runtime route handlers in the Next.js app.
- `proxy.ts` generates a per-request script nonce and sets `Content-Security-Policy` plus `Cache-Control: no-store` on page responses. `next.config.ts` adds `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy`, and `Strict-Transport-Security`, and keeps `/api` and `/auth` responses `no-store`.
- Sign-in sessions, CSRF tokens, OIDC state, and rate-limit windows are stored in PostgreSQL, so they work across multiple instances.
- Client IP addresses for rate limiting come from platform forwarding headers (`x-vercel-forwarded-for`, then `x-real-ip`, then `x-forwarded-for`).

## Data protection

Use separate databases, encryption keys, OAuth credentials, and origins for preview and production environments. Store secrets in environment configuration, never in the repository.

Back up the database and encryption key securely. Disconnecting a provider clears the live stored credential but is not a guarantee of physical erasure: database logs, old row versions, WAL, replicas, backups, and filesystem snapshots can retain older copies until they expire.
