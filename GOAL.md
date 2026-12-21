Name: Family Gateway
Tagline: Share the AI usage you don't need.

Goal:

Right now, there isn't any sort of gateway for AI providers such that you can share usage limits. Not everyone uses their full AI usage all the time either
and I think there's a lot of wastage. We want a way to be able to request extra tokens from other people, and allow or decline from people that already have this.

The UI for this needs to be very easy to use. We want to integrate this with harnesses, like T3Code or OpenCode or Pi so we need this integration. We also need to
be able to sign in with providers like anthropic, openai, openrouter and other popular providers.

How I imagine it is like "usage limits" are a sort of a currency. You can request 50% weekly limits from another person in your group, so you would then have 150% weekly limits from another person as maybe that other person doesn't need to have 50%.


Requirements:

A usage allowance is how much AI usage a member can spend. A usage window is the period before that allowance resets.

### Accounts and groups

- [x] Let users sign in to Family Gateway with Google. Use OpenID Connect, the identity layer on top of OAuth 2.0.
- [x] Create a Family Gateway account on the user's first successful Google sign-in.
- [x] Return the user to the same Family Gateway account on later sign-ins with the same Google account.
- [x] Request only the Google permissions needed for sign-in.
- [x] Let users sign out of Family Gateway without signing out of Google.
- [x] Keep Google sign-in separate from AI provider connections.
- [x] Let a signed-in user create a private group.
- [x] Let group owners invite people to join.
- [x] Let group owners revoke unused invitations.
- [x] Let group owners remove members.
- [x] Let members leave a group.
- [ ] Limit requests and sharing to current members of the same group.
  - Partial: request reads and sends are restricted to current group members (E2E/integration); sharing is gated off, so the sharing restriction is not end-to-end testable.

### Provider connections

- [x] Support connections to Anthropic, OpenAI, and OpenRouter.
  - Evidence: browser E2E connects mock OpenRouter and Anthropic keys and rejects a bad OpenAI key; successful OpenAI verification and headers are covered only by integration tests against a mock upstream. Live provider connections remain unverified.
- [ ] Allow new providers without changing how members request or approve usage.
  - Partial/unverified: providers are catalogued in code with per-provider verifiers and capability flags; request/approval flows are gated off, and adding a provider still requires code/schema changes.
- [ ] Offer provider sign-in where the provider supports it for this use. Otherwise, use an approved method, such as an API key.
  - Partial: all three providers use API-key verification only; no provider sign-in/OAuth connection flow exists, and provider approval of API-key use for sharing is unverified.
- [x] Let users disconnect a provider at any time.
- [x] Show whether each connection supports sharing, usage tracking only, or neither.
- [x] Enable sharing only where the provider allows it. Never use shared logins or treat a subscription limit as transferable without provider support.
- [ ] Show provider limits and reset times when the provider supplies them.
  - Partial: OpenRouter only; Anthropic and OpenAI connections are verified but usage/limits are not read. OpenRouter estimates reset time from reset cadence and labels it as estimated.
- [ ] Label any limit set by Family Gateway as a gateway limit, not a provider limit.
  - Unverified: no gateway-set balance limit exists to label; provider-reported, calculated, and estimated labels are E2E tested, and the UI states the gateway-limit convention.
- [x] Never show an unknown provider limit as a confirmed balance.

### Requests and approvals

- [ ] Let a member request a percentage of another member's eligible allowance for the current usage window.
  - Not implemented end-to-end: request creation is refused with `409 sharing_unsupported`; the group UI is read-only.
- [ ] Calculate the requested amount from the other member's total allowance for that window, not from the amount left.
  - Partial: the calculation helper is unit/integration tested, but no request can be created through the app or E2E flow.
- [ ] Show the provider, requested amount, and reset time before the member sends the request.
  - Not implemented: no request form exists while sharing is gated.
- [ ] Show the recipient how much allowance they would keep before they approve.
  - Partial: stored incoming requests display the amount kept, but only seeded integration/E2E data exists and no Approve action exists.
- [ ] Let only the recipient approve or decline the request.
  - Partial: recipient-only decline works for stored/seeded requests in integration tests; approve does not exist and browser E2E does not exercise the action.
- [ ] Let the requester cancel a pending request.
  - Partial: cancel API/UI exists for stored/seeded requests and is integration-tested; requests cannot be created end-to-end and no browser E2E clicks cancel.
- [ ] Notify the recipient of a new request.
  - Not reachable: notification code exists for creation, but creation is refused, so no new-request notification is E2E verified.
- [ ] Notify the requester when the request is approved, declined, or expires.
  - Partial: declined/expired notifications are integration-tested with seeded records; approval does not exist.
