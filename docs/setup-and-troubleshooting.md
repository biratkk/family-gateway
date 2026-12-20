# Setup and troubleshooting

This guide covers sign-in setup and common deployment problems for Family Gateway. The repository's [README](../README.md) has the full configuration reference, database, security, and test details.

## Current feature status

Read this first so the deployment you are setting up matches what the app actually does:

- **Accounts and groups:** Google sign-in (OpenID Connect), private groups, email invitations, member removal/leaving, and group request history work.
- **Provider connections:** Anthropic, OpenAI, and OpenRouter API keys can be connected and verified. Keys are encrypted at rest.
  - **OpenRouter:** shows key-scoped spend and any key limit from `GET /api/v1/key`, labelled as reported, calculated, or unknown. **Usage tracking only.**
  - **Anthropic and OpenAI:** verification only; usage and limits are not read. **Neither yet** (no sharing, no usage tracking).
- **Allowance sharing:** **off for Anthropic, OpenAI, and OpenRouter.** Request attempts return `409 sharing_unsupported`, and no request, share, reservation, or balance change is created. Member-to-member provider allowance sharing is **not** a supported feature today. See [Provider sharing research](./provider-sharing-research.md).
- **OpenCode pilot:** opt-in, experimental, **disabled by default**. It proxies only the signed-in owner's own active OpenRouter connection, uses Chat Completions with streaming and function tools, and can incur charges on the owner's account. It is **not** allowance sharing. It is supported only with local SQLite (no hardlinks) and **fails closed on PostgreSQL**, so leave `OPENCODE_PILOT_ENABLED=false` on Vercel and Railway.
- **Coding tools:** T3Code and Pi are unavailable. Only the opt-in OpenCode pilot exists.
- **Database:** local development can use SQLite. **Production requires PostgreSQL 14+** with migrations run separately (`npm run db:migrate`) before serving. The serving process never migrates PostgreSQL and fails closed if the schema or runtime grants are missing.

No implementation or provider API behavior was changed in this documentation branch.

## Local quick start

```sh
npm install
cp .env.example .env
openssl rand -base64 32
```

Put the generated value in `FAMILY_GATEWAY_ENCRYPTION_KEY` in `.env`. Keep it stable: changing it makes existing stored provider keys unreadable. Then choose one sign-in method:

- **Google:** set `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` (next section).
- **Local development only:** set `AUTH_DEV_MODE=true`. The server refuses to start with `AUTH_DEV_MODE=true` when `NODE_ENV=production`.

For local SQLite, leave `DATABASE_URL` empty and run:

```sh
npm run build
npm start
```

For development with hot reload, run `npm run dev` and `npm run dev:client` in separate terminals and open the URL Vite prints. `AUTH_DEV_MODE=true` is required for the local sign-in form. `npm run build` creates `dist/client`; the server serves it from `CLIENT_DIST_PATH` (default `dist/client`).

## Google sign-in setup

Family Gateway uses Google OpenID Connect with the `openid email profile` scopes only. It does not request Gmail, Drive, Calendar, or other Google API scopes, and Google sign-in is separate from AI provider key connections.

