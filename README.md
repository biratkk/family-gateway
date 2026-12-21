# Family Gateway

Family Gateway helps families manage AI provider connections and private groups. Allowance sharing is currently unavailable; requests are refused without transferring usage.

## Local setup

Install Node.js 22.13 or newer and PostgreSQL, then run:

```sh
npm install
cp .env.example .env
openssl rand -base64 32
```

Set `DATABASE_URL` and `FAMILY_GATEWAY_ENCRYPTION_KEY` in `.env`. Keep the encryption key stable: changing it makes saved provider keys unreadable. Configure Google credentials or set `AUTH_DEV_MODE=true` for local development. Run migrations before starting the application:

```sh
npm run db:migrate
npm run dev
```

Open http://localhost:3000. Google sign-in requires an OAuth web client with `<APP_BASE_URL>/auth/callback` registered as a redirect URI.

Run `npm run build`, `npm test`, and `npm run test:e2e` to verify changes. E2E tests require Playwright Chromium (`npx playwright install chromium`) and a test PostgreSQL database. See [setup and troubleshooting](docs/setup-and-troubleshooting.md) and [deployment](docs/deployment.md).