- [ ] Expire pending requests when their usage window ends.
  - Partial: read-time expiry and notification are integration-tested with seeded records only; no E2E flow can create and expire a request.
- [ ] Leave both balances unchanged until approval.
  - Partial/safety: E2E refusal shows no request, share, notification, audit, or balance writes; approval and balance transfer paths do not exist.

### Shared usage

- [ ] At approval, make sure that the recipient still has enough unused, eligible allowance to share.
  - Not implemented: no approval path or share record exists.
- [ ] On approval, reserve the shared amount for the requester and remove it from the recipient's available balance in one operation.
  - Not implemented: no reservation or shared-balance record exists.
- [ ] Apply each approved request only once, even if a user retries it.
  - Not implemented: no approval path exists.
- [ ] Prevent simultaneous approvals or AI calls from spending the same allowance twice.
  - Not implemented: no shared-allowance spending path exists; only unrelated DB constraints/transactions exist.
- [ ] Restrict shared usage to the provider and usage window on the approved request.
  - Not implemented: no shared usage path exists.
- [ ] Apply all provider limits, including limits that reset before the shared allowance expires.
  - Not implemented: no shared usage or allowance-balance path exists.
- [ ] Never carry unused shared allowance into a new window.
  - Not implemented: no shared allowance balance exists.
- [ ] Stop new calls against a shared allowance if either member leaves the group or the underlying provider connection ends.
  - Partial: seeded shares are revoked when a member leaves/is removed or a connection disconnects (integration only); no share can be created or used in E2E, and the pilot never routes shared allowance.
- [ ] Adjust balances to reflect actual usage where the provider reports it. Label estimates where actual usage is unavailable.
  - Partial: OpenCode pilot usage events/throttle reconcile reported tokens and label missing/estimated values, but no shared or allowance balance is adjusted.
- [ ] If the gateway cannot tell whether an allowance covers a call, do not spend from that allowance.
  - Not applicable yet/partial: no allowance-spending path exists; the pilot never deducts allowance or uses shared allowance.
- [ ] Show who pays for metered usage before a member approves sharing.
  - Not implemented: no approval/share flow; pilot always bills the caller's own OpenRouter account.
- [ ] Never switch a call to a paid balance without the caller's consent.
  - Partial/safety: the opt-in OpenCode pilot never falls back to another model/connection on errors or rate limits (integration tested); no shared-to-paid balance switch exists because sharing is absent.

For example, if two members each start with 100 units, one can request 50% of the other's allowance. After approval, the requester can spend up to 150 units in total, and the other member keeps 50. This does not raise either provider account's limit.

### Dashboard

- [ ] Show each member their own allowance, shared allowance, usage to date, and remaining balance by provider and window.
  - Partial: dashboard shows only the owner's OpenRouter provider-reported usage; shared allowance and Anthropic/OpenAI usage/limits are absent.
- [ ] Show incoming requests with clear Approve and Decline actions.
  - Partial: stored incoming requests render Decline (no E2E action click); Approve is unavailable and no new requests can be created.
- [ ] Show the status of each outgoing request.
  - Partial: status/history display works for seeded requests (E2E pending/canceled); outgoing requests cannot be created.
- [ ] Show past requests, decisions, and spending against shared allowance.
  - Partial: seeded request history/decisions are E2E visible to parties; spending against shared allowance does not exist.
- [ ] Explain why a member cannot share or spend usage and what they can do next.
  - Partial: sharing readiness explains why sharing is unavailable and offers the OpenRouter tracking next step (E2E); no allowance-spending path or exhaustion guidance exists.
- [ ] Make the main flows work on mobile and desktop.
  - Partial: responsive layout/no-overflow checks and mobile menu/target checks exist at 320, 375, 414, 768, and 1280px, but full mobile main-flow interactions are not E2E-verified across the app.
- [ ] Make the main flows usable with a keyboard and a screen reader.
  - Partial: semantic regions/labels, skip link, focus outlines, and keyboard-readable readiness cards are E2E checked; no full screen-reader walkthrough of all main flows.

### Coding tool integration

- [ ] Let users connect T3Code, OpenCode, and Pi to Family Gateway.
  - Partial: only an opt-in, experimental OpenCode pilot exists; T3Code and Pi are explicitly unavailable.
- [ ] Provide setup instructions for each supported tool.
  - Partial: OpenCode config snippet exists only when the pilot is enabled; T3Code and Pi offer no setup steps.
- [ ] Give users a gateway credential for each tool connection instead of exposing provider credentials.
  - Partial: OpenCode pilot issues a one-time hashed gateway credential bound to an owned active OpenRouter connection; T3Code and Pi are unavailable.
- [ ] Let users revoke each gateway credential independently.
  - Partial: OpenCode pilot credentials can be revoked independently (E2E); T3Code and Pi credentials do not exist.
