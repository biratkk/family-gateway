import * as React from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { AppOutletContext } from '../components/layout.tsx';
import { OpenCodePilotPanel } from '../components/opencode-pilot-panel.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { apiRequest } from '../lib/api.ts';
import { WARN_ALERT_CLASS, WARN_BADGE_CLASS } from '../lib/ui.ts';
import { useDocumentTitle } from '../lib/use-document-title.ts';
import type { OpenCodePilotResponse } from '../lib/types.ts';

const TOOLS: Array<{
  name: string;
  status: string;
  body: string;
  note: string;
  warn?: boolean;
}> = [
  {
    name: 'OpenCode',
    status: 'Experimental pilot',
    body: 'OpenCode is an opt-in experimental pilot, off by default and unavailable on PostgreSQL, that uses only your own active OpenRouter connection.',
    note: 'Disabled by default',
    warn: true,
  },
  {
    name: 'T3Code',
    status: 'Not available yet',
    body: 'T3Code stays unavailable until it has its own revocable gateway credential and a verified route.',
    note: 'No setup steps offered',
  },
  {
    name: 'Pi',
    status: 'Not available yet',
    body: 'Pi stays unavailable until its integration and provider checks exist.',
    note: 'No setup steps offered',
  },
];

export function ToolsPage() {
  useDocumentTitle('Coding tools');
  const { session } = useOutletContext<AppOutletContext>();
  const [pilotData, setPilotData] = React.useState<OpenCodePilotResponse | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    apiRequest<OpenCodePilotResponse>('/api/tools/opencode')
      .then((result) => {
        if (!cancelled) setPilotData(result);
      })
      .catch(() => {
        if (!cancelled) setPilotData(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (pilotData?.pilot.enabled) {
    return <OpenCodePilotPanel session={session} initial={pilotData} />;
  }

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Coding tools</h1>
        <p className="page-lede">
          Only OpenCode has a path today, and only when a self-hosting operator opts in to the experimental pilot.
        </p>
        <p className="mt-3">
          <Button asChild variant="link" className="provider-doc-link h-auto justify-start px-0">
            <Link to="/docs/coding-tools">Read the coding tools guide</Link>
          </Button>
        </p>
      </header>

      <Alert className={WARN_ALERT_CLASS}>
        <span className="block font-semibold">The OpenCode pilot is disabled by default.</span>
        It needs explicit operator opt-in on SQLite, is unavailable on PostgreSQL, and never enables allowance sharing.
      </Alert>

      <section className="dash-section" aria-labelledby="tools-list-title">
        <h2 className="section-title" id="tools-list-title">
          Supported tools
        </h2>
        <p className="section-lede">
          The OpenCode pilot issues its own revocable gateway credential so it can be stopped without touching your
          provider key.
        </p>
        <div className="ledger">
          {TOOLS.map((tool) => (
            <div className="ledger-row ledger-row--split" key={tool.name}>
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="ledger-row__title">{tool.name}</h3>
                  <Badge variant="outline" className={tool.warn ? WARN_BADGE_CLASS : undefined}>
                    {tool.status}
                  </Badge>
                </div>
                <p className="ledger-row__body mt-1">{tool.body}</p>
              </div>
              <span className="xs muted">{tool.note}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="dash-section" aria-labelledby="pilot-disclosure-title">
        <h2 className="section-title" id="pilot-disclosure-title">
          OpenCode pilot disclosures
        </h2>
        <p className="section-lede">Read these before asking an operator to enable the pilot.</p>
        <div className="disclosure-panel">
          <ul className="disclosure-list">
            <li>
              <strong>Your account, your bill.</strong> Pilot calls use your own active OpenRouter connection and can
              incur charges on your own account.
            </li>
            <li>
              <strong>Not a spending cap.</strong> The configured output cap is a request parameter, not a spending
              limit or bill guarantee.
            </li>
            <li>
              <strong>Revocation stops new calls first.</strong> Revoking a credential blocks new calls immediately,
              but Family Gateway only attempts to cancel calls already active; best-effort cancellation cannot undo
              charges already incurred.
            </li>
            <li>
              <strong>Narrow surface.</strong> The pilot accepts only text content and function tools; images, audio,
              and files are refused.
            </li>
            <li>
              <strong>No allowance sharing.</strong> The pilot uses only your own connection and never shares
              allowance, resells access, uses subscriptions, or falls back to another model.
            </li>
            <li>
              <strong>PostgreSQL stays closed.</strong> The pilot is disabled by default, requires explicit operator
              opt-in on SQLite, and fails closed on PostgreSQL deployments.
            </li>
          </ul>
        </div>
      </section>

      <section className="dash-section" aria-labelledby="what-works-title">
        <h2 className="section-title" id="what-works-title">
          What works right now
        </h2>
        <p className="section-lede">
          Connect a provider key to track what the provider reports, or start a private group and invite someone you
          trust. Those flows work end to end today.
        </p>
        <div className="btn-row">
          <Button asChild>
            <Link to="/app/providers">Manage provider connections</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/app">Back to your ledger</Link>
          </Button>
        </div>
      </section>
    </>
  );
}
