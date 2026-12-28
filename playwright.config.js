import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  use: {
    viewport: { width: 1440, height: 900 },
    launchOptions: { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined },
  },
  webServer: {
    command: 'node server/index.mjs',
    env: { PORT: process.env.DESK_TEST_PORT || '0' },
    // Bind first, then give Playwright the actual loopback URL through its
    // baseURL fixture. Match the line ending so a partial port never wins.
    wait: { stdout: /Termway\s+(?<PLAYWRIGHT_TEST_BASE_URL>http:\/\/127\.0\.0\.1:\d+)\r?\n/ },
  },
})