- [ ] Support streamed responses so text appears as the provider sends it.
  - Partial: only the opt-in OpenCode pilot supports SSE streaming (disabled by default, SQLite-only, fails closed on PostgreSQL); integration tests cover mock SSE, Node-server E2E covers stream cancellation/active-call aborts (not browser), and the real-OpenCode CLI mock E2E is conditional. Live provider and PostgreSQL streaming are unverified.
- [ ] Pass tool calls and results through when the selected model and coding tool support them.
  - Partial: only the opt-in OpenCode pilot passes function tool round-trips (disabled by default, SQLite-only, fails closed on PostgreSQL); mock integration tests and the conditional real-OpenCode CLI mock E2E cover tool calls/results. T3Code/Pi and live providers are unverified; images/audio/files are refused.
- [ ] Explain when a call fails because of an exhausted allowance, a provider error, or an unsupported capability.
  - Partial: pilot explains/maps provider errors, rate limits, unsupported parameters/content, and refuses fallback; no exhausted-allowance path exists because sharing is absent.
- [ ] Test sign-in or setup, a streamed response, and tool calls for each supported integration before release.
  - Partial: OpenCode setup/credential UI E2E, mock streaming/tool tests, and conditional real-OpenCode E2E exist; T3Code/Pi are unavailable and the real-OpenCode E2E skips without pinned CLI and egress sandbox.

### Security and privacy

- [x] Encrypt provider credentials in storage and in transit.
  - Evidence: at-rest AES-256-GCM and credential clearing are unit/E2E checked; production config requires HTTPS app/provider/OIDC endpoints, and the conditional PostgreSQL HTTPS-proxy E2E uses mock TLS OIDC/provider upstreams. Live Google/provider TLS and Railway are unverified; optional TLS/PostgreSQL suites are environment-dependent.
- [ ] Keep provider credentials out of logs and other members' views.
  - Partial: E2E checks keys never reach the DOM, API response, or form input after connect; integration logging test checks URL/query/cookie/auth-header redaction but does not run a provider-connect flow or inspect application logs end-to-end, and no two-member browser E2E verifies connection visibility.
- [ ] Do not show one member's prompts, responses, or unrelated usage to another member.
  - Partial: request history is E2E-restricted to current parties and removed/left members lose access; provider connections are owner-scoped in integration tests, not a two-member browser E2E. No prompt/response display surface exists, but end-to-end cross-member usage isolation is not fully browser-verified.
- [ ] Keep prompts and responses out of usage records and application logs by default.
  - Partial: pilot integration tests assert prompts/tool results are not stored in usage rows, and the conditional real-OpenCode CLI mock E2E checks usage rows; application-log exclusion is not end-to-end verified, and the logging test only checks URL/query/cookie/auth-header redaction.
- [ ] Record who approved, declined, or canceled each request and when.
  - Partial: cancel/decline/expire audit actor/time is integration-tested with seeded requests; approval does not exist and browser E2E does not exercise the actions.
- [ ] Rate-limit requests and AI calls to prevent abuse.
  - Partial: Google auth start/callback 429 is E2E-tested; not all mutations are rate-limited, no mutation 429 is E2E-tested, and OpenCode AI call/token limits are integration-tested only in the opt-in/dev pilot. Limits are in-memory per process and not a spending cap.

Extra Requirements: 
- [ ] Offer three or four model tiers with plain names, such as Quick, Standard, and Deep.
  - Partial: config accepts one alias (quick, standard, or deep) per deployment mapped to one model; three/four tiers are not offered together.
- [ ] Use the same tier names in the dashboard and coding tools.
  - Partial: the enabled OpenCode panel labels its single configured tier (Quick/Standard/Deep); the dashboard has no tier picker or tier display.
- [ ] Describe each tier by speed, reasoning depth, and capabilities such as tool use or image input.
  - Not implemented: the pilot states speed, reasoning depth, and capabilities are unverified and only accepts text plus function tools.
- [ ] Use tier names instead of provider model names in the default model picker.
  - Partial: the OpenCode setup snippet uses the family-gateway tier alias; no general/default model picker exists, and the dashboard still lists provider connections by provider name.
- [ ] Route each call only to an eligible model that meets the selected tier and the call's required capabilities.
  - Partial: the pilot maps one configured tier alias to one fixed model slug and rejects other models/routing fields; no capability-based model eligibility selection exists.
- [ ] If no eligible model can serve the call, explain why instead of silently changing tiers.
  - Partial: the pilot rejects non-configured model names/aliases and does not fall back (integration tested); no multi-tier eligible-model selection exists.

## Audit notes

