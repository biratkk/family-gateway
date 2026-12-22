import type { Metadata } from 'next';
import { DOC_PAGES } from '../../../../client/src/lib/docs.ts';
import { DocsGettingStartedPage } from '../../../../client/src/pages/docs/DocsGettingStarted.tsx';
import { DocsGoogleSignInPage } from '../../../../client/src/pages/docs/DocsGoogleSignIn.tsx';
import { DocsGroupsPage } from '../../../../client/src/pages/docs/DocsGroups.tsx';
import { DocsHomePage } from '../../../../client/src/pages/docs/DocsHome.tsx';
import { DocsNotFoundPage } from '../../../../client/src/pages/docs/DocsNotFound.tsx';
import { DocsPrivacyPage } from '../../../../client/src/pages/docs/DocsPrivacy.tsx';
import { DocsProvidersPage } from '../../../../client/src/pages/docs/DocsProviders.tsx';
import { DocsSharingPage } from '../../../../client/src/pages/docs/DocsSharing.tsx';
import { DocsTroubleshootingPage } from '../../../../client/src/pages/docs/DocsTroubleshooting.tsx';

const PAGES: Record<string, () => React.ReactElement> = {
  '/docs': DocsHomePage,
  '/docs/getting-started': DocsGettingStartedPage,
  '/docs/google-sign-in': DocsGoogleSignInPage,
  '/docs/groups-and-invites': DocsGroupsPage,
  '/docs/providers': DocsProvidersPage,
  '/docs/sharing': DocsSharingPage,
  '/docs/troubleshooting': DocsTroubleshootingPage,
  '/docs/privacy-and-security': DocsPrivacyPage,
};

function docTitle(path: string): string {
  const page = DOC_PAGES.find((item) => item.path === path);
  if (!page) return 'Docs page not found · Family Gateway docs';
  if (page.path === '/docs') return 'Family Gateway docs';
  return `${page.title} · Family Gateway docs`;
}

export async function generateMetadata({ params }: { params: Promise<{ slug?: string[] }> }): Promise<Metadata> {
  const { slug } = await params;
  const path = slug && slug.length > 0 ? `/docs/${slug.join('/')}` : '/docs';
  return { title: docTitle(path) };
}

export default async function Page({ params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const path = slug && slug.length > 0 ? `/docs/${slug.join('/')}` : '/docs';
  const PageComponent = PAGES[path] ?? DocsNotFoundPage;
  return <PageComponent />;
}
