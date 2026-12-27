import { test, expect, type Locator } from '@playwright/test';
import type { ClientDataViewState } from '../../packages/m-charts/src/client-data-view/index.ts';
import { chooseTheme } from './theme.ts';

const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';

for (const renderer of ['webgl2', 'webgpu']) {
  test.describe(renderer, () => {
    test.skip(renderer === 'webgpu' && !hardware, 'Requires an actual WebGPU adapter.');
    for (const chart of ['scatter', 'line', 'histogram', 'parallel'] as const) registerPipelineTest(renderer, chart);
  });
}

function registerPipelineTest(renderer: string, chart: 'scatter' | 'line' | 'histogram' | 'parallel') {
  test(`${chart}: shared pipeline updates rules, validates import, and resets`, async ({ page }) => {
    // Each edit can re-evaluate a million rows before the controls are enabled.
    test.setTimeout(300_000);
    await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }));
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    // Exercise the same controls on SwiftShader with few rows.
    // The hardware suite always runs a million records on each renderer.
    const rows = hardware || chart === 'histogram' || chart === 'line' ? 1_000_000 : 1000;
    const formatted = rows.toLocaleString('en-US');
    if (chart === 'line') {
      await page.goto(`/m-line?renderer=${renderer}&points=${rows}`);
    } else if (hardware || chart === 'histogram') {
      await page.goto(`/m-histogram?renderer=${renderer}&points=${rows}`);
      await expect(page.getByTestId('client-view-panel')).toBeVisible({ timeout: 60_000 });
      const labels = page.locator('.histogram-fast-overlay-y-label');
      await expect(labels.first()).toBeVisible();
      // Keep count labels compact on the signal axis below and above 10K.
      expect((await labels.allTextContents()).some((label) => /\d,\d{3}/u.test(label))).toBe(false);
    }
    if (chart === 'parallel') await page.goto(`/m-parallel?renderer=${renderer}&points=${rows}&__e2eParallelFastBrushHook=1`);
    if (chart === 'scatter') await page.goto(`/m-scatter?renderer=${renderer}&points=${rows}`);
    const panel = page.getByTestId(chart === 'scatter' ? 'scatter-client-view-panel' : 'client-view-panel');
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await openClientPipeline(panel);
    await panel.getByText('Pipeline diagnostics and state', { exact: true }).click();
    const state = async () => JSON.parse((await panel.getByTestId('client-view-state-json').textContent())!) as ClientDataViewState;
    const reset = panel.getByTestId('client-view-reset');
    const settled = async () => { await expect(reset).toBeEnabled({ timeout: 30_000 }); };
    await expect(panel.getByLabel('Client pipeline summary')).toContainText(`${formatted} visible`);
    await expect(panel.getByText('No rules applied.', { exact: true }).first()).toBeVisible({ timeout: 60_000 });

    await panel.getByTestId('client-filter-category').click(); await settled();
    const filteredCount = (await panel.getByTestId('client-view-visible-count').textContent())!;
    await panel.getByTestId('client-filter-category').click(); await settled();
    expect((await state()).filters).toHaveLength(1);
    await expect(panel.getByTestId('client-view-visible-count')).toHaveText(filteredCount);

    await panel.getByText('Transformations', { exact: true }).click();
    const factor = panel.getByRole('spinbutton', { name: chart === 'scatter' ? 'Scale factor' : 'Client transform factor', exact: true });
    const offset = panel.getByRole('spinbutton', { name: chart === 'scatter' ? 'Offset' : 'Client transform offset', exact: true });
    await factor.fill('2'); await offset.fill('0');
    await panel.getByTestId('client-transform-affine').click(); await settled();
    await factor.fill('3');
    if (chart === 'histogram') await offset.fill('1000');
    await panel.getByTestId('client-transform-affine').click(); await settled();
    const linear = (await state()).transformations;
    expect(linear).toHaveLength(1);
    expect(linear[0]).toMatchObject({ op: 'affine', factor: 3, offset: chart === 'histogram' ? 1000 : 0 });
    if (chart === 'line') {
      // The formula moves the time, and the view follows it.
      const firstTime = page.locator('.line-plot-overlay-x-label').first();
      await expect(firstTime).toContainText('21');
      // The preview of the original rows would lie outside.
      await expect(page.getByTestId('line-navigator').locator('path')).toHaveCount(0);
      // So does the way back from a zoom.
      const box = (await page.locator('.line-plot-overlay-plot-frame').first().boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width * 0.4, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, y, { steps: 4 });
      await page.mouse.up();
      await page.getByTestId('line-reset-viewport').click();
      await expect(page.getByTestId('line-reset-viewport')).toBeDisabled();
      await expect(firstTime).toContainText('21');
    }
    if (chart === 'histogram') {
      const range = await page.evaluate(() => window.__histogramFastRouteStateTestHook?.()?.viewport?.subplotById.signalValue?.x);
      expect(range).toBeDefined();
      expect(range!.min).toBeGreaterThan(1000);
      expect(range!.max - range!.min).toBeGreaterThan(100);
      await panel.getByLabel('Filter stage').selectOption('transformed');
      expect(Number(await panel.getByLabel('Client filter minimum').inputValue())).toBeGreaterThan(1000);
    }
    await panel.getByTestId('client-transform-delta').click(); await settled();
    await panel.getByTestId('client-transform-delta').click(); await settled();
    expect((await state()).transformations).toHaveLength(2);
    const difference = (await state()).transformations[1]!;
    await panel.getByRole('button', { name: `Move ${difference.id} up`, exact: true }).click(); await settled();
    expect((await state()).transformations[0]!.id).toBe(difference.id);
    await panel.getByRole('button', { name: `Remove ${difference.id}`, exact: true }).click(); await settled();
    expect((await state()).transformations).toHaveLength(1);
    await factor.fill(''); await expect(panel.getByTestId('client-transform-affine')).toBeDisabled();
    await factor.fill('3');

    await panel.getByText('Styles', { exact: true }).click();
    await panel.getByTestId('client-style-data-only').click(); await settled();
    await expect(panel.getByTestId('client-view-style-source')).toHaveText('Theme base');
    await panel.getByTestId('client-style-preset').click(); await settled();
    const saved = await state();
    expect(saved.styles).toHaveLength(1);
    await panel.getByLabel('Import client state JSON').fill('{invalid');
    await panel.getByRole('button', { name: 'Import state', exact: true }).click(); await settled();
    await expect(panel.getByRole('alert')).toBeVisible({ timeout: 60_000 });
    expect(await state()).toEqual(saved);

    await reset.click(); await settled();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByTestId('client-view-visible-count')).toHaveText(formatted);
    expect(await state()).toMatchObject({ filters: [], transformations: [], styles: [], sourceStyleMode: 'preserve' });
    await panel.getByLabel('Import client state JSON').fill(JSON.stringify(saved));
    await panel.getByRole('button', { name: 'Import state', exact: true }).click(); await settled();
    expect(await state()).toMatchObject({ filters: saved.filters, transformations: saved.transformations, styles: saved.styles });
    await reset.click(); await settled();
    await expect(panel.getByTestId('client-filter-selection-inside')).toBeDisabled();
    await expect(panel.getByTestId('client-filter-selection-outside')).toBeDisabled();
    if (chart !== 'scatter') {
      for (const inside of [true, false]) {
        if (chart === 'parallel' && renderer === 'webgpu') {
          // Reset enables the controls before the renderer finishes projecting the new view.
          await expect.poll(() => page.evaluate(() => (window as Window & {
            __parallelFastPrototypeTestHooks?: {
              getWebgpuDiagnostics(): { clientView?: { pending: boolean } } | null;
            };
          }).__parallelFastPrototypeTestHooks?.getWebgpuDiagnostics()?.clientView?.pending),
          { timeout: 30_000 }).toBe(false);
        }
        // The small prefix fits in one process phase. Time still spans many distinct values.
        // Exercise one large Boolean bin as well as a range of numeric bins.
        const largeBin = chart === 'histogram' && inside;
        const target = chart === 'parallel'
          ? page.getByLabel(hardware ? 'Brush phase' : 'Brush timestamp', { exact: true })
          : chart === 'line' ? page.locator('.line-plot-overlay-plot-frame').first()
            : page.locator('.histogram-fast-overlay-plot-frame').nth(largeBin ? 1 : -1);
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        if (box === null) throw new Error('Missing chart selection target');
        await page.mouse.move(box.x + box.width * (chart === 'parallel' ? 0.5 : largeBin ? 0.8 : 0.2), box.y + box.height * 0.2);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(box.x + box.width * (chart === 'parallel' ? 0.5 : 0.65), box.y + box.height * 0.85, { steps: 8 });
        await page.mouse.up({ button: 'right' });
        await expect(panel.getByTestId('client-filter-selection-inside')).toBeEnabled({ timeout: 15_000 });
        const selected = chart === 'histogram'
          ? await page.evaluate(() => window.__histogramFastSelectionTestHook?.()?.selectedSourceCount ?? 0)
          : chart === 'line' ? Number(await page.getByTestId('line-route-host').getAttribute('data-selected-count'))
          : Number((await page.getByLabel('Parallel fast selected records').locator('dd').first().textContent())!.replace(/,/gu, ''));
        expect(selected).toBeGreaterThan(largeBin ? 150_000 : 0);
        expect(selected).toBeLessThan(rows);
        if (inside) await page.keyboard.press('Alt+i');
        else await panel.getByTestId('client-filter-selection-outside').click();
        await settled();
        await expect(panel.getByTestId('client-view-visible-count')).toHaveText((inside ? selected : rows - selected).toLocaleString('en-US'));
        await expect(panel.getByTestId('client-filter-selection-inside')).toBeDisabled();
        // Too many rows for a rule have an entry of their own.
        const picked = panel.getByRole('button', { name: 'Remove Rows you picked', exact: true });
        await expect(picked).toHaveCount(selected > 100_000 ? 1 : 0);
        if (selected > 100_000) {
          expect((await state()).filters).toEqual([]);
          await picked.click(); await settled();
          await expect(panel.getByTestId('client-view-visible-count')).toHaveText(formatted);
        }
        await reset.click(); await settled();
      }
    }
    await chooseTheme(page, 'Dark');
    await expect(panel.getByLabel('Client pipeline summary')).toContainText(`${formatted} visible`);
    expect(errors).toEqual([]);
  });
}

