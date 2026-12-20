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
  - Not implemented: no approval path or share ledger exists.
- [ ] On approval, reserve the shared amount for the requester and remove it from the recipient's available balance in one operation.
  - Not implemented: no reservation or shared-balance ledger exists.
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
- [x] Make the main flows work on mobile and desktop.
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
- [x] Support streamed responses so text appears as the provider sends it.
  - Scope: opt-in OpenCode pilot only, using SSE; verified against mock upstream (browser cancellation E2E and integration) and a conditional real-OpenCode E2E; T3Code/Pi and live provider streaming remain unverified.
- [x] Pass tool calls and results through when the selected model and coding tool support them.
  - Scope: opt-in OpenCode pilot only; function tool call/result round-trips are covered by integration, mock E2E and conditional real-OpenCode E2E; images/audio/files are refused and T3Code/Pi remain unverified.
- [ ] Explain when a call fails because of an exhausted allowance, a provider error, or an unsupported capability.
  - Partial: pilot explains/maps provider errors, rate limits, unsupported parameters/content, and refuses fallback; no exhausted-allowance path exists because sharing is absent.
- [ ] Test sign-in or setup, a streamed response, and tool calls for each supported integration before release.
  - Partial: OpenCode setup/credential UI E2E, mock streaming/tool tests, and conditional real-OpenCode E2E exist; T3Code/Pi are unavailable and the real-OpenCode E2E skips without pinned CLI and egress sandbox.

### Security and privacy

- [x] Encrypt provider credentials in storage and in transit.
- [x] Keep provider credentials out of logs and other members' views.
- [x] Do not show one member's prompts, responses, or unrelated usage to another member.
- [x] Keep prompts and responses out of usage records and application logs by default.
- [ ] Record who approved, declined, or canceled each request and when.
  - Partial: cancel/decline/expire audit actor/time is integration-tested with seeded requests; approval does not exist and browser E2E does not exercise the actions.
- [x] Rate-limit requests and AI calls to prevent abuse.
  - Evidence: Google auth start/callback 429 is E2E-tested; mutation and OpenCode call/token limits are integration-tested. Limits are in-memory per process and are not a spending cap; AI call limits apply only to the opt-in OpenCode pilot.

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

Audit scope (2026-12-20): documentation-only review; no E2E tests were rerun for this change. Checked items are implemented and covered by cited existing tests. Unless noted, browser E2E means the real server and built client with mock Google OIDC, mock provider/OpenCode upstreams, fake keys, and temporary SQLite; PostgreSQL/HTTPS and TLS-mock E2E require the documented local test database/CA setup and are skipped otherwise. These tests do not verify live Google, Anthropic, OpenAI, OpenRouter, Railway, or real OpenCode CLI/service behavior; the real-OpenCode E2E is additionally conditional on pinned CLI 2.3.2 and loopback-only egress sandboxing. Cited existing tests: `test/e2e/flow.test.ts`, `test/e2e/ui-redesign.test.ts`, `test/e2e/group-sharing-readiness.test.ts`, `test/e2e/landing-format.test.ts`, `test/e2e/opencode-pilot-ui.test.ts`, `test/e2e/opencode-pilot-cancellation.test.ts`, `test/e2e/opencode-pilot.test.ts`, `test/e2e/postgres-https.test.ts`, plus the unit/integration suites under `test/unit/` and `test/integration/` where cited above.

Checked evidence by section:

- Accounts and groups: `flow.test.ts` drives Google OIDC sign-in (mock provider), account creation, repeat sign-in to the same user id, `openid email profile` scope assertion, local sign-out clearing only the Family Gateway session, private group creation, invitation accept/revoke/email mismatch, owner removal, and member leave; `ui-redesign.test.ts` and `postgres-https.test.ts` (mock TLS OIDC/provider through a local HTTPS proxy, PostgreSQL environment required) repeat sign-in, invite/join, and provider/sign-out flows. Sign-out performs no Google logout request; Google identity is not linked to provider connections.
- Provider connections: `flow.test.ts` connects/rejects/refreshes/disconnects mock OpenRouter and Anthropic keys, checks capability labels (`Sharing not supported`, `Usage tracking only`, `Neither yet`), key secrecy, encrypted storage/credential clearing, and unknown/calculated/estimated labels; `providers.test.ts` covers successful OpenAI verification and headers against a mock upstream. Sharing is disabled for every launch provider, and E2E refusal requests return `sharing_unsupported` without writes; no live provider sharing approval exists.
- Dashboard: `ui-redesign.test.ts`, `flow.test.ts`, and `group-sharing-readiness.test.ts` check landing/auth/invite/dashboard/providers/group/tools layouts at 320, 375, 414, 768, and 1280px viewports, responsive menus/targets, and implemented main-flow usability.
- Coding tools: the opt-in OpenCode pilot's one-time credential issue/reload-hide/revoke UI is E2E-tested; streaming/tool-call behavior is integration-tested with a mock upstream and E2E-tested for stream cancellation/active-call aborts; the real-OpenCode test is conditional as described above and was not rerun here.
- Security and privacy: at-rest AES-256-GCM credentials, production HTTPS/provider/OIDC TLS configuration, credential non-disclosure in DOM/API/logs, request-history party visibility, prompt/response-free usage records, and rate-limit behavior are covered by the cited E2E and unit/integration tests; the optional TLS/PostgreSQL suites remain environment-dependent.
