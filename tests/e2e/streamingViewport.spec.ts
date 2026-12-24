import { expect, test } from '@playwright/test';

test.setTimeout(60_000);
const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';

for (const renderer of ['WebGL2', 'WebGPU']) {
  test.describe(renderer, () => {
    test.skip(renderer === 'WebGPU' && !hardware, 'Requires WebGPU.');
    registerViewportTests(renderer);
  });
}

function registerViewportTests(renderer: string) {
  const stream = hardware ? 'stream-local' : 'stream-function';

  test('scatter follows unknown bounds, preserves zoom, and resumes after fit once', async ({ page }) => {
    await page.goto(`/m-scatter?renderer=${renderer.toLowerCase()}&points=1000000&webgpuData=${stream}&__e2eStreamDelayMs=500&__e2eStreamUnknownDomain=1`);
    const controls = page.getByTestId('streaming-viewport-controls');
    await expect(controls).toHaveAttribute('data-following', 'true');
    const bounds = async () => JSON.parse((await controls.getAttribute('data-bounds'))!).x.max as number;
    const first = await bounds();
    await expect.poll(bounds).toBeGreaterThan(first);
    const host = page.getByLabel(`${renderer} scatter-fast point canvas host`);
    const box = await host.boundingBox();
    if (box === null) throw new Error('Scatter canvas is missing');
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.75);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.85, { steps: 5 });
    await page.mouse.up();
    await expect(controls).toHaveAttribute('data-following', 'false');
    await expect(page).toHaveURL(/xMin=/);
    const zoomMax = new URL(page.url()).searchParams.get('xMax');
    const pausedBounds = await bounds();
    await expect.poll(bounds).toBeGreaterThan(pausedBounds);
    expect(new URL(page.url()).searchParams.get('xMax')).toBe(zoomMax);
    await controls.getByRole('button', { name: 'Resume following', exact: true }).click();
    await expect(controls).toHaveAttribute('data-following', 'true');
    await expect.poll(() => Number(new URL(page.url()).searchParams.get('xMax'))).toBeGreaterThan(Number(zoomMax));
    await controls.getByRole('button', { name: 'Fit once', exact: true }).click();
    await expect(controls).toHaveAttribute('data-following', 'false');
    await page.getByRole('button', { name: 'Show all / Resume following', exact: true }).click();
    await expect(controls).toHaveAttribute('data-following', 'true');
  });

  test('scatter keeps following when the stream grows before the URL has caught up', async ({ page }) => {
    await page.goto(`/m-scatter?renderer=${renderer.toLowerCase()}&points=1000000&webgpuData=${stream}&__e2eStreamUnknownDomain=1&__e2eScatterFastRouteStateHook=1`);
    const controls = page.getByTestId('streaming-viewport-controls');
    await expect(controls).toHaveAttribute('data-following', 'true');
    await expect.poll(() => page.evaluate(() => window.__scatterFastRouteStateTestHook?.getFastViewport() ?? null)).not.toBeNull();
    const paused = await page.evaluate(async () => {
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const box = () => document.querySelector<HTMLElement>('[data-testid="streaming-viewport-controls"]')!;
      const hook = () => window.__scatterFastRouteStateTestHook!;
      const full = hook().getFastViewport()!;
      const quarter = (full.x.max - full.x.min) / 4;
      const failures: string[] = [];
      for (let round = 0; round < 24; round += 1) {
        hook().setFastViewport({ ...full, x: { max: full.x.max - quarter, min: full.x.min + quarter } });
        await wait(80);
        if (box().dataset.following !== 'false') return ['The zoom did not pause following.'];
        box().querySelectorAll('button')[1]!.click();
        // A batch right after the click, sooner or later than React applies the URL.
        if (round % 3 !== 0) await wait((round % 3 - 1) * 20);
        hook().setFastViewport({ ...full, x: { max: full.x.max + quarter * (round + 1), min: full.x.min } }, 'stream');
        await wait(80);
        if (box().dataset.following !== 'true') failures.push(`round ${round}`);
      }
      return failures;
    });
    expect(paused).toEqual([]);
    // Undo still leaves the followed view.
    const followed = new URL(page.url()).searchParams.get('xMax');
    const box = await page.getByLabel(`${renderer} scatter-fast point canvas host`).boundingBox();
    if (box === null) throw new Error('Scatter canvas is missing');
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.75);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.85, { steps: 5 });
    await page.mouse.up();
    // Do not wait for the URL.
    expect(String(await page.evaluate(() => window.__scatterFastRouteStateTestHook!.getFastViewport()!.x.max))).not.toBe(followed);
    await page.keyboard.press('q');
    await expect.poll(() => new URL(page.url()).searchParams.get('xMax')).toBe(followed);
    await expect.poll(async () => String(await page.evaluate(() => window.__scatterFastRouteStateTestHook!.getFastViewport()!.x.max))).toBe(followed);
  });

  test('scatter resumes following from a zoomed URL while a subplot has the focus', async ({ page }) => {
    await page.goto(`/m-scatter?renderer=${renderer.toLowerCase()}&points=1000000&webgpuData=${stream}&__e2eStreamUnknownDomain=1&__e2eScatterFastRouteStateHook=1&xMin=100000&xMax=200000`);
    const controls = page.getByTestId('streaming-viewport-controls');
    await expect(controls).toHaveAttribute('data-following', 'false');
    await page.evaluate(() => window.__scatterFastRouteStateTestHook!.setFocusedPlot('signal'));
    await expect.poll(() => page.evaluate(() => window.__scatterFastRouteStateTestHook!.getFocusedPlotId())).toBe('signal');
    await page.getByRole('button', { name: 'Show all / Resume following', exact: true }).click();
    await expect.poll(() => Number(new URL(page.url()).searchParams.get('xMax'))).toBeGreaterThan(200_000);
    await expect(controls).toHaveAttribute('data-following', 'true');
  });

  test('histogram dismisses a stale tooltip when a stream grows under a stationary pointer', async ({ page }) => {
    await page.goto(`/m-histogram?renderer=${renderer === 'WebGPU' ? 'webgpu' : 'webgl2'}&points=1000000&webgpuData=stream-local&__e2eStreamDelayMs=1500`);
    const frame = page.locator('.histogram-fast-overlay-plot-frame[data-plot-id="signalValue"]');
    const tooltip = page.locator('.histogram-fast-cursor-tooltip');
    const progress = page.getByTestId('histogram-webgpu-stream-progress');
    await expect(page.getByTestId('histogram-fast-route-host')).toHaveAttribute('data-render-state', 'ready');
    const box = await frame.boundingBox();
    if (!box) throw new Error('Histogram frame is missing');
    const x = box.x + box.width / 2;
    const y = box.y + box.height * 0.84;
    await page.keyboard.down('Shift');
    await page.mouse.move(x, y);
    await expect(tooltip).toContainText('records');
    const first = await tooltip.innerText();
    await expect(progress).toHaveAttribute('data-loaded-count', '1000000', { timeout: 20_000 });
    await expect(tooltip).toBeHidden();
    await page.mouse.move(x + 1, y);
    await expect(tooltip).toContainText('records');
    expect(await tooltip.innerText()).not.toBe(first);
    await page.keyboard.up('Shift');
    await expect(tooltip).toBeHidden();
  });

  test('histogram keeps hover and measurement labels inside a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/m-histogram?renderer=${renderer === 'WebGPU' ? 'webgpu' : 'webgl2'}&points=1000000&webgpuData=stream-local&histViewport.signalValue.yMin=0&histViewport.signalValue.yMax=120000`);
    const host = page.getByTestId('histogram-fast-route-host');
    await expect(host).toHaveAttribute('data-render-state', 'ready');
    await expect(page.getByTestId('histogram-webgpu-stream-progress')).toHaveAttribute('data-loaded-count', '1000000');
    const frame = await page.locator('.histogram-fast-overlay-plot-frame[data-plot-id="signalValue"]').boundingBox();
    const bounds = await host.boundingBox();
    if (!frame || !bounds) throw new Error('Histogram frame is missing');
    const tooltip = page.locator('.histogram-fast-cursor-tooltip');
    const checkTooltip = async (label: string) => {
      await expect(tooltip).toContainText(label);
      const box = await tooltip.boundingBox();
      if (!box) throw new Error('Histogram tooltip is missing');
      expect.soft(box.x).toBeGreaterThanOrEqual(bounds.x);
      expect.soft(box.y).toBeGreaterThanOrEqual(bounds.y);
      expect.soft(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
      expect.soft(box.y + box.height).toBeLessThanOrEqual(bounds.y + bounds.height);
    };
    const y = frame.y + frame.height * 0.96;
    await page.keyboard.down('Shift');
    await page.mouse.move(frame.x + frame.width / 2, y);
    await checkTooltip('records');
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(frame.x + frame.width * 0.56, y);
    await checkTooltip('center');
    expect((await tooltip.innerText()).match(/Source n\/a/g)).toHaveLength(1);
    await page.mouse.up({ button: 'right' });

    const phase = page.locator('.histogram-fast-overlay-plot-frame[data-plot-id="phase"]');
    const box = await phase.boundingBox();
    if (!box) throw new Error('Phase frame is missing');
    const phaseY = box.y + box.height * 0.9;
    await page.mouse.move(box.x + box.width / 8, phaseY);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(box.x + box.width * 3 / 8, phaseY);
    await checkTooltip('Ramp');
    await expect(tooltip).toContainText(/Idle \([\d,]+\) → Ramp \([\d,]+\), count \+/);
    await page.mouse.up({ button: 'right' });
    await page.keyboard.up('Shift');
    await expect(tooltip).toBeHidden();
  });

  for (const backend of ['rust-wasm', 'typescript']) {
    test(`histogram preserves a live zoom and fits latest full data (${backend})`, async ({ page }) => {
      await page.goto(`/m-histogram?renderer=${renderer === 'WebGPU' ? 'webgpu' : 'webgl2'}&points=1000000&webgpuData=stream-local&aggregationBackend=${backend}&__e2eStreamDelayMs=2000`);
      const controls = page.getByTestId('streaming-viewport-controls');
      await expect(controls).toHaveAttribute('data-following', 'true');
      const frame = page.locator('.histogram-fast-overlay-plot-frame').last();
      const box = await frame.boundingBox();
      if (box === null) throw new Error('Histogram frame is missing');
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 5 });
      await page.mouse.up();
      await expect(controls).toHaveAttribute('data-following', 'false');
      await expect(page).toHaveURL(/histViewport.signalValue.xMax=/);
      const zoomMax = new URL(page.url()).searchParams.get('histViewport.signalValue.xMax');
      // The four batches above have three deliberate two-second gaps.
      await expect(page.getByTestId('histogram-webgpu-stream-progress'))
        .toHaveAttribute('data-loaded-count', '1000000', { timeout: 20_000 });
      expect(new URL(page.url()).searchParams.get('histViewport.signalValue.xMax')).toBe(zoomMax);
      const full = JSON.parse((await controls.getAttribute('data-bounds'))!).subplotById.signalValue;
      await page.getByRole('button', { name: 'Show all / Resume following', exact: true }).click();
      await expect(controls).toHaveAttribute('data-following', 'true');
      await expect.poll(() => Number(new URL(page.url()).searchParams.get('histViewport.signalValue.xMax'))).toBeCloseTo(full.x.max, 4);
      await controls.getByRole('button', { name: 'Fit once', exact: true }).click();
      await expect(controls).toHaveAttribute('data-following', 'false');
      // A saved inspection viewport must survive asynchronous plot creation.
      const saved = new URL(page.url());
      saved.searchParams.set('histViewport.signalValue.xMin', '45');
      saved.searchParams.set('histViewport.signalValue.xMax', '65');
      await page.goto(saved.href);
      await expect(page.getByTestId('streaming-viewport-controls')).toHaveAttribute('data-following', 'false');
      expect(new URL(page.url()).searchParams.get('histViewport.signalValue.xMax')).toBe('65');
      await expect.poll(() => page.evaluate(() =>
        window.__histogramFastRouteStateTestHook?.()?.viewport?.subplotById.signalValue?.x.max,
      )).toBe(65);
    });
  }

  test('parallel preserves an axis zoom across streamed batches and resumes full domains', async ({ page }) => {
    await page.goto(`/m-parallel?renderer=${renderer.toLowerCase()}&points=1000000&webgpuData=${stream}&__e2eStreamDelayMs=500`);
    const controls = page.getByTestId('streaming-viewport-controls');
    await expect(controls).toHaveAttribute('data-following', 'true', { timeout: 30_000 });
    const axis = page.locator('.parallel-fast-axis-guide[data-axis="signalValue"]');
    const box = await axis.locator('.parallel-fast-axis-line').boundingBox();
    if (box === null) throw new Error('Parallel signal axis is missing');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.6, { steps: 5 });
    await page.mouse.up();
    await expect(controls).toHaveAttribute('data-following', 'false');
    await expect(page).toHaveURL(/pf.signalValue.max=/);
    const zoom = new URL(page.url()).searchParams.get('pf.signalValue.max');
    const progress = page.getByTestId('parallel-webgpu-stream-progress');
    const loaded = Number(await progress.getAttribute('data-loaded-count'));
    await expect.poll(async () => Number(await progress.getAttribute('data-loaded-count'))).toBeGreaterThan(loaded);
    expect(new URL(page.url()).searchParams.get('pf.signalValue.max')).toBe(zoom);
    await page.getByRole('button', { name: 'Show all / Resume following', exact: true }).click();
    await expect(controls).toHaveAttribute('data-following', 'true');
    await expect(page).not.toHaveURL(/pf.signalValue.max=/);
  });
}
