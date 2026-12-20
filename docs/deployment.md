# Production deployment: Vercel frontend + Railway backend/PostgreSQL

This guide describes the intended production topology. Configuration in this repository does not modify the live Vercel or Railway projects until a deployment is approved and run.

## Topology

- **Single origin:** `https://family-gateway.vercel.app` serves the built React client and proxies `/api/*` and `/auth/*` to the Railway backend through the Vercel Function in `api/[...path].ts`.
- **Vercel static hosting:** `dist/client` (Vite build). `vercel.json` adds SPA fallbacks, security headers, `no-store` for HTML and API traffic, and immutable caching for hashed `/assets/` and `/fonts/`.
- **Railway backend:** `railway.json` builds and starts the Fastify server (`src/server.ts`) against Railway PostgreSQL. `/api/health` is the health check. `preDeployCommand` runs `npm run db:migrate` as a separate step; the serving process never migrates PostgreSQL.
- **Trusted forwarding:** the Vercel proxy strips client-supplied forwarding/proxy headers, derives the client IP from Vercel's platform headers (`x-real-ip`/`x-vercel-forwarded-for`/`x-forwarded-for`), and sends an authenticated proxy header plus `x-family-gateway-client-ip`, `x-family-gateway-host`, `x-family-gateway-proto`, and standard `x-forwarded-*` headers. The backend requires the shared proxy secret (except `GET`/`HEAD /api/health`) and only trusts the validated client IP header when the secret matches. Direct requests to the Railway domain are rejected for all other paths.

## Required configuration

### Vercel project `family-gateway`

Set these production environment variables in Vercel (never commit real values):

| Variable | Value | Notes |
| --- | --- | --- |
| `GATEWAY_BACKEND_ORIGIN` | `https://<railway-app-public-domain>` | Must be an `https://` origin with no path, query, fragment, or credentials. |
| `GATEWAY_PROXY_SECRET` | 32–512 characters, no whitespace | Sensitive; must equal Railway `PROXY_SHARED_SECRET`. Generate with `openssl rand -base64 48`. |

If either variable is missing or invalid, the proxy fails closed: static files still load, but `/api/*` and `/auth/*` return `503` with `error.code = "proxy_not_configured"` and `Cache-Control: no-store`. When `/api/session` cannot be reached (including a static-only Vercel 404 or a proxy `503`), the sign-in page reports that the backend is unavailable and does not claim Google/OIDC is unconfigured; the OIDC-not-configured message appears only after the backend session endpoint responds with `auth.google: false`. Preview deployments do not receive production variables unless preview variables are also configured.

### Railway service

Create the backend service in the same Railway project/environment as PostgreSQL so it can use the private `postgres.railway.internal` endpoint. Set:

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables production checks: HTTPS base URL, PostgreSQL required, TLS required for non-loopback hosts, no `AUTH_DEV_MODE`. |
| `APP_BASE_URL` | `https://family-gateway.vercel.app` | Single public origin. Session/state cookies are `Secure`, `HttpOnly`, `SameSite=Lax` on this host. |
| `HOST` | `0.0.0.0` | Railway containers must bind outside loopback. |
| `PORT` | Railway-provided | Do not override; the server reads `PORT`. |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | Reference the Postgres service variable. Use the private endpoint; do not expose Postgres publicly. |
| `DATABASE_SCHEMA` | `public` | Must match the migration target. |
| `DATABASE_SSL_MODE` | `require` (or `verify-full` with a CA file) | Production refuses `disable` on non-loopback hosts. See TLS notes below. |
| `DATABASE_MIGRATION_URL` | Optional owner/migrator URL | Used only by `npm run db:migrate` (including `preDeployCommand`); must resolve to the same PostgreSQL cluster and database name as `DATABASE_URL`. If unset, `db:migrate` uses `DATABASE_URL`, which then needs DDL privileges. |
| `FAMILY_GATEWAY_ENCRYPTION_KEY` | `openssl rand -base64 32` output | Required, stable, backed up. Changing it makes stored provider keys unreadable. |
| `PROXY_SHARED_SECRET` | Same value as Vercel `GATEWAY_PROXY_SECRET` | Enables proxy authentication and trusted client-IP forwarding. Mutually exclusive with `TRUST_PROXY`. |
| `TRUST_PROXY` | `false` (default) | Do not enable together with `PROXY_SHARED_SECRET`; the server rejects that combination. |
| `OIDC_ISSUER` | `https://accounts.google.com` | Default. |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | Google OAuth Web client credentials | Required for Google sign-in; use secrets, never commit. |
| `OIDC_REDIRECT_URI` | `https://family-gateway.vercel.app/auth/callback` | Register this exact URI in Google Cloud. Defaults to `<APP_BASE_URL>/auth/callback`. |
| `AUTH_DEV_MODE` | `false` | Production refuses `true`. |
| `OPENCODE_PILOT_ENABLED` | `false` | Experimental pilot is fail-closed on PostgreSQL. |
| `RAILPACK_NODE_VERSION` | Optional, e.g. `26` | `package.json` requires Node `>=22.13`; tested on Node 26.10. |

