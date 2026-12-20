import * as React from 'react';

const SITE_TITLE = 'Family Gateway';

export function useDocumentTitle(title: string): void {
  React.useEffect(() => {
    document.title = `${title} · ${SITE_TITLE}`;
  }, [title]);
}
