# Provider sharing research

**Research date:** 2026-12-20

**Scope:** Anthropic, OpenAI, and OpenRouter official documentation and terms, as linked below. This is a documentation review, not legal advice. No provider account, support channel, or paid API was used, and no live provider calls were made. Whether a future feature fits these terms requires provider confirmation and legal review.

## Bottom line

Family Gateway does **not** enable allowance sharing for any launch provider. Request attempts still return `409 sharing_unsupported`, and no balance, share, or request is created. The OpenCode pilot remains an opt-in, SQLite-only, disabled-by-default proxy for the owner's own OpenRouter connection; it is not an allowance-sharing path.

This review separates two things that are easy to confuse:

1. **Provider API-key funded organizational access.** All three providers document ways for one organization to manage members, projects or workspaces, API keys, roles, spend limits, and billing. The organization pays for usage under its own account. This is provider-managed access within one customer organization.
2. **Transfers of consumer subscriptions or usage entitlements.** The providers' consumer terms restrict sharing account credentials or making an account available to others. Some providers also document narrow, provider-controlled ways for an individual plan to be used in participating apps, or for plan credits to be claimed into a linked API organization. Those are not a general member-to-member allowance transfer, and Family Gateway does not implement them.

| Provider | Organization API access documented | Consumer plan or entitlement notes | Family Gateway status today | Main verification gaps |
| --- | --- | --- | --- | --- |
| Anthropic | Console organizations, workspaces, roles, Admin API, usage/cost APIs, workspace rate limits; linked billing (beta) lets an app bill a linked Console organization directly | Consumer Terms prohibit sharing account logins, API keys, or credentials; paid plans and Console billing are separate; Max/Ultra/Team plans can claim monthly API credits into one linked Console organization; linked billing cannot link subscription plans | API key verification only; usage/limits not read; sharing off | No org OAuth/linked billing flow, no org membership or role check, no entitlement/credit verification, no allowance-sharing approval |
| OpenAI | API organizations, projects, roles, service accounts, Admin API, spend limits, usage/cost reporting; API billing is separate from ChatGPT billing; Sign in with ChatGPT lets eligible plans be used in participating apps | Consumer Terms prohibit sharing account credentials; Services Agreement prohibits sharing credentials, reselling or leasing account access, and buying/selling/transferring API keys; eligible Pro/Business subscriptions can claim API credits into one linked API organization, but credits do not transfer and do not increase ChatGPT usage | API key verification only; usage/limits not read; sharing off | No org/project/role check, no Admin API usage read, no Sign in with ChatGPT integration or partner approval, no allowance-sharing approval |
| OpenRouter | Organizations with shared credit pools, roles, workspaces, workspace and guardrail budgets, and organization API keys; personal credits can be moved to an eligible organization under documented conditions | Prepaid credits; Terms say credits are non-transferable including between accounts, and prohibit reselling API access or transferring access; model provider terms flow down to users | Reads key-scoped spend and key limit from `GET /api/v1/key`; sharing off | Does not read organization, workspace budgets, or `effective_budget`; per-key cap is not account balance; no org membership check; no member-to-member share approval |

## Anthropic

### What the terms say

