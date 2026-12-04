import { useEffect } from 'react';
import { SITE_ORIGIN } from '../customDomain';

/** On an artist's custom domain, any path but `/` belongs to unstream.stream (customDomain.ts). */
export function LeaveCustomDomain() {
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    window.location.replace(`${SITE_ORIGIN}${pathname}${search}${hash}`);
  }, []);
  return null;
}
