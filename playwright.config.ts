import {defineConfig} from '@playwright/test'

export default defineConfig({
  testDir: 'test/e2e',
  timeout: 60_000,
  // Raw WebRTC between two Chromium pages on one machine can take seconds for a
  // few megabytes. These tests check delivery, not speed.
  expect: {timeout: 20_000},
  fullyParallel: true,
  workers: 4,
  reporter: 'list'
})
