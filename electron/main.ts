import { app, BrowserWindow, dialog, session, shell } from 'electron';
import {
    browserLink, canCapture, isAppPage, isContactLink, isRecoveryDownload, startOrigin,
} from './windowPolicy';

const origin = startOrigin(app.isPackaged, process.env.NODE_ENV);
let mainWindow: BrowserWindow | null = null;

async function openLink(window: BrowserWindow, target: string) {
    const from = window.webContents.getURL();
    const link = browserLink(from, target, origin);
    if (!link && !isContactLink(from, target, origin)) return;
    try {
        if (link?.google) {
            const { response } = await dialog.showMessageBox(window, {
                type: 'info',
                message: 'Use Google sign-in in your browser',
                detail: 'Choose Continue with Google on the Pitcht website. Your session will stay in that browser. To practice in the desktop app, sign in here with email and password.',
                buttons: ['Open Pitcht in browser', 'Stay here'],
                cancelId: 1,
            });
            if (response !== 0 || window.isDestroyed()) return;
        }
        await shell.openExternal(link?.url ?? target);
    } catch {
        if (!window.isDestroyed()) dialog.showErrorBox('Could not open link', 'Open app.pitcht.us in your browser to continue.');
    }
}

function createWindow() {
    // Use the hosted app's own CSP and relative API routes. No native file
    // access, preload, tokens or recording paths are exposed to the web page.
    const window = new BrowserWindow({
        width: 1200,
        height: 800,
        webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            webviewTag: false,
        },
    });
    mainWindow = window;
    const contents = window.webContents;

    contents.setWindowOpenHandler(({ url }) => {
        void openLink(window, url);
        return { action: 'deny' };
    });
    contents.on('will-frame-navigate', event => {
        if (isAppPage(event.url, origin)) return;
        event.preventDefault();
        if (event.isMainFrame && (!event.initiator || event.initiator === contents.mainFrame)) {
            void openLink(window, event.url);
        }
    });
    contents.on('will-redirect', event => {
        if (!isAppPage(event.url, origin)) event.preventDefault();
    });

    // A grant applies to this visit to the interview screen. Invalidate it
    // even for client-side route changes and ignore a late dialog response.
    let navigation = 0;
    let approved = false;
    contents.on('did-start-navigation', event => {
        if (event.isMainFrame) {
            navigation++;
            approved = false;
        }
    });
    contents.session.setPermissionCheckHandler((sender, permission, requester, details) => {
        return approved && sender === contents && !contents.isDestroyed() &&
            isAppPage(requester, origin) && !details.embeddingOrigin &&
            canCapture(contents.getURL(), origin, permission, { ...details, mediaTypes: [details.mediaType ?? ''] });
    });
    contents.session.setPermissionRequestHandler((sender, permission, reply, details) => {
        if (sender !== contents || contents.isDestroyed() || !details.isMainFrame ||
            !isAppPage(details.requestingUrl, origin)) return reply(false);

        if (permission === 'openExternal' && 'externalURL' in details) {
            return reply(isContactLink(contents.getURL(), details.externalURL ?? '', origin));
        }
        if (!canCapture(contents.getURL(), origin, permission, details)) return reply(false);
        if (approved) return reply(true);
        const request = navigation;
        void dialog.showMessageBox(window, {
            type: 'question',
            message: 'Allow Pitcht to use your camera and microphone?',
            detail: 'Allow access for this interview. Choose Start recording when you are ready to record an answer.',
            buttons: ['Allow', 'Don’t allow'],
            defaultId: 1,
            cancelId: 1,
        }).then(({ response }) => {
            if (response !== 0 || contents.isDestroyed() || navigation !== request) return reply(false);
            approved = canCapture(contents.getURL(), origin, permission, details);
            reply(approved);
        }, () => reply(false));
    });

    window.on('closed', () => { mainWindow = null; });
    void window.loadURL(origin).catch(() => {
        if (!window.isDestroyed()) dialog.showErrorBox('Could not load Pitcht', 'Check your internet connection and reload Pitcht.');
    });
    if (!app.isPackaged && process.env.NODE_ENV === 'development') contents.openDevTools();
}

app.whenReady().then(() => {
    // The recovery anchor uses Chromium's normal Save dialog. Never silently
    // store a second copy of a recording in application data.
    session.defaultSession.on('will-download', (event, item, contents) => {
        if (!mainWindow || mainWindow.webContents !== contents || !isAppPage(item.getInitiatorOrigin(), origin) ||
            !isRecoveryDownload(contents.getURL(), origin, item.getURL(), item.getFilename())) {
            event.preventDefault();
        }
    });
    createWindow();
    app.on('activate', () => {
        if (!mainWindow) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
