'use client';

import { eventProperties, isAuditMode } from '@/utils/measurement';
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
      advanced_disable_flags: true,
      disable_external_dependency_loading: true,
      disable_surveys: true,
      save_referrer: false,
      save_campaign_params: false,
      // Only the loopback fixture records automated browser traffic. Its receiver
      // is intercepted locally and cannot publish to a real project.
      opt_out_useragent_filter: key === 'phc_fixture' && host === 'https://fixture.i.posthog.com'
        && window.location.hostname === '127.0.0.1',
      disable_session_recording: true,
      capture_pageleave: false,
      // Never include OAuth codes, checkout identifiers or private session paths.
      before_send: (event) => {
        if (!event?.properties || isAuditMode()) return null;
        delete event.$set;
        delete event.$set_once;
        event.properties = eventProperties(event.properties, true);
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
