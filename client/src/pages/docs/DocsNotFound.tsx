'use client';

import { Link } from '../../lib/router.tsx';
import { Button } from '../../components/ui/button.tsx';
import { DocsArticle, DocsSection } from '../../components/docs-ui.tsx';

export function DocsNotFoundPage() {
  return (
    <DocsArticle
      title="Docs page not found"
      lede="That documentation address does not exist. Pick a guide from the docs menu or start at the overview."
    >
      <DocsSection id="where-to-go" title="Where to go next">
        <div className="btn-row">
          <Button asChild>
            <Link to="/docs">Docs overview</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/docs/getting-started">Getting started</Link>
          </Button>
        </div>
      </DocsSection>
    </DocsArticle>
  );
}
