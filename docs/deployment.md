# Deployment

Deploy the Next.js application to Vercel with a PostgreSQL database. Configure production environment variables in Vercel: `DATABASE_URL`, `FAMILY_GATEWAY_ENCRYPTION_KEY`, `APP_BASE_URL`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET`. Set `APP_BASE_URL` to the HTTPS production origin and register its `/auth/callback` URL with Google. Keep `AUTH_DEV_MODE` disabled.

Before deploying a version with database changes, run `npm run db:migrate` against the target database with migration credentials. Set `DATABASE_MIGRATION_URL` if the runtime role lacks DDL privileges; both URLs must point to the same database. The application checks the schema and runtime grants but does not apply migrations while serving. Configure verified database TLS and any required CA as described in `.env.example`.

Use separate databases, encryption keys, OAuth credentials, and origins for preview and production environments. Store secrets in environment configuration, not in the repository. Back up the database and encryption key securely; database backups can retain old encrypted provider credentials after disconnecting a provider.
