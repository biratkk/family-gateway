# Setup and troubleshooting

This guide covers sign-in setup, deployment topology status, standalone platform checklists, and common deployment problems for Family Gateway. The repository's [README](../README.md) has the full configuration reference, database, security, and test details.

## Deployment topology

**Target architecture: Vercel frontend/proxy + Railway Fastify backend/PostgreSQL.** The explicit setup guide for this split deployment is **pending in PR6 and is not merged into this branch or current `main`**. Current `main` also does not contain the proxy/backend-origin configuration for this topology. Do not treat this document, the standalone checklists below, or PR4 as implementing or verifying the split deployment, and do not assume it works until that work is merged and tested.

In the target split:

| Component | Platform | Responsibility and configuration |
| --- | --- | --- |
| Frontend and proxy | Vercel | Serves the built web client and proxies API/auth traffic to the backend. Receives only the **backend origin** and **proxy secret**. Do not put the database URL, Google OIDC client secret, or `FAMILY_GATEWAY_ENCRYPTION_KEY` on Vercel in this topology. |
| Fastify backend and database | Railway | Runs the Fastify server and PostgreSQL, and holds `DATABASE_URL`, database TLS/migration settings, Google OIDC credentials, `FAMILY_GATEWAY_ENCRYPTION_KEY`, and the other backend secrets. `APP_BASE_URL` is the public **Vercel frontend origin**, not the Railway domain. The Google authorized redirect URI is therefore on the Vercel origin (`https://<vercel-origin>/auth/callback`). |
| Data and sign-in flow | Both | Browsers reach the Vercel frontend origin; the Vercel proxy authenticates to the Railway backend with the proxy secret; Google sign-in returns to the Vercel origin callback and is proxied to the backend. |

The exact proxy configuration, environment variable names, and deployment steps belong to the pending deployment guide in PR6. Until it is merged, treat the env names and steps here only as the responsibilities above and do not deploy the split as if it were already supported.

**Standalone alternatives (not the target architecture; unverified in this repository).** The Vercel-only and Railway-only sections below are separate standalone alternatives where one platform runs the whole Fastify app. They are documented from official platform docs and repository configuration checks, have not been tested against live Vercel or Railway deployments here, and are not a supported substitute for the pending split-topology guide. In particular, the standalone Vercel checklist places database, OIDC, and encryption settings on Vercel because Vercel would run the whole app; the standalone Railway checklist uses the Railway domain as `APP_BASE_URL` because Railway would serve the app and browser requests directly. Neither matches the target split.

## Current feature status

Read this first so the deployment you are setting up matches what the app actually does:

- **Accounts and groups:** Google sign-in (OpenID Connect), private groups, email invitations, member removal/leaving, and group request history work.
- **Provider connections:** Anthropic, OpenAI, and OpenRouter API keys can be connected and verified. Keys are encrypted at rest.
  - **OpenRouter:** shows key-scoped spend and any key limit from `GET /api/v1/key`, labelled as reported, calculated, or unknown. **Usage tracking only.**
  - **Anthropic and OpenAI:** verification only; usage and limits are not read. **Neither yet** (no sharing, no usage tracking).
- **Allowance sharing:** **off for Anthropic, OpenAI, and OpenRouter.** Request attempts return `409 sharing_unsupported`, and no request, share, reservation, or balance change is created. Member-to-member provider allowance sharing is **not** a supported feature today. See [Provider sharing research](./provider-sharing-research.md).
- **OpenCode pilot:** opt-in, experimental, **disabled by default**. It proxies only the signed-in owner's own active OpenRouter connection, uses Chat Completions with streaming and function tools, and can incur charges on the owner's account. It is **not** allowance sharing. It is supported only with local SQLite (no hardlinks) and **fails closed on PostgreSQL**, so leave `OPENCODE_PILOT_ENABLED=false` on PostgreSQL deployments (including the Railway backend in the target split and the standalone alternatives).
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

## Vercel-only standalone setup (alternative, not the target split topology)

> **Standalone alternative:** This section runs the entire Fastify app on Vercel with a separate PostgreSQL database. It is **not** the Vercel frontend/proxy side of the target architecture. In the target split, Vercel only receives the backend origin and proxy secret, while database, OIDC, and encryption secrets live on Railway; the explicit target guide is pending in PR6.

