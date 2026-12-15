/**
 * Sentry Server Configuration
 * Error tracking for server-side errors (API routes, SSR)
 */

import * as Sentry from "@sentry/nextjs";

const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;
const SENTRY_ENVIRONMENT = process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT || 'development';

// Only initialize Sentry in production or if DSN is explicitly set
if (SENTRY_DSN && (SENTRY_ENVIRONMENT === 'production' || process.env.NODE_ENV === 'production')) {
  Sentry.init({
    dsn: SENTRY_DSN,

    // Environment
    environment: SENTRY_ENVIRONMENT,

    // Performance Monitoring
    tracesSampleRate: 0,
    maxBreadcrumbs: 0,
    beforeSend(event) {
      delete event.request;
      delete event.user;
      delete event.extra;
      return event;
    },
  });
}