1. Open the [Google Auth Platform](https://console.developers.google.com/auth/overview) and create or select a Google Cloud project.
2. Register the app on the Google Auth Platform and choose an **Audience**:
   - **External:** available to any Google Account. Use this for a normal multi-user deployment. While the publishing status is **Testing**, External apps are limited to up to 100 listed test users. Google documents an exception when the app requests only `openid`, `email`, and `profile` (or their equivalents): test users do not need to be on the trusted list, they do not see the test-user warning, and authorizations do not expire after seven days. Publish the app when you are ready for general users.
   - **Internal:** limits authorization to members of your Google Cloud organization (Google Workspace/Cloud Identity). Use this only when all users belong to that organization.
   - **Personal mode:** works only for the single Google Account that created the app. It does not require verification and is useful for a personal deployment, but it cannot be changed to External or Internal. If you may add other users later, create a separate External project instead. Signing in with a different Google Account returns `client_user_mismatch`.
3. Go to the [Clients page](https://console.developers.google.com/auth/clients), create an OAuth client of type **Web application**, and add the exact authorized redirect URI:
   - Local: `http://localhost:3000/auth/callback` (use your actual port if different; change `APP_BASE_URL` to match).
   - Deployed: `https://<your-domain>/auth/callback`.
   - Google requires HTTPS for redirect URIs except localhost and requires an exact match, including scheme, port, path, and trailing slash. Changes can take from five minutes to a few hours to take effect. See [Manage OAuth Clients](https://support.google.com/cloud/answer/15549257) and [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect).
4. Copy the client ID and client secret when Google shows them. The client secret is only displayed at creation time for clients created under the current console behavior; if you lose it, add a new secret on the client details page and disable the old one.
5. Set these values in `.env` or your platform's environment variables:

```sh
OIDC_ISSUER=https://accounts.google.com
OIDC_CLIENT_ID=<your-client-id>
OIDC_CLIENT_SECRET=<your-client-secret>
APP_BASE_URL=https://<your-domain>
# Optional; defaults to <APP_BASE_URL>/auth/callback
# OIDC_REDIRECT_URI=https://<your-domain>/auth/callback
AUTH_DEV_MODE=false
```

`APP_BASE_URL` must be `https://` in production, must not have a trailing slash, and must match the domain users open and the registered redirect URI. Google's OpenID Connect discovery document is fetched from `https://accounts.google.com/.well-known/openid-configuration` unless `OIDC_DISCOVERY_URL` is set; production requires HTTPS for the issuer, discovery URL, and redirect URI.

## Provider key connections

Connect provider API keys only; Family Gateway does not offer Anthropic, OpenAI, or OpenRouter account sign-in, and it does not connect consumer subscription plans.

- **Anthropic:** verification calls `GET /v1/models?limit=1`. Usage and limits are not read. A Claude Pro/Max subscription or Claude Code login is not an API key and cannot be connected as a shareable allowance.
- **OpenAI:** verification calls `GET /v1/models`. Usage and limits are not read. A ChatGPT subscription or Sign in with ChatGPT plan connection is not supported.
- **OpenRouter:** verification and refresh call `GET /api/v1/key`. The displayed limit is the key's own cap when reported, not your total account credit balance; if no limit is reported, the balance stays unknown. An OpenRouter API key created under an organization can be connected, but Family Gateway does not verify organization membership, workspace budgets, or shared credit pools.

Neither Anthropic nor OpenAI usage tracking is implemented. Do not enter a subscription login, password, or OAuth token into the provider key field. See [Provider sharing research](./provider-sharing-research.md) for the official source review and remaining verification gaps.

## Vercel setup

Vercel documents Fastify backend deployments. According to [Deploy a Fastify App on Vercel](https://vercel.com/docs/frameworks/backend/fastify) (page date: **last updated 2026-12-16**), Vercel detects a server entry point that calls `fastify.listen()` at paths including `src/server.ts` and builds one Vercel Function. This repository has `src/server.ts` and calls `app.listen(...)`, so it matches the documented entrypoint name, but **this repository has no Vercel configuration and has not been tested on Vercel**. Treat the steps below as a checklist to verify in a preview deployment, not as a tested reference deployment.

What is known and what to verify:

- **Node.js:** Vercel supports Node.js 26.x (default for new projects), 24.x, and 22.x. Vercel's [Node.js versions page](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) (page date: **last updated 2026-10-29**) says `engines.node` in `package.json` overrides the project setting and maps ranges such as `>=22.0.0` to the latest 26.x. This repo requires Node.js `>=22.13` and was tested on Node 26.2.
- **Function model:** Vercel Functions use Fluid compute by default for new projects. [Vercel Functions limits](https://vercel.com/docs/functions/limitations) (page date: **last updated 2026-12-11**) lists a default and Hobby maximum duration of 300 seconds, and request/response body limits. Long-running streams and the OpenCode pilot are not a fit for this deployment; keep the pilot off, and it is rejected on PostgreSQL anyway.
- **Database:** Vercel Functions do not provide durable local SQLite storage. `NODE_ENV=production` requires `DATABASE_URL` PostgreSQL and rejects SQLite. Provision a PostgreSQL 14+ database with TLS from your database provider (including options available through the Vercel Marketplace) and use `DATABASE_SSL_MODE=require` or, preferably, `verify-full`. Use `verify-full` with a CA file via `DATABASE_SSL_CA_PATH` if the database does not chain to system CAs and the file is available in the deployed function bundle.
- **Migrations:** Run `npm run db:migrate` separately against the production database before serving the new version, from a trusted workstation or CI job. Do not rely on the Vercel Function to migrate: the serving process never runs PostgreSQL migrations. Use `DATABASE_MIGRATION_URL` for an owner/migration role if you split privileges; runtime uses `DATABASE_URL` only.
- **Client build and static assets:** The server serves files from `CLIENT_DIST_PATH` (`dist/client`). Vercel's Fastify page says it builds one function without a custom build command or output directory; verify in a preview that `npm run build` has produced `dist/client` and that `/` and `/assets/...` load. If the client is missing, configure the build in Vercel project settings (for example, Build Command `npm run build`) and test again. This is not preconfigured in the repository.
- **Proxy headers:** The server rejects `TRUST_PROXY=true`, wildcard, and `/0` values; only `loopback` or explicit IP/CIDR values are accepted. Vercel's edge proxies requests; the docs checked do not publish a fixed proxy CIDR for this app to trust. With `TRUST_PROXY=false`, per-IP rate limits use the immediate connection address and may bucket many users together. Do not set trust-all values; verify rate-limit behavior, and use explicit trusted proxy addresses if you put your own proxy in front.
- **Environment changes:** Vercel environment variables are per environment, and existing deployments keep their old values until redeployed. Set Production and Preview values separately, including their own `APP_BASE_URL` and Google redirect URIs.

Suggested project setup checklist (verify each item):

1. Import the repository into Vercel and keep Root Directory at the repository root.
2. Add project environment variables for Production (and Preview if used):
   - `NODE_ENV=production`
   - `APP_BASE_URL=https://<your-vercel-domain>` (or custom domain)
   - `DATABASE_URL=<PostgreSQL runtime URL with TLS>`
   - `DATABASE_SSL_MODE=verify-full` (or `require` only if you accept encryption without certificate identity verification) and optional `DATABASE_SSL_CA_PATH` for a private CA
   - `DATABASE_SCHEMA=public` (or your chosen schema; migrations and runtime must match)
   - `FAMILY_GATEWAY_ENCRYPTION_KEY=<openssl rand -base64 32>`
   - `OIDC_ISSUER=https://accounts.google.com`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`
   - `AUTH_DEV_MODE=false`
   - `OPENCODE_PILOT_ENABLED=false`
   - `TRUST_PROXY=false` initially, then review the proxy note above
3. Run `npm run db:migrate` against that database before the first deployment and before any schema-changing deployment.
4. Register `https://<your-vercel-domain>/auth/callback` in the Google OAuth client.
5. Deploy a preview and check: `GET /api/health` returns `{"status":"ok"}`; `/` serves the built client; Google sign-in completes; sign-out works; a provider key connects and disconnects; a refused allowance request returns `409 sharing_unsupported`.
6. Confirm cold-start behavior, database connection limits (`DATABASE_POOL_MAX`), and that no loopback-only `HOST` setting prevents Vercel's Fastify adapter from starting. The app defaults `HOST=127.0.0.1`; the repository has not verified how Vercel's Fastify detector treats that bind setting.

## Railway setup

Railway uses [Railpack](https://docs.railway.com/builds/railpack) to detect Node.js apps and runs package scripts. Railway's [PostgreSQL docs](https://docs.railway.com/databases/postgresql) describe a PostgreSQL service deployed from an SSL-enabled image with `DATABASE_URL` available to services in the same project; [reference variables](https://docs.railway.com/variables) let the app service consume it. These steps follow Railway's official docs but have **not been tested against a live Railway deployment in this repository**; Railway's private endpoint TLS support remains unverified here.

1. Create a Railway project, deploy this repository as a service, and add a PostgreSQL service to the same project/environment.
2. Configure the app service variables. Railway injects `PORT` automatically; do not override it unless your service needs a different target port.

```sh
NODE_ENV=production
HOST=0.0.0.0
# PORT is injected by Railway; do not set or override it unless needed.
APP_BASE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
# Replace Postgres with your database service name if it differs.
DATABASE_URL=${{Postgres.DATABASE_URL}}
DATABASE_SSL_MODE=require
DATABASE_SCHEMA=public
FAMILY_GATEWAY_ENCRYPTION_KEY=<openssl rand -base64 32>
OIDC_ISSUER=https://accounts.google.com
OIDC_CLIENT_ID=<your-client-id>
OIDC_CLIENT_SECRET=<your-client-secret>
AUTH_DEV_MODE=false
OPENCODE_PILOT_ENABLED=false
TRUST_PROXY=false
```

Use your custom domain in `APP_BASE_URL` instead of the Railway domain if you add one. The server must listen on `0.0.0.0` and on Railway's injected `PORT`; Railway's [Application Failed to Respond troubleshooting](https://docs.railway.com/networking/troubleshooting/application-failed-to-respond) documents both requirements. `OPENCODE_PILOT_ENABLED=true` is rejected when PostgreSQL is configured, and production refuses SQLite.

3. Build and start settings:
   - **Build Command:** Railpack should detect `npm run build` from `package.json`; set Build Command to `npm run build` if you need to override detection.
   - **Start Command:** `npm start` (Railway's Node detection tries the package `start` script; see [Build and Start Commands](https://docs.railway.com/builds/build-and-start-commands)).
   - **Pre-deploy Command:** `npm run db:migrate` (or leave the command empty and run migrations separately). Railway's [Pre-deploy Command](https://docs.railway.com/deployments/pre-deploy-command) docs say pre-deploy commands run in a separate container with the service's environment variables, changes to the filesystem are not persisted, volumes are not mounted, and a non-zero exit stops the deployment without retry. Set a reasonable Pre-deploy Timeout so a hanging migration cannot hold the deployment open. The serving process still never migrates PostgreSQL.
   - **Healthcheck:** add an HTTP healthcheck with path `/api/health` (any 2xx passes). Railway's [Healthchecks](https://docs.railway.com/deployments/healthchecks) docs say healthchecks use the injected `PORT` and can prevent traffic from moving to a failed deployment.
4. PostgreSQL connection and TLS:
   - The private reference `${{Postgres.DATABASE_URL}}` reaches PostgreSQL over Railway's private network. Railway's [Private Networking](https://docs.railway.com/networking/private-networking) docs describe WireGuard-encrypted service-to-service traffic. The app additionally requires TLS for non-loopback database hosts in production and refuses `DATABASE_SSL_MODE=disable` or `sslmode=disable` on them.
   - Confirm that the selected Railway endpoint accepts TLS. Use `DATABASE_SSL_MODE=require` at minimum, or `verify-full` with a trusted CA or a configured `DATABASE_SSL_CA_PATH` PEM file present in the deployed image. The repository does not assume Railway private endpoints support TLS; if the private endpoint does not accept TLS, use a TLS-capable endpoint/proxy or configure TLS rather than disabling validation. For external access, Railway can expose PostgreSQL through a TCP proxy with `DATABASE_PUBLIC_URL`; that incurs network egress billing per Railway's PostgreSQL docs.
   - If you split migration and runtime roles, set `DATABASE_MIGRATION_URL` for the migration role and keep `DATABASE_URL` on the least-privilege runtime role. Both must target the same cluster/database and use the same `DATABASE_SCHEMA`; grant the runtime role the privileges described in the [README](../README.md#database-selection-and-migrations). Railway's read-only credentials are not a runtime role for this app because the gateway writes.
5. Google redirect URI: add `https://<your-domain>/auth/callback` (for example `https://<service>.up.railway.app/auth/callback`, or your custom domain) to the Google OAuth client and set `APP_BASE_URL` to the same origin without a trailing slash.
6. Proxy headers and rate limits: Railway's [Public Networking specs](https://docs.railway.com/networking/public-networking/specs-and-limits) say Railway sends `X-Real-IP`, `X-Forwarded-Proto: https`, and `X-Forwarded-Host`. The app only trusts forwarding headers from proxy addresses listed in `TRUST_PROXY` (it rejects `TRUST_PROXY=true`, wildcard, and `/0`). Railway's public docs checked do not provide a stable edge proxy CIDR to list. With `TRUST_PROXY=false`, rate limits use the immediate proxy address and can group many clients together; do not set trust-all. If you need accurate client IPs, put a proxy with known addresses in front and set those explicit addresses/CIDRs, then verify.
7. Shutdown and backups: the server drains requests on `SIGTERM`/`SIGINT` before closing the database. Railway can terminate deployments with a kill signal; check Railway's deployment drain setting (`RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, documented in the [Variables Reference](https://docs.railway.com/variables/reference)) and allow enough time for graceful shutdown. Use Railway's PostgreSQL backup/PITR options or your own encrypted backups, and remember that disconnecting a provider clears the live database row but old row versions and backups may retain earlier ciphertext.

## Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Server exits with "No sign-in method is configured" | Neither Google OIDC nor development sign-in is configured | Set `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, or set `AUTH_DEV_MODE=true` for local development only. |
| `FAMILY_GATEWAY_ENCRYPTION_KEY` error on startup | Missing key or key does not decode to exactly 32 bytes | Generate with `openssl rand -base64 32` and keep it stable. Changing it makes existing stored provider keys unreadable. |
| Production refuses to start: `APP_BASE_URL must use https://` | Production URL is HTTP or missing | Set `APP_BASE_URL=https://<your-domain>` without a trailing slash. |
| Production refuses `DATABASE_URL` or SQLite | Production requires PostgreSQL | Set `DATABASE_URL` to a `postgres://` or `postgresql://` URL; leave `DATABASE_PATH` SQLite for local development/tests only. |
| Production refuses `DATABASE_SSL_MODE=disable` or `sslmode=disable` | Insecure TLS on a non-loopback host | Use `require` or `verify-full`; never disable TLS validation for a remote database. |
| TLS certificate verification error | Server certificate is not trusted or hostname does not match | Use a certificate trusted by system CAs with `verify-full`, or set `DATABASE_SSL_CA_PATH` to the correct PEM CA; do not fall back to `disable`. Confirm the database hostname matches the certificate. |
| `db:migrate` fails or serving says schema/grants are missing | Migrations were not run, schema mismatch, wrong database, or missing runtime grants | Run `npm run db:migrate` as a separate step with a migration-capable role; verify both URLs use the same cluster/database and `DATABASE_SCHEMA`; check runtime grants (`USAGE`, table CRUD, sequence `USAGE`, `schema_migrations` `SELECT`). Serving never migrates. |
| Database URL rejected for query parameters | Only one `sslmode` parameter is accepted | Remove other parameters such as `ssl`, `host`, `options`, `sslrootcert`, etc.; use explicit environment variables instead. |
| Google shows `redirect_uri_mismatch` | Redirect URI in Google Cloud does not exactly match the app's URI | Register the exact `<APP_BASE_URL>/auth/callback` (scheme, host, port, path, no trailing slash) and wait for Google changes to propagate (up to a few hours). Check `OIDC_REDIRECT_URI` and `APP_BASE_URL`. |
| Google shows `client_user_mismatch` | The Google project is in Personal mode and a different Google Account is signing in | Personal mode only allows the account that created it. Create a separate External (or Internal) Google Cloud project for other users. |
| Google sign-in redirects to `/signin?error=state` | OIDC state cookie is missing, expired, mismatched, or reused | Retry in the same browser without blocking cookies; check system time; confirm you open the same host/domain as `APP_BASE_URL`; callbacks are single-use and expire after ten minutes. |
| Google sign-in redirects to `/signin?error=provider` or `config` | OIDC discovery/token request failed or Google OAuth config is missing | Verify `OIDC_ISSUER=https://accounts.google.com`, client ID/secret, outbound HTTPS access to Google, and that both ID and secret are set. Check server logs for the safe error reason. |
| "The Family Gateway web client has not been built" | `CLIENT_DIST_PATH` has no `index.html` | Run `npm run build` before `npm start`; on a platform build, verify the client build runs and its output is present in the deployed runtime. |
| `/` works in local dev but API or auth calls fail in Vite dev | Frontend dev server is not proxying to the backend | Run `npm run dev` and `npm run dev:client` together; open the Vite URL; make sure `AUTH_DEV_MODE=true` or Google OIDC is configured in `.env`. |
| Railway shows "Application Failed to Respond" (502) | App is not listening on `0.0.0.0` and Railway's injected `PORT` | Set `HOST=0.0.0.0`, do not hardcode a different port, and confirm the service target port matches. |
| Railway pre-deploy fails and deployment stops | `npm run db:migrate` exited non-zero or timed out | Read pre-deploy logs; check `DATABASE_URL`/`DATABASE_MIGRATION_URL`, schema, and grants; set a Pre-deploy Timeout longer than a normal migration. Pre-deploy containers have no volume and no retry. |
| Vercel deployment times out or cold starts fail | Function duration/body limits, database connection setup, or loopback bind detection | Check Vercel runtime logs; verify `DATABASE_URL` connectivity/TLS and pool size; confirm the Fastify entrypoint starts under Vercel; keep OpenCode pilot off (PostgreSQL rejects it). |
| Vercel serves API but `/` returns 404 or missing assets | Client build not present in the deployment | Verify `npm run build` ran and `dist/client` is available; set a custom Build Command if needed and test a preview. |
| `TRUST_PROXY` startup error | Value is `true`, wildcard, `/0`, malformed, or empty entry | Use `TRUST_PROXY=false`, `loopback` only for a local proxy, or explicit comma-separated IP/CIDR addresses of your trusted proxy. |
| Rate limits trigger too often behind a proxy/platform | The app sees the proxy address as the client IP | Set `TRUST_PROXY` to the actual proxy addresses/CIDRs (not wildcard), or accept per-proxy rate limiting. Verify with the platform's documented headers. |
| Provider key rejected when connecting | Wrong key type, whitespace, expired/revoked key, redirect response, or provider outage | Use an API key for that provider (not a subscription login or OAuth token), copy it cleanly, check it in the provider console, and ensure provider base URLs use HTTPS. Upstream redirects are rejected. |
| OpenRouter balance shows unknown | `GET /api/v1/key` reported no key limit | This is expected: a key with no limit has an unknown balance. A key limit is a cap, not your account credit balance. Refresh after changing the key limit. |
| Anthropic or OpenAI shows "Usage tracking not available yet" | Usage tracking is not implemented for those providers | Expected. Connecting a key only verifies it; no usage or balance is invented. |
| "Sharing not supported" / request returns `409 sharing_unsupported` | Allowance sharing is gated off for every launch provider | Expected. No request or balance change is created; see [Provider sharing research](./provider-sharing-research.md). |
| OpenCode pilot returns disabled/403 or refuses to start | Pilot is off, not configured with tier/model slug, or PostgreSQL is configured | Leave `OPENCODE_PILOT_ENABLED=false` on PostgreSQL/Vercel/Railway. The pilot is SQLite-only and owner-only, not sharing. On SQLite, set a valid `OPENCODE_PILOT_TIER_ALIAS` and a fixed `OPENCODE_PILOT_MODEL_SLUG`, not a routing alias such as `openrouter/auto`. |
| SQLite startup says another writer holds the database | Another cooperating gateway process or `db:migrate` holds the sidecar lock | Run one cooperating gateway process per canonical database pathname. Direct SQLite tools/bypass tools are not blocked by the sidecar; do not use hardlinks or live-copy a running database. |
| Disconnect succeeded but database/backup still has old data | Credential clearing is logical, not physical erasure | On SQLite, WAL cleanup is best-effort and deferred if blocked; on PostgreSQL, old row versions/WAL/backups can remain until vacuum/retention expiry. Use encrypted, access-controlled backups and expire them per policy. |

## Verification notes

- This branch changes documentation only. No app behavior, deploy configuration, provider connection logic, or sharing gate was changed.
- Google, Vercel, and Railway steps come from the official documentation linked in each section and the repository's own configuration checks; they have not been exercised against live Google Cloud, Vercel, Railway, or provider accounts in this branch.
- The repository's tests use mock OIDC and provider upstreams and fake keys. They do not verify live provider terms, live provider usage/limits, live Google sign-in, or live Vercel/Railway deployment behavior.

## Platform source links

- Google: [Manage OAuth Clients](https://support.google.com/cloud/answer/15549257), [Manage App Audience](https://support.google.com/cloud/answer/15549945), [Get started with Google Auth Platform](https://support.google.com/cloud/answer/15544987), [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) (all undated; accessed 2026-12-20).
- Vercel: [Deploy a Fastify App on Vercel](https://vercel.com/docs/frameworks/backend/fastify) (last updated 2026-12-16), [Supported Node.js Versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) (last updated 2026-10-29), [Vercel Functions Limits](https://vercel.com/docs/functions/limitations) (last updated 2026-12-11), [Environment variables](https://vercel.com/docs/environment-variables) (last updated 2026-11-08), [Configuring a Build](https://vercel.com/docs/builds/configure-a-build) (last updated 2026-12-15).
- Railway: [Railpack](https://docs.railway.com/builds/railpack), [PostgreSQL](https://docs.railway.com/databases/postgresql), [Using Variables](https://docs.railway.com/variables), [Build and Start Commands](https://docs.railway.com/builds/build-and-start-commands), [Add a Pre-Deploy Command](https://docs.railway.com/deployments/pre-deploy-command), [Healthchecks](https://docs.railway.com/deployments/healthchecks), [Public Networking](https://docs.railway.com/networking/public-networking), [Public Networking specs and limits](https://docs.railway.com/networking/public-networking/specs-and-limits), [Private Networking](https://docs.railway.com/networking/private-networking), [Application Failed to Respond](https://docs.railway.com/networking/troubleshooting/application-failed-to-respond) (all undated; accessed 2026-12-20).
