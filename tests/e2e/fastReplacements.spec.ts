import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { ReplacementOptions } from '../browser/fastReplacements.browser.ts';

test.skip(process.env.M_CHARTS_ENABLE_WEBGPU_E2E !== '1', 'Requires an actual WebGPU adapter.');

const fixture = `/@fs${resolve('tests/browser/fastReplacements.browser.ts')}`;

/** Replaces the rows, and reads from the frames of the screen which ones they show. */
async function replaceFast(page: Page, options: Partial<ReplacementOptions> & Pick<ReplacementOptions, 'chart'>) {
  const problems: string[] = [];
  page.on('pageerror', ({ message }) => { problems.push(message); });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
  const session = await page.context().newCDPSession(page);
  const frames: { at: number; data: string }[] = [];
  session.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push({ at: metadata.timestamp!, data });
    void session.send('Page.screencastFrameAck', { sessionId });
  });
  await session.send('Page.startScreencast', { format: 'png' });
  const settings = { durationMs: 1_000, renderer: 'webgpu', rowCount: options.chart === 'parallel' ? 20_000 : 200_000, ...options } as const;
  const result = await page.evaluate(async ({ fixture, settings }) => (await import(fixture)).replaceFast(settings), { fixture, settings });
  await session.send('Page.stopScreencast');
  const last = (await page.screenshot()).toString('base64');
  const leftMemory: number = await page.evaluate(async (fixture) => (await import(fixture)).dispose(), fixture);
  const before = frames.findLastIndex(({ at }) => at < result.startedAt);
  // A browser can leave out frames, also the last one.
  const shown = [...frames.slice(Math.max(0, before)), { at: Infinity, data: last }];
  const bands: number[][] = await page.evaluate(async ({ data, fixture }) => (await import(fixture)).readFrames(data), { data: shown.map(({ data }) => data), fixture });
  return {
    ...result, leftMemory, problems,
    blank: bands.filter((rows) => rows.length === 0).length,
    // All rows of a version are in the same band.
    isLatest: bands.at(-1)!.join() === String(result.versions % 16),
    mixed: bands.filter((rows) => rows.length > 1).length,
    pictures: bands.filter((rows, index) => index > 0 && shown[index]!.at < result.endedAt && rows.join() !== bands[index - 1]!.join()).length,
  };
}

const renderers = ['webgpu', 'webgl2'] as const;
const right = { blank: 0, isLatest: true, leftMemory: 0, mixed: 0, problems: [], wrongQueries: 0 };

for (const renderer of renderers) for (const chart of ['points', 'heatmap', 'bubble', 'parallel'] as const) {
  test(`${renderer} ${chart}: rows that come faster than pictures neither stop nor empty the chart`, async ({ page }) => {
    const { memory, pictures, ...result } = await replaceFast(page, { chart, renderer });
    expect(result).toMatchObject({ ...right, errors: 0 });
    expect(pictures).toBeGreaterThan(3);
    if (renderer === 'webgl2') return;
    // Rows give their graphics memory back before others get theirs.
    expect(memory.peak).toBeLessThan(memory.ofStart * 1.1);
    expect(memory.atRest).toBeLessThan(memory.ofStart * 1.1);
  });
}

const cases: (Partial<ReplacementOptions> & Pick<ReplacementOptions, 'chart'>)[] = [
  ...(['points', 'heatmap', 'parallel'] as const).flatMap((chart) => [
    { also: 'other count', chart }, { also: 'resize', chart }, { also: 'select', chart }, { chart, reuse: 'x' }, { chart, reuse: 'all' }, { chart, reuse: 'turns' },
  ] as const),
  ...(['points', 'heatmap'] as const).flatMap((chart) => [{ also: 'query', chart }, { also: 'spec', chart }, { also: 'zoom', chart }] as const),
  { also: 'hover', chart: 'parallel' },
  // With WebGL2, only these take longer than a frame.
  ...(['other count', 'resize', 'select', 'spec', 'zoom'] as const).map((also) => ({ also, chart: 'bubble', renderer: 'webgl2' }) as const),
  ...(['x', 'all', 'turns', 'twice', 'view'] as const).map((reuse) => ({ chart: 'bubble', renderer: 'webgl2', reuse }) as const),
  { chart: 'points', durationMs: 2_000, renderer: 'webgl2', rowCount: 5_000_000 },
  ...(['twice', 'view'] as const).map((reuse) => ({ chart: 'heatmap', durationMs: 2_000, renderer: 'webgl2', reuse, rowCount: 2_000_000 }) as const),
  { chart: 'heatmap', reuse: 'twice' },
  { also: 'query', chart: 'heatmap', durationMs: 2_000, renderer: 'webgl2', rowCount: 2_000_000 },
  { also: 'select', chart: 'parallel', renderer: 'webgl2' },
];
for (const options of cases) {
  test(`pictures go on with ${JSON.stringify(options)}`, async ({ page }) => {
    const { pictures, ...result } = await replaceFast(page, options);
    expect(result).toMatchObject({ ...right, errors: 0, ...options.also === 'select' && options.chart === 'parallel' && { selectedCount: 2 } });
    expect(pictures).toBeGreaterThan(3);
  });
}

