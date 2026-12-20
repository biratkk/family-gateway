# Family Gateway

Share the AI usage you don't need. Family Gateway is a private allowance ledger: members sign in with Google, create private groups, invite people they know, connect AI provider API keys, and see honest usage information.

Allowance sharing stays switched off until a provider is verified as supporting it, so request attempts today are refused with a clear reason and nothing is recorded or transferred. The only routing path is an opt-in, experimental OpenCode pilot for the owner's own active OpenRouter connection, disabled by default. Read [Limitations](#what-is-gated-and-not-implemented) before expecting it to share or route AI usage.

## Prerequisites

- Node.js 22.13 or newer (tested on Node 26.2). The server uses native TypeScript type stripping and the built-in `node:sqlite` module.
- npm.
- For real sign-in: a Google Cloud OAuth 2.0 Web application client with the redirect URI `<APP_BASE_URL>/auth/callback` (for local use, `http://localhost:3000/auth/callback`). Google sign-in uses OpenID Connect with the `openid email profile` scopes only.
- For local development without Google: `AUTH_DEV_MODE=true` enables a local sign-in form. Never enable it in production; the server refuses to start in production with it on.
- For end-to-end tests: Playwright's Chromium browser installed with `npx playwright install chromium`.
- Optional for the real-OpenCode E2E test: the pinned `opencode` CLI 2.3.2 on `PATH` or set `OPENCODE_BIN`, plus OS-enforced loopback-only egress. On macOS the test uses `/usr/bin/sandbox-exec` for the sandboxed version probe and CLI run and verifies a real egress-denial check. Elsewhere it is skipped unless `OPENCODE_E2E_OUTER_EGRESS_CONTROL=1` is set inside an externally network-isolated environment. Without those prerequisites, that one test is skipped and the other E2E tests still run. No CI workflow in this repository pins the CLI; CI must install and pin `@opencode/cli@2.3.2` and provide enforceable loopback-only network isolation if it wants this test to run.

## Setup

```sh
npm install
cp .env.example .env
openssl rand -base64 32
```

Put the generated value in `FAMILY_GATEWAY_ENCRYPTION_KEY` in `.env`. Then choose at least one sign-in method:

- Google: set `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` from Google Cloud. `OIDC_REDIRECT_URI` defaults to `<APP_BASE_URL>/auth/callback`.
- Local development: set `AUTH_DEV_MODE=true`.

Provider keys are encrypted at rest with the encryption key. Changing that key makes existing stored provider keys unreadable, so keep it stable and backed up. Clearing a live credential is not a guarantee of physical erasure: WAL cleanup is best-effort, and database backups and filesystem snapshots can retain older database pages after a disconnect. Expire or rotate backups according to your retention policy.

The database file is created and migrated on server start after acquiring the cooperative writer lock below. To migrate without starting the server, run `npm run db:migrate`; it takes the same lock and is refused while another cooperating Family Gateway process holds it.

### Writer lock, shutdown, and backup access

- **Cooperative sidecar lock, not a database security boundary**: Every cooperating Family Gateway server and `db:migrate` process resolves the database path to its canonical pathname (including relative paths and symlink aliases) and takes an exclusive SQLite lock on `<canonical-database-path>.family-gateway.lock` before opening or migrating the database. A second cooperating Family Gateway process resolving the same canonical pathname is refused before it can open, migrate, revoke, or write. This guarantee is limited to cooperating Family Gateway processes: the sidecar does not prevent direct SQLite clients, external writers, backup tools, readers, or other processes from opening the database or its `-wal`/`-shm` files, and hardlink aliases are unsupported because the sidecar is keyed by pathname. Duplicate or external writes can conflict with the running gateway or corrupt data.
- **Hardlinks rejected before the pilot can enable**: When `OPENCODE_PILOT_ENABLED=true`, startup checks the existing database and `-wal`, `-shm`, and `-journal` files and refuses any file with more than one hard link (`nlink > 1`) before opening or listening. Hardlinked databases remain unsupported for the sidecar lock generally; remove hard links before enabling the pilot.
- **Graceful shutdown**: On `SIGTERM` or `SIGINT`, the server stops accepting new work and drains in-flight application requests via Fastify close before closing SQLite and releasing the writer lock. Startup failures also close the database and release the lease. An abrupt crash or `SIGKILL` relies on the operating system releasing file locks on process exit; it does not provide a graceful drain.
- **Backup and external access implications**: The sidecar lock does not block SQLite backup tools, read-only clients, or filesystem copies and does not make live file copying safe. Direct readers can block WAL truncation/checkpoints; copying a live database together with its `-wal`/`-shm` files inconsistently can produce a corrupt backup; restoring or overwriting database files while a gateway is running bypasses the lock and is unsupported. Use SQLite's backup mechanism or stop the gateway cleanly before filesystem backups, and keep filesystem permissions/backup retention as the actual access controls.

