const production = 'https://app.pitcht.us';
const oauth = 'https://rvwaadonkpximchrbssq.supabase.co/auth/v1/authorize';

export function startOrigin(packaged: boolean, environment?: string) {
    return !packaged && environment === 'development' ? 'http://localhost:3000' : production;
}

function webUrl(value: string) {
    try {
        const url = new URL(value);
        // A blob can report its creator's origin. It is never a page to trust.
        if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
        return url;
    } catch {
        return null;
    }
}

export function isAppPage(value: string, origin: string) {
    return webUrl(value)?.origin === origin;
}

function onPage(value: string, origin: string, path: string) {
    const url = webUrl(value);
    return url?.origin === origin && url.pathname === path;
}

// Only destinations used by Pitcht can leave the wrapper. Never pass arbitrary
// renderer input or in-progress OAuth credentials to the operating system.
export function browserLink(from: string, target: string, origin: string) {
    const source = webUrl(from);
    const url = webUrl(target);
    if (!source || source.origin !== origin || !url) return null;
    if (url.origin === origin && (url.pathname === '/privacy' || url.pathname === '/terms')) {
        return { url: production + url.pathname, google: false };
    }
    if (url.origin + url.pathname === oauth && url.searchParams.get('provider') === 'google') {
        // A fresh browser session keeps the PKCE verifier and callback together.
        return { url: production + '/?signup=true', google: true };
    }
    if (source.pathname === '/pricing' && url.origin === 'https://checkout.stripe.com' &&
        /^\/c\/pay\/cs_(live|test)_[a-zA-Z0-9_-]+$/.test(url.pathname)) {
        return { url: url.href, google: false };
    }
    if (source.pathname === '/settings' && url.origin === 'https://billing.stripe.com' &&
        (/^\/p\/session\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
        (url.pathname === '/p/session' && !!url.searchParams.get('secret')))) {
        return { url: url.href, google: false };
    }
    return null;
}

export function isContactLink(from: string, target: string, origin: string) {
    if (!isAppPage(from, origin)) return false;
    if (target === 'mailto:contact@pitcht.us' ||
        target === 'mailto:contact@pitcht.us?subject=Pitcht%20account%20deletion' ||
        target === 'mailto:contact@pitcht.us?subject=Pitcht%20Pro%20activation%20issue') return true;
    return onPage(from, origin, '/settings') && /^sms:\+1[2-9]\d{9}\?body=VERIFY%20\d{10}-[0-9A-F]{16}$/.test(target);
}

export function canCapture(
    from: string, origin: string, permission: string,
    details: { requestingUrl?: string; securityOrigin?: string; isMainFrame?: boolean; mediaTypes?: string[] },
) {
    return permission === 'media' && onPage(from, origin, '/interview') &&
        details.isMainFrame === true && isAppPage(details.requestingUrl ?? '', origin) &&
        (!details.securityOrigin || isAppPage(details.securityOrigin, origin)) &&
        !!details.mediaTypes?.length && details.mediaTypes.every(type => type === 'video' || type === 'audio');
}

export function isRecoveryDownload(from: string, origin: string, url: string, filename: string) {
    const prefix = 'blob:' + origin + '/';
    return onPage(from, origin, '/interview') && url.startsWith(prefix) &&
        /^[0-9a-f-]{36}$/i.test(url.slice(prefix.length)) && /^pitcht-answer-\d+\.webm$/.test(filename);
}
