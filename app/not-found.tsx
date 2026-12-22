import { SiteLayout } from '../client/src/components/layout.tsx';
import { NotFoundPage } from '../client/src/components/protected-layout.tsx';

export default function NotFound() {
  return (
    <SiteLayout>
      <NotFoundPage />
    </SiteLayout>
  );
}