for (const [chart, reuse, rowCount] of [['bubble', 'computed', 200_000], ['heatmap', 'getter', 2_000_000]] as const) {
  test(`webgl2 ${chart}: the latest rows show up when they come from a class (${reuse})`, async ({ page }) => {
    // Such rows never wait, so that the chart can stand still until they pause.
    expect(await replaceFast(page, { chart, renderer: 'webgl2', reuse, rowCount })).toMatchObject({ ...right, errors: 0 });
  });
}

test('a brush selects the rows that come last', async ({ page }) => {
  for (const rowCount of [20_000, 300_000]) {
    const { pictures, ...result } = await replaceFast(page, { also: 'brush', chart: 'parallel', rowCount });
    expect(result).toMatchObject({ ...right, errors: 0, selectedCount: result.versions % 16 < 8 ? rowCount : 0 });
    expect(pictures).toBeGreaterThan(3);
  }
});

for (const chart of ['points', 'bubble'] as const) {
  test(`webgl2 ${chart}: rows without a column do not stop the ones after them`, async ({ page }) => {
    const { pictures, ...result } = await replaceFast(page, { chart, interruption: 'missing column', renderer: 'webgl2' });
    expect(result).toMatchObject({ ...right, errors: 1 });
    expect(pictures).toBeGreaterThan(3);
  });
}

test('webgl2 bubble: a chart that goes while its rows are replaced has no errors', async ({ page }) => {
  const { errors, problems } = await replaceFast(page, { chart: 'bubble', interruption: 'dispose', renderer: 'webgl2' });
  expect({ errors, problems }).toEqual({ errors: 0, problems: [] });
});

for (const chart of ['points', 'heatmap', 'parallel'] as const) {
  test(`${chart}: a chart that goes while its rows are replaced leaves nothing behind`, async ({ page }) => {
    const { errors, leftMemory, problems } = await replaceFast(page, { chart, interruption: 'dispose' });
    expect({ errors, leftMemory, problems }).toEqual({ errors: 0, leftMemory: 0, problems: [] });
  });

  test(`${chart}: the latest rows come back with another device`, async ({ page }) => {
    const { pictures, ...result } = await replaceFast(page, { chart, interruption: 'lose device' });
    // The canvas has nothing left of a lost device.
    expect(result).toMatchObject({ ...right, blank: expect.any(Number), errors: 0 });
    expect(pictures).toBeGreaterThan(3);
  });
}

test('the picture stays when rows are wrong, and goes on with right ones', async ({ page }) => {
  const { pictures, ...result } = await replaceFast(page, { chart: 'points', interruption: 'wrong rows' });
  expect(result).toMatchObject({ ...right, errors: 1 });
  expect(pictures).toBeGreaterThan(3);
});

const open = (page: Page) => page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
const readPicture = async (page: Page): Promise<number[]> => {
  const data = (await page.screenshot()).toString('base64');
  return (await page.evaluate(async ({ data, fixture }) => (await import(fixture)).readFrames([data]), { data, fixture }))[0];
};

test('the pointer finds the values that waiting rows have by then', async ({ page }) => {
  await open(page);
  const { first, refilled } = await page.evaluate(async (fixture) => (await import(fixture)).hoverOverRefilled(), fixture);
  expect(first).toBeGreaterThan(0);
  expect(refilled).toEqual([first, null]);
});

for (const renderer of renderers) {
  test(`${renderer}: the pointer finds the rows that wait for the picture of others`, async ({ page }) => {
    await open(page);
    expect(await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).hoverOverWaiting(renderer), { fixture, renderer })).toEqual([[5], [9], [9]]);
    expect(await readPicture(page)).toEqual([9]);
  });
}

test('a heat map selects and finds whole cells also while rows wait for their picture', async ({ page }) => {
  await open(page);
  const { after, before, meanwhile } = await page.evaluate(async (fixture) => (await import(fixture)).askHeatmap(), fixture);
  expect(before).toEqual({ hovered: expect.any(Number), narrow: 0, wide: expect.any(Number) });
  expect(before.wide).toBeGreaterThan(0);
  expect(meanwhile).toEqual(Array(9).fill(before));
  expect(after).toEqual(before);
});