- The [Anthropic Commercial Terms of Service](https://www.anthropic.com/legal/commercial-terms) (page date: **Effective Jun 17, 2025**) govern API keys and business offerings. Section A.1 gives Customer permission to use the Services, including to power products and services Customer makes available to its own customers and end users. Section D.4 says Customer may not resell the Services except as expressly approved by Anthropic. Section D.5 makes Customer responsible for all activity under its account.
- The [Anthropic Consumer Terms of Service](https://www.anthropic.com/legal/consumer-terms) (page date: **Effective Oct 8, 2025**) govern individual offerings. Section 2 says: "You may not share your Account login information, Anthropic API key, or Account credentials with anyone else or make your Account available to anyone else." Section 3 also restricts reselling the Services. The page directs organizations using API keys or the Console to the Commercial Terms.
- Anthropic help documentation distinguishes paid Claude plans from the Console: [Why is Claude API usage billed separately from my paid Claude plan?](https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan) (page date: **October 30, 2026**) says paid plans and the Console are separate products and API usage is billed separately. [Use Claude Code with your Pro, Max, or Ultra plan](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan) (page date: **Updated yesterday**, as displayed 2026-12-20) documents the subscriber signing in with their own Claude credentials; it also warns that setting `ANTHROPIC_API_KEY` makes Claude Code use the API key and incur API charges instead of the plan.

### Organization API mechanisms documented

- [Admin API](https://platform.claude.com/docs/en/manage-claude/admin-api) (undated; accessed 2026-12-20) manages organization members, invites, workspaces, API keys, service accounts, and roles. It is available to Claude Console and Claude Enterprise organizations; it is not available to organizations on the claude.ai Team plan, and an individual Console account cannot create an Admin API key.
- [Workspaces](https://platform.claude.com/docs/en/manage-claude/workspaces) (undated; accessed 2026-12-20) describes workspace roles, API keys scoped to a workspace or organization, and per-workspace limits. [Developer API keys](https://platform.claude.com/docs/en/manage-claude/api-keys) (undated; accessed 2026-12-20) distinguishes personal, workspace (legacy), and service-account keys.
- [Usage and Cost API (legacy)](https://platform.claude.com/docs/en/manage-claude/usage-cost-api) and [Usage and Cost Analytics API](https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api) report usage and cost for Console organizations using an Admin API credential. The legacy page says the API is not available to Claude Enterprise organizations, which use an Analytics API key for the Analytics API.
- [Use your Claude Platform account in a third-party app](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app) (page date: **Updated this week**, as displayed 2026-12-20) describes **linked billing**, currently in beta. An organization Admin or Billing member links a Claude Console organization to an app. The app never receives the API key or Claude password, and Anthropic bills the organization directly for app usage. The app runs Claude in its own organization, not the customer's, so the customer's organization settings such as IP allowlists, encryption keys, and zero data retention do not apply. Only organizations billed directly by Anthropic can link; organizations buying through Bedrock, Vertex AI, or Foundry, marketplace-billed Console organizations, and Claude subscription plans (Pro, Max, Ultra, Team, and Enterprise) cannot be linked. Each customer organization can have one link per app, and the customer sets a monthly spend limit for the app. [Offer linked billing in your platform](https://support.claude.com/en/articles/18467110-offer-linked-billing-in-your-platform) (page date: **Updated over 3 weeks ago**, as displayed 2026-12-20) documents the developer side: an OAuth app, Linked Billing Terms acceptance, and a connection ID rather than a customer API key; it is in beta.
- [Monthly API credits for Max, Ultra, and Team plans](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans) (page date: **Updated yesterday**, as displayed 2026-12-20) describes a separate entitlement link: Max ($100), Ultra ($200), and Team (per-seat, pooled up to $500) plans can claim monthly API credits into one linked Claude Console organization. Pro and Enterprise plans are not eligible. Credits are shared across API keys in that linked organization, do not roll over, and are separate from plan limits. They do **not** apply to interactive Claude Code or to third-party apps billed through linked billing. One Console organization can receive credits from only one plan.
- [Manage usage credits for Team and seat-based Enterprise plans](https://support.claude.com/en/articles/12005970-manage-usage-credits-for-team-and-seat-based-enterprise-plans) (page date: **Updated over a week ago**, as displayed 2026-12-20) describes organization owners purchasing usage credits and setting organization, seat-tier, or user spend limits after seat limits are reached. Members request additional usage from organization admins; they do not transfer their own allowance to another organization.

### What this means for Family Gateway

- Current Anthropic connections only call `GET /v1/models?limit=1` to verify an API key. Family Gateway does not read Anthropic usage, cost, plan, or credit data, so capability labels stay **"Sharing not supported"** and **"Usage tracking not available yet"**.
- Anthropic documents organizational access controls and direct-to-app billing for Console organizations, but Family Gateway implements none of those flows. It does not have organization OAuth, linked billing, Admin API usage reads, workspace/member verification, or a way to distinguish a personal key from an organization key.
- Anthropic documents a narrow provider-controlled path from eligible consumer/team plans to monthly API credits in one linked Console organization. That is a provider entitlement link, not a member-to-member allowance transfer. Family Gateway does not implement it, cannot verify whether a connected key belongs to such an organization, and must not treat a consumer plan as a shareable balance.
- The UI reason text now says Family Gateway "does not support allowance sharing for Anthropic and never pools subscription logins" and that Family Gateway "has not verified or implemented a provider-delegated usage mechanism for member sharing." That scoped wording avoids claiming Anthropic offers no organization access, linked billing, or plan-credit mechanisms; it states only what Family Gateway supports and has verified. Sharing remains off, and any future sharing work still needs provider confirmation and legal review.

## OpenAI

### What the terms say

- The [OpenAI Services Agreement](https://openai.com/policies/services-agreement/) (page dates: **Updated December 1, 2025; Effective January 1, 2026**) applies to API, ChatGPT Enterprise, ChatGPT Business, and other business/developer services. Relevant sections:
  - Section 2.2 grants Customer a non-exclusive right to access and use the Services, including using the OpenAI API to integrate the Services into Customer Applications and make those applications available to End Users.
  - Section 3.1 says Customer will not share Account access credentials or individual login credentials between multiple users, and may not resell or lease access to its Account or any End User Account.
  - Section 3.2 says End User Accounts may only be provisioned to, registered for, and used by a single End User.
  - Section 3.3(g) prohibits buying, selling, or transferring API keys from, to, or with a third party. Section 3.3(i) prohibits violating or circumventing Usage Limits or configuring the Services to avoid them.
  - Section 1.4 allows Customer Affiliates to use the Services under Customer's Account and workspace, with Customer responsible for their acts.
- The [OpenAI Terms of Use](https://openai.com/policies/row-terms-of-use/) (page dates: **Published January 1, 2026; Effective January 1, 2026**) apply to individual services such as ChatGPT. It says users may not share account credentials or make an account available to anyone else, and may not lease, sell, or distribute the Services. It also states that business/API use is governed by the Business Terms (the Services Agreement above).
- [Service terms](https://openai.com/policies/service-terms/) (page date: **Updated December 14, 2026**) includes API use requirements and ChatGPT Enterprise/Business administrator controls. It does not turn consumer accounts into transferable API access.

### Organization API mechanisms documented

- [Managing members in an API organization](https://help.openai.com/en/articles/4936812-managing-members-in-an-api-organization) (page date: **Updated 19 days ago**, as displayed 2026-12-20) describes adding members, invitations, organization roles (Owner, Reader), project roles, and removing members. It states that API organization roles and membership are separate from ChatGPT workspace roles and membership.
- [API keys and service accounts](https://developers.openai.com/api/docs/guides/api-keys) (undated; accessed 2026-12-20) describes user-owned project keys, project service accounts for deployed applications/automation, and Admin API keys for organization management. [Admin APIs](https://developers.openai.com/api/docs/guides/admin-apis) covers organization management, project administration, API keys, spend limits, and audit logs. [Manage permissions in the OpenAI platform](https://developers.openai.com/api/docs/guides/rbac) describes organization, project, and service-account permissions. [Spend limits](https://developers.openai.com/api/docs/guides/spend-limits) describes spend limits, including limits on service accounts and keys.
- [Managing billing for ChatGPT and the API platform](https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform) (page date: **Updated 14 days ago**, as displayed 2026-12-20) states that ChatGPT and the API platform have separate billing systems. API credits, including promotional API credits, belong to an API organization and are separate from a ChatGPT subscription and ChatGPT credit balances.
- [API credits benefit for eligible ChatGPT subscriptions](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions) (page date: **Updated 10 hours ago**, as displayed 2026-12-20) describes a subscription benefit for eligible Pro and Business plans that funds **one linked API organization**. The grant can be claimed with the same email and ownership on both sides; Business credits are pooled and capped per cycle; once granted, credits cannot be transferred to another organization; a ChatGPT seat does not grant other workspace members API organization or project access; and the benefit does not increase ChatGPT or signed-in Codex usage limits. API usage and API limits do not transfer into ChatGPT Business.
- [Using your ChatGPT plan in other apps and sites](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites) (page date: **Updated yesterday**, as displayed 2026-12-20) describes **Sign in with ChatGPT**. Eligible Go, Plus, Pro, and Business subscribers can choose to let a participating app use their plan's included allowance or applicable credits; no API key is shared. For Business, workspace admins control whether an app may use the plan and set a workspace sharing percentage, and members set their own app limits. The article says participating commercial apps are limited partners and directs commercial partners to an interest form.
- [Sign in with ChatGPT developer documentation](https://developers.openai.com/siwc) and its [token-sharing overview](https://developers.openai.com/siwc/token-sharing-open-source) (undated; accessed 2026-12-20) describe an open-source/local-app integration for ChatGPT plan usage through OAuth client registration, a host identifier, and Responses API requests. The docs distinguish this from paid or remotely hosted apps, which are directed to the interest form. [Request a client ID](https://developers.openai.com/siwc/request-client-id) says Sign in with ChatGPT is offered to a select group of commercial partners, with a waitlist, and that OAuth client publication requires review. [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) lists API restrictions, including `store: false`, `stream: true`, supported/unsupported fields, and unsupported tools/inputs.

### What this means for Family Gateway

- Current OpenAI connections call `GET /v1/models` to verify an API key. Family Gateway does not read OpenAI organization usage, costs, spend limits, project roles, or plan entitlements; capability labels stay **"Sharing not supported"** and **"Usage tracking not available yet"**.
- OpenAI documents organization membership/projects/service accounts and organization-billed API usage. Those are mechanisms inside one API organization, not a Family Gateway member sharing their allowance with another member. Family Gateway stores one API key per user connection and does not verify which organization, project, or role owns the key.
- Sign in with ChatGPT is a distinct, provider-controlled OAuth integration for using one's own plan in an approved app. It is not a member-to-member transfer, and Family Gateway has no Sign in with ChatGPT client, authorization flow, host registration, or partner approval. Its Responses API requirements also differ from the pilot's Chat Completions proxy.
- The ChatGPT-linked API credits benefit links one eligible subscription to one API organization. It does not permit transferring those credits to another member's organization and does not increase ChatGPT usage limits. Family Gateway does not implement the claim flow or verify linked-organization status.
- The UI reason text now says Family Gateway "does not support allowance sharing for OpenAI and never pools subscription logins" and that Family Gateway "has not verified or implemented a provider-delegated usage mechanism for member sharing." That scoped wording avoids claiming OpenAI lacks organization access or Sign in with ChatGPT plan usage; it states only what Family Gateway supports and has verified. Sharing remains off.

## OpenRouter

### What the terms say

- The [OpenRouter Terms of Service](https://openrouter.ai/terms) (page date: **Last Updated August 31, 2026**) applies to the Service. Relevant sections:
  - Section 3.1 recognizes two account types, organizational and individual. An organizational account has an Admin User who can invite Authorized Users, and Authorized Users may use the Service as configured by the Admin User.
  - Section 3.2 makes the account holder responsible for API Credentials and activity and charges under them.
  - Section 4.1 requires users to purchase prepaid Credits to make API calls and access the Service (subject to its refund terms). Section 4.3 says Promo Credits are personal to the account and non-transferable. Section 4.4 says Credits have no property right, are non-transferable including between accounts, and may be used only with the Service (subject to the refund/termination exceptions in the Terms).
  - Section 5.1 requires users and Authorized Users to comply with the applicable Model Terms and says the user is responsible for determining whether those terms allow the intended use. Section 5.2 requires the account holder to flow down the Terms to Authorized Users and customers.
  - Section 7(4) prohibits accessing the Service to resell API access to Models or develop a competing service. Section 7(14) prohibits selling or otherwise transferring access granted under the Terms or any right or ability to view, access, or use Materials.
- [OpenRouter pricing](https://openrouter.ai/pricing) (undated; accessed 2026-12-20) lists Free, Standard (Pay-as-you-go), Business (Pay-as-you-go), and Enterprise plans with different fees, support, budget, SSO, and rate-limit features. Its billing FAQ says Standard and Business customers buy credits, manually or with auto top-up, and each request deducts cost from the balance; the [Terms of Service](https://openrouter.ai/terms) §4.1 requires prepaid Credits for API calls.

### Organization and workspace mechanisms documented

- [Organization Management](https://openrouter.ai/docs/cookbook/administration/organization-management) (undated; accessed 2026-12-20) describes organizations with a **shared credit pool**: credits purchased by the organization can be used by organization members; members can create API keys and use organization keys; API usage from any organization key bills the organization's credit pool; admins can view/manage all keys and billing; organization activity metadata is visible to members. It also documents a **Move credits to organization** flow for eligible personal credits, requiring MFA, membership tenure, and a cooldown, and excluding invoiced or arrears-billed organizations. This documented transfer path sits alongside the Terms' general non-transferability language; it is a provider UI flow, not a Family Gateway feature, and this memo does not resolve any interaction between the two.
- [Workspaces](https://openrouter.ai/docs/guides/features/workspaces) (undated; accessed 2026-12-20) says every API key lives in a workspace, members can belong to multiple workspaces, admins can create workspace-owned system keys, and organization admins manage billing, credits, organization membership, and management keys.
- [Limits](https://openrouter.ai/docs/api_reference/limits) (undated; accessed 2026-12-20) distinguishes:
  - `GET /api/v1/key` returns key-scoped spend (`usage`, daily/weekly/monthly usage), the per-key `limit` and `limit_remaining`, and enforced `budgets`/`effective_budget`. It does **not** return total account credit balance.
  - `GET /api/v1/credits` returns account-wide purchased credits and usage. It requires an account-level Management API key or an organization-admin/owner-created personal key; workspace-scoped management keys and non-admin inference keys return 403.
  - Per-key `limit`/`limit_remaining` describe only the key's own cap for its `limit_reset` window, not total account credit balance. When `limit_reset` is set, `limit_remaining` is window-based, so all-time `usage` plus `limit_remaining` does not equal `limit`.
  - Budget limits include guardrail budgets, workspace budgets, and the key's own limit. `effective_budget` is the budget that blocks requests first.
- [Authentication](https://openrouter.ai/docs/api_reference/authentication) (undated; accessed 2026-12-20) describes API keys with optional credit limits and reset cadence, and recommends setting a credit limit on every key. [Capping Shared Agent Keys](https://openrouter.ai/docs/guides/best-practices/capping-shared-agent-keys) (undated; accessed 2026-12-20) describes workspace-owned agent keys, workspace budgets, and per-key limits inside an organization.

### What this means for Family Gateway

- Family Gateway calls OpenRouter's `GET /api/v1/key` with the connected key. It reads `usage`, `limit`, `limit_remaining`, `limit_reset`, and metadata such as `label` and `is_free_tier`. It does not call `GET /api/v1/credits`, use a management key, or inspect `budgets`/`effective_budget`, organization ID, workspace ID, or membership. Usage tracking is therefore **"Usage tracking only"** and reads key-scoped data, not an organization pool or account balance.
- If `limit` is absent, the UI shows the balance as unknown even when usage is shown. If `limit` is present and `limit_remaining` is absent, the app calculates `limit - usage` and labels it calculated. That calculation is a display estimate for a key-level cap; it should not be treated as an account balance, especially when the key has a reset window. This is a verification gap to address before any future allowance or spending feature.
- OpenRouter documents organization-level shared pools, roles, workspaces, and budgets. Family Gateway does not implement organization membership, organization OAuth, or shared-pool verification, and its launch-provider sharing remains gated off. An organization could use OpenRouter's own shared pool directly, but that is outside Family Gateway's current member-to-member model.
- OpenRouter's Terms prohibit reselling API access and transferring access rights. A Family Gateway feature that lets one member spend another member's OpenRouter credits would require provider confirmation that the specific arrangement is permitted, not just the existence of organization pools. No such feature is enabled.

## Cross-provider conclusions and verification gaps

### Supported mechanisms that exist at the providers

- **Organization-level billing and access management:** Anthropic Console organizations/workspaces/Admin API; OpenAI API organizations/projects/service accounts/Admin API; OpenRouter organizations/workspaces/shared credit pool. These are controlled by one customer organization and its admins. They are not a member-to-member allowance marketplace.
- **Provider-billed apps:** Anthropic linked billing (beta) lets a Console organization pay Anthropic directly for an app's usage without sharing an API key. OpenAI's Services Agreement allows Customer Applications to serve End Users, subject to its restrictions. Neither is implemented here.
- **Plan usage in participating apps:** OpenAI Sign in with ChatGPT lets an eligible subscriber use their own plan in participating apps under OpenAI's controls and partner review. It is not a general API-key or member-to-member sharing feature. Family Gateway has no integration or approval.
- **Plan credits linked to an API organization:** Anthropic Max/Ultra/Team monthly API credits and OpenAI's eligible Pro/Business API credits benefit link a plan to one API organization. These are provider-defined entitlements with eligibility and transfer limits. They are not allowance transfers between Family Gateway members.

### What is not verified or not implemented

- No launched provider has verified or approved Family Gateway's member-to-member allowance sharing. Sharing stays off for all three providers.
- Family Gateway has no provider organization login, organization membership/role verification, linked-billing connection, Admin API usage/cost reader, or provider-approved app registration.
- Anthropic and OpenAI usage tracking is not implemented. OpenRouter tracking is key-scoped and does not read organization pools, budgets, or account credit balance.
- The UI reason strings for Anthropic and OpenAI now scope the claim to Family Gateway (no support for allowance sharing and no verified or implemented provider-delegated usage mechanism for member sharing) rather than asserting the providers offer no such mechanisms. Sharing stays off; any future sharing work still needs review and provider confirmation.
- The OpenCode pilot remains separate: it uses only the owner's own active OpenRouter connection, is disabled by default, fails closed on PostgreSQL, and is not approved allowance sharing.

### Before enabling sharing in a future change

1. Obtain explicit provider confirmation or written guidance for the specific sharing model, including whether another member spending a connected key or organization balance is permitted.
2. Define which provider access mechanism is supported (API-key organization/project, organization membership, linked billing, or another provider-approved flow), and verify ownership, role, and scope at connect time.
3. Read the provider's authoritative usage and limit source for the relevant scope (for OpenRouter, distinguish key cap, workspace/member budget, and account credits).
4. Add a billing and consent model that shows who pays before approval, and keep provider/model terms review in the flow.
5. Keep sharing gated off until those checks and provider approval exist. Do not infer approval from the existence of organization accounts, plan credits, or plan-in-app features.

## Sources and dates

All pages were accessed on **2026-12-20**. Dates below are the dates displayed on the pages; "undated" means no publication or update date was displayed.

| Source | URL | Page date |
| --- | --- | --- |
| Anthropic Commercial Terms of Service | https://www.anthropic.com/legal/commercial-terms | Effective Jun 17, 2025 |
| Anthropic Consumer Terms of Service | https://www.anthropic.com/legal/consumer-terms | Effective Oct 8, 2025 |
| Anthropic Admin API | https://platform.claude.com/docs/en/manage-claude/admin-api | Undated |
| Anthropic Workspaces | https://platform.claude.com/docs/en/manage-claude/workspaces | Undated |
| Anthropic Developer API keys | https://platform.claude.com/docs/en/manage-claude/api-keys | Undated |
| Anthropic Usage and Cost API (legacy) | https://platform.claude.com/docs/en/manage-claude/usage-cost-api | Undated |
| Anthropic Usage and Cost Analytics API | https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api | Undated |
| Anthropic: Use your Claude Platform account in a third-party app | https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app | Updated this week |
| Anthropic: Offer linked billing in your platform | https://support.claude.com/en/articles/18467110-offer-linked-billing-in-your-platform | Updated over 3 weeks ago |
| Anthropic: Monthly API credits for Max, Ultra, and Team plans | https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans | Updated yesterday |
| Anthropic: Manage usage credits for Team and seat-based Enterprise plans | https://support.claude.com/en/articles/12005970-manage-usage-credits-for-team-and-seat-based-enterprise-plans | Updated over a week ago |
| Anthropic: Why is Claude API usage billed separately from my paid Claude plan? | https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan | October 30, 2026 |
| Anthropic: Use Claude Code with your Pro, Max, or Ultra plan | https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan | Updated yesterday |
| OpenAI Services Agreement | https://openai.com/policies/services-agreement/ | Updated December 1, 2025; Effective January 1, 2026 |
| OpenAI Terms of Use (row) | https://openai.com/policies/row-terms-of-use/ | Published January 1, 2026; Effective January 1, 2026 |
| OpenAI Service terms | https://openai.com/policies/service-terms/ | Updated December 14, 2026 |
| OpenAI: Managing members in an API organization | https://help.openai.com/en/articles/4936812-managing-members-in-an-api-organization | Updated 19 days ago |
| OpenAI: Managing billing for ChatGPT and the API platform | https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform | Updated 14 days ago |
| OpenAI: API credits benefit for eligible ChatGPT subscriptions | https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions | Updated 10 hours ago |
| OpenAI: Using your ChatGPT plan in other apps and sites | https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites | Updated yesterday |
| OpenAI: Sign in with ChatGPT docs | https://developers.openai.com/siwc | Undated |
| OpenAI: Sign in with ChatGPT token-sharing overview | https://developers.openai.com/siwc/token-sharing-open-source | Undated |
| OpenAI: Sign in with ChatGPT preview limitations | https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations | Undated |
| OpenAI: Request a client ID | https://developers.openai.com/siwc/request-client-id | Undated |
| OpenAI: API keys and service accounts | https://developers.openai.com/api/docs/guides/api-keys | Undated |
| OpenAI: Admin APIs | https://developers.openai.com/api/docs/guides/admin-apis | Undated |
| OpenAI: Manage permissions in the OpenAI platform | https://developers.openai.com/api/docs/guides/rbac | Undated |
| OpenAI: Spend limits | https://developers.openai.com/api/docs/guides/spend-limits | Undated |
| OpenRouter Terms of Service | https://openrouter.ai/terms | Last Updated August 31, 2026 |
| OpenRouter Organization Management | https://openrouter.ai/docs/cookbook/administration/organization-management | Undated |
| OpenRouter Workspaces | https://openrouter.ai/docs/guides/features/workspaces | Undated |
| OpenRouter Limits | https://openrouter.ai/docs/api_reference/limits | Undated |
| OpenRouter Authentication | https://openrouter.ai/docs/api_reference/authentication | Undated |
| OpenRouter: Capping Shared Agent Keys | https://openrouter.ai/docs/guides/best-practices/capping-shared-agent-keys | Undated |
| OpenRouter Pricing | https://openrouter.ai/pricing | Undated |
