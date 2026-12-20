# Production deployment: Vercel frontend + Railway backend/PostgreSQL

This guide describes the intended production topology. Configuration in this repository does not modify live Vercel or Railway projects until a deployment is approved and run.

## Topology

- **Single origin:** `https://family-gateway.vercel.app` serves the built React client and proxies `/api/*` and `/auth/*` to the Railway backend through the Vercel Function in `api/gateway.ts`. `vercel.json` rewrites explicit `/api`, `/api/(.*)`, `/auth`, and `/auth/(.*)` paths to that function so single- and multi-segment proxy routes both work while preserving the original request path. `tsconfig.json` enables `rewriteRelativeImportExtensions` so Vercel-emitted `.js` function modules import the transpiled `.js` files instead of unresolved `.ts` specifiers.
- **Vercel static hosting:** `dist/client` (Vite build). `vercel.json` declares SPA fallbacks, security headers, `no-store` for HTML and explicit `/api`/`/auth` header rules, and immutable caching for hashed `/assets/` plus 7-day caching for `/fonts/`.
- **Vercel proxy function:** explicitly sets `Cache-Control: no-store` and security headers on every response it produces (including its own errors). Vercel platform-generated errors outside the function (routing/404/crash responses) are subject to Vercel applying the `vercel.json` header rules; that platform behavior is not verified by local tests and must be checked after an approved deployment.
- **Railway backend:** `railway.json` builds with `npm run build:server` using the focused `tsconfig.server.json` (server sources only) and starts the Fastify server (`src/server.ts`) against Railway PostgreSQL. `/api/health` is the health check. `preDeployCommand` runs `npm run db:migrate` as a separate step; the serving process never migrates PostgreSQL. `.railwayignore` excludes `client/`, `api/`, `docs/`, `test/`, `scripts/`, and local/build artifacts, so the Railway upload and build do not depend on the Vercel client or docs generator. Vercel builds the client separately with the full `npm run build`.
- **Trusted forwarding:** the proxy only runs on Vercel's platform. It prefers Vercel's platform-set `x-vercel-forwarded-for`, falls back to Vercel's platform-set `x-real-ip`, and never treats a client-supplied `x-forwarded-for` alone as a verified client IP. If neither platform header is present, the proxy omits the client IP header and the backend falls back to the connection peer. The proxy strips client-supplied forwarding/proxy headers and sends an authenticated proxy header plus `x-family-gateway-client-ip`, `x-family-gateway-host`, `x-family-gateway-proto`, and standard `x-forwarded-*` headers. The backend requires `PROXY_SHARED_SECRET` (except `GET`/`HEAD /api/health`) and trusts only the validated `x-family-gateway-client-ip` header when the secret matches. Direct requests to the Railway domain without the secret are rejected for all other paths. Request logs include `clientAddress` from that validated header only when the proxy secret is valid; otherwise they record the peer `remoteAddress`.
- **Local simulation caveat:** local tests exercise the actual proxy handler and backend; the local HTTPS edge only simulates the Vercel rewrites/headers and Railway TLS terminator. A local `vercel build` test also verifies the generated routing config, emitted function module imports, and the built function itself, but real Vercel edge routing/header application and platform-generated error headers are not proven until an approved deployment is checked.

## Required configuration

### Vercel project `family-gateway`

Set these production environment variables in Vercel (never commit real values):

| Variable | Value | Notes |
| --- | --- | --- |
| `GATEWAY_BACKEND_ORIGIN` | `https://<railway-app-public-domain>` | Must be an `https://` origin with no path, query, fragment, or credentials. |
| `GATEWAY_PROXY_SECRET` | 32–512 characters, no whitespace | Sensitive; must equal Railway `PROXY_SHARED_SECRET`. Generate with `openssl rand -base64 48`. |

If either variable is missing or invalid, the proxy fails closed: static files still load, but `/api/*` and `/auth/*` return `503` with `error.code = "proxy_not_configured"` and `Cache-Control: no-store`. When `/api/session` cannot be reached (static-only Vercel 404, proxy `503`, network error) or returns a malformed/HTML `200` response, the sign-in page reports that the backend is unavailable and does not claim Google/OIDC is unconfigured; the OIDC-not-configured message appears only after a valid session response with `auth.google: false`. Preview deployments do not receive production variables unless preview variables are also configured.

### Railway service

Create the backend service in the same Railway project/environment as PostgreSQL so it can use the private `postgres.railway.internal` endpoint. Set:

