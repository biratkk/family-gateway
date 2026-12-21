# Setup and troubleshooting

Follow the [local setup](../README.md#local-setup) and [deployment guide](deployment.md). Google requires the exact `<APP_BASE_URL>/auth/callback` redirect URI in its OAuth client. For local development, `AUTH_DEV_MODE=true` enables sign-in without Google; it must remain disabled in production.

| Symptom | What to check |
| --- | --- |
| Database schema or grants error | Run `npm run db:migrate` with migration credentials and verify the runtime role has access to the same database and schema. |
| Database TLS error | Check the hostname and trusted CA; production connections require verified TLS. |
| Google redirect mismatch | Register the exact callback URI, including scheme and port, and check `APP_BASE_URL`. |
| Encryption key error | Set `FAMILY_GATEWAY_ENCRYPTION_KEY` to a stable base64-encoded 32-byte key. |
| Sharing unsupported | Sharing is currently disabled for all providers; no allowance is transferred. |
| Provider connection rejected | Check the API key and provider availability. |
