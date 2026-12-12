import { defineConfig, devices } from '@playwright/test';

// A single real request per AI route. Do not retain login forms, signed media
// URLs, request bodies or traces as public GitHub Actions artifacts.
const audioFile = process.env.AUDIT_AUDIO_FILE;
export default defineConfig({
  testDir: './scripts',
  testMatch: /audit-e2e\.ts$/,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  workers: 1,
  retries: 0,
  reporter: 'list',
  outputDir: 'audit-artifacts',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'https://app.pitcht.us',
    permissions: ['camera', 'microphone'],
    serviceWorkers: 'block',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    launchOptions: {
      // The browser must never inherit the server's service-role key.
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      args: [
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        ...(audioFile ? ['--use-file-for-fake-audio-capture=' + audioFile] : []),
      ],
    },
  },
});
