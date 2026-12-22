'use client';

import * as React from 'react';
import { HashScroller, RouteFocus } from './layout.tsx';
import { SessionProvider } from '../lib/session.tsx';
import { ThemeProvider } from '../lib/theme.tsx';

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <SessionProvider>
        <HashScroller />
        <RouteFocus />
        {children}
      </SessionProvider>
    </ThemeProvider>
  );
}
