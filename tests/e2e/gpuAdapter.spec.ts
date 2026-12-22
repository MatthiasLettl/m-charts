import { expect, test } from '@playwright/test';

test('WebGL2 and WebGPU use hardware rendering', async ({ page }) => {
  test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a hardware GPU.');
  await page.goto('/overview');
  const graphics = await page.evaluate(async () => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) throw new Error('WebGL2 context creation failed.');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    if (!debug) throw new Error('Cannot verify WebGL2 hardware without WEBGL_debug_renderer_info.');
    const renderer = gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) as string;
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error(`No WebGPU adapter. WebGL2 renderer: ${renderer}`);
    const device = await adapter.requestDevice();
    try {
      device.queue.submit([device.createCommandEncoder().finish()]);
      await device.queue.onSubmittedWorkDone();
    } finally {
      device.destroy();
    }
    const { vendor, architecture, isFallbackAdapter } = adapter.info;
    return { renderer, vendor, architecture, isFallbackAdapter };
  });
  console.log('Browser graphics', graphics);
  expect(graphics.renderer).not.toMatch(/swiftshader|llvmpipe|softpipe/i);
  expect(graphics.isFallbackAdapter).toBe(false);
  expect(graphics.architecture).not.toMatch(/swiftshader|llvmpipe|softpipe/i);
});