Conventional provider base URLs default to HTTPS (`https://openrouter.ai/api/v1`, `https://api.anthropic.com`, `https://api.openai.com`). Do not override them in production.

#### PostgreSQL TLS notes for the live Railway database

Inspected read-only on 2026-12-20: the `Postgres` service uses `ghcr.io/railwayapp-templates/postgres-ssl:18`, runs PostgreSQL 18.7, has no public domain, and generates an internal CA. Its server certificate is valid for `DNS:localhost` and `DNS:postgres.railway.internal`; the CA is stored inside the Postgres volume at `/var/lib/postgresql/data/certs/root.crt` and is not exposed as a service variable.

- `DATABASE_SSL_MODE=require` encrypts the connection but does not verify the server certificate identity. Production refuses `disable` for non-loopback hosts.
- `DATABASE_SSL_MODE=verify-full` requires `DATABASE_SSL_CA_PATH` to point to a readable PEM CA file inside the app service at runtime. The PostgreSQL volume is not mounted in the app service. To use verified TLS, stage the CA PEM as a secret/config file in the app service (with approval) and set both variables; the current code reads a file path, not a PEM environment variable. Do not put the CA or any credential in the repository.

## Migrations and secrets safety

- Serving processes never create schemas, run migrations, or execute DDL. They perform read-only schema/grant readiness checks and fail closed if migrations or runtime grants are missing.
- `railway.json` runs `npm run db:migrate` as `preDeployCommand` before the new deployment receives traffic. It takes a PostgreSQL advisory lock, applies each migration transactionally, verifies cluster/database identity, and verifies the runtime role's schema contract and grants after migrating. If it fails, the deployment fails.
- First deployment will migrate the live database through `preDeployCommand`. Only deploy after explicit approval of that migration; do not run `db:migrate` against the live database from this PR.
- To use a least-privilege runtime role, create `app_migrator` and `app_runtime` roles and grants as documented in the README, set `DATABASE_MIGRATION_URL` to the migrator URL and `DATABASE_URL` to the runtime URL, then let `preDeployCommand` migrate. Never point tests or local commands at the live database.
- `.env`, `.env.*`, data directories, test files, keys, and certificates are excluded from Vercel and Railway uploads by `.vercelignore` and `.railwayignore`. They remain git-ignored. The proxy secret is redacted from application logs and is never written to responses; configuration errors do not echo secret values.
- Rotation: changing `PROXY_SHARED_SECRET` and Vercel `GATEWAY_PROXY_SECRET` together invalidates stale proxies immediately. Rotate immediately if either value may have leaked. Treat database URLs, OIDC client secret, encryption key, and proxy secret as sensitive in dashboards and CI.

## Live state found on 2026-12-20 (read-only inspection)

### Railway