Vercel documents Fastify backend deployments. According to [Deploy a Fastify App on Vercel](https://vercel.com/docs/frameworks/backend/fastify) (page date: **last updated 2026-12-16**), Vercel detects a server entry point that calls `fastify.listen()` at paths including `src/server.ts` and builds one Vercel Function. This repository has `src/server.ts` and calls `app.listen(...)`, so it matches the documented entrypoint name, but **this repository has no Vercel configuration and has not been tested on Vercel**. Treat the steps below as a standalone checklist to verify in the deployment, not as a tested or supported reference deployment.

> **First deployment is production.** Vercel's [Environments](https://vercel.com/docs/deployments/environments) (page date: **last updated 2026-12-16**) and Fastify deployment docs say the first deployment of a new project is always a production deployment, even when importing a Git repository, deploying from a non-production branch, or running `vercel` or `vercel deploy` without `--prod`. It builds with **Production** environment variables; variables scoped only to Preview are not available to it. Complete the Production environment variables, the production database migration, and the production Google redirect URI before that first deployment. If the production domain is not assigned until after the project is created or deployed, update `APP_BASE_URL` and the Google callback and redeploy before relying on sign-in. Treat deployments as previews only after the first deployment.

What is known and what to verify:

- **Node.js:** Vercel supports Node.js 26.x (default for new projects), 24.x, and 22.x. Vercel's [Node.js versions page](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) (page date: **last updated 2026-10-29**) says `engines.node` in `package.json` overrides the project setting and maps ranges such as `>=22.0.0` to the latest 26.x. This repo requires Node.js `>=22.13` and was tested on Node 26.2.
- **Function model:** Vercel Functions use Fluid compute by default for new projects. [Vercel Functions limits](https://vercel.com/docs/functions/limitations) (page date: **last updated 2026-12-11**) lists a default and Hobby maximum duration of 300 seconds, and request/response body limits. Long-running streams and the OpenCode pilot are not a fit for this deployment; keep the pilot off, and it is rejected on PostgreSQL anyway.
- **Database:** Vercel Functions do not provide durable local SQLite storage. `NODE_ENV=production` requires `DATABASE_URL` PostgreSQL and rejects SQLite. Provision a PostgreSQL 14+ database with TLS from your database provider (including options available through the Vercel Marketplace) and use `DATABASE_SSL_MODE=require` or, preferably, `verify-full`. Use `verify-full` with a CA file via `DATABASE_SSL_CA_PATH` for the runtime connection if the database does not chain to system CAs and the file is available in the deployed function bundle. For a separate migration connection, use `DATABASE_MIGRATION_SSL_CA_PATH` for its private CA; the runtime and migration CA variables are not shared, and each CA path requires its connection to resolve to `verify-full`.
- **Migrations:** Run `npm run db:migrate` separately against the production database before the first deployment and before serving any later schema-changing version, from a trusted workstation or CI job. Do not rely on the Vercel Function to migrate: the serving process never runs PostgreSQL migrations. If you split privileges, set `DATABASE_MIGRATION_URL` for an owner/migration role and `DATABASE_MIGRATION_SSL_CA_PATH` for its private CA if needed; runtime uses `DATABASE_URL` and `DATABASE_SSL_CA_PATH` only. Both URLs must target the same database and `DATABASE_SCHEMA`, and supplying either CA path requires the corresponding connection to have effective `verify-full` (for example, `DATABASE_SSL_MODE=verify-full`).
- **Client build and static assets:** The server serves files from `CLIENT_DIST_PATH` (`dist/client`). Vercel's Fastify page says it builds one function without a custom build command or output directory; verify in the production deployment (and any later previews) that `npm run build` has produced `dist/client` and that `/` and `/assets/...` load. If the client is missing, configure the build in Vercel project settings (for example, Build Command `npm run build`) and deploy again. This is not preconfigured in the repository.
- **Proxy headers:** The server rejects `TRUST_PROXY=true`, wildcard, and `/0` values; only `loopback` or explicit IP/CIDR values are accepted. Vercel's edge proxies requests; the docs checked do not publish a fixed proxy CIDR for this app to trust. With `TRUST_PROXY=false`, per-IP rate limits use the immediate connection address and may bucket many users together. Do not set trust-all values; verify rate-limit behavior, and use explicit trusted proxy addresses if you put your own proxy in front.
- **Environment changes:** Vercel environment variables are per environment, and existing deployments keep their old values until redeployed. Set Production values before the first deployment. Preview variables apply to Preview deployments after the first deployment; use their own `APP_BASE_URL`, Google redirect URIs, and preferably a separate database. Development variables are for local development (`vercel dev` or `vercel env pull`), not for deployed Production or Preview deployments.

Suggested project setup checklist (verify each item):

1. Import the repository into Vercel, keep Root Directory at the repository root, and configure the project without triggering the first production deployment until the production items below are ready. On the import screen, add the Production environment variables before selecting Deploy; with the Vercel CLI, link the project and add the Production variables before deploying.
2. Add project environment variables for Production before the first deployment:
   - `NODE_ENV=production`
   - `APP_BASE_URL=https://<your-production-domain>` (your custom domain or the production Vercel domain once known; see step 4)
   - `DATABASE_URL=<PostgreSQL runtime URL with TLS>`
   - `DATABASE_SSL_MODE=verify-full` (or `require` only if you accept encryption without certificate identity verification) and optional `DATABASE_SSL_CA_PATH` for a runtime private CA
   - `DATABASE_SCHEMA=public` (or your chosen schema; migrations and runtime must match)
   - `FAMILY_GATEWAY_ENCRYPTION_KEY=<openssl rand -base64 32>`
   - `OIDC_ISSUER=https://accounts.google.com`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`
   - `AUTH_DEV_MODE=false`
   - `OPENCODE_PILOT_ENABLED=false`
   - `TRUST_PROXY=false` initially, then review the proxy note above
   - For the separate migration job only, set `DATABASE_MIGRATION_URL` if using a migration role and `DATABASE_MIGRATION_SSL_CA_PATH` for its private CA; the serving process ignores the migration URL and uses `DATABASE_URL` with `DATABASE_SSL_CA_PATH`.
3. Run `npm run db:migrate` against the production database before the first deployment (and before any later schema-changing deployment), using the migration URL and migration CA path if you split roles.
4. Register the production Google redirect URI, `https://<your-production-domain>/auth/callback`, in the Google OAuth client before the first deployment. If you rely on a Vercel-generated domain that is assigned only during project creation or first deployment, complete the callback registration after the domain is assigned; update Production `APP_BASE_URL` and the Google callback, then redeploy before relying on sign-in.
5. Trigger the first deployment. It is a production deployment. Check that `GET /api/health` returns `{"status":"ok"}`; `/` serves the built client; Google sign-in and sign-out work; a provider key connects and disconnects; and a refused allowance request returns `409 sharing_unsupported`.
6. Use Preview deployments only after the first deployment for later changes. Configure Preview environment variables separately (with a matching preview `APP_BASE_URL`, Google redirect URI, and preferably a separate database) and redeploy after variable changes. Verify the client assets in each preview.
7. Confirm cold-start behavior, database connection limits (`DATABASE_POOL_MAX`), and that no loopback-only `HOST` setting prevents Vercel's Fastify adapter from starting. The app defaults `HOST=127.0.0.1`; the repository has not verified how Vercel's Fastify detector treats that bind setting.

## Railway-only standalone setup (alternative, not the target split topology)

> **Standalone alternative:** This section runs the entire Fastify app and PostgreSQL on Railway, with the Railway domain as `APP_BASE_URL`. It is **not** the Railway backend side of the target architecture. In the target split, Railway holds the database, OIDC, and encryption secrets but `APP_BASE_URL` is the public Vercel frontend origin, and the Vercel proxy forwards requests to Railway; the explicit target guide is pending in PR6.

Railway uses [Railpack](https://docs.railway.com/builds/railpack) to detect Node.js apps and runs package scripts. Railway's [PostgreSQL docs](https://docs.railway.com/databases/postgresql) describe a PostgreSQL service deployed from an SSL-enabled image with `DATABASE_URL` available to services in the same project; [reference variables](https://docs.railway.com/variables) let the app service consume it. These steps follow Railway's official docs but have **not been tested against a live Railway deployment in this repository**; Railway's private endpoint TLS support remains unverified here.

1. Create a Railway project, deploy this repository as a service, and add a PostgreSQL service to the same project/environment. If the first deployment starts before the domain and variables below are ready, finish them and deploy again.
2. Generate a public domain before using `RAILWAY_PUBLIC_DOMAIN`. Railway's [Working with Domains](https://docs.railway.com/networking/domains/working-with-domains) docs say services do not obtain a domain automatically: in the app service's **Settings → Networking → Public Networking**, select **Generate Domain** for a Railway-provided domain, or add a custom domain and create both the required `CNAME` and `TXT` DNS records. Railway's [Variables Reference](https://docs.railway.com/variables/reference) defines `RAILWAY_PUBLIC_DOMAIN` as the service's public domain. Generate the domain (or verify the custom domain) before depending on `${{RAILWAY_PUBLIC_DOMAIN}}` in app variables; otherwise `APP_BASE_URL` has no domain to reference.
3. Configure the app service variables. Railway injects `PORT` automatically; do not override it unless your service needs a different target port.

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

Use your custom domain in `APP_BASE_URL` instead of the Railway domain if you add one. Railway stages variable changes: per its [Using Variables](https://docs.railway.com/variables) docs, adding, updating, or removing variables creates staged changes that you must review and deploy to apply. Changing a variable does not update an already-running deployment by itself. The server must listen on `0.0.0.0` and on Railway's injected `PORT`; Railway's [Application Failed to Respond troubleshooting](https://docs.railway.com/networking/troubleshooting/application-failed-to-respond) documents both requirements. `OPENCODE_PILOT_ENABLED=true` is rejected when PostgreSQL is configured, and production refuses SQLite.

4. Build and start settings:
   - **Build Command:** Railpack should detect `npm run build` from `package.json`; set Build Command to `npm run build` if you need to override detection.
   - **Start Command:** `npm start` (Railway's Node detection tries the package `start` script; see [Build and Start Commands](https://docs.railway.com/builds/build-and-start-commands)).
   - **Pre-deploy Command:** `npm run db:migrate` (or leave the command empty and run migrations separately). Railway's [Pre-deploy Command](https://docs.railway.com/deployments/pre-deploy-command) docs say pre-deploy commands run in a separate container with the service's environment variables, changes to the filesystem are not persisted, volumes are not mounted, and a non-zero exit stops the deployment without retry. Set a reasonable Pre-deploy Timeout so a hanging migration cannot hold the deployment open. The serving process still never migrates PostgreSQL.
   - **Healthcheck:** add an HTTP healthcheck with path `/api/health` (any 2xx passes). Railway's [Healthchecks](https://docs.railway.com/deployments/healthchecks) docs say healthchecks use the injected `PORT` and can prevent traffic from moving to a failed deployment.
5. PostgreSQL connection and TLS:
   - The private reference `${{Postgres.DATABASE_URL}}` reaches PostgreSQL over Railway's private network. Railway's [Private Networking](https://docs.railway.com/networking/private-networking) docs describe WireGuard-encrypted service-to-service traffic. The app additionally requires TLS for non-loopback database hosts in production and refuses `DATABASE_SSL_MODE=disable` or `sslmode=disable` on them.
   - Confirm that the selected Railway endpoint accepts TLS. Use `DATABASE_SSL_MODE=require` at minimum, or `verify-full` with a trusted CA or a configured `DATABASE_SSL_CA_PATH` PEM file present in the deployed image. The repository does not assume Railway private endpoints support TLS; if the private endpoint does not accept TLS, use a TLS-capable endpoint/proxy or configure TLS rather than disabling validation. For external access, Railway can expose PostgreSQL through a TCP proxy with `DATABASE_PUBLIC_URL`; that incurs network egress billing per Railway's PostgreSQL docs.
   - If you split migration and runtime roles, set `DATABASE_MIGRATION_URL` for the migration role and keep `DATABASE_URL` on the least-privilege runtime role. Both must target the same cluster/database and use the same `DATABASE_SCHEMA`; grant the runtime role the privileges described in the [README](../README.md#database-selection-and-migrations). Railway's read-only credentials are not a runtime role for this app because the gateway writes. For a private CA on each connection, use `DATABASE_SSL_CA_PATH` for runtime and `DATABASE_MIGRATION_SSL_CA_PATH` for migration; the two CA variables are not shared, and supplying either CA path requires that connection to have effective `verify-full` (for example, `DATABASE_SSL_MODE=verify-full`).
6. Google redirect URI: add `https://<your-domain>/auth/callback` (for example `https://<service>.up.railway.app/auth/callback`, or your custom domain) to the Google OAuth client and set `APP_BASE_URL` to the same origin without a trailing slash. If you change the domain or `APP_BASE_URL`, update the Google callback too and review and deploy the staged Railway variable changes.
7. Proxy headers and rate limits: Railway's [Public Networking specs](https://docs.railway.com/networking/public-networking/specs-and-limits) say Railway sends `X-Real-IP`, `X-Forwarded-Proto: https`, and `X-Forwarded-Host`. The app only trusts forwarding headers from proxy addresses listed in `TRUST_PROXY` (it rejects `TRUST_PROXY=true`, wildcard, and `/0`). Railway's public docs checked do not provide a stable edge proxy CIDR to list. With `TRUST_PROXY=false`, rate limits use the immediate proxy address and can group many clients together; do not set trust-all. If you need accurate client IPs, put a proxy with known addresses in front and set those explicit addresses/CIDRs, then verify.
8. Shutdown and backups: the server drains requests on `SIGTERM`/`SIGINT` before closing the database. Railway can terminate deployments with a kill signal; check Railway's deployment drain setting (`RAILWAY_DEPLOYMENT_DRAINING_SECONDS`, documented in the [Variables Reference](https://docs.railway.com/variables/reference)) and allow enough time for graceful shutdown. Use Railway's PostgreSQL backup/PITR options or your own encrypted backups, and remember that disconnecting a provider clears the live database row but old row versions and backups may retain earlier ciphertext.

## Troubleshooting

This table covers local setups and the **standalone alternatives** in this guide. Troubleshooting for the target Vercel frontend/proxy + Railway backend split belongs to the pending PR6 deployment guide; do not apply the standalone placement of database/OIDC/encryption secrets on Vercel or the Railway-domain `APP_BASE_URL` to the target split.

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| Split deployment puts database/OIDC/encryption secrets on Vercel or sets Railway `APP_BASE_URL` to the Railway domain | The target split topology is pending PR6 and is not implemented in current `main` | Stop and do not deploy the split from the standalone checklists. In the target design Vercel receives only the backend origin and proxy secret; Railway holds the database, OIDC, and encryption secrets and uses the Vercel frontend origin as `APP_BASE_URL`. Use the explicit deployment guide once PR6 is merged. |
| Server exits with "No sign-in method is configured" | Neither Google OIDC nor development sign-in is configured | Set `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, or set `AUTH_DEV_MODE=true` for local development only. |
| `FAMILY_GATEWAY_ENCRYPTION_KEY` error on startup | Missing key or key does not decode to exactly 32 bytes | Generate with `openssl rand -base64 32` and keep it stable. Changing it makes existing stored provider keys unreadable. |
| Production refuses to start: `APP_BASE_URL must use https://` | Production URL is HTTP or missing | Set `APP_BASE_URL=https://<your-domain>` without a trailing slash. |
| Production refuses `DATABASE_URL` or SQLite | Production requires PostgreSQL | Set `DATABASE_URL` to a `postgres://` or `postgresql://` URL; leave `DATABASE_PATH` SQLite for local development/tests only. |
| Production refuses `DATABASE_SSL_MODE=disable` or `sslmode=disable` | Insecure TLS on a non-loopback host | Use `require` or `verify-full`; never disable TLS validation for a remote database. |
| TLS certificate verification error | Server certificate is not trusted or hostname does not match | Use a certificate trusted by system CAs with `verify-full`, or set `DATABASE_SSL_CA_PATH` to the correct PEM CA for the runtime connection (and `DATABASE_MIGRATION_SSL_CA_PATH` for the migration connection); each CA path requires its corresponding connection to use `verify-full`. Do not fall back to `disable`; confirm the database hostname matches the certificate. |
| `db:migrate` fails or serving says schema/grants are missing | Migrations were not run, schema mismatch, wrong database, or missing runtime grants | Run `npm run db:migrate` as a separate step with a migration-capable role; verify both URLs use the same cluster/database and `DATABASE_SCHEMA`; check runtime grants (`USAGE`, table CRUD, sequence `USAGE`, `schema_migrations` `SELECT`). Serving never migrates. |
| Database URL rejected for query parameters | Only one `sslmode` parameter is accepted | Remove other parameters such as `ssl`, `host`, `options`, `sslrootcert`, etc.; use explicit environment variables instead. |
| Google shows `redirect_uri_mismatch` | Redirect URI in Google Cloud does not exactly match the app's URI | Register the exact `<APP_BASE_URL>/auth/callback` (scheme, host, port, path, no trailing slash) and wait for Google changes to propagate (up to a few hours). Check `OIDC_REDIRECT_URI` and `APP_BASE_URL`. |
| Google shows `client_user_mismatch` | The Google project is in Personal mode and a different Google Account is signing in | Personal mode only allows the account that created it. Create a separate External (or Internal) Google Cloud project for other users. |
| Google sign-in redirects to `/signin?error=state` | OIDC state cookie is missing, expired, mismatched, or reused | Retry in the same browser without blocking cookies; check system time; confirm you open the same host/domain as `APP_BASE_URL`; callbacks are single-use and expire after ten minutes. |
| Google sign-in redirects to `/signin?error=provider` | Google returned an authorization error to the callback, or the app could not start Google authorization (OIDC discovery or authorization-URL construction failed) | Check `OIDC_ISSUER=https://accounts.google.com`, Google OAuth client/consent status, `APP_BASE_URL`/redirect URI, outbound HTTPS access to Google, and server logs for the safe error reason. |
| Google sign-in redirects to `/signin?error=signin` | The OIDC callback reached the app, but token exchange, ID token validation, or account/session completion failed | Check `OIDC_CLIENT_ID`/`OIDC_CLIENT_SECRET`, exact redirect URI, HTTPS access to Google's token endpoint, system clock, and server logs for the safe error reason. |
| Google sign-in redirects to `/signin?error=config` | Google OIDC is not configured | Set both `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` (or use development sign-in locally only). |
| "The Family Gateway web client has not been built" | `CLIENT_DIST_PATH` has no `index.html` | Run `npm run build` before `npm start`; on a platform build, verify the client build runs and its output is present in the deployed runtime. |
| `/` works in local dev but API or auth calls fail in Vite dev | Frontend dev server is not proxying to the backend | Run `npm run dev` and `npm run dev:client` together; open the Vite URL; make sure `AUTH_DEV_MODE=true` or Google OIDC is configured in `.env`. |
| Railway shows "Application Failed to Respond" (502) | App is not listening on `0.0.0.0` and Railway's injected `PORT` | Set `HOST=0.0.0.0`, do not hardcode a different port, and confirm the service target port matches. |
| Railway `APP_BASE_URL` or `RAILWAY_PUBLIC_DOMAIN` is empty or wrong | No public domain has been generated for the app service | In **Settings → Networking → Public Networking**, generate a Railway domain or add and verify a custom domain, then review and deploy the staged variable changes. Services do not get a domain automatically. |
| Railway variable changes do not appear in the running app | Railway stages variable edits and requires a deploy to apply them | Review the staged changes and deploy the service; confirm the new values in the deployment. |
| Railway pre-deploy fails and deployment stops | `npm run db:migrate` exited non-zero or timed out | Read pre-deploy logs; check `DATABASE_URL`/`DATABASE_MIGRATION_URL`, schema, and grants; set a Pre-deploy Timeout longer than a normal migration. Pre-deploy containers have no volume and no retry. |
| First Vercel deployment is live in production or built without expected variables | Vercel's first deployment of a new project is always production and uses Production environment variables | Configure Production env vars, run the production migration, and register the production Google callback before the first deployment; if the domain was assigned later, update `APP_BASE_URL`/callback and redeploy. Use Preview deployments only afterward. |
| Vercel-only deployment times out or cold starts fail | Function duration/body limits, database connection setup, or loopback bind detection | Check Vercel runtime logs; verify `DATABASE_URL` connectivity/TLS and pool size; confirm the Fastify entrypoint starts under Vercel; keep OpenCode pilot off (PostgreSQL rejects it). |
| Vercel serves API but `/` returns 404 or missing assets | Client build not present in the deployment | Verify `npm run build` ran and `dist/client` is available; set a custom Build Command if needed and deploy again (or test in a later preview). |
| `TRUST_PROXY` startup error | Value is `true`, wildcard, `/0`, malformed, or empty entry | Use `TRUST_PROXY=false`, `loopback` only for a local proxy, or explicit comma-separated IP/CIDR addresses of your trusted proxy. |
| Rate limits trigger too often behind a proxy/platform | The app sees the proxy address as the client IP | Set `TRUST_PROXY` to the actual proxy addresses/CIDRs (not wildcard), or accept per-proxy rate limiting. Verify with the platform's documented headers. |
| Provider key rejected when connecting | Wrong key type, whitespace, expired/revoked key, redirect response, or provider outage | Use an API key for that provider (not a subscription login or OAuth token), copy it cleanly, check it in the provider console, and ensure provider base URLs use HTTPS. Upstream redirects are rejected. |
| OpenRouter balance shows unknown | `GET /api/v1/key` reported no key limit | This is expected: a key with no limit has an unknown balance. A key limit is a cap, not your account credit balance. Refresh after changing the key limit. |
| Anthropic or OpenAI shows "Usage tracking not available yet" | Usage tracking is not implemented for those providers | Expected. Connecting a key only verifies it; no usage or balance is invented. |
| "Sharing not supported" / request returns `409 sharing_unsupported` | Allowance sharing is gated off for every launch provider | Expected. No request or balance change is created; see [Provider sharing research](./provider-sharing-research.md). |
| OpenCode pilot returns disabled/403 or refuses to start | Pilot is off, not configured with tier/model slug, or PostgreSQL is configured | Leave `OPENCODE_PILOT_ENABLED=false` on PostgreSQL deployments (including the Railway backend in the target split and standalone alternatives). The pilot is SQLite-only and owner-only, not sharing. On SQLite, set a valid `OPENCODE_PILOT_TIER_ALIAS` and a fixed `OPENCODE_PILOT_MODEL_SLUG`, not a routing alias such as `openrouter/auto`. |
| SQLite startup says another writer holds the database | Another cooperating gateway process or `db:migrate` holds the sidecar lock | Run one cooperating gateway process per canonical database pathname. Direct SQLite tools/bypass tools are not blocked by the sidecar; do not use hardlinks or live-copy a running database. |
| Disconnect succeeded but database/backup still has old data | Credential clearing is logical, not physical erasure | On SQLite, WAL cleanup is best-effort and deferred if blocked; on PostgreSQL, old row versions/WAL/backups can remain until vacuum/retention expiry. Use encrypted, access-controlled backups and expire them per policy. |

## Verification notes

- This branch changes documentation only. No app behavior, proxy implementation, deploy configuration, provider connection logic, or sharing gate was changed. The target Vercel frontend/proxy + Railway backend split is pending PR6 and is not implemented or verified in this branch.
- Google, Vercel, and Railway steps come from the official documentation linked in each section and the repository's own configuration checks. The Vercel-only and Railway-only sections are standalone alternatives and have not been exercised against live Google Cloud, Vercel, Railway, or provider accounts in this branch. No live deployment was performed.
- The repository's tests use mock OIDC and provider upstreams and fake keys. They do not verify live provider terms, live provider usage/limits, live Google sign-in, the pending proxy split, or live Vercel/Railway deployment behavior.

## Platform source links

- Google: [Manage OAuth Clients](https://support.google.com/cloud/answer/15549257), [Manage App Audience](https://support.google.com/cloud/answer/15549945), [Get started with Google Auth Platform](https://support.google.com/cloud/answer/15544987), [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) (all undated; accessed 2026-12-20).
- Vercel: [Deploy a Fastify App on Vercel](https://vercel.com/docs/frameworks/backend/fastify) (last updated 2026-12-16), [Environments](https://vercel.com/docs/deployments/environments) (last updated 2026-12-16), [Supported Node.js Versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) (last updated 2026-10-29), [Vercel Functions Limits](https://vercel.com/docs/functions/limitations) (last updated 2026-12-11), [Environment variables](https://vercel.com/docs/environment-variables) (last updated 2026-11-08), [Configuring a Build](https://vercel.com/docs/builds/configure-a-build) (last updated 2026-12-15).
- Railway: [Railpack](https://docs.railway.com/builds/railpack), [PostgreSQL](https://docs.railway.com/databases/postgresql), [Using Variables](https://docs.railway.com/variables), [Variables Reference](https://docs.railway.com/variables/reference), [Working with Domains](https://docs.railway.com/networking/domains/working-with-domains), [Build and Start Commands](https://docs.railway.com/builds/build-and-start-commands), [Add a Pre-Deploy Command](https://docs.railway.com/deployments/pre-deploy-command), [Healthchecks](https://docs.railway.com/deployments/healthchecks), [Public Networking](https://docs.railway.com/networking/public-networking), [Public Networking specs and limits](https://docs.railway.com/networking/public-networking/specs-and-limits), [Private Networking](https://docs.railway.com/networking/private-networking), [Application Failed to Respond](https://docs.railway.com/networking/troubleshooting/application-failed-to-respond) (all undated; accessed 2026-12-20).
