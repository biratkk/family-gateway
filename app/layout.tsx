import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import Script from 'next/script';
import type * as React from 'react';
import '../client/src/styles/app.css';
import { AppProviders } from '../client/src/components/providers.tsx';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Family Gateway',
  description:
    'Family Gateway supports private groups, provider connections, and OpenRouter usage. Sharing unused AI usage is planned.',
  icons: { icon: [{ url: '/favicon.png', type: 'image/png' }] },
};

export const viewport: Viewport = {
  themeColor: '#fcfaf7',
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <Script src="/theme-init.js" strategy="beforeInteractive" nonce={nonce} />
      </head>
      <body>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
