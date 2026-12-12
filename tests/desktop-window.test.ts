import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as policy from '../electron/windowPolicy';

const origin = 'https://app.pitcht.us';
const practice = origin + '/interview?session=fixture';
const blob = 'blob:' + origin + '/12345678-1234-4123-9123-123456789abc';
const checkout = 'https://checkout.stripe.com/c/pay/cs_live_fixture#example';
const portal = 'https://billing.stripe.com/p/session?secret=live_fixture';
const google = 'https://rvwaadonkpximchrbssq.supabase.co/auth/v1/authorize?provider=google&code_challenge=private';

test('only an unpackaged development process can load localhost', () => {
    assert.equal(policy.startOrigin(true, 'development'), origin);
    assert.equal(policy.startOrigin(false, 'development'), 'http://localhost:3000');
    assert.equal(policy.startOrigin(false), origin);
    assert.equal(policy.isAppPage(origin + '/auth/callback?code=fixture', origin), true);
    for (const url of [
        'https://app.pitcht.us.example.org/', 'https://app.pitcht.us@evil.invalid/', 'https://foo@app.pitcht.us/',
        'http://app.pitcht.us', origin + ':8080/', 'http://localhost:3000/', 'file:///tmp/test',
        'javascript:void(0)', 'data:text/plain,x', 'invalid', blob,
    ]) {
        assert.equal(policy.isAppPage(url, origin), false);
        assert.equal(policy.browserLink(practice, url, origin), null);
    }
});

test('only the intended billing page can hand off a hosted Stripe session', () => {
    const pricing = origin + '/pricing?signup=true';
    const settings = origin + '/settings';
    for (const [from, url] of [
        [pricing, checkout], [settings, portal], [settings, 'https://billing.stripe.com/p/session/live_fixture'],
    ]) assert.equal(policy.browserLink(from, url, origin)?.url, url);
    for (const [from, url] of [
        [pricing, portal], [settings, checkout], [pricing, 'https://checkout.stripe.com/redirect'],
        [pricing, checkout.replace('.com/', '.com.example.org/')], [settings, 'https://billing.stripe.com/p/session'],
        ['https://example.org/pricing', checkout], [pricing, 'https://checkout.stripe.com@evil.invalid/'],
    ]) assert.equal(policy.browserLink(from, url, origin), null);
});

test('custom protocols are limited to the app’s support and verification actions', () => {
    const settings = origin + '/settings';
    const sms = 'sms:+12025550100?body=VERIFY%201799999999-0123456789ABCDEF';
    assert.equal(policy.isContactLink(settings, 'mailto:contact@pitcht.us', origin), true);
    assert.equal(policy.isContactLink(settings, 'mailto:contact@pitcht.us?subject=Pitcht%20account%20deletion', origin), true);
    assert.equal(policy.isContactLink(settings, sms, origin), true);
    assert.equal(policy.isContactLink(practice, sms, origin), false);
    for (const url of [sms + '&body=other', 'sms:+12025550100?body=hello', 'mailto:contact@pitcht.us?bcc=someone',
        'file:///tmp/recording.webm', 'mailto:legal@pitcht.com']) {
        assert.equal(policy.isContactLink(settings, url, origin), false);
    }
});

// Exercise the real entry point with only the Electron objects it needs.
// No Electron binary, browser, network, OS protocol handler or device is used.
function desktop() {
    let location = '';
    let preferences!: Record<string, unknown>;
    let popup!: (info: { url: string }) => { action: string };
    let check!: (...args: unknown[]) => boolean;
    let request!: (...args: unknown[]) => void;
    let answer = 0;
    const links: string[] = [];
    const prompts: string[] = [];
    const session = Object.assign(new EventEmitter(), {
        setPermissionCheckHandler(handler: typeof check) { check = handler; },
        setPermissionRequestHandler(handler: typeof request) { request = handler; },
    });
    const contents = Object.assign(new EventEmitter(), {
        getURL: () => location, isDestroyed: () => false, session, mainFrame: {},
        setWindowOpenHandler(handler: typeof popup) { popup = handler; },
    });
    const electron = {
        app: Object.assign(new EventEmitter(), { isPackaged: true, whenReady: () => ({ then: (fn: () => void) => fn() }) }),
        BrowserWindow: class extends EventEmitter {
            webContents = contents;
            constructor(options: { webPreferences: typeof preferences }) { super(); preferences = options.webPreferences; }
            async loadURL(url: string) { location = url; }
            isDestroyed() { return false; }
        },
        session: { defaultSession: session },
        shell: { async openExternal(url: string) { links.push(url); } },
        dialog: {
            async showMessageBox(_: unknown, options: { message: string }) {
                prompts.push(options.message);
                return { response: answer };
            },
            showErrorBox: assert.fail,
        },
    };
    const source = readFileSync('electron/main.ts', 'utf8');
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    });
    runInNewContext(outputText, {
        exports: {}, process: { env: { NODE_ENV: 'development' } },
        require(name: string) {
            if (name === 'electron') return electron;
            if (name === './windowPolicy') return policy;
            assert.fail('Unexpected desktop dependency ' + name);
        },
    });
    return {
        preferences, contents, links, prompts, popup, check,
        visit(url: string) { contents.emit('did-start-navigation', { isMainFrame: true }); location = url; },
        answer(index: number) { answer = index; },
        allowed(url: string, event = 'will-frame-navigate', isMainFrame = true) {
            let allowed = true;
            contents.emit(event, { url, isMainFrame, preventDefault: () => { allowed = false; } });
            return allowed;
        },
        grant(permission: string, overrides: object = {}) {
            return new Promise<boolean>(resolve => request(contents, permission, resolve, {
                isMainFrame: true, requestingUrl: location, mediaTypes: ['video', 'audio'], ...overrides,
            }));
        },
        download(url: string, filename: string, initiator = origin) {
            let allowed = true;
            session.emit('will-download', { preventDefault: () => { allowed = false; } }, {
                getURL: () => url, getFilename: () => filename, getInitiatorOrigin: () => initiator,
            }, contents);
            return allowed;
        },
    };
}

