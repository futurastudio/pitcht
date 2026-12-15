// Run the packaged wrapper in real Electron with an isolated profile and a local
// HTTPS fixture. No live app, user session, browser handoff or media device.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, dialog, session, shell } from 'electron';

const dir = mkdtempSync(resolve(tmpdir(), 'pitcht-runtime-'));
app.setPath('userData', dir);
app.setPath('sessionData', dir);
app.commandLine.appendSwitch('disable-background-networking');
process.env.NODE_ENV = 'test';
const require = createRequire(import.meta.url);
const origin = 'https://app.pitcht.us';
const output = process.arch === 'arm64' ? 'arm64/mac-arm64' : 'x64/mac';
const archive = resolve('dist/desktop-smoke', output, 'Pitcht.app/Contents/Resources/app.asar');
const watchdog = setTimeout(() => {
  console.error('Desktop fixture timed out');
  app.exit(1);
}, 20000);

async function check() {
  await app.whenReady();
  const requests = [];
  const outgoing = [];
  const prompts = [];
  const protocol = session.defaultSession.protocol;
  for (const scheme of ['http', 'https']) {
    protocol.handle(scheme, req => {
      requests.push(req.url);
      if (req.url !== origin + '/') return new Response('Blocked', { status: 403 });
      return new Response('<!doctype html><title>Local test</title><main>Interview fixture</main>',
        { headers: { 'Content-Type': 'text/html' } });
    });
  }
  shell.openExternal = async url => { outgoing.push(url); };
  dialog.showMessageBox = async (_window, options) => {
    prompts.push(options.message);
    return { response: options.cancelId };
  };
  dialog.showErrorBox = message => { throw new Error(message); };

  const created = once(app, 'browser-window-created');
  require(archive + '/main.js');
  const [, win] = await created;
  win.hide();
  const page = win.webContents;
  await once(page, 'did-finish-load');
  assert.equal(page.getURL(), origin + '/');
  assert.equal(await page.executeJavaScript('document.title'), 'Local test');
  assert.equal(await page.executeJavaScript('typeof window.electron + "/" + typeof require + "/" + typeof process'),
    'undefined/undefined/undefined');
  await page.executeJavaScript('window.open("https://example.invalid/"); void 0');
  const blocked = once(page, 'will-frame-navigate');
  await page.executeJavaScript('location.href = "https://example.invalid/"; void 0');
  assert.equal((await blocked)[0].defaultPrevented, true);
  assert.equal(page.getURL(), origin + '/');
  assert.deepEqual(outgoing, []);
  await page.executeJavaScript('history.pushState(null, "", "/pricing")');
  const checkout = 'https://checkout.stripe.com/c/pay/cs_test_fixture';
  const payment = once(page, 'will-frame-navigate');
  await page.executeJavaScript('location.href = ' + JSON.stringify(checkout) + '; void 0');
  await payment;
  await delay(100);
  assert.deepEqual(outgoing, [checkout]);
  assert.equal(page.getURL(), origin + '/pricing');
  await page.executeJavaScript('history.pushState(null, "", "/interview")');
  // Test a synthetic recovery link without writing a file. The app's handler
  // runs first. Record its decision, then cancel even the allowed download.
  for (const [name, allowed] of [['pitcht-answer-1.webm', true], ['other.webm', false]]) {
    const decision = new Promise(resolve => {
      session.defaultSession.once('will-download', event => {
        resolve(!event.defaultPrevented);
        event.preventDefault();
      });
    });
    await page.executeJavaScript(`{
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(["fixture"], { type: "video/webm" }));
      link.download = ${JSON.stringify(name)};
      link.click();
    }`, true);
    assert.equal(await decision, allowed);
  }
  assert.equal(BrowserWindow.getAllWindows().length, 1);
  assert.deepEqual(prompts, []);
  assert.ok(requests.every(url => new URL(url).origin === origin));
  console.log('PASS', process.versions.electron, process.arch, 'ASAR load, isolation, navigation, popups, mock billing handoff, recovery');
}

check().then(() => {
  clearTimeout(watchdog);
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
