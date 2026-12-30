import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '.',
  testIgnore: 'browser/**', // that is another version, with its own config
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 3,
  forbidOnly: !!process.env.CI,
  use: { launchOptions: { args: ['--mute-audio'] }, baseURL: process.env.BASE_URL ?? 'http://localhost:8100', viewport: { width: 1280, height: 800 }, trace: 'retain-on-failure' },
})
