import { spawnSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.M_CHARTS_E2E_PORT ?? 5176);
const baseURL = `http://127.0.0.1:${port}`;

const enableWebgpu = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';

// Linked worktrees share the clone's Git config. Git is optional for source archives.
function gpuWorkers(): number | undefined {
  const result = spawnSync('git', ['config', '--local', '--int', '--get', 'mcharts.gpuWorkers'], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  });
  const count = Number(result.stdout);
  return result.status === 0 && Number.isSafeInteger(count) && count > 0 ? count : undefined;
}

const webgpuArgs = enableWebgpu
  ? process.platform === 'darwin'
    ? ['--enable-unsafe-webgpu']
    : [
      '--disable-vulkan-surface',
      '--enable-features=Vulkan,WebGPU,UseSkiaRenderer',
      '--enable-unsafe-webgpu',
      '--use-angle=vulkan',
      '--use-vulkan=native',
    ]
  : [];

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  workers: enableWebgpu ? gpuWorkers() : undefined,
  reporter: [['list']],
  use: {
    baseURL,
    trace: 'on-first-retry',
    headless: true,
    // The default headless shell can expose a macOS GPU adapter but miss canvas frames.
    // Use full Chromium's headless mode for WebGPU screenshot comparisons.
    channel: enableWebgpu && process.platform === 'darwin' ? 'chromium' : undefined,
  },
  webServer: {
    command: `pnpm dev --host 127.0.0.1 --port ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: { args: webgpuArgs },
      },
    },
  ],
});
