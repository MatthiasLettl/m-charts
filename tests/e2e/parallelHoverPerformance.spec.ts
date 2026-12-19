import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires a WebGPU adapter.');

for (const rows of [1_000_000, 10_000_000, 25_000_000]) {
  test(`parallel hover: ${rows} rows, zoom, fallback and continuous movement`, async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' || (message.type() === 'warning' && /WebGPU|GPUValidation|WGSL/u.test(message.text()))) errors.push(message.text());
    });
    await page.goto(`/@fs${resolve('tests/browser/parallelHover.html')}?rows=${rows}`);
    const status = page.getByRole('status');
    await expect(status).toHaveText(/^(PASS|FAIL):/u, { timeout: 90_000 });
    const timings = await page.locator('#timings').innerText();
    if (timings) {
      await test.info().attach('hover-timings.json', {
        body: timings, contentType: 'application/json',
      });
    }
    const failures = await page.locator('#results .fail').allTextContents();
    expect(await status.innerText(), failures.join('\n')).toBe('PASS: all parallel hover checks');
    expect(errors).toEqual([]);
  });
}

// Real four-axis categorical/continuous crossings expose projection and readback
// costs that the two-axis coincident-line fixture does not exercise.
test('parallel hover: 25M-row demo crossing and sustained pointer movement', async ({ page }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || (message.type() === 'warning' && /WebGPU|GPUValidation|WGSL/u.test(message.text()))) errors.push(message.text());
  });
  await page.goto(`/@fs${resolve('tests/browser/parallelHoverCrossing.html')}`);
  const status = page.getByRole('status');
  await expect(status).toHaveText(/^(PASS|FAIL)$/u, { timeout: 210_000 });
  const result = await page.locator('#results').innerText();
  const outcome = await status.innerText();
  if (outcome === 'PASS') {
    await test.info().attach('crossing-hover-timings.json', {
      body: result, contentType: 'application/json',
    });
  } else {
    await test.info().attach('crossing-hover-failure.txt', {
      body: result, contentType: 'text/plain',
    });
  }
  expect(outcome, result).toBe('PASS');
  expect(errors).toEqual([]);
});
