// Browser tests of the built documentation. The demo has its own configuration.
import { defineConfig, devices } from '@playwright/test';

// The examples draw up to a million points, which takes long without a graphics card.
const isMac = process.platform === 'darwin';
const port = Number(process.env.M_CHARTS_DOCS_PORT ?? 5186);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/docs',
  workers: 4,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    channel: isMac ? 'chromium' : undefined,
    launchOptions: { args: isMac ? ['--enable-unsafe-webgpu', '--use-angle=metal'] : [] },
    permissions: ['clipboard-read', 'clipboard-write'],
    trace: 'on-first-retry',
  },
  webServer: {
    command: `pnpm --filter @m-charts/docs build && pnpm --filter @m-charts/docs preview --ignore-lock --host 127.0.0.1 --port ${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
    url: `${baseURL}/docs/`,
  },
});
