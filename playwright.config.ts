// OWNER: S20 e2e-harness.
// The app is built once (vite build) and served by the real server in production mode with
// AI_PROVIDER=mock, SEARCH_PROVIDER=mock, ENABLE_DEV_LOGIN=1 and a temp DB, on a free port
// chosen in e2e/fixtures/global-setup.ts (exported to workers as E2E_BASE_URL).
//
//   npx playwright test                 all specs (desktop + phone projects)
//   npx playwright test e2e/smoke       the cross-cutting journey + screenshots
//   CHROME_PATH=/usr/bin/google-chrome npx playwright test     use a local Chrome/Chromium
import { defineConfig, devices, type LaunchOptions } from '@playwright/test';

const launchOptions: LaunchOptions = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};

export default defineConfig({
  testDir: 'e2e',
  testMatch: /.*\.spec\.ts/,
  outputDir: 'test-results',
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list']],
  globalSetup: './e2e/fixtures/global-setup.ts',
  use: {
    baseURL: process.env.E2E_BASE_URL,
    headless: true,
    launchOptions,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Video needs Playwright's ffmpeg; set PW_VIDEO=0 where it isn't installed.
    video: process.env.PW_VIDEO === '0' ? 'off' : 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions },
      testIgnore: /.*\.mobile\.spec\.ts/,
    },
    {
      name: 'phone',
      use: { ...devices['Pixel 7'], launchOptions },
      testMatch: /.*\.mobile\.spec\.ts/,
    },
  ],
});
