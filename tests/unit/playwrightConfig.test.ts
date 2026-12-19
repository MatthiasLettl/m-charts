import assert from 'node:assert/strict';

// Check the defaults before Playwright applies explicit CLI overrides like --headed.
const previous = process.env.M_CHARTS_ENABLE_WEBGPU_E2E;
try {
  process.env.M_CHARTS_ENABLE_WEBGPU_E2E = '1';
  const { default: config } = await import('../../playwright.config.ts');
  assert.equal(config.use?.headless, true);
  if (process.platform === 'darwin') {
    assert.equal(config.use?.channel, 'chromium');
  }
} finally {
  if (previous === undefined) delete process.env.M_CHARTS_ENABLE_WEBGPU_E2E;
  else process.env.M_CHARTS_ENABLE_WEBGPU_E2E = previous;
}
