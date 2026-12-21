import type * as React from 'react';
import { SiteLayout } from '../../client/src/components/layout.tsx';

export default function SiteRootLayout({ children }: { children: React.ReactNode }) {
  return <SiteLayout>{children}</SiteLayout>;
}
