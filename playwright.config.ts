import { defineConfig, devices } from '@playwright/test';

/**
 * Three projects, one per acceptance test that needs a browser:
 * - at7: Chromium, built app served locally, fake microphone fed from WAV files, real Gemini calls.
 * - at8: WebKit at 390 by 844, demo mode, no network to Gemini.
 * - at10: the deployed site.
 *
 * Traces, videos and failure screenshots are off on purpose: at7 puts the real API key
 * into the page, and none of those artefacts may ever hold it.
 */

const PORT = 4173;
export const LOCAL_URL = `http://localhost:${PORT}/interpreter/`;
export const DEPLOYED_URL = process.env.DEPLOYED_URL ?? 'https://jlee2000.github.io/interpreter/';

const targetsDeployedOnly = process.env.PW_DEPLOYED_ONLY === '1';

export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: process.env.PW_JSON_OUTPUT ?? 'test-results/playwright.json' }]],
  use: {
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [
    {
      name: 'at7',
      testMatch: /at7\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: LOCAL_URL,
        viewport: { width: 430, height: 900 },
        permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
      },
    },
    {
      name: 'at8',
      testMatch: /at8\/.*\.spec\.ts/,
      use: {
        browserName: 'webkit',
        baseURL: LOCAL_URL,
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'at10',
      testMatch: /at10\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: DEPLOYED_URL,
        viewport: { width: 430, height: 900 },
        permissions: ['microphone', 'clipboard-read', 'clipboard-write'],
      },
    },
  ],
  webServer: targetsDeployedOnly
    ? undefined
    : {
        command: `npm run build && npm run preview -- --port ${PORT} --strictPort`,
        url: LOCAL_URL,
        reuseExistingServer: true,
        timeout: 180_000,
      },
});