test('rows that come without a device replace copies and counts of the ones before', async ({ page }) => {
  await open(page);
  const { after, meanwhile } = await page.evaluate(async (fixture) => (await import(fixture)).countAfterLoss(), fixture);
  expect(after).toBe(100);
  expect([null, 100]).toContain(meanwhile);
});

test('a filter before the first picture of brushed rows does not stop the chart', async ({ page }) => {
  for (const rowCount of [20_000, 1_200_000]) {
    await open(page);
    const result = await page.evaluate(async ({ fixture, rowCount }) => (await import(fixture)).filterWhileSelecting(rowCount), { fixture, rowCount });
    expect(result).toEqual({ last: 'ready', selectedCount: rowCount / 2 });
    expect(await readPicture(page)).toEqual([9]);
  }
});

test('a lookup in rows that are replaced meanwhile finds nothing', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(async (fixture) => (await import(fixture)).inspectReplacedRows(), fixture)).toEqual({ before: true, overtaken: null });
});

test('lines whose rows are replaced in a hidden chart show up with it', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (message) => { if (message.type() !== 'debug' && message.type() !== 'info') problems.push(message.text()); });
  await open(page);
  const { smallest } = await page.evaluate(async (fixture) => (await import(fixture)).startHidden(), fixture);
  expect(smallest).toBeGreaterThan(0);
  expect(await readPicture(page)).toEqual([2]);
  expect(problems).toEqual([]);
});

for (const chart of ['bubble', 'heatmap'] as const) {
  test(`${chart}: counts of earlier rows do not outlive a lost device`, async ({ page }) => {
    await open(page);
    await page.evaluate(async ({ chart, fixture }) => (await import(fixture)).replaceAfterLoss(chart), { chart, fixture });
    expect(await readPicture(page)).toEqual([9]);
  });
}

for (const [chart, renderer, rowCount, failing] of [
  ['points', 'webgpu', 5_000, 'render'], ['heatmap', 'webgpu', 5_000, 'render'], ['bubble', 'webgpu', 5_000, 'render'], ['parallel', 'webgpu', 5_000, 'any'],
  ['points', 'webgl2', 5_000, 'render'], ['bubble', 'webgl2', 200_000, 'render'], ['bubble', 'webgl2', 200_000, 'buffer-upload'],
] as const) {
  test(`${renderer} ${chart}: pictures go on after a listener has failed with ${failing}`, async ({ page }) => {
    await open(page);
    const settings = { chart, failing, fixture, renderer, rowCount };
    expect(await page.evaluate(async ({ chart, failing, fixture, renderer, rowCount }) => (await import(fixture)).failInListener(chart, renderer, rowCount, failing), settings)).toBe(true);
    expect(await readPicture(page)).toEqual([9]);
  });
}

for (const renderer of renderers) {
  test(`${renderer}: points follow the bubbles of rows whose picture is in work`, async ({ page }) => {
    await open(page);
    expect(await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).switchToPoints(renderer), { fixture, renderer })).toBe(0);
    expect(await readPicture(page)).toEqual([9]);
  });
}

// Heat maps with WebGL2 often take a single frame, and need no copies then.
for (const [chart, renderer] of [['points', 'webgpu'], ['bubble', 'webgpu'], ['heatmap', 'webgpu'], ['points', 'webgl2'], ['bubble', 'webgl2']] as const) {
  test(`${renderer} ${chart}: copies of rows leave the memory once nothing waits any more`, async ({ page }) => {
    await open(page);
    expect(await page.evaluate(async ({ chart, fixture, renderer }) => (await import(fixture)).replaceWithCopies(chart, renderer), { chart, fixture, renderer })).toBeGreaterThan(0);
    // Timers that free graphics memory keep them for a few seconds.
    await expect.poll(async () => {
      await page.requestGC();
      return page.evaluate(async (fixture) => (await import(fixture)).countCopies(), fixture);
    }, { timeout: 10_000 }).toBe(0);
    expect(await readPicture(page)).toEqual([9]);
  });
}

for (const renderer of renderers) {
  test(`${renderer} bubble: a stream whose batches move all rows shows them without copies`, async ({ page }) => {
    await open(page);
    const { during, ...result } = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).streamDifferences(renderer), { fixture, renderer });
    expect(result).toEqual({ copies: 0, pointCount: 800_000 });
    expect(during).toBeGreaterThan(5);
  });
}

