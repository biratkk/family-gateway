# Family Gateway

Family Gateway helps families manage private groups and AI provider connections. It is a Next.js full-stack application deployed on Vercel with PostgreSQL as the only database. The earlier Fastify server, proxy layer, SQLite backend, and OpenCode pilot have been removed.

Allowance sharing is not available today. Requesting, approving, or transferring another member's allowance is blocked for every provider; pending requests are refused without transferring usage.

## Local setup

Prerequisites:

- Node.js 22.13 or newer
- A local PostgreSQL database (for example, a `postgres:17` Docker container)

Start a disposable local database:

```sh
docker run --name family-gateway-postgres \
  -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=family_gateway \
  -p 127.0.0.1:54329:5432 \
  -d postgres:17-alpine
```

Install dependencies and create local configuration:

```sh
npm install
cp .env.example .env
openssl rand -base64 32
```

Set these values in `.env`:

- `DATABASE_URL`: for example `postgresql://postgres:postgres@127.0.0.1:54329/family_gateway`
- `FAMILY_GATEWAY_ENCRYPTION_KEY`: the base64 value from `openssl rand -base64 32`. Keep it stable; changing it makes saved provider keys unreadable.
- Google sign-in: set `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`, or set `AUTH_DEV_MODE=true` for local development only.

Apply migrations, then start the development server:

```sh
npm run db:migrate
npm run dev
```

Open <http://localhost:3000>. Google sign-in requires an OAuth web client with `<APP_BASE_URL>/auth/callback` registered as an authorized redirect URI.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Next.js development server |
| `npm run build` | Build the production application with `NODE_ENV=production` |
| `npm start` | Serve the production build |
| `npm run typecheck` | Type-check with `tsc --noEmit` |
| `npm run db:migrate` | Apply PostgreSQL migrations using `DATABASE_URL` or `DATABASE_MIGRATION_URL` |
| `npm test` | Run unit and integration tests against PostgreSQL |
| `npm run test:e2e` | Run Playwright tests against a built Next.js server and PostgreSQL |
| `npm run test:all` | Build, then run unit, integration, and E2E tests |
| `npm run docs:search-index` | Regenerate `client/src/lib/docs-search-text.ts` from rendered docs pages |
| `npm run docs:search-index:check` | Verify the generated docs search index matches rendered pages |

## Testing

All tests require PostgreSQL. Start a disposable local database, then set `TEST_DATABASE_URL` to a plain connection URL with a numeric loopback host and no query parameters:

```sh
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54329/family_gateway
npx playwright install chromium
npm run test:all
```

Integration tests create and drop an isolated schema for each harness. E2E tests create and drop an isolated schema per server and start the built Next.js app with `next start`, so run `npm run build` before `npm run test:e2e`.

## Architecture

- `app/`: Next.js App Router pages for the landing page, sign-in, invitations, docs, and the signed-in dashboard. `app/api` and `app/auth` are catch-all route handlers that pass requests to the backend dispatcher.
- `client/src/`: React UI, pages, components, styles, and client helpers.
- `src/http/`: Web-standard request dispatcher, route table, auth/groups/providers/requests handlers, and the runtime entry point used by Next route handlers.
- `src/domain/`: Business logic for groups, invitations, notifications, provider connections, and requests.
- `src/db/`: PostgreSQL adapter, schema migrations, and connection opening. SQLite is not supported.
- `proxy.ts`: Adds a per-request nonce Content Security Policy and `Cache-Control: no-store` to page responses. Security headers and `no-store` on `/api` and `/auth` are configured in `next.config.ts`.
- `scripts/generate-docs-search-index.ts`: Renders the docs pages through a running `next start` server and updates the docs search index.

## More documentation

- [Setup and troubleshooting](docs/setup-and-troubleshooting.md)
- [Deployment](docs/deployment.md)
- [Provider sharing research](docs/provider-sharing-research.md)