| Variable | Value | Notes |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enables production checks: HTTPS base URL, PostgreSQL required, verified TLS required, no `AUTH_DEV_MODE`. |
| `APP_BASE_URL` | `https://family-gateway.vercel.app` | Single public origin. Session/state cookies are `Secure`, `HttpOnly`, `SameSite=Lax` on this host. |
| `HOST` | `0.0.0.0` | Railway containers must bind outside loopback. |
| `PORT` | Railway-provided | Do not override; the server reads `PORT`. |
| `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` | Reference the Postgres service variable. Use the private endpoint; do not expose Postgres publicly. |
| `DATABASE_SCHEMA` | `public` | Must match the migration target. |
| `DATABASE_SSL_MODE` | `verify-full` (production default) | Production rejects `require` and insecure `sslmode` values for non-loopback hosts and refuses `disable`. Verified TLS uses system CAs or a configured CA. See TLS notes below. |
| `DATABASE_SSL_CA_PATH` / `DATABASE_SSL_CA_PEM` | Optional runtime CA | PEM file path or PEM text; requires `verify-full`; set at most one. Do not commit CA material. |
| `DATABASE_MIGRATION_URL` | Optional owner/migrator URL | Used only by `npm run db:migrate` (including `preDeployCommand`); must resolve to the same PostgreSQL cluster and database name as `DATABASE_URL`. If unset, `db:migrate` uses `DATABASE_URL`, which then needs DDL privileges. |
| `DATABASE_MIGRATION_SSL_CA_PATH` / `DATABASE_MIGRATION_SSL_CA_PEM` | Optional migration CA | Independent from the runtime CA; requires `verify-full`; requires `DATABASE_MIGRATION_URL`. |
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

#### PostgreSQL TLS notes

Production requires verified TLS with hostname and certificate verification (`verify-full`). `DATABASE_SSL_MODE=require` and URL `sslmode` values `require`, `prefer`, `allow`, and `no-verify` are rejected in production; the adapter also verifies certificates whenever TLS is enabled. `verify-full` uses system CAs when no CA is configured, or the runtime CA from `DATABASE_SSL_CA_PATH`/`DATABASE_SSL_CA_PEM`. Migration connections use only `DATABASE_MIGRATION_SSL_CA_PATH`/`DATABASE_MIGRATION_SSL_CA_PEM` and fail with clear errors naming the offending variable. A CA setting with any mode other than `verify-full` is rejected.

The existing Railway PostgreSQL service has no public domain and uses an internally generated server certificate and CA for its private hostname; that CA is not exposed as a service variable. Because the backend service does not receive database storage, verified TLS requires staging the CA in the backend service (for example as the `DATABASE_SSL_CA_PEM` secret, plus `DATABASE_MIGRATION_SSL_CA_PEM` if a separate migration connection is used) or using a certificate chain verifiable through system CAs. Obtaining the CA requires explicit approval from the database operator; never put CA material or credentials in the repository. Local tests use disposable loopback PostgreSQL instances, including disposable TLS servers for the `verify-full`/CA integration tests, and simulated HTTPS edges for production-like flows; they never contact a live database.

## Migrations and secrets safety

- Serving processes never create schemas, run migrations, or execute DDL. They perform read-only schema/grant readiness checks and fail closed if migrations or runtime grants are missing.
- `railway.json` runs `npm run db:migrate` as `preDeployCommand` before the new deployment receives traffic. It takes a PostgreSQL advisory lock before schema DDL, applies each migration transactionally, verifies cluster/database identity, and verifies the runtime role's schema contract and grants after migrating. If it fails, the deployment fails.
- First deployment will migrate the live database through `preDeployCommand`. Only deploy after explicit approval of that migration; do not run `db:migrate` against the live database from this PR.
- To use a least-privilege runtime role, create `app_migrator` and `app_runtime` roles and grants as documented in the README, set `DATABASE_MIGRATION_URL` to the migrator URL and `DATABASE_URL` to the runtime URL, then let `preDeployCommand` migrate. Never point tests or local commands at the live database.
- `.env`, `.env.*`, data directories, test files, and key/certificate files are ignored by git (`.env.example` remains tracked) and excluded from Vercel and Railway uploads by `.vercelignore` and `.railwayignore`. The proxy secret is redacted from application logs and is never written to responses; configuration errors do not echo secret values.
- Rotation: changing `PROXY_SHARED_SECRET` and Vercel `GATEWAY_PROXY_SECRET` together invalidates stale proxies immediately. Rotate immediately if either value may have leaked. Treat database URLs, CA material, OIDC client secret, encryption key, and proxy secret as sensitive in dashboards and CI.

## Read-only live summary (2026-12-20)

- **Railway:** project `family-gateway-db` / environment `production` contains only a private PostgreSQL service. There is no backend app service, no app domain, and no public database domain. Nothing was modified and no credentials were printed.
- **Vercel:** project `family-gateway` deploys from `main` with root `.`, Node 26.x, framework Other, build `npm run build`, output `dist/client`. At inspection it had no environment variables or routing rules, and the live production alias was static-only: `/` returned 200 HTML, while `/api/health`, `/api/session`, and `/auth/google` returned Vercel `404 NOT_FOUND`. That static-only deployment is why the hosted sign-in page could not reach the session API.

