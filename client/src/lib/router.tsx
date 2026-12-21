'use client';

import * as React from 'react';
import NextLink from 'next/link';
import { useParams as useNextParams, usePathname, useRouter, useSearchParams as useNextSearchParams } from 'next/navigation';

type LinkProps = Omit<React.ComponentProps<typeof NextLink>, 'href'> & {
  to?: string;
  href?: string;
};

export function Link({ to, href, ...props }: LinkProps) {
  return <NextLink href={to ?? href ?? '/'} {...props} />;
}

function isActivePath(pathname: string, to: string, end: boolean): boolean {
  if (pathname === to) return true;
  if (end) return false;
  return pathname.startsWith(`${to}/`);
}

export function NavLink({
  to,
  className,
  end = false,
  ...props
}: Omit<React.ComponentProps<typeof NextLink>, 'href' | 'className'> & {
  to: string;
  className?: string;
  end?: boolean;
}) {
  const pathname = usePathname();
  const active = isActivePath(pathname, to, end);
  const classes = [className, active ? 'is-active' : null].filter(Boolean).join(' ');
  return <NextLink href={to} className={classes} aria-current={active ? 'page' : undefined} {...props} />;
}

export interface AppLocation {
  pathname: string;
  search: string;
  hash: string;
  key: string;
}

export function useLocation(): AppLocation {
  const pathname = usePathname();
  const searchParams = useNextSearchParams();
  const search = searchParams.toString();
  const [hash, setHash] = React.useState('');
  const keyRef = React.useRef(0);
  const signatureRef = React.useRef('');

  React.useEffect(() => {
    const syncHash = () => setHash(window.location.hash);
    syncHash();
    window.addEventListener('hashchange', syncHash);
    window.addEventListener('popstate', syncHash);
    return () => {
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('popstate', syncHash);
    };
  }, []);

  const signature = `${pathname}?${search}#${hash}`;
  if (signatureRef.current !== signature) {
    signatureRef.current = signature;
    keyRef.current += 1;
  }

  return {
    pathname,
    search: search ? `?${search}` : '',
    hash,
    key: String(keyRef.current),
  };
}

export function useNavigate(): (to: string, options?: { replace?: boolean }) => void {
  const router = useRouter();
  return React.useCallback(
    (to: string, options?: { replace?: boolean }) => {
      if (options?.replace) router.replace(to);
      else router.push(to);
    },
    [router],
  );
}

export function useParams<T extends Record<string, string | string[]> = Record<string, string>>(): T {
  const params = useNextParams();
  return params as T;
}

export function useSearchParams(): [URLSearchParams, (next: URLSearchParams) => void] {
  const searchParams = useNextSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const params = React.useMemo(() => new URLSearchParams(searchParams.toString()), [searchParams]);
  const setSearchParams = React.useCallback(
    (next: URLSearchParams) => {
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname);
    },
    [pathname, router],
  );
  return [params, setSearchParams];
}
