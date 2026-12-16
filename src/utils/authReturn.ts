export type AuthReturn = 'google' | 'recovery';

// Keep only the intent. The auth client owns URL parsing and session persistence.
export function returnIntent(location: Pick<Location, 'pathname'|'hash'|'search'>): AuthReturn | undefined {
  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  if ([query, fragment].some(params => params.has('error') || params.has('error_code'))) return;
  if (location.pathname === '/auth/reset-password') {
    return fragment.get('type') === 'recovery' ? 'recovery' : undefined;
  }
  if (location.pathname === '/auth/callback' && (fragment.has('access_token') || query.has('code'))) return 'google';
}

export function matchesReturn(intent: AuthReturn, event: string, provider: string | undefined) {
  return intent === 'recovery' ? event === 'PASSWORD_RECOVERY' : event === 'SIGNED_IN' && provider === 'google';
}
