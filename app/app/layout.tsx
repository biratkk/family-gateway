import type * as React from 'react';
import { ProtectedLayout } from '../../client/src/components/protected-layout.tsx';

export default function AppRootLayout({ children }: { children: React.ReactNode }) {
  return <ProtectedLayout>{children}</ProtectedLayout>;
}
