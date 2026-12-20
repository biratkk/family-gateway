import { Link } from 'react-router-dom';
import { Badge } from '../../components/ui/badge.tsx';
import { DocsArticle, DocsCallout, DocsCodeBlock, DocsSection } from '../../components/docs-ui.tsx';
import { WARN_BADGE_CLASS } from '../../lib/ui.ts';

const PILOT_ENV = `OPENCODE_PILOT_ENABLED=true
OPENCODE_PILOT_TIER_ALIAS=standard
OPENCODE_PILOT_MODEL_SLUG=vendor/model
OPENCODE_PILOT_MAX_OUTPUT_TOKENS=32768`;

export function DocsCodingToolsPage() {
  return (
    <DocsArticle
      title="Coding tools"
      lede="The OpenCode pilot is disabled by default and unavailable on PostgreSQL. T3Code and Pi are not available."
    >
      <DocsSection id="current-availability" title="Current availability">
        <div className="docs-status-list">
          <article className="docs-status-row">
            <div className="docs-status-row__head">
              <h3 className="docs-status-row__title">OpenCode</h3>
              <Badge variant="outline" className={WARN_BADGE_CLASS}>
                Experimental pilot
              </Badge>
              <Badge variant="secondary">Disabled by default</Badge>
            </div>
            <p className="docs-status-row__body">
              An opt-in, self-hosted pilot that uses only your own active OpenRouter API connection. It requires explicit
              operator opt-in on SQLite, is unavailable on PostgreSQL, and never enables allowance sharing. There are no
              setup steps unless an operator has enabled it.
            </p>
          </article>
          <article className="docs-status-row">
            <div className="docs-status-row__head">
              <h3 className="docs-status-row__title">T3Code</h3>
              <Badge variant="secondary">Not available yet</Badge>
            </div>
            <p className="docs-status-row__body">
              T3Code stays unavailable until it has its own revocable gateway credential and a verified route. No setup
              steps are offered.
            </p>
          </article>
          <article className="docs-status-row">
            <div className="docs-status-row__head">
              <h3 className="docs-status-row__title">Pi</h3>
              <Badge variant="secondary">Not available yet</Badge>
            </div>
            <p className="docs-status-row__body">
              Pi stays unavailable until its integration and provider checks exist. No setup steps are offered.
            </p>
          </article>
        </div>
        <DocsCallout tone="warn" title="PostgreSQL stays closed">
          The pilot is not supported with PostgreSQL. Configuration refuses to enable it with <code>DATABASE_URL</code>,
          the API reports it disabled, and credential issuance or use returns <code>403 opencode_pilot_disabled</code>.
          Leave <code>OPENCODE_PILOT_ENABLED=false</code> on PostgreSQL.
        </DocsCallout>
      </DocsSection>

      <DocsSection id="opencode-pilot-setup" title="OpenCode pilot setup">
        <p>
          A self-hosting operator enables the pilot on a local SQLite database after confirming that the provider and
          model terms allow this use. OpenRouter and model provider terms do not explicitly authorize proxying access
          through another service, so this pilot is experimental and not treated as safe by default.
        </p>
        <DocsCodeBlock>{PILOT_ENV}</DocsCodeBlock>
        <ul className="docs-list">
          <li>
            <code>OPENCODE_PILOT_TIER_ALIAS</code> must be <code>quick</code>, <code>standard</code>, or <code>deep</code>.
            Only one tier is configured at a time.
          </li>
          <li>
            <code>OPENCODE_PILOT_MODEL_SLUG</code> must be one fixed <code>vendor/model</code> slug that you have
            verified. Routing aliases such as <code>openrouter/auto</code> are rejected.
          </li>
          <li>
            <code>OPENCODE_PILOT_MAX_OUTPUT_TOKENS</code> is optional. It defaults to <code>32768</code> and accepts at
            most <code>131072</code>.
          </li>
        </ul>
        <p>Once the operator has enabled the pilot, a signed-in user can:</p>
        <ol className="docs-steps">
          <li>
            <div>
              <h3>Connect your own OpenRouter key</h3>
              <p>
                The pilot accepts only an owned, active OpenRouter connection. Anthropic and OpenAI connections cannot be
                used. See <Link to="/docs/providers">provider connections</Link>.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Issue a gateway credential</h3>
              <p>
                Open <Link to="/app/tools">Coding tools</Link>, choose the connection, and issue a credential. The token
                is shown once; only its hash and a short prefix are stored. It is bound to that connection, the
                configured tier alias, and the fixed model slug.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Point OpenCode at the gateway</h3>
              <p>
                Copy the configuration snippet shown with the credential. It uses the gateway base URL{' '}
                <code>&lt;APP_BASE_URL&gt;/api/tools/opencode/v1</code>, the custom{' '}
                <code>@ai-sdk/openai-compatible</code> provider, the tier alias as the model, and the gateway token as
                its API key.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Revoke when you are done</h3>
              <p>
                Revoke a credential from <strong>Coding tools</strong> at any time. Disconnecting the provider connection
                also revokes the credentials bound to it. A credential becomes unusable if its connection is disconnected
                or the configured pilot model settings change.
              </p>
            </div>
          </li>
        </ol>
      </DocsSection>

      <DocsSection id="what-the-pilot-accepts" title="What the pilot accepts">
        <ul className="docs-list">
          <li>
            <strong>OpenAI-compatible Chat Completions</strong> at{' '}
            <code>/api/tools/opencode/v1/chat/completions</code>, with model listing at{' '}
            <code>/api/tools/opencode/v1/models</code>. Calls use the gateway credential as a Bearer token, not your
            session cookie.
          </li>
          <li>
            <strong>One model only.</strong> Requests accept only the configured tier alias or model slug. Every upstream
            request is rewritten to the one configured model slug; provider overrides, routing fields, and fallback
            fields are rejected, and there is no fallback on errors or rate limits.
          </li>
          <li>
            <strong>Text and function tools only.</strong> SSE streaming and function tool call round-trips are
            supported. Images, audio, and files are refused.
          </li>
          <li>
            <strong>Narrow field allowlist.</strong> Caller headers and the gateway token are not forwarded upstream.
            Provider redirects are rejected without contacting the redirected host.
          </li>
          <li>
            <strong>Output cap is a request parameter.</strong> Callers may set <code>max_tokens</code> or{' '}
            <code>max_completion_tokens</code> up to the configured cap; conflicting caps are rejected, and a missing cap
            is set to the configured maximum.
          </li>
          <li>
            <strong>Usage events without content.</strong> Events record tier, model, status, latency, error code, and
            any valid provider-reported prompt and completion token counts. Prompt and completion counts are stored
            individually; if only one is valid, the other stays unknown, and missing or invalid counts are never
            invented. Prompts, responses, and tool results are not stored.
          </li>
          <li>
            <strong>No allowance sharing.</strong> The pilot uses only your own connection and never shares allowance,
            resells access, uses subscriptions, or deducts a shared balance.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="billing-limits-and-revocation" title="Billing, limits, and revocation">
        <DocsCallout tone="warn" title="Your account, your bill.">
          Pilot calls use your own OpenRouter API key and can incur charges on your account. Family Gateway provides no
          spending limit, hard billing cap, or bill guarantee. The output cap is a requested provider parameter, not a
          spending limit.
        </DocsCallout>
        <ul className="docs-list">
          <li>
            <strong>Rate limits are not spending limits.</strong> AI call and estimated token limits are enforced in
            memory per process. A preflight token estimate from request size plus the output reserve is an abuse
            throttle, not an accurate bill. Only when both provider-reported prompt and completion token counts are
            present and valid do they reconcile that in-memory throttle entry; missing or partial usage leaves the
            preflight estimate in place, invalid usage is not invented, and provider billing is never changed.
          </li>
          <li>
            <strong>Revocation blocks new calls first.</strong> Revoking a credential blocks new calls immediately.
            Family Gateway only attempts to cancel calls already active, on a best-effort basis. Tokens, generation, or
            charges already incurred cannot be undone.
          </li>
          <li>
            <strong>Prompts and responses stay out of logs.</strong> Usage rows omit prompts and tool results, and
            Family Gateway does not write prompts or responses to logs.
          </li>
        </ul>
        <p>
          Read <Link to="/docs/privacy-and-security">privacy and security</Link> for how usage records are kept.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}
