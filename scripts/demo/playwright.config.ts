import { defineConfig } from '@playwright/test';

// `npm run demo:record` runs record-demo.ts under Playwright's runner, which loads e2e/launch.ts as the e2e tests do
// (plain node can't) and closes the app and its sessions when a step fails.
export default defineConfig({
  testDir: '.',
  testMatch: 'record-demo.ts',
  workers: 1,
  // Real sessions set the pace: a slow model answer must not end the take.
  timeout: 15 * 60_000,
  reporter: 'line',
});
