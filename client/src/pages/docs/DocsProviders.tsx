'use client';

import { Link } from '../../lib/router.tsx';
import { Badge } from '../../components/ui/badge.tsx';
import { DocsArticle, DocsCallout, DocsSection } from '../../components/docs-ui.tsx';
import { WARN_BADGE_CLASS } from '../../lib/ui.ts';

const PROVIDER_DOCS = {
  anthropic: 'https://docs.anthropic.com/en/api/getting-started',
  openai: 'https://platform.openai.com/docs/api-reference',
  openrouter: 'https://openrouter.ai/docs/api-reference/overview',
};

export function DocsProvidersPage() {
  return (
    <DocsArticle
      title="Provider connections"
      lede="Connect Anthropic, OpenAI, or OpenRouter API keys, see supported tracking, and understand disconnect behavior."
    >
      <DocsSection id="before-you-connect" title="Before you connect">
        <p>
          Open <Link to="/app/providers">Provider connections</Link> and choose a provider. Connections are owner-only:
          other members cannot see your keys or connections. Signing in to Family Gateway is separate from connecting a
          provider.
        </p>
        <ul className="docs-list">
          <li>
            Connections in Family Gateway use API keys only. Family Gateway does not offer a provider sign-in or OAuth
            connection flow, and it never asks you to share a subscription login.
          </li>
          <li>
            Family Gateway verifies the key with the provider before saving anything. Rejected or unreachable keys save
            nothing.
          </li>
          <li>
            Keys are encrypted at rest and are never returned by the API, shown in the browser after saving, or written
            to logs. A connection shows only a short key hint and an optional label.
          </li>
          <li>
            A verified key does not enable allowance sharing. Sharing stays off in Family Gateway for every launch
            provider.
          </li>
        </ul>
        <DocsCallout tone="warn" title="Sharing is off in Family Gateway">
          Family Gateway has no verified provider-supported member-sharing mechanism for any launch provider. Family
          Gateway never pools subscription logins, treats a subscription as transferable, or spends from a connected key
          on someone else’s behalf.
        </DocsCallout>
      </DocsSection>

      <DocsSection id="what-each-provider-supports" title="What each provider supports">
        <div className="docs-status-list">
          <article className="docs-status-row">
            <div className="docs-status-row__head">
              <h3 className="docs-status-row__title">Anthropic</h3>
              <Badge variant="destructive">Sharing not supported</Badge>
              <Badge variant="secondary">Usage tracking not available yet</Badge>
            </div>
            <p className="docs-status-row__body">
              Family Gateway does not support allowance sharing for Anthropic and never pools subscription logins. It has
              not verified or implemented a provider-delegated usage mechanism for member sharing. Family Gateway
              verifies the API key but does not read Anthropic usage or limits yet, so nothing is shown as a balance.
            </p>
            <p className="docs-status-row__body">
              API keys are metered per Anthropic account; connecting one only proves the key works.{' '}
              <a
                className="docs-provider-docs-link"
                href={PROVIDER_DOCS.anthropic}
                target="_blank"
                rel="noreferrer"
              >
                Anthropic API docs (opens in a new tab)
              </a>
            </p>
          </article>

          <article className="docs-status-row">
            <div className="docs-status-row__head">
              <h3 className="docs-status-row__title">OpenAI</h3>
              <Badge variant="destructive">Sharing not supported</Badge>
              <Badge variant="secondary">Usage tracking not available yet</Badge>
            </div>
            <p className="docs-status-row__body">
              Family Gateway does not support allowance sharing for OpenAI and never pools subscription logins. It has
              not verified or implemented a provider-delegated usage mechanism for member sharing. Family Gateway
              verifies the API key but does not read OpenAI usage or limits yet, so nothing is shown as a balance.
            </p>
            <p className="docs-status-row__body">
              API keys are metered per OpenAI account; connecting one only proves the key works.{' '}
              <a className="docs-provider-docs-link" href={PROVIDER_DOCS.openai} target="_blank" rel="noreferrer">
                OpenAI API docs (opens in a new tab)
              </a>
            </p>
          </article>

          <article className="docs-status-row">
            <div className="docs-status-row__head">
              <h3 className="docs-status-row__title">OpenRouter</h3>
              <Badge variant="outline" className={WARN_BADGE_CLASS}>
                Sharing not verified
              </Badge>
              <Badge variant="default">Usage tracking only</Badge>
            </div>
            <p className="docs-status-row__body">
              Family Gateway has not verified provider-supported allowance sharing for OpenRouter between Family Gateway
              members, so sharing stays off and Family Gateway will not spend from a connected key on anyone else’s
              behalf.
            </p>
            <p className="docs-status-row__body">
              Family Gateway reads spend and any key limit from OpenRouter’s key endpoint. A key limit is a
              provider-reported limit, not a Family Gateway limit.{' '}
              <a
                className="docs-provider-docs-link"
                href={PROVIDER_DOCS.openrouter}
                target="_blank"
                rel="noreferrer"
              >
                OpenRouter API docs (opens in a new tab)
              </a>
            </p>
          </article>
        </div>
      </DocsSection>

      <DocsSection id="usage-tracking-on-openrouter" title="Usage tracking on OpenRouter">
        <ul className="docs-list">
          <li>
            <strong>Provider-reported limit.</strong> Spend and any key limit come from OpenRouter’s key endpoint. When
            OpenRouter reports no limit, the balance is unknown rather than confirmed.
          </li>
          <li>
            <strong>Estimated reset time.</strong> A reset time estimated from the key’s reset cadence is labelled as an
            estimate, not a confirmed provider reset.
          </li>
          <li>
            <strong>Calculated remaining amount.</strong> When OpenRouter omits the remaining balance, Family Gateway
            calculates it from the reported limit minus reported spend and labels it as calculated.
          </li>
          <li>
            <strong>Unknown stays unknown.</strong> Missing spend is never treated as zero, and no reported limit leaves
            the balance unknown.
          </li>
          <li>
            <strong>Unverified legacy snapshots.</strong> Connections saved before balance provenance was recorded stay
            unverified and hide stored usage until you refresh them.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="refresh-and-disconnect" title="Refresh and disconnect">
        <p>
          Use <strong>Refresh usage</strong> on an active OpenRouter connection or dashboard card to update its stored
          snapshot. If a refresh fails, the last verified snapshot stays as it was; an unverified legacy connection keeps
          its stored figures hidden and says so.
        </p>
        <p>
          You can disconnect a connection at any time. Disconnecting clears the live stored ciphertext, IV, and tag,
          marks the connection disconnected, stops any active shares, and cancels pending requests tied to it.
        </p>
        <DocsCallout tone="neutral" title="Disconnect is not physical erasure">
          Cleanup is best effort and not a guarantee of physical erasure. Database WAL files, old row versions,
          replicas, backups, and filesystem snapshots may retain older copies until they expire. Read{' '}
          <Link to="/docs/privacy-and-security">privacy and security</Link> for retention details.
        </DocsCallout>
      </DocsSection>
    </DocsArticle>
  );
}