## OpenCode pilot (opt-in, experimental)

The self-hosted OpenCode pilot is disabled by default and is not treated as safe by default. OpenRouter and model provider terms do not explicitly authorize proxying access through another service, so this pilot is experimental and subject to the provider and model terms that apply to you. Confirm those terms before enabling it. Calls use your own OpenRouter API connection and can incur charges on your own account. Family Gateway provides no spending limit, hard billing cap, or bill guarantee. The pilot uses only the signed-in owner's own active OpenRouter connection. It never shares allowances, resells access, uses subscription limits, or falls back to another model or connection.

Enable it only by setting the three required values in `.env`:

```sh
OPENCODE_PILOT_ENABLED=true
OPENCODE_PILOT_TIER_ALIAS=standard   # quick, standard, or deep
OPENCODE_PILOT_MODEL_SLUG=vendor/model  # one fixed OpenRouter slug you have verified
# Optional bounded per-call output cap requested upstream; default 32768, max 131072.
OPENCODE_PILOT_MAX_OUTPUT_TOKENS=32768
```

The server refuses to start if the pilot is enabled without a valid tier alias and fixed model slug, and rejects routing aliases such as `openrouter/auto`. For cooperating Family Gateway processes (pilot enabled or disabled), startup acquires the cooperative canonical-path sidecar lock described under [Writer lock, shutdown, and backup access](#writer-lock-shutdown-and-backup-access) before opening or migrating the database; another cooperating gateway process resolving the same canonical pathname is refused before it can open, migrate, revoke, or write anything. Direct SQLite/external writes and hardlink aliases are unsupported; when the pilot is enabled, existing hardlinked database or sidecar files are rejected before opening or listening. `:memory:` databases used by isolated tests are single-process by construction. Issuing a credential requires an owned, active OpenRouter connection. The OpenCode credential is shown once, stored only as a SHA-256 hash plus a short prefix, and bound to that connection, tier alias, and configured model slug. The owner can revoke it from `/app/tools` or the API. Disconnecting the provider connection also revokes its bound credentials. Revoked, disconnected, disabled, or outdated credentials are refused before any upstream request, and credential/connection state plus downstream closure are rechecked immediately before upstream dispatch.

In `/app/tools`, the pilot shows provider/model-terms, billing, and cancellation warnings and a configuration snippet once a credential is issued. The snippet points OpenCode at the OpenAI-compatible base URL `${APP_BASE_URL}/api/tools/opencode/v1` with a custom `@ai-sdk/openai-compatible` provider and the configured tier alias as the model. The UI does not claim speed, reasoning-depth, or image capabilities for the configured model; it states that only text content and function tools are accepted and that images, audio, and files are refused. The gateway accepts only the configured tier alias or configured model slug; every upstream request is rewritten to the configured model slug. It allows only a narrow Chat Completions field allowlist, streaming and tool call round-trips, rejects provider overrides/routing/fallback fields, and does not forward caller headers or the gateway token upstream. Responses are streamed as SSE and tool calls/results pass through.

Every upstream request carries a bounded output cap. Callers may provide `max_tokens` or `max_completion_tokens` up to `OPENCODE_PILOT_MAX_OUTPUT_TOKENS`; conflicting caps are rejected, and a missing cap is set to the configured maximum. This cap is a requested provider parameter, not proof of spend or a billing guarantee. The token rate limit consumes a preflight estimate from request size plus the output reserve only as an abuse throttle, not as a spending limit or accurate token bill. When the provider reports valid prompt and completion token counts, the same preflight budget entry is reconciled to their reported sum for that call; if usage is missing, partial, invalid, or the call fails/cancels, the preflight estimate remains with no refund. A preflight budget entry belongs to the 60-second window in which the call started. If a call crosses that rate window before completion and valid provider usage is reported, the reported sum is charged in the completion window as a fresh entry; the expired preflight estimate is gone. If usage is missing, partial, or invalid after crossing the window, no new-window token charge is invented and no refund is issued. This reconciliation affects only the in-memory throttle window, not provider billing. Usage events record provider-reported prompt and completion tokens when they are valid nonnegative bounded integers, along with tier, model, status, latency, and error code, without prompts, responses, or tool results. Missing or invalid provider usage is stored as unknown rather than invented, and no allowance, share, or balance is deducted. AI call limits are enforced per credential and estimated/reconciled token limits per owner using `RATE_LIMIT_AI_CALLS_PER_MINUTE` and `RATE_LIMIT_AI_TOKENS_PER_MINUTE`. Prompts and responses are never logged.

Provider redirects are rejected for key verification and pilot proxy calls, without following the redirect or contacting the redirected host. Revoking a credential or disconnecting the provider blocks new calls immediately, and Family Gateway only attempts to cancel calls that are already active, in memory within its cooperating single gateway process, on a best-effort basis. Closing the downstream response also causes a best-effort abort of its active upstream stream. Cancellation is not guaranteed to reclaim upstream compute: tokens, generation, or charges OpenRouter or the model provider already incurred before or during the abort cannot be undone.

This pilot is not an allowance-sharing path. It does not use another member's connection, share keys, or spend shared allowance.

## Run

```sh
npm run build
npm start
```

The server listens on `HOST:PORT` (default `http://127.0.0.1:3000`) and serves the built web client from `CLIENT_DIST_PATH` (default `dist/client`). Open `APP_BASE_URL` in a browser.

For development with a mock-free workflow, run the server and the Vite dev server in two terminals:

```sh
npm run dev
npm run dev:client
```

The Vite dev server proxies API and auth calls to the backend; open the URL Vite prints. `AUTH_DEV_MODE=true` must be set in `.env` to use the local sign-in form.

## What works today

- **Sign-in**: Google OIDC with state, nonce, PKCE, a signed HttpOnly session cookie, CSRF protection on mutations, and sign-out that ends only the current session. The Google sign-in start and callback routes are rate limited per client IP. Repeat sign-in returns to the same account. The gated development sign-in form exists for local testing only.
- **Private groups**: create a group, invite by email with a single-use token shown once and a seven-day expiry, accept only with the matching Google account email, revoke an invitation, remove a member, leave or delete a group. Outsiders and removed members get no group details, requests, activity, or live notification links. Request history and request activity are visible only to current members who are parties to each request.
- **Provider connections**: connect Anthropic, OpenAI, or OpenRouter API keys. The key is verified against the provider before it is saved and encrypted at rest. Keys are never returned by the API or written to logs. Disconnecting clears the live ciphertext, IV, and tag, marks the connection disconnected, and stops active shares and pending requests. It also attempts to truncate SQLite WAL pages; if another reader blocks the checkpoint, cleanup is deferred and retried on later requests, and server startup retries pending WAL cleanup after a restart. This is best-effort cleanup, not a guarantee of physical erasure: backups and filesystem snapshots are not erased and may retain older copies until their retention period ends. Refreshing a connection updates its stored snapshot; a failed refresh keeps the last verified snapshot, or keeps unverified legacy figures hidden, and a refresh that finishes after a disconnect or after a newer refresh is rejected without changing the row.
  - OpenRouter usage is read from OpenRouter's key endpoint: spend and key limit when reported, plus a reset time estimated from the key's reset cadence and labelled as an estimate. When OpenRouter omits the remaining balance, Family Gateway calculates it from the reported limit minus reported spend and labels it as calculated. Missing spend stays unknown and is never treated as zero. No limit reported means the balance is unknown. OpenRouter connections saved before balance provenance was recorded stay unverified and hide stored usage until refreshed.
  - Anthropic and OpenAI keys are verified only; usage and limits are not read yet and are shown as unavailable.
- **Allowance requests (gated)**: request attempts are refused before anything is written. The server returns `409 no_eligible_connection` when the recipient has no active key for that provider, or `409 sharing_unsupported` because no launch provider is verified for sharing. The refusal says why and that nothing was sent and no balance changed. The API also supports canceling, declining, and expiring already-stored requests, which is covered by integration tests with seeded records; no current provider can create a new stored request, and there is no approval path.
- **OpenCode pilot (opt-in, experimental)**: disabled by default and not treated as safe. Cooperating Family Gateway processes (even with the pilot disabled) take the canonical-path sidecar writer lock before migrations, and pilot-enabled startup rejects hardlinked database files. When explicitly enabled with one fixed OpenRouter model slug, a tier alias, and a bounded output cap, `/app/tools` can issue a one-time, revocable OpenCode gateway credential bound to the owner's active OpenRouter connection. The proxy supports OpenAI-compatible Chat Completions with SSE streaming and function tool round-trips, constrains the model and upstream headers/body, rejects routing/fallback fields and upstream redirects, bounds upstream output per call, rejects conflicting caps, rechecks downstream closure and credential/connection state immediately before dispatch, attempts active-call cancellation on client close/revoke/disconnect, reconciles valid provider-reported usage against preflight token budget entries, rate-limits calls and token estimates without treating estimates or caps as spending limits, enforces disabled/disconnected/revoked/outdated credentials, and records validated usage events without prompts or responses. Revocation blocks new calls immediately and only attempts to cancel active calls; the owner's account can incur charges and incurred charges cannot be undone. See [OpenCode pilot](#opencode-pilot-opt-in-experimental) for setup and limitations.
- **Web client**: React, React Router, Tailwind CSS, and shadcn/ui components (generated with the shadcn CLI) with a custom "Garden Ledger" theme. Pages cover the landing page, sign-in, invite acceptance, dashboard, group ledger, provider connections, and coding tools. The dashboard shows each active connection’s last verified timestamp and lets OpenRouter connections refresh in place, applying each successful result directly to its own card without reloading the page, tracking pending status per card for overlapping refreshes, and keeping loaded figures visible when a refresh fails or the network is offline. Stale list loads cannot replace newer refreshed figures on the dashboard or provider connections page. A failed refresh on an unverified legacy card keeps stored figures hidden and says so instead of claiming a verified snapshot was kept. E2E checks the landing, provider, dashboard, and coding-tools pages fit 320, 375, 414, and 768 pixel viewports, and the group page fits 375px. The server sends the built client with a strict Content Security Policy and SPA fallback.

## What is gated and not implemented

No launch provider (Anthropic, OpenAI, OpenRouter) is verified as supporting allowance sharing between Family Gateway members. The gateway therefore never pools logins, never treats one person's subscription as another person's allowance, and never silently falls back to paid usage. In particular:

- **No approving, reserving, or sharing of allowances.** There is no share ledger, reservation, or spend from another member's key. Because request creation is refused while sharing is gated, no request can be created through the UI or API today. Previously stored requests can still be canceled, declined, or expired.
- **No AI proxy or routing for allowance sharing.** The only proxy route is the opt-in, experimental OpenCode pilot for the owner's own active OpenRouter connection. It never forwards prompts to another member's connection, and no tokens, spend, or balances are deducted, granted, reserved, or shared.
- **Coding-tool gateway credentials are limited to the opt-in OpenCode pilot.** T3Code and Pi remain unavailable and no other tool can connect. The OpenCode pilot is disabled by default and is not a provider-approved sharing feature; confirm provider and model terms before enabling it.
- **OpenRouter sharing stays off** until its sharing terms are verified. Its usage display is read-only information for the key owner.
- **Anthropic and OpenAI usage tracking** is not implemented; the UI says "Usage tracking not available yet" and does not invent a balance. The OpenCode pilot works only with OpenRouter connections.
- **Rate limiting is in-memory per process and is not a spending limit.** Cooperating Family Gateway processes are gated to one writer per canonical database pathname, so the in-memory rate limits and active-call registry have a single owner among cooperating processes. Google sign-in start/callback, development sign-in, and most mutating routes are rate limited; the AI call limit and preflight estimated token throttle apply to OpenCode pilot calls. Valid provider-reported prompt and completion tokens reconcile the same call's preflight budget entry; calls crossing the rate window charge valid reported usage in the completion window, while missing, partial, or invalid usage leaves no new-window charge and records unknown rather than invented usage. Estimates and reconciliations are still not accurate bills and do not cap provider spending. The configured output cap is requested from the provider and is not a guaranteed billing ceiling, and provider/model terms remain your responsibility. Revocation blocks new calls immediately, while cancellation of already active calls is best effort and charges already incurred cannot be undone.
- **No admin, billing, or background job worker.** Request expiry and invitation expiry are evaluated when the relevant records are read or acted on. Family Gateway has no billing reconciliation against a provider bill or hard spending cutoff.
- **No multi-process cooperating gateway deployment per database.** Every cooperating Family Gateway process, pilot enabled or disabled, acquires the sidecar lock keyed by canonical pathname before opening or migrating; a second cooperating process resolving the same pathname through a relative path or symlink alias is refused at startup. This is not protection against direct SQLite/external writers, backup tools, or hardlinks; only cooperating Family Gateway processes honor the sidecar. Running separate gateways on separate databases does not share credentials, settings, or state.

## Tests

Run everything from a clean checkout after `npm install`:

```sh
npm run build
npm test
npm run test:e2e
```

`npm test` runs the unit and integration tests with Node's test runner against Fastify's in-process app and mock OIDC and provider upstreams. OpenCode pilot tests cover the disabled default, scoped credential issuance/hash storage, owner revoke, disconnect/disabled/outdated enforcement, pre-dispatch downstream/credential/connection rechecks, canonical all-writer locking across cooperating child processes including pilot-disabled processes, relative-path and symlink aliases, lock acquisition before database creation/migrations, hardlinked database/sidecar rejection when the pilot is enabled, model and body/header constraints, bounded/conflicting output caps, safe provider-reported usage validation and token-budget reconciliation across normal and crossed rate windows, streaming and tool round-trips, safe upstream error mapping, upstream redirect rejection without contacting the redirected host, prompt-free usage events, and call/token rate limits.

`npm run test:e2e` starts the real server on a free port with a temporary SQLite database, mock OIDC and provider upstreams, and the built client, then drives Chromium through Playwright. It covers static headers, landing honesty and responsiveness, Google sign-in and repeat sign-in, public auth route rate limits, private group invites and revocation, email mismatch, member removal and access loss, request history visibility for parties and after leaving, provider usage with missing spend and labelled reset estimates, calculated remaining balances, legacy unverified snapshots, dashboard card refresh and legacy reveal, offline refresh keeping last verified figures, independent per-card refreshes, accurate legacy refresh failures, stale list loads preserving newer refreshed figures, key secrecy, credential clearing with busy-reader contention and deferred WAL cleanup, refresh-race protection, refused allowance requests, coding-tool gating, and leaving a group. A separate real-server E2E test uses open mock streams to verify active upstream streams are aborted when the downstream client closes, a credential is revoked, or the provider is disconnected. Another E2E test drives the enabled pilot UI to issue, reload-hide, and revoke a credential and checks billing/terms/cancellation warnings, the distinction between blocking new calls and only attempting active-call cancellation, and absence of unverified capability claims. Writer-lock lifecycle E2E tests cover simultaneous server startup allowing exactly one writer, pilot-enabled rejection of hardlinked databases before listening, and graceful `SIGTERM` draining: the server keeps the database lease while an active stream drains, then closes SQLite, exits cleanly, and allows a new server to acquire the released lease. Run `npm run build` first so `dist/client` exists, and run `npx playwright install chromium` once.

The real OpenCode E2E runs only when all isolation prerequisites are present: the exact tested OpenCode CLI version 2.3.2, loopback-only gateway and mock-provider URLs, an allowlisted child environment with temporary HOME/XDG/TMP/database paths, and loopback-only egress control. On macOS the CLI version probe itself runs inside `/usr/bin/sandbox-exec` with the same allowlisted environment and loopback-only profile, and the test performs a real egress-denial check from inside the sandbox: loopback gateway access must work while an external non-loopback address is denied. On other systems the test is skipped unless `OPENCODE_E2E_OUTER_EGRESS_CONTROL=1` is set inside an externally network-isolated runner; this test does not independently verify that external isolation and does not claim sandbox isolation there. If the CLI is absent, the wrong version, or no egress control is available, the test is skipped explicitly rather than run unsandboxed. This repository has no CI workflow pinning the CLI; CI must install `@opencode/cli@2.3.2` and provide enforceable loopback-only egress if this E2E is required. The test uses only loopback mocks and fake keys and never contacts live providers.

`npm run test:all` runs the build, unit/integration tests, and end-to-end tests in order.

## API overview

All mutation endpoints require the `x-csrf-token` header with the value returned by the session endpoint, plus the session cookie. Errors have the shape `{ "error": { "code": "...", "message": "..." } }`.

- Health and auth: `GET /api/health`, `GET /auth/google`, `GET /auth/callback`, `POST /auth/dev` (development only), `GET /api/session`, `POST /api/auth/signout`.
- Groups: `GET /api/groups`, `POST /api/groups`, `GET /api/groups/:groupId`, `POST /api/groups/:groupId/invitations`, `POST /api/groups/:groupId/invitations/:invitationId/revoke`, `POST /api/groups/:groupId/members/:userId/remove`, `POST /api/groups/:groupId/leave`, `GET /api/invitations/:token`, `POST /api/invitations/:token/accept`.
- Notifications: `GET /api/notifications`, `POST /api/notifications/read-all`, `POST /api/notifications/:notificationId/read`.
- Providers: `GET /api/providers`, `POST /api/providers/connections`, `POST /api/providers/connections/:connectionId/refresh`, `POST /api/providers/connections/:connectionId/disconnect`.
- Requests: `GET /api/requests`, `GET /api/groups/:groupId/requests`, `POST /api/groups/:groupId/requests`, `POST /api/groups/:groupId/requests/:requestId/cancel`, `POST /api/groups/:groupId/requests/:requestId/decline`.
- OpenCode pilot: `GET /api/tools/opencode`, `POST /api/tools/opencode/credentials`, `POST /api/tools/opencode/credentials/:credentialId/revoke` (session + CSRF), and `GET /api/tools/opencode/v1/models`, `POST /api/tools/opencode/v1/chat/completions` (Bearer OpenCode gateway credential, not session cookie).

## Production notes

Set `NODE_ENV=production` and an `https://` `APP_BASE_URL`. Provider base URLs (`OPENROUTER_BASE_URL`, `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`) must also use `https://`; the server refuses to start otherwise. Use a strong `FAMILY_GATEWAY_ENCRYPTION_KEY`, keep `AUTH_DEV_MODE=false`, terminate TLS in front of the server or run it behind a trusted proxy with `TRUST_PROXY=true`, and treat `.env` as a secret. Run one cooperating gateway process per database; all cooperating gateway processes, whether the pilot is enabled or disabled, take the canonical-path sidecar lock before opening or migrating the database and a second cooperating process is refused. The sidecar does not block direct SQLite/external writers, hardlinks, backup tools, or readers, so use filesystem permissions and SQLite-safe backups; on `SIGTERM`/`SIGINT` the server drains requests before closing SQLite and releasing the lock. Leave `OPENCODE_PILOT_ENABLED=false` unless you have confirmed provider and model terms allow your self-hosted use and the database is not hardlinked. The server sets strict security headers and a Content Security Policy for the built client.

## Project layout

- `src/` server code: `auth/`, `domain/`, `routes/`, `providers/`, `db/`, `lib/`, `static.ts`.
- `client/` React web client: `src/pages/`, `src/components/`, `src/lib/`, `src/styles/`.
- `tokens.css` design tokens (Garden Ledger theme).
- `test/unit/`, `test/integration/`, `test/e2e/`, and `test/helpers/` mocks and E2E server harness.