- Workspace `Birat Koirala's Projects`; project `family-gateway-db` (`ee57e633-7eb5-4da3-8667-22e6a0b3554d`); environment `production` (`e91c7342-a200-4d02-88e7-76bdce7a5272`).
- Only service: `Postgres` (`870e91dc-c6e8-4f1b-b64f-db5b82a7cb33`), image `ghcr.io/railwayapp-templates/postgres-ssl:18`, deployment `SUCCESS`, volume `postgres-volume` (5000 MB), region `europe-west4-drams3a` (EU West), 1 replica. No config-as-code file is attached to the service.
- `DATABASE_URL` exists in the Postgres service variables (private host `*.railway.internal`, port 5432, no query parameters). No public domain is attached to Postgres.
- No app service, app domain, or `family-gateway` service exists in the project. The local CLI is not linked to the project and nothing was modified.

### Vercel

- Project `family-gateway` (`prj_skADaPKYqYiphEAAsHOiXSrT6jg0`), team `biratkks-projects`, production branch `main`, root `.`, Node 26.x, framework preset Other, build command `npm run build`, output directory `dist/client`. No environment variables, no routing rules. Bulk redirects are unavailable on Hobby (not needed).
- Aliases include `family-gateway.vercel.app` → current production deployment. Live behavior is static-only: `/` returns HTML with `Cache-Control: public, max-age=0, must-revalidate` and no CSP; `/api/health` returns Vercel `404 NOT_FOUND`. GitHub-triggered preview aliases exist for feature branches.

## Exact prerequisites before going live (approval required)

1. **Railway:** create a backend service in project `family-gateway-db` / environment `production`, region `europe-west4-drams3a` (to share the private Postgres network and reduce latency), connected to the repository's `main` branch with config file `railway.json`. This creates a billable resource and requires explicit approval.
2. **Railway:** attach the Postgres service variables (at minimum reference `${{Postgres.DATABASE_URL}}`) and set every variable in the Railway table above. Generate `FAMILY_GATEWAY_ENCRYPTION_KEY` and `PROXY_SHARED_SECRET` in the dashboard or a secret manager; never paste them into committed files.
3. **Railway:** create a public HTTPS domain for the backend (for example `family-gateway-production.up.railway.app`); leave Postgres without a public domain. Only requests carrying `PROXY_SHARED_SECRET` are accepted on the backend domain (plus `/api/health`).
4. **Vercel:** set production `GATEWAY_BACKEND_ORIGIN` to the Railway app public origin and `GATEWAY_PROXY_SECRET` to the same value as `PROXY_SHARED_SECRET`, then deploy the merged `main` branch. Until then the live site remains static-only and the proxy returns `503`.
5. **Google Cloud:** add `https://family-gateway.vercel.app/auth/callback` as an authorized redirect URI for the OIDC Web client; confirm `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET` correspond to that client.
6. **Migration approval:** the first Railway deployment runs `npm run db:migrate` via `preDeployCommand`, which will create the schema in the live Postgres database. Approve this explicitly before deploying. If role separation is wanted, provision the roles/grants first.
7. **Post-deploy verification:** confirm the new Railway deployment reaches `SUCCESS`; confirm Vercel production deployment is Ready and `family-gateway.vercel.app` points to it; check `/api/health` via the Vercel origin returns `200` with `Cache-Control: no-store`; check direct Railway `/api/session` without the proxy secret returns `403`; check `/` provides CSP and `Cache-Control: no-store`; complete Google sign-in through the Vercel origin; verify Railway logs show the resolved client IP and no secrets.

## Local verification

Run the normal suites, then a disposable loopback PostgreSQL instance (never a shared or live database):

```sh
npm run build
npm test
npm run test:e2e
docker run --rm -d --name fg-pg-test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=family_gateway_test -p 127.0.0.1:55432:5432 postgres:17-alpine
TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/family_gateway_test npm test
TEST_DATABASE_URL=postgresql://postgres:test@127.0.0.1:55432/family_gateway_test npm run test:e2e
docker stop fg-pg-test
```

The conditional PostgreSQL HTTPS E2E, the single-origin deployment proxy E2E, and the sign-in availability E2E are in `test/e2e/`. The two PostgreSQL-dependent tests require `TEST_DATABASE_URL` and skip explicitly otherwise; `signin-availability.test.ts` runs without PostgreSQL against the built client. They use mock TLS OIDC/provider upstreams, a local HTTPS proxy, and a disposable PostgreSQL database where needed. They do not verify live Vercel, Railway, Google, provider, or DNS/TLS endpoints.
