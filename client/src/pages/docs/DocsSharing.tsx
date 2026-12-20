import { Link } from 'react-router-dom';
import { DocsArticle, DocsCallout, DocsSection } from '../../components/docs-ui.tsx';

export function DocsSharingPage() {
  return (
    <DocsArticle
      title="Sharing availability"
      lede="Allowance sharing is not available today. Family Gateway has no verified provider-supported member-sharing mechanism, and no balance changes."
    >
      <DocsSection id="current-status" title="Current status">
        <DocsCallout tone="warn" title="Sharing is off for every launch provider.">
          Family Gateway has no verified provider-supported allowance-sharing mechanism for Anthropic, OpenAI, or
          OpenRouter members. There is no request form, and approval, reservation, and balance transfers stay off.
        </DocsCallout>
        <p>
          A request attempt is refused before anything is written. The API returns <code>409 sharing_unsupported</code>,
          nothing is sent, no notification or audit entry is created, and no balance changes. This is true whether or
          not the recipient has a provider connection.
        </p>
        <p>
          The group page shows a read-only sharing readiness view explaining why each provider cannot be used for an
          allowance request and where a real next step exists, such as connecting an OpenRouter key for usage tracking.
        </p>
      </DocsSection>

      <DocsSection id="what-stays-blocked" title="What stays blocked">
        <ul className="docs-list">
          <li>
            <strong>No shared allowance.</strong> There is no approval path, share ledger, reservation, or way to spend
            another member’s key or allowance.
          </li>
          <li>
            <strong>No routing for sharing.</strong> The OpenCode pilot uses only the signed-in owner’s own active
            OpenRouter connection and never routes shared allowance. See <Link to="/docs/coding-tools">coding tools</Link>.
          </li>
          <li>
            <strong>No pooled logins or subscription sharing.</strong> Family Gateway never pools subscription logins or
            treats a provider subscription as transferable between accounts.
          </li>
          <li>
            <strong>No silent paid fallback.</strong> Family Gateway never switches a call to a paid balance without the
            caller’s consent.
          </li>
          <li>
            <strong>No gateway balance limit.</strong> Family Gateway does not set a balance limit. Provider-reported
            limits are labelled as provider-reported; any limit set by Family Gateway would be labelled a gateway limit.
          </li>
        </ul>
      </DocsSection>

      <DocsSection id="what-happens-on-the-group-page" title="What happens on the group page">
        <ul className="docs-list">
          <li>
            <strong>Readiness.</strong> Each provider shows its sharing and usage-tracking status, the reason sharing is
            unavailable, and a next step only when one exists.
          </li>
          <li>
            <strong>No request form.</strong> Nothing on the page creates a request or changes a balance.
          </li>
          <li>
            <strong>Earlier stored requests.</strong> Previously stored pending requests can still be canceled by the
            requester or declined by the recipient; approval is unavailable. Requests expire when their usage window ends,
            and only current members who sent or received a request can see them.
          </li>
        </ul>
        <p>
          Read <Link to="/docs/providers">provider connections</Link> for per-provider status and{' '}
          <Link to="/docs/groups-and-invites">groups and invites</Link> for membership rules.
        </p>
      </DocsSection>
    </DocsArticle>
  );
}