for (const renderer of renderers) {
  test(`${renderer} heatmap: arrays of X and Y that change places do not mix their values`, async ({ page }) => {
    await open(page);
    const { before, meanwhile } = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).swapWhileCounting(renderer), { fixture, renderer });
    expect(before).toEqual([expect.any(Number)]);
    expect(meanwhile).toEqual(before);
  });
}

for (const waitingCount of [0, 2]) test(`a hidden chart with WebGL2 copies no rows, and then shows the latest, with ${waitingCount} updates before`, async ({ page }) => {
  await open(page);
  expect(await page.evaluate(async ({ fixture, waitingCount }) => (await import(fixture)).refillHidden(waitingCount), { fixture, waitingCount })).toBe(0);
  expect(await readPicture(page)).toEqual([9]);
});

for (const renderer of renderers) for (const hasGetters of [false, true]) {
  test(`${renderer} bubble: rows that are filled again${hasGetters ? ' behind getters' : ''} and come back after others show their new values`, async ({ page }) => {
    await open(page);
    await page.evaluate(async ({ fixture, hasGetters, renderer }) => (await import(fixture)).returnToRows(renderer, hasGetters), { fixture, hasGetters, renderer });
    expect(await readPicture(page)).toEqual([9]);
  });
}

test('webgl2 bubble: columns from a class replace rows that wait', async ({ page }) => {
  await open(page);
  await page.evaluate(async (fixture) => (await import(fixture)).replaceWithClass(), fixture);
  expect(await readPicture(page)).toEqual([9]);
});

for (const changes of ['selection', 'spec']) test(`a ${changes} that is changed in place and comes back after another one counts anew`, async ({ page }) => {
  await open(page);
  // The rows wait, or are on their way to the graphics card.
  for (const taskCount of [0, 1, 2, 4]) {
    expect(await page.evaluate(async ({ changes, fixture, taskCount }) => (await import(fixture)).refillSelection(taskCount, changes), { changes, fixture, taskCount })).toEqual([false, true]);
  }
});

for (const renderer of renderers) {
  test(`${renderer} bubble: a selection that is filled again counts when the plots before come back with it`, async ({ page }) => {
    await open(page);
    expect(await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).returnToSelection(renderer), { fixture, renderer })).toEqual({ isOther: true, isRight: true });
  });
}

test('webgl2 heatmap: a selection that is filled again while its rows wait counts anew', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(async (fixture) => (await import(fixture)).refillWaitingSelection(), fixture)).toEqual({ after: true, before: false, isWaiting: true, shown: true });
});

for (const hasOther of [false, true]) test(`a selection that is filled again while its rows are counted does not stop or mix them${hasOther ? ', also after another one' : ''}`, async ({ page }) => {
  await open(page);
  for (const taskCount of [0, 3, 6, 10, 15]) {
    expect(await page.evaluate(async ({ fixture, hasOther, taskCount }) => (await import(fixture)).refillSelectionInWork(taskCount, hasOther), { fixture, hasOther, taskCount })).toEqual(['0,1500000']);
  }
});

for (const renderer of renderers) {
  test(`${renderer} heatmap: plots that come back with another column count anew`, async ({ page }) => {
    await open(page);
    expect(await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).returnToPlots(renderer), { fixture, renderer })).toEqual(['b', 'c', 'c']);
  });
}

test('webgl2 bubble: a chart that a failing listener has removed wants no other frame', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(async (fixture) => (await import(fixture)).disposeInListener('webgl2'), fixture)).toEqual({ frames: 0, isDisposed: true });
});

test('a sample of the next bubbles does not replace a complete picture', async ({ page }) => {
  await open(page);
  const { pictures, previews } = await page.evaluate(async (fixture) => (await import(fixture)).countBubblePreviews(), fixture);
  expect(pictures).toBeGreaterThan(0);
  expect(previews).toBe(0);
});

test('lookups before the first picture know the latest filter, and hovered lines wait for it', async ({ page }) => {
  await open(page);
  expect(await page.evaluate(async (fixture) => (await import(fixture)).askBeforePicture(), fixture)).toEqual({ found: [null, null], hovered: null, hoveredLater: true });
});

test('a device that comes late does not take the canvas from the next one', async ({ page }) => {
  await open(page);
  await page.evaluate(async (fixture) => (await import(fixture)).overtakeDevice(), fixture);
  expect(await readPicture(page)).toEqual([9]);
  expect(await page.evaluate(async (fixture) => (await import(fixture)).dispose(), fixture)).toBe(0);
});
