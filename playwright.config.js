import { defineConfig } from '@playwright/test';

const DATABASE_URL =
  process.env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:5432/replayworkbench';

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  use: {
    baseURL: 'http://127.0.0.1:5173',
    headless: true,
  },
  projects: [
    {
      name: 'desktop',
      use: { viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile-360',
      use: { viewport: { width: 360, height: 740 } },
    },
  ],
  webServer: [
    {
      command: 'node packages/test-fixtures/src/cli.js',
      url: 'http://127.0.0.1:4011/health',
      reuseExistingServer: !process.env.CI,
      timeout: 15000,
    },
    {
      command: 'node apps/api/src/index.js',
      url: 'http://127.0.0.1:3001/ready',
      reuseExistingServer: !process.env.CI,
      timeout: 15000,
      env: {
        DATABASE_URL,
        ALLOW_LOCAL_TARGETS: 'true',
        API_HOST: '127.0.0.1',
        API_PORT: '3001',
      },
    },
    {
      command: 'node apps/worker/src/index.js',
      reuseExistingServer: !process.env.CI,
      timeout: 15000,
      env: {
        DATABASE_URL,
        ALLOW_LOCAL_TARGETS: 'true',
        WORKER_POLL_INTERVAL_MS: '200',
      },
    },
    {
      command: 'pnpm --filter @replayworkbench/web dev',
      url: 'http://127.0.0.1:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 20000,
    },
  ],
});
