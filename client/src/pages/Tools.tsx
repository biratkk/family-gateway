import * as React from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import type { AppOutletContext } from '../components/layout.tsx';
import { OpenCodePilotPanel } from '../components/opencode-pilot-panel.tsx';
import { Alert } from '../components/ui/alert.tsx';
import { Badge } from '../components/ui/badge.tsx';
import { Button } from '../components/ui/button.tsx';
import { apiRequest } from '../lib/api.ts';
import { WARN_ALERT_CLASS } from '../lib/ui.ts';
import type { OpenCodePilotResponse } from '../lib/types.ts';

const TOOLS: Array<{ name: string; body: string }> = [
  {
    name: 'OpenCode',
    body: 'A gateway credential for OpenCode would let it call models through Family Gateway without ever seeing your provider key.',
  },
  {
    name: 'T3Code',
    body: 'T3Code would connect with its own revocable gateway credential, so disconnecting it never touches your provider connection.',
  },
  {
    name: 'Pi',
    body: 'Pi would use the same gateway credential flow and the same tier names as the dashboard.',
  },
];

const TIERS: Array<{ name: string }> = [{ name: 'Quick' }, { name: 'Standard' }, { name: 'Deep' }];

export function ToolsPage() {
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
        <h1 className="page-title">Coding tools.</h1>
        <p className="page-lede">
          Family Gateway is meant to sit between your coding tools and your providers: each tool gets its own revocable
          gateway credential, and provider credentials never leave the gateway.
        </p>
      </header>

      <Alert className={WARN_ALERT_CLASS}>
        <span className="block font-semibold">Coding tool connections are not available yet.</span>
        Routing calls requires a provider connection verified for allowance sharing and usage accounting. No launch
        provider has verified that yet, so this build does not issue gateway credentials or offer setup steps that
        would fail. Nothing here is simulated.
      </Alert>

      <section className="dash-section" aria-labelledby="tools-list-title">
        <h2 className="section-title" id="tools-list-title">
          Supported tools — planned
        </h2>
        <p className="section-lede">
          Each tool connection will get its own gateway credential so it can be revoked independently. Today the honest
          status for every tool is the same.
        </p>
        <div className="ledger">
          {TOOLS.map((tool) => (
            <div className="ledger-row ledger-row--split" key={tool.name}>
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="ledger-row__title">{tool.name}</h3>
                  <Badge variant="secondary">Not available yet</Badge>
                </div>
                <p className="ledger-row__body mt-1">{tool.body}</p>
              </div>
              <span className="xs muted">No setup steps offered</span>
            </div>
          ))}
        </div>
      </section>

      <section className="dash-section" aria-labelledby="tiers-title">
        <h2 className="section-title" id="tiers-title">
          Model tiers — planned
        </h2>
        <p className="section-lede">
          When routing opens, the default picker will use these plain tier names in both the dashboard and coding
          tools, never provider model names. A call will route only to a model that meets the tier and the call’s
          required capabilities; if none qualifies, Family Gateway will explain why instead of silently changing tiers.
          Speed, reasoning depth, and image capabilities are not promised until a model is explicitly verified and
          configured.
        </p>
        <div className="ledger">
          {TIERS.map((tier) => (
            <div className="ledger-row" key={tier.name}>
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="ledger-row__title">{tier.name}</h3>
                <Badge variant="secondary">Not offered yet</Badge>
              </div>
              <p className="ledger-row__body mt-2">
                Tier capabilities and model eligibility are not verified yet, so no speed, reasoning, or image-input
                claims are made.
              </p>
            </div>
          ))}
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
