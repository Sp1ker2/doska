import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  timeout: 45_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  webServer: { command: 'node pages.mjs', url: 'http://127.0.0.1:8191/doska/' },
  use: { launchOptions: { args: ['--mute-audio'] }, baseURL: 'http://127.0.0.1:8191/doska/', channel: process.env.CI ? undefined : 'chrome', viewport: { width: 1280, height: 800 }, trace: 'retain-on-failure' },
})
