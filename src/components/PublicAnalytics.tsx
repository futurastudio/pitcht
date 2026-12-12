'use client';

import { Analytics } from '@vercel/analytics/next';

export function PublicAnalytics() {
  return <Analytics beforeSend={(event) => {
    const url = new URL(event.url, window.location.origin);
    if (!['/', '/pricing', '/privacy', '/terms'].includes(url.pathname)) return null;
    return { ...event, url: url.origin + url.pathname };
  }} />;
}
