/** Manual-only synthetic test. It creates exactly one identity and runs at
 * most one request per AI endpoint. Do not sign into customer accounts.
 */
import { test, expect } from '@playwright/test';
import { statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { auditAdmin, createAccount, fixtureSession, removeFixture, type AuditAccount } from './audit-test-accounts';
import { pickFixture } from './audit-fixtures';
import { persistedAnswer } from './audit-db-assertions';
import { passed, persistRun, type AuditRun } from './audit-reporter';

const run: AuditRun = { startedAt: new Date(), checkpoints: {} };
const fixture = pickFixture(Number(process.env.AUDIT_RUN_INDEX ?? 0));
let account: AuditAccount | undefined;
let sb: ReturnType<typeof auditAdmin> | undefined;
let stage = 'configuration';

function mark(name: string, success: boolean) {
  run.checkpoints[name] = {
    verdict: success ? 'PASS' : 'FAIL',
    reason: success ? 'Verified' : 'Failed at ' + name,
  };
  console.log(name + (success ? ' passed' : ' failed'));
}

test.afterAll(async () => {
  if (!sb) return;
  if (account) {
    try {
      await removeFixture(sb, account, fixture);
      mark('cleanup', true);
    } catch {
      mark('cleanup', false);
      run.failedReason = 'Verify fixture ownership and storage before retrying cleanup.';
    }
  }
  // Setup failures, empty runs, interrupted tests and cleanup failures must
  // never produce a green database receipt or a green Actions job.
  if (!passed(run)) run.failedReason ??= 'Incomplete audit at ' + stage;
  await persistRun(sb, run);
  if (!passed(run)) throw new Error(run.failedReason);
});

test('one synthetic interview through History and playback', async ({ page, baseURL }) => {
  try {
    const audio = process.env.AUDIT_AUDIO_FILE;
    if (!fixture || baseURL !== 'https://app.pitcht.us' || !audio || !isAbsolute(audio) ||
        !audio.endsWith('.wav') || statSync(audio).size < 1024) throw new Error('Invalid configuration');
    sb = auditAdmin();
    const client = sb;
    stage = 'account';
    account = await createAccount(client);
    const identity = account;
    run.accountUsed = identity.email;
    const project = process.env.NEXT_PUBLIC_SUPABASE_URL!;
    const paidRoutes = ['/api/generate-questions', '/api/transcribe', '/api/generate-feedback'];
    const seen = new Set<string>();
    let duplicate = false;
    await page.route('**/*', (route) => {
      const request = route.request();
      const { origin, pathname } = new URL(request.url());
      if (![baseURL, project, 'https://cdn.jsdelivr.net'].includes(origin)) return route.abort();
      if (origin === baseURL && pathname.startsWith('/api/')) {
        if (paidRoutes.includes(pathname)) {
          if (request.method() !== 'POST') return route.abort();
          if (seen.has(pathname)) {
            duplicate = true;
            return route.abort();
          }
          seen.add(pathname);
        } else if (pathname !== '/api/complete-session') return route.abort();
      }
      return route.continue();
    });
    // Scope the audit to the interview flow. Suppress the optional first-use tutorial.
    await page.addInitScript(() => localStorage.setItem('pitcht_onboarding_seen', '1'));
    const button = (name: RegExp) => page.getByRole('button', { name }).last();
    const tileNames = {
      'internship-interview': /^internship interview/i,
      'job-interview': /^job interview/i,
      presentation: /^presentation/i,
    };
    stage = 'setup';
    await page.goto('/', { waitUntil: 'load' });
    const textarea = page.locator('#posting');
    // The server HTML can be visible before React attaches click handlers.
    await expect(async () => {
      if (!await textarea.isVisible()) await button(tileNames[fixture.sessionType]).click();
      await expect(textarea).toBeVisible({ timeout: 2500 });
    }).toPass({ timeout: 12_000 });
    await textarea.fill(fixture.jd);
    await button(/^continue/i).click();
    await button(/^sign in$/i).click();
    await page.getByPlaceholder(/^email$/i).fill(identity.email);
    await page.getByPlaceholder(/^password$/i).fill(identity.password);
    stage = 'login';
    const login = page.waitForResponse((response) =>
      response.url().startsWith(project + '/auth/v1/token?') && response.request().method() === 'POST');
    const questions = page.waitForResponse((response) =>
      response.url() === baseURL + '/api/generate-questions' && response.request().method() === 'POST',
      { timeout: 60_000 }).catch(() => null);
    const [signedIn] = await Promise.all([login, button(/^sign in$/i).click()]);
    if (!signedIn.ok() || (await signedIn.json()).user?.id !== identity.userId) throw new Error('Wrong login');
    mark(stage, true);

    stage = 'questions';
    const generated = await questions;
    if (!generated?.ok()) throw new Error('No questions');
    const prompts: { text: string }[] = (await generated.json()).questions;
    const text = prompts.map((item) => item.text).join(' ').toLowerCase();
    if (prompts.length < 2 || !fixture.probeKeywords.some((key) => text.includes(key))) {
      throw new Error('Expected tailored questions');
    }
    await page.waitForURL('**/interview');
    const preview = button(/^preview camera and mic$/i);
    await expect(preview.or(page.locator('video').first()).first()).toBeVisible();
    if (await preview.isVisible()) await preview.click();
    await expect(page.locator('video').first()).toBeVisible();
    await expect.poll(async () =>
      (await fixtureSession(client, identity, fixture))?.questions[0]?.count
    ).toBe(prompts.length);
    mark(stage, true);

    stage = 'recording';
    await button(/^start recording$/i).click();
    const stop = button(/^stop recording$/i);
    await expect(stop).toBeVisible();
    await page.waitForTimeout(18_000); // Record actual synthetic speech after countdown.
    await stop.click();
    stage = 'transcription_and_feedback';
    await expect.poll(async () => Boolean(await persistedAnswer(client, identity, fixture)), {
      intervals: [1000, 2000, 4000], timeout: 100_000,
    }).toBe(true);
    const saved = await persistedAnswer(client, identity, fixture);
    if (!saved || saved.questionCount !== prompts.length || !paidRoutes.every((route) => seen.has(route))) throw new Error('Incomplete answer');
    mark(stage, true);

    stage = 'completion';
    // Stopping a recording advances once. Skip the remaining prompts.
    for (let i = 1; i < prompts.length; i++) await button(/^next question$/i).click();
    await page.waitForURL('**/analysis?sessionId=' + saved.sessionId);
    await expect(page.getByText(saved.summary.slice(0, 45)).first()).toBeVisible();
    const completed = await fixtureSession(client, identity, fixture);
    if (completed?.status !== 'completed' || completed.id !== saved.sessionId) throw new Error('Incomplete session');
    mark(stage, true);

    stage = 'history';
    await page.goto('/history', { waitUntil: 'load' });
    await page.locator('a[href="/session/' + saved.sessionId + '"]').first().click();
    await expect(page.getByText(saved.summary.slice(0, 45)).first()).toBeVisible();
    mark(stage, true);

    stage = 'playback';
    await button(/^review recording$/i).click();
    const player = page.locator('video[controls]').first();
    await expect(player).toBeVisible();
    await player.evaluate(async (video: HTMLVideoElement) => {
      video.muted = true;
      await video.play();
    });
    await expect.poll(() => player.evaluate((video: HTMLVideoElement) =>
      !video.error && video.currentTime > 0.5 && video.videoWidth > 0)).toBe(true);
    if (duplicate) throw new Error('Unexpected repeated request');
    mark(stage, true);
  } catch {
    // Raw Playwright errors can contain login data, signed URLs and tokens.
    mark(stage, false);
    run.failedReason = 'Failed at ' + stage;
    throw new Error(run.failedReason);
  }
});
