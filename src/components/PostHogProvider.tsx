'use client';

import posthog from 'posthog-js';
import { PostHogProvider as PHProvider } from 'posthog-js/react';
import { useEffect } from 'react';

export function PostHogProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com';

    if (!key) {
      console.warn('[PostHog] NEXT_PUBLIC_POSTHOG_KEY not set — analytics disabled');
      return;
    }

    posthog.init(key, {
      api_host: host,
      capture_pageview: false, // We capture manually to avoid double-counting with Vercel Analytics
      autocapture: false,
      disable_session_recording: true,
      capture_pageleave: false,
      // Never include OAuth codes, checkout identifiers or private session paths.
      before_send: (event) => {
        if (!event?.properties) return event;
        delete event.properties.$set;
        delete event.properties.$set_once;
        for (const field of Object.keys(event.properties)) {
          if (/url|referrer|pathname|email|session_id|transcript|question_text|context/i.test(field)) delete event.properties[field];
        }
        return event;
      },
      person_profiles: 'identified_only',
      loaded: (posthog) => {
        if (process.env.NODE_ENV === 'development') posthog.debug();
      },
    });
  }, []);

  return <PHProvider client={posthog}>{children}</PHProvider>;
}
