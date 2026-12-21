import type * as React from 'react';
import { DocsLayout } from '../../../client/src/components/docs-layout.tsx';

export default function DocsRootLayout({ children }: { children: React.ReactNode }) {
  return <DocsLayout>{children}</DocsLayout>;
}