## Prerequisites before going live (approval required)

1. **Railway service (billable resource):** Create a backend service in project `family-gateway-db` / environment `production`, in the same region as the database, connected to the repository's `main` branch with config file `railway.json`. This creates a billable resource and requires explicit approval. Complete the variables, domain, and migration approval below before treating any deployment as live.
2. **Railway variables:** Attach the Postgres service variables (at minimum reference `${{Postgres.DATABASE_URL}}`) and set every variable in the Railway table above. Provide the PostgreSQL runtime CA through exactly one of `DATABASE_SSL_CA_PEM` or `DATABASE_SSL_CA_PATH` (or use system CAs) and, if a separate migration connection is used, the migration CA through exactly one of `DATABASE_MIGRATION_SSL_CA_PEM` or `DATABASE_MIGRATION_SSL_CA_PATH` (with `DATABASE_MIGRATION_URL`); `DATABASE_SSL_MODE` must be `verify-full` or omitted to use the production default. Production rejects `require`. Generate `FAMILY_GATEWAY_ENCRYPTION_KEY` and `PROXY_SHARED_SECRET` in the dashboard or a secret manager; never commit them.
3. **Railway domain:** Create a public HTTPS domain for the backend; leave Postgres without a public domain. Only requests carrying `PROXY_SHARED_SECRET` are accepted on the backend domain (plus `/api/health`).
4. **Google Cloud:** Add `https://family-gateway.vercel.app/auth/callback` as an authorized redirect URI for the OIDC Web client; confirm `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET` on Railway correspond to that client and `APP_BASE_URL` is `https://family-gateway.vercel.app`.
5. **Vercel variables:** Set production `GATEWAY_BACKEND_ORIGIN` to the Railway app public origin created in step 3 and `GATEWAY_PROXY_SECRET` to the same value as Railway `PROXY_SHARED_SECRET`. Preview deployments need their own proxy variables and redirect URI.
6. **Migration approval and Railway deploy:** The first Railway deployment runs `npm run db:migrate` via `preDeployCommand`, which will create the schema in the live Postgres database. Approve this explicitly before deploying; if role separation is wanted, provision the roles/grants first. Deploy the Railway backend after approval and confirm the deployment reaches `SUCCESS`; the serving process never migrates.
7. **Vercel deploy:** Once the split configuration is approved and merged to `main`, deploy the Vercel project using the production variables from step 5. Until then the live Vercel site remains static-only (or unchanged) and the proxy is not configured.
8. **Post-deploy verification:** Confirm the Vercel production deployment is Ready and `family-gateway.vercel.app` points to it; verify `/api/health` through the Vercel origin returns `200` with `Cache-Control: no-store` and security headers (including for a missing `/api/*` path); check direct Railway `/api/session` without the proxy secret returns `403`; check `/` provides CSP and `Cache-Control: no-store`; check `/auth/google` redirects instead of returning 404; complete Google sign-in through the Vercel origin; verify a provider connect/refresh/disconnect and group invite flow; verify Railway logs include the resolved client IP (`clientAddress`) and no secrets.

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

The PostgreSQL HTTPS E2E and single-origin proxy E2E require `TEST_DATABASE_URL` and skip explicitly otherwise. The sign-in availability E2E runs without PostgreSQL against the built client. `test/unit/deployment-config.test.ts` validates the committed deployment JSON, ignore files, and focused server build configuration; `test/integration/railway-build.test.ts` checks `.railwayignore` with real `git check-ignore --no-index` semantics, stages the repository in an isolated temporary directory, runs `npm ci`, executes the Railway `buildCommand`, and, when `TEST_DATABASE_URL` is set, runs `npm run db:migrate` from the staged context against a disposable loopback PostgreSQL database. `test/integration/vercel-build.test.ts` stages the Vercel upload context with `.vercelignore`, writes temporary fake project metadata under an isolated `HOME` with live credentials removed, and runs the local `vercel build` (the test skips if the `vercel` CLI is unavailable). It checks that generated routes send single- and multi-segment `/api` and `/auth` paths to `api/gateway.ts` with `no-store`/security headers ahead of the rewrites, that emitted function modules contain no unresolved `.ts` import specifiers, and then invokes the actual built function against a local TLS backend to verify forwarding, multi-segment paths, security headers, preserved cookies, path-traversal rejection, and fail-closed `503` behavior without proxy configuration. This local build proof does not deploy or contact live Vercel, Railway, or staging credentials, and it does not verify real Vercel edge routing or platform-generated error headers. The local HTTPS edge in `test/e2e/deployment-proxy.test.ts` simulates Vercel rewrites/headers and Railway TLS termination while exercising the real production proxy handler and backend. These tests do not verify real Vercel routing/header application, platform-generated error headers, live Railway/Google/provider endpoints, or DNS/TLS.
