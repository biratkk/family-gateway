# Setup and troubleshooting

Follow these steps for local development and tests. For production hosting, see the [deployment guide](deployment.md).

## Local development

Requirements: Node.js 22.13 or newer and PostgreSQL. SQLite is not supported.

Start a local PostgreSQL database:

```sh
docker run --name family-gateway-postgres \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=family_gateway \
  -p 127.0.0.1:54329:5432 \
  -d postgres:17-alpine
```

Install dependencies and configure the environment:

```sh
npm install
cp .env.example .env
openssl rand -base64 32
```

Set at least `DATABASE_URL` (for example `postgresql://postgres:postgres@127.0.0.1:54329/family_gateway`) and `FAMILY_GATEWAY_ENCRYPTION_KEY` in `.env`. Keep the encryption key stable between restarts: changing it makes saved provider keys unreadable. Set Google OIDC credentials, or set `AUTH_DEV_MODE=true` for local development only.

Apply migrations and start Next.js:

```sh
npm run db:migrate
npm run dev
```

Open <http://localhost:3000>. Google sign-in requires the exact `<APP_BASE_URL>/auth/callback` URI registered in the Google OAuth client.

If you use `npm run build` followed by `npm start`, run migrations first as well. The application checks the schema on the first API request and returns an error if migrations are missing.

## Running tests

Tests use PostgreSQL only. Start a disposable local database and point `TEST_DATABASE_URL` at it. The test harness accepts only a plain URL with a numeric loopback host (`127.0.0.1` or `::1`), a user name, a database name, and no query parameters. The role must be able to create and drop schemas and databases.

```sh
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54329/family_gateway
npx playwright install chromium
npm run test:all
```

- `npm test` runs unit and integration tests. Integration tests create an isolated schema per harness and drop it when done.
- `npm run test:e2e` runs Playwright tests against a real `next start` server and isolated PostgreSQL schemas. It requires a production build, so run `npm run build` first (or use `npm run test:all`).
- E2E tests start the built server with `NODE_ENV=development` to enable detached local test fixtures such as development sign-in where needed; production HTTPS coverage sets `NODE_ENV=production`.
- `postgres-tls` integration tests skip unless the optional TLS test database variables are set. E2E tests require Chromium.

Continuous integration (`.github/workflows/ci.yml`) runs a PostgreSQL `migrate` job with `npm run db:migrate` and a test job that installs Chromium, builds, and runs typecheck, unit/integration, and E2E suites.

## Implementation notes

- `app/api` and `app/auth` catch-all route handlers pass requests to the Web-standard dispatcher in `src/http/router.ts`.
- Error responses use the shape `{ "error": { "code", "message", "details"? } }`. Rate-limited requests return `429` with `Retry-After`.
- Rate limits, sessions, CSRF tokens, and OIDC state are stored in PostgreSQL.
- Request bodies over `MAX_BODY_BYTES` return `413` with the standard error shape.
- The earlier Fastify server, Vercel proxy layer, SQLite support, and OpenCode pilot are removed.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| `DATABASE_URL is required` | Set `DATABASE_URL` in `.env` or the deployment environment to a `postgres://` or `postgresql://` URL. |
| `Could not find a production build` | Run `npm run build` before `npm start`, E2E tests, or the docs search index script. |
| Database schema, migration, or grants error | Run `npm run db:migrate` with migration credentials, set `DATABASE_MIGRATION_URL` if the runtime role lacks DDL rights, and confirm runtime and migrations use the same `DATABASE_SCHEMA`. |
| Database TLS error | Check the hostname and trusted CA. Production uses `verify-full`; `require` is rejected, and `disable` is rejected for non-loopback hosts. Set `DATABASE_SSL_CA_PATH` or `DATABASE_SSL_CA_PEM` when required. For a proxy whose hostname differs from the certificate, set `DATABASE_SSL_SERVERNAME` to the certificate hostname. |
| `TEST_DATABASE_URL` rejected | Use a numeric loopback host (`127.0.0.1` or `::1`), include user and database names, and remove query parameters or fragments. |
| E2E server exits early | Check that PostgreSQL is running and `TEST_DATABASE_URL` is set, and that `npm run build` completed successfully. |
| Google redirect mismatch | Register the exact callback URI, including scheme, host, and port, and check `APP_BASE_URL` and `OIDC_REDIRECT_URI`. |
| Google sign-in is not configured | Set `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`; `OIDC_ISSUER` defaults to `https://accounts.google.com`, or set `OIDC_DISCOVERY_URL`. |
| `AUTH_DEV_MODE cannot be enabled when NODE_ENV=production` | Remove `AUTH_DEV_MODE=true` from production configuration. Development sign-in is for local development and tests only. |
| Encryption key error | Set `FAMILY_GATEWAY_ENCRYPTION_KEY` to a stable base64-encoded 32-byte key. |
| `429 Too Many Requests` | Wait for the `Retry-After` time. Limits are configurable with `RATE_LIMIT_AUTH_PER_MINUTE` and `RATE_LIMIT_MUTATIONS_PER_MINUTE`. |
| Provider connection rejected | Check the provider API key and provider availability. Rejected or unreachable keys are not saved. |
| Sharing unsupported | Sharing is disabled for all providers. No allowance is transferred and no request form is shown. |
| Docs search index check fails | Run `npm run docs:search-index` after changing docs pages, then rebuild before running checks. |