test('sandboxed wrapper keeps email auth in-app and blocks foreign windows and redirects', () => {
    const d = desktop();
    assert.equal(d.contents.getURL(), origin);
    assert.equal(d.preferences.sandbox, true);
    assert.equal(d.preferences.contextIsolation, true);
    assert.equal(d.preferences.nodeIntegration, false);
    assert.equal(d.preferences.preload, undefined);
    assert.equal(d.allowed(origin + '/auth/reset-password'), true);
    assert.equal(d.allowed('https://example.org'), false);
    assert.equal(d.allowed('https://example.org', 'will-redirect'), false);
    assert.equal(d.allowed('file:///tmp/file'), false);
    assert.equal(d.popup({ url: 'https://example.org' }).action, 'deny');
    assert.deepEqual(d.links, []);
    assert.equal(d.popup({ url: origin + '/privacy?token=private' }).action, 'deny');
    d.visit(origin + '/pricing');
    assert.equal(d.allowed(checkout, 'will-redirect'), false);
    assert.equal(d.allowed(checkout, 'will-frame-navigate', false), false);
    assert.equal(d.allowed(checkout), false);
    d.visit(origin + '/settings');
    assert.equal(d.allowed(portal), false);
    assert.deepEqual(d.links, [origin + '/privacy', checkout, portal]);
});

test('Google opens a fresh web session only after confirmation and never forwards a PKCE URL', async () => {
    const d = desktop();
    d.answer(1);
    assert.equal(d.allowed(google), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(d.links, []);
    d.answer(0);
    assert.equal(d.allowed(google), false);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(d.links, [origin + '/?signup=true']);
    assert.equal(d.allowed(google.replace('rvwaadonkpximchrbssq', 'other')), false);
    assert.equal(d.prompts.length, 2);
});

test('media permission is explicit, limited to the main interview frame and reset on navigation', async () => {
    const d = desktop();
    assert.equal(await d.grant('media'), false);
    d.visit(practice);
    for (const permission of ['display-capture', 'geolocation', 'notifications', 'openExternal', 'fileSystem']) {
        assert.equal(await d.grant(permission), false);
    }
    for (const fields of [{ isMainFrame: false }, { requestingUrl: 'https://example.org' }, { mediaTypes: [] },
        { securityOrigin: 'https://example.org' }, { mediaTypes: ['screen'] }]) assert.equal(await d.grant('media', fields), false);
    assert.deepEqual(d.prompts, []);
    d.answer(1);
    assert.equal(await d.grant('media'), false);
    d.answer(0);
    const stale = d.grant('media');
    d.visit(origin + '/history');
    assert.equal(await stale, false);
    d.visit(practice);
    assert.equal(await d.grant('media'), true);
    const details = { requestingUrl: practice, mediaType: 'video', isMainFrame: true };
    assert.equal(d.check(d.contents, 'media', origin, details), true);
    assert.equal(d.check(d.contents, 'media', 'https://example.org', details), false);
    assert.equal(d.check(d.contents, 'media', origin, { ...details, isMainFrame: false }), false);
    assert.equal(d.check(null, 'media', origin, details), false);
    d.visit(origin);
    assert.equal(d.check(d.contents, 'media', origin, details), false);
});

test('only a local interview recovery download reaches the browser Save dialog', () => {
    const d = desktop();
    d.visit(practice);
    assert.equal(d.download(blob, 'pitcht-answer-1.webm'), true);
    assert.equal(d.download(blob, 'installer.exe'), false);
    assert.equal(d.download(blob, 'pitcht-answer-1.webm', 'https://example.org'), false);
    assert.equal(d.download('https://example.org/video.webm', 'pitcht-answer-1.webm'), false);
    assert.equal(d.download(blob.replace(origin, 'https://example.org'), 'pitcht-answer-1.webm'), false);
    d.visit(origin);
    assert.equal(d.download(blob, 'pitcht-answer-1.webm'), false);
});