async function openClientPipeline(panel: Locator): Promise<void> {
  // The client pipeline panel is collapsed by default in the demo sidebar.
  const disclosure = panel.locator('details.client-pipeline-disclosure');
  if ((await disclosure.getAttribute('open')) === null) {
    await disclosure.locator(':scope > summary').click();
  }
  await expect(disclosure).toHaveAttribute('open', '');
}

test('million-row WebGL2 demos avoid expanding typed arrays in React development timings', async ({ page }) => {
  test.skip(!hardware, 'Uses the full resident samples on the hardware suite.');
  test.setTimeout(120_000);
  const cdp = await page.context().newCDPSession(page);
  for (const [path, testId] of [
    ['/m-scatter?renderer=webgl2', 'scatter-fast-chart-shell'],
    ['/m-line?renderer=webgl2', 'line-route-host'],
    ['/m-parallel?renderer=webgl2', 'parallel-fast-chart-layout'],
  ] as const) {
    await page.goto(path);
    const chart = page.getByTestId(testId);
    await expect(chart).toHaveAttribute('data-render-state', 'ready', { timeout: 50_000 });
    await expect(chart).toHaveAttribute('data-record-count', '1000000');
    // React's development profiler can enumerate every element of changed
    // props. Include typed-array backing stores but exclude driver/GPU memory.
    const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
    expect(usedSize + backingStorageSize, path).toBeLessThan(1024 ** 3);
  }
  await cdp.detach();
});
