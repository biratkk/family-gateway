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

1. Let users sign in to Family Gateway with Google. Use OpenID Connect, the identity layer on top of OAuth 2.0.
2. Create a Family Gateway account on the user's first successful Google sign-in.
3. Return the user to the same Family Gateway account on later sign-ins with the same Google account.
4. Request only the Google permissions needed for sign-in.
5. Let users sign out of Family Gateway without signing out of Google.
6. Keep Google sign-in separate from AI provider connections.
7. Let a signed-in user create a private group.
8. Let group owners invite people to join.
9. Let group owners revoke unused invitations.
10. Let group owners remove members.
11. Let members leave a group.
12. Limit requests and sharing to current members of the same group.

### Provider connections

1. Support connections to Anthropic, OpenAI, and OpenRouter.
2. Allow new providers without changing how members request or approve usage.
3. Offer provider sign-in where the provider supports it for this use. Otherwise, use an approved method, such as an API key.
4. Let users disconnect a provider at any time.
5. Show whether each connection supports sharing, usage tracking only, or neither.
6. Enable sharing only where the provider allows it. Never use shared logins or treat a subscription limit as transferable without provider support.
7. Show provider limits and reset times when the provider supplies them.
8. Label any limit set by Family Gateway as a gateway limit, not a provider limit.
9. Never show an unknown provider limit as a confirmed balance.

### Requests and approvals

1. Let a member request a percentage of another member's eligible allowance for the current usage window.
2. Calculate the requested amount from the other member's total allowance for that window, not from the amount left.
3. Show the provider, requested amount, and reset time before the member sends the request.
4. Show the recipient how much allowance they would keep before they approve.
5. Let only the recipient approve or decline the request.
6. Let the requester cancel a pending request.
7. Notify the recipient of a new request.
8. Notify the requester when the request is approved, declined, or expires.
9. Expire pending requests when their usage window ends.
10. Leave both balances unchanged until approval.

### Shared usage

1. At approval, make sure that the recipient still has enough unused, eligible allowance to share.
2. On approval, reserve the shared amount for the requester and remove it from the recipient's available balance in one operation.
3. Apply each approved request only once, even if a user retries it.
4. Prevent simultaneous approvals or AI calls from spending the same allowance twice.
5. Restrict shared usage to the provider and usage window on the approved request.
6. Apply all provider limits, including limits that reset before the shared allowance expires.
7. Never carry unused shared allowance into a new window.
8. Stop new calls against a shared allowance if either member leaves the group or the underlying provider connection ends.
9. Adjust balances to reflect actual usage where the provider reports it. Label estimates where actual usage is unavailable.
10. If the gateway cannot tell whether an allowance covers a call, do not spend from that allowance.
11. Show who pays for metered usage before a member approves sharing.
12. Never switch a call to a paid balance without the caller's consent.

For example, if two members each start with 100 units, one can request 50% of the other's allowance. After approval, the requester can spend up to 150 units in total, and the other member keeps 50. This does not raise either provider account's limit.

### Dashboard

1. Show each member their own allowance, shared allowance, usage to date, and remaining balance by provider and window.
2. Show incoming requests with clear Approve and Decline actions.
3. Show the status of each outgoing request.
4. Show past requests, decisions, and spending against shared allowance.
5. Explain why a member cannot share or spend usage and what they can do next.
6. Make the main flows work on mobile and desktop.
7. Make the main flows usable with a keyboard and a screen reader.

### Coding tool integration

1. Let users connect T3Code, OpenCode, and Pi to Family Gateway.
2. Provide setup instructions for each supported tool.
3. Give users a gateway credential for each tool connection instead of exposing provider credentials.
4. Let users revoke each gateway credential independently.
5. Support streamed responses so text appears as the provider sends it.
6. Pass tool calls and results through when the selected model and coding tool support them.
7. Explain when a call fails because of an exhausted allowance, a provider error, or an unsupported capability.
8. Test sign-in or setup, a streamed response, and tool calls for each supported integration before release.

### Security and privacy

1. Encrypt provider credentials in storage and in transit.
2. Keep provider credentials out of logs and other members' views.
3. Do not show one member's prompts, responses, or unrelated usage to another member.
4. Keep prompts and responses out of usage records and application logs by default.
5. Record who approved, declined, or canceled each request and when.
6. Rate-limit requests and AI calls to prevent abuse.

Extra Requirements: 
1. Offer three or four model tiers with plain names, such as Quick, Standard, and Deep.
2. Use the same tier names in the dashboard and coding tools.
3. Describe each tier by speed, reasoning depth, and capabilities such as tool use or image input.
4. Use tier names instead of provider model names in the default model picker.
5. Route each call only to an eligible model that meets the selected tier and the call's required capabilities.
6. If no eligible model can serve the call, explain why instead of silently changing tiers.