Audit scope (2026-12-20; corrected after independent review of `fbe011e`): documentation-only review; no E2E tests were rerun by this audit. Most browser E2E uses the gated development sign-in form (`AUTH_DEV_MODE=true`), not Google OIDC; the Google sign-in/repeat/sign-out test in `test/e2e/flow.test.ts` uses a mock OIDC provider, and `test/e2e/postgres-https.test.ts` uses mock TLS OIDC/provider through a local HTTPS proxy only when the documented PostgreSQL test environment is configured. Browser E2E runs the real server and built client with mock provider/OpenCode upstreams, fake keys, and temporary SQLite unless noted. PostgreSQL/HTTPS and TLS-mock E2E are environment-dependent and skipped otherwise. These tests do not verify live Google, Anthropic, OpenAI, OpenRouter, Railway, or live OpenCode/provider service behavior. The independent reviewer reported running the real-OpenCode CLI mock E2E 1/1 at `fbe011e`; this audit did not rerun it, and PostgreSQL/live-provider behavior remains unverified. Cited existing tests: `test/e2e/flow.test.ts`, `test/e2e/ui-redesign.test.ts`, `test/e2e/group-sharing-readiness.test.ts`, `test/e2e/landing-format.test.ts`, `test/e2e/opencode-pilot-ui.test.ts`, `test/e2e/opencode-pilot-cancellation.test.ts`, `test/e2e/opencode-pilot.test.ts`, `test/e2e/postgres-https.test.ts`, plus the unit/integration suites under `test/unit/` and `test/integration/` where cited above.

Checked evidence by section:

- Accounts and groups: `flow.test.ts` drives Google OIDC sign-in against a mock OIDC provider (account creation, repeat sign-in to the same user id, `openid email profile` scope assertion, local sign-out clearing only the Family Gateway session). Other browser E2E flows for private groups, invitations, removal, and leaving use the gated development sign-in form, not Google. `ui-redesign.test.ts` repeats invite/join with development sign-in; conditional `postgres-https.test.ts` covers mock TLS Google OIDC, invite/join, provider connect, and sign-out on PostgreSQL behind a local HTTPS proxy. Sign-out performs no Google logout request; Google identity is not linked to provider connections. Live Google is unverified.
- Provider connections: `flow.test.ts` connects/rejects/refreshes/disconnects mock OpenRouter and Anthropic keys, checks capability labels (`Sharing not supported`, `Usage tracking only`, `Neither yet`), key non-disclosure in DOM/API and form input, DB ciphertext clearing after credential setup/disconnect, and unknown/calculated/estimated labels. OpenAI browser E2E only verifies rejection of a bad key; successful OpenAI key verification and headers are covered by `test/integration/providers.test.ts` against a mock upstream, not browser E2E. Sharing is disabled for every launch provider, and E2E refusal requests return `sharing_unsupported` without writes; no live provider sharing approval exists.
- Responsive and accessibility evidence (items remain partial): `ui-redesign.test.ts`, `flow.test.ts`, and `group-sharing-readiness.test.ts` check layout/no-overflow and mobile menu/target sizes at 320, 375, 414, 768, and 1280px, plus semantic regions/labels, skip link, focus outlines, and keyboard-readable readiness cards. They do not verify full mobile main-flow interactions or a full screen-reader walkthrough.
- Coding tools: the opt-in OpenCode pilot's one-time credential issue/reload-hide/revoke UI is E2E-tested. Streaming/tool-call behavior is covered by mock-upstream integration tests; Node-server E2E covers stream cancellation/active-call aborts, not browser tool use. The pilot is disabled by default, SQLite-only, and fails closed on PostgreSQL. The real-OpenCode CLI mock E2E is conditional on pinned CLI 2.3.2 and loopback-only egress sandboxing and was not rerun by this audit; the independent reviewer reported it passing 1/1 at `fbe011e`.
- Security and privacy: at-rest AES-256-GCM credentials and credential clearing are unit/E2E checked; production HTTPS/OIDC/provider TLS requirements are config-tested, with only the conditional PostgreSQL HTTPS-proxy mock E2E exercising TLS transit. E2E checks keys stay out of DOM/API and form input, while unit/E2E DB-ciphertext checks cover at-rest encryption and credential clearing; the logging integration test verifies redaction of URL/query strings, cookies, and auth headers but does not run a provider-connect flow or inspect all application logs end-to-end. Pilot integration tests (and the reported conditional real-OpenCode CLI test) check usage rows omit prompts/tool results; application-log exclusion is not end-to-end verified. Request-history party visibility is E2E-checked; provider connection ownership is integration-tested. Rate-limit evidence is limited to auth-route 429 E2E and pilot AI call/token integration tests; no mutation-429 test/E2E exists, and not all mutations are rate-limited.
