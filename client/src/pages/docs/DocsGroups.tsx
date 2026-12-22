'use client';

import { Link } from '../../lib/router.tsx';
import { DocsArticle, DocsCallout, DocsSection } from '../../components/docs-ui.tsx';

export function DocsGroupsPage() {
  return (
    <DocsArticle
      title="Groups and invites"
      lede="Create a private group, invite people by email, accept an invitation, and manage membership."
    >
      <DocsSection id="private-by-default" title="Private by default">
        <p>
          A private group is visible only to its current members. Members can see each other’s names and group activity.
          Requests are visible only to the current members who sent or received that request. One member never sees
          another member’s prompts, responses, or unrelated usage, and invitation details stay visible only to the owner.
        </p>
        <p>
          Membership does not switch on allowance sharing. Groups stay read-only for sharing until Family Gateway
          verifies a provider-supported member-sharing mechanism. See <Link to="/docs/sharing">sharing availability</Link>.
        </p>
      </DocsSection>

      <DocsSection id="create-a-group" title="Create a group">
        <ol className="docs-steps">
          <li>
            <div>
              <h3>Open overview</h3>
              <p>
                Sign in and open <Link to="/app">your overview</Link>.
              </p>
            </div>
          </li>
          <li>
            <div>
              <h3>Name the group</h3>
              <p>Enter a name from 2 to 60 characters and choose <strong>Create private group</strong>.</p>
            </div>
          </li>
          <li>
            <div>
              <h3>You become the owner</h3>
              <p>
                The owner can invite people, revoke unused invitations, and remove members. Members who are not owners
                can view the group and leave it.
              </p>
            </div>
          </li>
        </ol>
      </DocsSection>

      <DocsSection id="invite-someone" title="Invite someone">
        <p>
          Only a group owner can invite people. Open the group and enter the person’s email address under{' '}
          <strong>Invite someone</strong>.
        </p>
        <ul className="docs-list">
          <li>The invitation is tied to that email address and works only once.</li>
          <li>The link is shown once when it is created. Copy it and send it to the person directly.</li>
          <li>An invitation expires after seven days unless the owner revokes it first.</li>
          <li>Revoking a pending invitation makes its link stop working immediately.</li>
        </ul>
      </DocsSection>

      <DocsSection id="accept-an-invitation" title="Accept an invitation">
        <p>
          Open the invitation link, then sign in with the Google account for the invited email address and choose{' '}
          <strong>Join</strong>. If you are already signed in with a different account, Family Gateway shows the mismatch
          and changes nothing; sign out and switch account to continue.
        </p>
        <ul className="docs-list">
          <li>
            An accepted, revoked, or expired invitation link cannot be used again. An accepted link shows that it was
            already accepted.
          </li>
          <li>
            If you already belong to the group and open a still-pending invitation for your email, the page offers to
            open your overview instead of joining twice.
          </li>
          <li>
            Accepting adds you to the group, so current members can see your name and group activity. Requests you send
            or receive stay visible only to you and the other party. Allowance sharing stays off.
          </li>
        </ul>
        <DocsCallout tone="warn" title="Invitations are single-use">
          If a link does not work, ask the group owner for a fresh invitation. A revoked or expired link cannot be
          repaired.
        </DocsCallout>
      </DocsSection>

      <DocsSection id="remove-members-and-leave" title="Remove members and leave">
        <p>
          Owners can remove members from the group. Removal takes effect immediately: the person loses access to the
          group and its requests, and pending requests or active shares they were part of are stopped. Members can leave
          a group themselves.
        </p>
        <ul className="docs-list">
          <li>An owner with other members must remove the other members before leaving.</li>
          <li>When the only remaining member leaves, the group is deleted.</li>
          <li>Leaving removes access immediately and cancels pending requests you were part of.</li>
        </ul>
      </DocsSection>
    </DocsArticle>
  );
}
