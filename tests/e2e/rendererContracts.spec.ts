import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const fixture = `/@fs${resolve('tests/browser/rendererContracts.browser.ts')}`;
const hardware = process.env.M_CHARTS_ENABLE_WEBGPU_E2E === '1';
const charts = ['scatter', 'line', 'map', 'histogram', 'parallel'] as const;
/** Lines need no aggregation. */
const aggregatedCharts = ['scatter', 'histogram', 'parallel'] as const;
const errors = new WeakMap<Page, string[]>();

test.beforeEach(async ({ page }) => {
  const messages: string[] = [];
  errors.set(page, messages);
  page.on('pageerror', (error) => messages.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' || /INVALID_OPERATION|INVALID_VALUE|GPUValidationError|Invalid CommandBuffer/.test(message.text())) messages.push(message.text());
  });
  await page.goto(`/@fs${resolve('tests/browser/plots.html')}`);
});
test.afterEach(async ({ page }) => {
  await expect(page.locator('#host > *')).toHaveCount(0);
  expect(errors.get(page)).toEqual([]);
});

for (const chart of charts) {
  test(`${chart} automatic startup cleans a failed WebGPU mount, explicit choices are strict`, async ({ page }) => {
    const result = await page.evaluate(async ({ fixture, chart }) => {
      const { startup } = await import(fixture);
      let requests = 0;
      const host = document.querySelector('#host')!;
      host.className = 'untouched';
      Object.defineProperty(navigator, 'gpu', { configurable: true, value: {
        async requestAdapter() { requests++; return null; },
      } });
      const gl = await startup(chart, 'webgl2');
      const skippedGpu = requests === 0;
      const fallback = await startup(chart);
      const explicit = await startup(chart, 'webgpu').then(() => '', (error: Error) => error.message);
      Object.defineProperty(navigator, 'gpu', { value: undefined });
      const missing = await startup(chart);
      return { gl, skippedGpu, fallback, explicit, missing, requests, restored: host.className };
    }, { fixture, chart });
    const direct = { renderer: 'webgl2', state: 'ready', canvases: chart === 'parallel' ? 2 : 1 };
    expect(result.gl).toMatchObject(direct);
    expect(result.skippedGpu).toBe(true);
    expect(result.requests).toBe(2);
    expect(result.fallback).toMatchObject({ ...direct, fallbackReason: expect.stringMatching(/adapter/i) });
    expect(result.explicit).toMatch(/adapter/i);
    expect(result.missing).toMatchObject({ ...direct, fallbackReason: expect.stringMatching(/unavailable/i) });
    expect(result.restored).toBe('untouched');
  });

  test(`${chart} defaults to hardware WebGPU when available`, async ({ page }) => {
    test.skip(!hardware);
    const result = await page.evaluate(async ({ fixture, chart }) => (await import(fixture)).startup(chart), { fixture, chart });
    expect(result).toMatchObject({ renderer: 'webgpu', state: 'ready' });
  });

  test(`${chart} draws again after each lost graphics card, and stops when that never works`, async ({ page }) => {
    test.skip(!hardware);
    const lose = (when: string) => page.evaluate(async ({ fixture, chart, when }) => (await import(fixture)).loseDevices(chart, when), { fixture, chart, when });
    expect(await lose('afterPicture')).toEqual({ events: Array.from({ length: 5 }, () => ['lost', 'restored']).flat(), state: 'ready' });
    const error = 'The graphics card was lost several times before the chart was drawn. Its memory may not be enough.';
    expect(await lose('atStart')).toEqual({ events: ['lost', 'lost', 'lost', 'lost', error], state: 'error' });
    // Scatter plots draw soon after they report that the graphics card is back.
    const { events, state } = await lose('atPicture');
    expect(events.filter((event: string) => event !== 'restored')).toEqual(['lost', 'lost', 'lost', 'lost', error]);
    expect(state).toBe('error');
  });

  for (const renderer of ['webgl2', 'webgpu', 'auto'] as const) {
    test(`${chart} ${renderer} consumes one stream exactly once and preserves its first batch`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, chart, renderer }) => {
        if (renderer === 'auto') Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => null } });
        return (await import(fixture)).exerciseStream(chart, renderer);
      }, { fixture, chart, renderer });
      expect(result).toMatchObject({
        renderer: renderer === 'auto' ? 'webgl2' : renderer, reads: 2, closed: 1, complete: true,
        progress: [2, 4, 4], ids: ['zero', 'first', 'second', 'last'],
      });
      if (chart === 'parallel') expect(result.selected).toEqual([1, 2]);
      if (chart === 'scatter') expect(result.selectedPointCount).toBe(2);
      if (chart === 'scatter' && renderer !== 'webgpu') expect(result.colors).toEqual(Array(4).fill(0xff0000ff));
    });
  }
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  for (const backend of ['rust-wasm', 'typescript'] as const) {
    test(`${renderer} ${backend} restores parallel brush matches when a mask is removed`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).removeParallelMask(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual({ masked: [1], restored: [1, 2], repeated: [1, 2], backend });
    });

    test(`${renderer} ${backend} refreshes hover in a growing histogram bin`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).hoverGrowingBin(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual({ before: 2, after: 4, events: [2, 4], snapshot: 4 });
    });

    test(`${renderer} ${backend} refreshes histogram hover across zoom and filter edits`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).inspectHistogramWindow(renderer, backend), { fixture, renderer, backend });
      const events = [3, 2, 3, null, 2, null, 3, null];
      expect(result).toEqual({
        initial: 3, events, callbacks: events,
        clipped: { cleared: true, count: 2, snapshot: 2 },
        restored: { cleared: true, count: 3, snapshot: 3 },
        filtered: { cleared: true, eventCount: 3 },
        unfiltered: { cleared: true, eventCount: 5 },
        combined: { cleared: true, eventCount: 7 },
      });
    });

    test(`${renderer} ${backend} keeps rows inside and outside a large histogram bin`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).filterLargeBin(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual({
        status: 'pending', ids: [200_000, 1, 249_999], kept: [[0, 200_000], [50_000, 0]],
        selected: 200_000, all: 250_000,
        appended: [2, 250_000, 'available'], union: [250_000, 0, 249_999, true],
      });
    });

    test(`${renderer} ${backend} keeps brushed rows across zoom and histogram stream growth`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).selectStreamedBins(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual({
        queried: [0, 1], status: 'pending', lazy: 0, changes: 2, combined: [0, 1, 3],
        samples: ['zero', 'first', 'last'], available: true, current: [3, 2], highlighted: 3,
      });
    });

    test(`${renderer} ${backend} highlights exact deferred rows across zoom and rebinning`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).inspectPendingBins(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual({ visible: [1, 1, 1, 0, 1, 1, 1], changes: 4, deferred: 0, exported: [1] });
    });

    test(`${renderer} ${backend} refits inherited bin widths and samples sparse histogram IDs`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).inspectSharedBinWidth(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual({
        initial: [1.1, 1.1], combined: [4.4, 1.1], restored: [1.1, 1.1],
        indices: [10, 11, 12, 13], samples: ['first', 'last', 'second', 'zero'],
      });
    });

    test(`${renderer} ${backend} refreshes histogram membership, styles and masks on raw column replacement`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).inspectHistogramRefill(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual({
        remapped: [1, 0xff0000ff, 11, 'zero'], reversed: [1, 0xff0000ff, 10, 'last'],
        recolored: [1, 0x00ff00ff, 10, 'last'], hidden: 0,
      });
    });

    test(`${renderer} ${backend} retains sparse hover IDs across scatter modes`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const result = await page.evaluate(async ({ fixture, renderer, backend }) => (
        await import(fixture)
      ).inspectSparseAggregates(renderer, backend), { fixture, renderer, backend });
      expect(result).toEqual([
        ['alpha', 99, undefined, undefined],
        ['alpha', 99, 'bubble', ['alpha', 'beta']],
        ['alpha', 99, 'heatmap', ['alpha', 'beta']],
      ]);
    });
  }

  test(`${renderer} expands only observed scatter axes in a supplied viewport`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) => (
      await import(fixture)
    ).expandStaggeredAxes(renderer), { fixture, renderer });
    expect(result).toEqual({
      bounds: { x: { min: 94, max: 226 }, yByPlot: { y: { min: -501, max: -479 } } },
      viewport: { x: { min: 90, max: 226 }, yByPlot: { y: { min: -600, max: -400 } } },
    });
  });

  test(`${renderer} preserves category and nanosecond identities across record batches`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    for (const grow of [true, false]) {
      const result = await page.evaluate(async ({ fixture, renderer, grow }) => (
        await import(fixture)
      ).streamTypedRecords(renderer, grow), { fixture, renderer, grow });
      expect(result).toEqual({
        ids: ['0', '1', '2'], times: ['', '1717200000000000001', '1717200000000000002'],
        categories: ['North', 'South'], values: [0, 1, 0], selected: [1],
        bounds: { x: { min: -5e-8, max: 1.05e-6 }, yByPlot: { y: { min: -0.5, max: 1.5 } } },
      });
    }
  });

  test(`${renderer} fits single-record batches independently of timestamp magnitude`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const start = 1_700_000_000_000;
    const bounds = {
      x: { min: start - 0.1, max: start + 2.1 },
      yByPlot: { y: { min: start - 2.1, max: start + 0.1 } },
    };
    const range = { min: start - 5, max: start + 5 };
    for (const explicit of [false, true]) {
      const result = await page.evaluate(async ({ fixture, renderer, explicit }) => (
        await import(fixture)
      ).streamSingletonRecords(renderer, explicit), { fixture, renderer, explicit });
      expect(result).toEqual({ bounds, viewport: explicit ? { x: range, yByPlot: { y: range } } : bounds });
    }
    const constant = await page.evaluate(async ({ fixture, renderer }) => (
      await import(fixture)
    ).streamSingletonRecords(renderer, false, true), { fixture, renderer });
    const single = { min: start - 1.1, max: start + 1.1 };
    const temporary = { x: single, yByPlot: { y: single } };
    expect(constant).toEqual({ bounds: temporary, viewport: temporary });
  });

  test(`${renderer} recalculates X order when new columns reuse the same arrays`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    for (const mode of ['plain', 'mask', 'remount'] as const) {
      const result = await page.evaluate(async ({ fixture, renderer, mode }) => (
        await import(fixture)
      ).inspectReusedColumns(renderer, mode), { fixture, renderer, mode });
      expect.soft(result, mode).toEqual([[12, 'last'], [12, 'first'], [10, 'second']]);
    }
  });

  test(`${renderer} renders visibility masks and uploads refilled scatter coordinates`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const plot = await page.evaluateHandle(async ({ fixture, renderer }) => (
      await import(fixture)
    ).mountMaskedScatter(renderer), { fixture, renderer });
    const capture = () => page.locator('#host canvas').screenshot();
    try {
      const initial = await capture();
      await plot.evaluate((p) => p.move());
      // An update may rebuild the GPU buffers asynchronously.
      await expect.poll(async () => (await capture()).equals(initial)).toBe(false);
      const updated = await capture();
      await plot.evaluate((p) => p.remount(false));
      expect((await capture()).equals(updated)).toBe(true);
      await plot.evaluate((p) => p.remount(true));
      expect((await capture()).equals(updated)).toBe(false);
    } finally {
      await plot.evaluate((p) => p.dispose());
      await plot.dispose();
    }
  });

  test(`${renderer} draws the bars that a listener changed during the upload`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const drawn = await page.evaluate(async ({ fixture, renderer }) => (
      await import(fixture)
    ).redrawDuringUpload(renderer), { fixture, renderer });
    expect(drawn).toHaveLength(2);
    expect(drawn[1]).toBe(drawn[0]);
  });

  test(`${renderer} distinguishes external histogram bars from computed bins`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) => (
      await import(fixture)
    ).inspectBarComputation(renderer), { fixture, renderer });
    expect(result).toEqual({ initial: 'external', raw: 'rust-wasm', restored: 'external' });
  });

  test(`${renderer} selects rows arriving later in a reserved scatter buffer`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) => (
      await import(fixture)
    ).exerciseStream('scatter', renderer, 4), { fixture, renderer });
    expect(result.selectedPointCount).toBe(2);
    expect(result.selected).toEqual([0, 3]);
  });

  for (const mode of ['points', 'bubble', 'heatmap'] as const) {
    test(`${renderer} scatter ${mode} preserve spacing at epoch-scale coordinates`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const capture = async (shifted: boolean) => {
        const plot = await page.evaluateHandle(async ({ fixture, renderer, mode, shifted }) =>
          (await import(fixture)).mountShiftedScatter(renderer, mode, shifted), { fixture, renderer, mode, shifted });
        try {
          return await page.locator('#host canvas').screenshot();
        } finally {
          await plot.evaluate((instance) => instance.dispose());
          await plot.dispose();
        }
      };
      const expected = await capture(false);
      expect((await capture(true)).equals(expected)).toBe(true);
    });
  }

  test(`${renderer} highlights sparse scatter IDs and picks unordered coordinates`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const canvas = page.locator('#host canvas');
    const capture = async (sparse: boolean) => {
      const plot = await page.evaluateHandle(async ({ fixture, renderer, sparse }) =>
        (await import(fixture)).mountMappedScatter(renderer, sparse), { fixture, renderer, sparse });
      try {
        const before = await canvas.screenshot();
        const ids = await plot.evaluate((instance) => instance.select());
        const selected = await canvas.screenshot();
        const inspection = sparse ? await plot.evaluate((instance) => instance.inspect()) : null;
        return { before, ids, selected, inspection };
      } finally {
        await plot.evaluate((instance) => instance.dispose());
        await plot.dispose();
      }
    };
    const dense = await capture(false);
    const mapped = await capture(true);
    expect(dense.ids).toEqual([3]);
    expect(mapped.ids).toEqual([21]);
    expect(dense.before.equals(dense.selected)).toBe(false);
    expect(mapped.before.equals(dense.before)).toBe(true);
    expect(mapped.selected.equals(dense.selected)).toBe(true);
    expect(mapped.inspection).toEqual({ hit: 14, hover: 14, marker: true, programmatic: 21, selection: [14] });
  });

  for (const preference of ['rust-wasm', 'typescript', 'no-wasm'] as const) {
    const backend = preference === 'no-wasm' ? 'typescript' : preference;
    for (const chart of aggregatedCharts) {
      test(`${chart} ${renderer} ${preference} applies resident filters and interactions`, async ({ page }) => {
        test.skip(renderer === 'webgpu' && !hardware);
        const result = await page.evaluate(async ({ fixture, renderer, preference, chart }) => {
          if (preference === 'no-wasm') Object.defineProperty(globalThis, 'WebAssembly', { value: undefined });
          const backend = preference === 'no-wasm' ? 'auto' : preference;
          const api = await import(fixture);
          return api[{ scatter: 'exerciseScatter', parallel: 'exerciseParallel', histogram: 'exerciseHistogram' }[chart]](renderer, backend);
        }, { fixture, renderer, preference, chart });
        // Scatter plots count without WebAssembly, whatever was asked for.
        if (chart === 'scatter') expect(result).toEqual({
          backend: 'typescript', changes: [0.75], value: 0.75, changed: true, selection: [1, 2], total: 2,
        });
        if (chart === 'histogram') expect(result).toEqual({
          backend, initial: 4, filtered: 2, color: 0xff0000ff, hoverColor: 0xff0000ff, restored: 4, hover: null,
        });
        if (chart === 'parallel') expect(result).toEqual({
          backend, initial: [1, 2], moved: true, stale: null, overlap: [1, 2], selection: [1, 2],
          remaining: [], empty: null, cleared: true, restored: true, dimmedWithoutRedraw: true,
        });
      });
    }
  }
}

test('parallel webgl2 density applies resident filters and interactions', async ({ page }) => {
  const result = await page.evaluate(async (fixture) => (await import(fixture)).exerciseParallel('webgl2', 'typescript', 'density'), fixture);
  expect(result).toEqual({
    backend: 'typescript', initial: [1, 2], moved: true, stale: null, overlap: [1, 2], selection: [1, 2],
    remaining: [], empty: null, cleared: true, restored: true, dimmedWithoutRedraw: true,
  });
});

test('a new set of lines clears the hover, unless the update brings one', async ({ page }) => {
  expect(await page.evaluate(async (url) => (await import(url)).hoverAfterLineChanges(), fixture)).toEqual([0, null, 1, null]);
});

test('new data brings the hover again, or ends it', async ({ page }) => {
  expect(await page.evaluate(async (url) => (await import(url)).hoverAfterDataChanges(), fixture))
    .toEqual({ events: [[3], [2, 2], [2, 4], null], index: null });
});

test('a streamed row without a place on X does not stretch Y', async ({ page }) => {
  for (const encoded of [false, true]) for (const hasPoints of [false, true]) {
    expect(await page.evaluate(async ({ encoded, fixture, hasPoints }) =>
      (await import(fixture)).getLineStreamMaximum(encoded, hasPoints), { encoded, fixture, hasPoints })).toBeLessThan(4);
  }
});

test('WebGL2 shows previews throughout steady fixed-domain streams', async ({ page }) => {
  const result = await page.evaluate(async (url) => (await import(url)).liveWebglPreviews(), fixture);
  expect(result.previews.length).toBeGreaterThan(0);
  expect(result.finalCount).toBe(77);
});

for (const grow of [false, true]) {
  for (const renderer of ['webgl2', 'webgpu'] as const) {
    test(`${renderer} sets coordinate origins on first finite batch (grow=${grow})`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const capture = async (start: number, known: boolean, singleton = false) => {
        const plot = await page.evaluateHandle(async ({ fixture, renderer, grow, start, known, singleton }) => (
          await import(fixture)
        ).lateCoordinates(renderer, grow, start, known, singleton), { fixture, renderer, grow, start, known, singleton });
        try {
          const range = { min: start - 0.5, max: start + 10.5 };
          const expected = { x: range, yByPlot: { y: range } };
          expect(await plot.evaluate((p) => p.streaming.getBounds())).toMatchObject(expected);
          expect(await plot.evaluate((p) => p.commands.getStateSnapshot().viewport)).toMatchObject(expected);
          return await page.locator('#host canvas').screenshot();
        } finally {
          await plot.evaluate((p) => p.dispose());
          await plot.dispose();
        }
      };
      const reference = await capture(0, true);
      expect((await capture(1_700_000_000_000, true)).equals(reference)).toBe(true);
      expect((await capture(1_700_000_000_000, false)).equals(reference)).toBe(true);
      expect((await capture(1_700_000_000_000, false, true)).equals(reference)).toBe(true);
    });
  }

  test(`WebGL2 scatter appends only new rows between allocations (grow=${grow})`, async ({ page }) => {
    const result = await page.evaluate(async ({ fixture, grow }) =>
      (await import(fixture)).measureWebglStream(grow), { fixture, grow });
    expect(result.total).toBe(3_072);
    expect(result.equal).toBe(true);
    // 12 bytes per row: X, one Y series and the color. Equal sizes take none.
    // Geometric reallocation can revisit a prefix, but never once per batch.
    expect(result.uploaded).toBeGreaterThanOrEqual(12 * result.total);
    expect(result.uploaded).toBeLessThan(12 * result.total * (grow ? 3 : 1.1));
  });
}

test('startup abort and failed fallback release the host', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { plots } = await import(url);
    const controller = new AbortController();
    Object.defineProperty(navigator, 'gpu', { configurable: true, value: {
      requestAdapter: () => new Promise(() => controller.abort()),
    } });
    const aborted = await plots.scatter({ signal: controller.signal }).catch((error: Error) => error.name);
    Object.defineProperty(navigator, 'gpu', { value: undefined });
    const failures = await plots.histogram({ forceWebglUnavailable: true }).catch((error: AggregateError) => error.errors.length);
    return { aborted, failures };
  }, fixture);
  expect(result).toEqual({ aborted: 'AbortError', failures: 2 });
});

test('fixed WebGL2 factories keep TypeScript defaults, neutral factories opt into WASM', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    let instances = 0;
    WebAssembly.Instance = new Proxy(WebAssembly.Instance, {
      construct(target, args) {
        instances++;
        return Reflect.construct(target, args);
      },
    });
    const api = await import(url);
    const selection = api.exerciseLegacyDefaults();
    api.legacyScatterAggregation();
    const legacy = instances;
    const backends = [];
    for (const run of [api.exerciseScatter, api.exerciseHistogram, api.exerciseParallel]) {
      backends.push((await run('webgl2')).backend);
    }
    return { backends, legacy, selection };
  }, fixture);
  expect(result).toEqual({ backends: ['typescript', 'rust-wasm', 'rust-wasm'], legacy: 0, selection: [1, 2] });
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} scatter plots select the rows of the current view while they still count`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) => (await import(fixture)).selectWhileCounting(renderer), { fixture, renderer });
    expect(result).toEqual({
      bubbles: true, early: null, external: [0, 0, 0], filtered: { count: expect.any(Number), same: true }, hidden: true, zoomed: { count: expect.any(Number), same: true },
    });
    expect(result.filtered.count).toBeGreaterThan(400_000);
  });
}

test('disposing WebGL2 plots releases outstanding GPU timer queries', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { plots } = await import(url);
    const queries = new Set<WebGLQuery>();
    const proto = WebGL2RenderingContext.prototype;
    const { createQuery, deleteQuery } = proto;
    proto.createQuery = function () {
      const query = createQuery.call(this);
      if (query) queries.add(query);
      return query;
    };
    proto.deleteQuery = function (query) {
      if (query) queries.delete(query);
      deleteQuery.call(this, query);
    };
    let supported = false;
    let pending = 0;
    for (const chart of ['scatter', 'line', 'histogram'] as const) {
      const plot = await plots[chart]({ renderer: 'webgl2' });
      const gl = document.querySelector<HTMLCanvasElement>('#host canvas')!.getContext('webgl2')!;
      supported ||= !!gl.getExtension('EXT_disjoint_timer_query_webgl2');
      // Keep the context, so that getError still reports invalid cleanup.
      const getExtension = gl.getExtension.bind(gl) as (name: string) => unknown;
      Object.assign(gl, { getExtension: (name: string) => name === 'WEBGL_lose_context' ? null : getExtension(name) });
      plot.commands.render();
      pending += queries.size;
      plot.dispose();
      plot.dispose();
      if (gl.getError() !== gl.NO_ERROR) throw new Error('Invalid cleanup of GPU timer queries.');
    }
    return { pending, remaining: queries.size, supported };
  }, fixture);
  if (result.supported) expect(result.pending).toBeGreaterThan(0);
  expect(result.remaining).toBe(0);
});

test('disposed WebGL2 plots free their contexts, so that visible plots keep theirs', async ({ page }) => {
  // Browsers drop the oldest context beyond 16, or 8 on Android.
  const result = await page.evaluate(async ({ fixture, charts }) => {
    const { plots } = await import(fixture);
    const visible = await plots.scatter({ renderer: 'webgl2' });
    let contextEvents = 0;
    visible.on('contextlost', () => { contextEvents++; });
    const kept: boolean[] = [];
    for (const chart of charts) {
      for (let index = 0; index < 20; index++) {
        const plot = await plots[chart]({ renderer: 'webgl2' });
        plot.on('contextlost', () => { contextEvents++; });
        const contexts = [...plot.commands.getCanvas().parentElement!.querySelectorAll('canvas')]
          .filter((canvas) => canvas !== visible.commands.getCanvas()).map((canvas) => canvas.getContext('webgl2')!);
        plot.dispose();
        kept.push(...contexts.map((gl) => !gl.isContextLost()));
      }
    }
    await new Promise((done) => setTimeout(done, 50));
    const visibleLost = visible.commands.getCanvas().getContext('webgl2')!.isContextLost();
    visible.dispose();
    return { contextEvents, freed: kept.length, kept: kept.filter(Boolean).length, visibleLost };
  }, { fixture, charts });
  expect(result).toEqual({ contextEvents: 0, freed: 120, kept: 0, visibleLost: false });
});

test('legacy scatter retains its complete bubble colors and owned memberships across redraws', async ({ page }) => {
  const result = await page.evaluate(async (url) => (await import(url)).legacyScatterAggregation(), fixture);
  expect(result).toEqual({ colors: [0xffffeeee, 0xff123456, 0xffabcdef], members: [0, 1, 2, 3], counts: [1, 2, 1] });
});

test('failed WebGPU configuration releases the device before fallback', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    const { startup } = await import(url);
    const events: string[] = [];
    Object.defineProperty(navigator, 'gpu', { value: {
      getPreferredCanvasFormat: () => 'bgra8unorm',
      requestAdapter: async () => ({
        features: new Set(), limits: { maxBufferSize: 1e9, maxStorageBufferBindingSize: 1e9 },
        requestDevice: async () => ({ destroy: () => events.push('destroy') }),
      }),
    } });
    const create = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = new Proxy(create, {
      apply(target, canvas, args) {
        if (args[0] === 'webgpu') return { configure() { throw new Error('configure failed'); } };
        if (args[0] === 'webgl2') events.push('mount');
        return Reflect.apply(target, canvas, args);
      },
    });
    try {
      return { result: await startup('scatter'), events };
    } finally {
      HTMLCanvasElement.prototype.getContext = create;
    }
  }, fixture);
  expect(result.events.slice(0, 2)).toEqual(['destroy', 'mount']);
  expect(result.result).toMatchObject({ renderer: 'webgl2', fallbackReason: 'configure failed' });
});

for (const chart of charts) {
  test(`${chart} closes a stalled iterator once, before and after the first frame`, async ({ page }) => {
    const results = await page.evaluate(async ({ fixture, chart }) => {
      const { abortStream } = await import(fixture);
      return [await abortStream(chart, true), await abortStream(chart, false)];
    }, { fixture, chart });
    expect(results).toEqual([1, 2].map((reads) => ({ outcome: 'AbortError', reads, closed: 1 })));
  });
}

test('automatic fallback draws paged scatter styles exactly once and matches packed colors', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => null } });
    return (await import(url)).exerciseStylePages();
  }, fixture);
  expect(result).toEqual({ renderer: 'webgl2', same: true, reads: 1 });
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} releases stalled JSON readers on startup abort, stream abort and disposal`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) => {
      const { abortJsonReader } = await import(fixture);
      const results = [];
      for (const mode of ['startup', 'abort', 'dispose']) results.push(await abortJsonReader(renderer, mode));
      return results;
    }, { fixture, renderer });
    expect(result).toEqual(Array(3).fill({ outcome: 'AbortError', cancelled: 1, locked: false }));
  });

  test(`${renderer} startup abort closes a stalled scatter style source`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) =>
      (await import(fixture)).abortStylePages(renderer), { fixture, renderer });
    expect(result).toEqual({ result: 'AbortError', closed: 1 });
  });
}

test('invalid renderer is rejected before requesting an adapter or mounting a canvas', async ({ page }) => {
  const result = await page.evaluate(async (url) => {
    let requests = 0;
    Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => { requests++; return null; } } });
    const error = await (await import(url)).startup('scatter', 'canvas').catch((error: Error) => error.name);
    return { error, requests };
  }, fixture);
  expect(result).toEqual({ error: 'TypeError', requests: 0 });
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} appending parallel rows preserves zoom history and programmatic selection`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) =>
      (await import(fixture)).growParallelStream(renderer), { fixture, renderer });
    expect(result).toEqual({ rows: 4, selected: [1], lostSelection: false, current: 0.5, previous: 0.75 });
  });
}

test('neutral WebGL2 draws the same missing-value segments it picks with legacy buffers', async ({ page }) => {
  const result = await page.evaluate(async (url) => (await import(url)).inspectExpandedMissingValues(), fixture);
  expect(result).toEqual({ expanded: 0, drawn: 2, visible: true, sources: [0] });
});

test('WebGL2 parallel switches to hybrid density above the direct limit and keeps zoom, brushing and hover', async ({ page }) => {
  type Plot = {
    commands: {
      commitBrushIntervals(intervals: object): void;
      getStateSnapshot(): { selectedSourceIndices: Uint32Array };
      resolveInspectionAtPoint(query: object): Promise<{ recordIndex: number } | null> | null;
      setAxisViewports(viewports: object): void;
    };
    getDensityDiagnostics(): { densityVisible: boolean; lastAggregationPairCount: number; renderMode: string };
  };
  const mount = (options: { rows: number; clientView?: boolean; directSegmentLimit?: number; missingExtension?: string }) => page.evaluate(
    async ({ fixture, options }) => (await import(fixture)).mountDensityParallel('webgl2', options), { fixture, options });
  const dispose = () => page.evaluate(() => (window as unknown as { densityParallel: { dispose(): void } }).densityParallel.dispose());
  // 4 adjacent pairs: a 40,000-segment limit draws up to 10,000 rows directly.
  const below = await mount({ rows: 10_000, directSegmentLimit: 40_000 });
  expect(below.diagnostics).toMatchObject({ renderer: 'webgl2', renderMode: 'direct', densityVisible: false });
  await dispose();
  // Many phones cannot blend 32-bit floats, which the density does not need.
  const phone = await mount({ rows: 12_000, directSegmentLimit: 40_000, missingExtension: 'EXT_float_blend' });
  expect(phone.density).toMatchObject({ renderMode: 'hybrid', densityVisible: true });
  await dispose();
  // A context without float textures to draw to never fails to render: it draws directly.
  const fallback = await mount({ rows: 12_000, clientView: true, directSegmentLimit: 40_000, missingExtension: 'EXT_color_buffer_float' });
  expect(fallback.density).toMatchObject({ renderMode: 'direct', densityFallbackReason: expect.stringMatching(/EXT_color_buffer_float/) });
  // Hiding every row leaves an empty picture.
  await page.evaluate(async (fixture) => (await import(fixture)).hideDensityParallelRows(), fixture);
  const empty = await page.screenshot({ clip: fallback.box });
  expect(await page.evaluate(async ({ fixture, png }) => (await import(fixture)).comparePngs(png, png),
    { fixture, png: empty.toString('base64') })).toMatchObject({ painted: 0 });
  await dispose();

  const { box, diagnostics, density } = await mount({ rows: 12_000, directSegmentLimit: 40_000 });
  // One bin per row of pixels along the axis, which takes up 88% of the height, and three for other values.
  const binResolution = Math.round(box.height * 0.88);
  expect(diagnostics).toMatchObject({ renderer: 'webgl2', renderMode: 'hybrid', densityVisible: true, binCount: 4 * (binResolution + 3) ** 2 });
  expect(density).toMatchObject({ binResolution, directRecordCount: 10_000, representativeRecordCount: 12_000 });
  const before = await page.screenshot({ clip: box });
  // Zooming the first axis re-aggregates only the pair next to it.
  await page.evaluate(async (fixture) => {
    (window as unknown as { densityParallel: Plot }).densityParallel.commands.setAxisViewports({ a: { min: 30, max: 70 } });
    await (await import(fixture)).settleDensityParallel();
  }, fixture);
  expect(await page.evaluate(() => (window as unknown as { densityParallel: Plot }).densityParallel.getDensityDiagnostics()))
    .toMatchObject({ densityVisible: true, lastAggregationPairCount: 1 });
  expect((await page.screenshot({ clip: box })).equals(before)).toBe(false);
  // Brushing selects exact rows: every seventh row lies in the c = 20 cluster.
  await page.evaluate(async (fixture) => {
    (window as unknown as { densityParallel: Plot }).densityParallel.commands.commitBrushIntervals({ c: { min: 19, max: 25 } });
    await (await import(fixture)).settleDensityParallel();
  }, fixture);
  const selected = await page.evaluate(() => Array.from(
    (window as unknown as { densityParallel: Plot }).densityParallel.commands.getStateSnapshot().selectedSourceIndices));
  expect(selected).toHaveLength(1714);
  expect(selected.every((row) => row % 7 === 2)).toBe(true);
  const brushed = await page.screenshot({ clip: { x: box.x + box.width * 0.45, y: box.y, width: box.width * 0.1, height: box.height } });
  const pixels = await page.evaluate(async ({ fixture, png }) => (await import(fixture)).countDarkBlendPixels(png),
    { fixture, png: brushed.toString('base64') });
  expect(pixels.orange).toBeGreaterThan(50);
  // Hover still resolves exact records over the density.
  const hit = await page.evaluate(() => (window as unknown as { densityParallel: Plot }).densityParallel.commands
    .resolveInspectionAtPoint({ axisPosition: 0.5, normalizedValue: 0.5, maxDistancePx: 3, plotWidthPx: 800, plotHeightPx: 400 }));
  expect(hit?.recordIndex).toEqual(expect.any(Number));
  // A lost context has no density to report until it is restored.
  const lost = await page.evaluate(async () => {
    const plot = (window as unknown as { densityParallel: Plot & { commands: { getCanvas(): HTMLCanvasElement } } }).densityParallel;
    const extension = plot.commands.getCanvas().getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    const next = (type: string) => new Promise((done) => plot.commands.getCanvas().addEventListener(type, done, { once: true }));
    const frames = async () => { for (let i = 0; i < 4; i++) await new Promise((done) => requestAnimationFrame(done)); };
    const lose = next('webglcontextlost');
    extension.loseContext();
    await lose;
    await frames();
    const during = plot.getDensityDiagnostics().densityVisible;
    const restore = next('webglcontextrestored');
    extension.restoreContext();
    await restore;
    await frames();
    return { during, after: plot.getDensityDiagnostics().densityVisible };
  });
  expect(lost).toEqual({ during: false, after: true });
  await dispose();
});

test('WebGL2 parallel density matches the WebGPU density', async ({ page }) => {
  test.skip(!hardware);
  const shots: Buffer[] = [];
  for (const renderer of ['webgl2', 'webgpu'] as const) {
    const { box } = await page.evaluate(async ({ fixture, renderer }) =>
      (await import(fixture)).mountDensityParallel(renderer, { rows: 60_000, renderMode: 'density', constantAxis: true }), { fixture, renderer });
    shots.push(await page.screenshot({ clip: box }));
    // Category 2 lies exactly on the upper bound of the zoomed axis.
    await page.evaluate(async (fixture) => {
      const { commands } = (window as unknown as { densityParallel: { commands: { setAxisViewports(viewports: object): void } } }).densityParallel;
      commands.setAxisViewports({ a: { min: 30, max: 70 }, e: { min: 0, max: 2 } });
      await (await import(fixture)).settleDensityParallel();
    }, fixture);
    shots.push(await page.screenshot({ clip: box }));
    await page.evaluate(async (fixture) => {
      (window as unknown as { densityParallel: { commands: { commitBrushIntervals(intervals: object): void } } })
        .densityParallel.commands.commitBrushIntervals({ c: { min: 19, max: 25 } });
      await (await import(fixture)).settleDensityParallel();
    }, fixture);
    shots.push(await page.screenshot({ clip: box }));
    // New buffers with reversed axes and a preselection rebuild every pair.
    expect(await page.evaluate(async (fixture) => (await import(fixture)).reorderDensityParallel(), fixture))
      .toMatchObject({ densityVisible: true, renderMode: 'density' });
    shots.push(await page.screenshot({ clip: box }));
    await page.evaluate(() => (window as unknown as { densityParallel: { dispose(): void } }).densityParallel.dispose());
  }
  expect(shots[3]!.equals(shots[0]!)).toBe(false);
  for (let index = 0; index < 4; index++) {
    const [first, second] = [shots[index]!, shots[index + 4]!];
    const difference = await page.evaluate(async ({ fixture, first, second }) => (await import(fixture)).comparePngs(first, second),
      { fixture, first: first.toString('base64'), second: second.toString('base64') });
    expect(difference.painted).toBeGreaterThan(0.1);
    expect(difference.mean).toBeLessThan(0.5);
    expect(difference.strong).toBeLessThan(0.001);
  }
});

test('WebGPU parallel shows no rows of a brush that is cleared at once or shortly after', async ({ page }) => {
  test.skip(!hardware);
  await page.evaluate(async (fixture) => { await (await import(fixture)).mountDensityParallel('webgpu', { rows: 60_000 }); }, fixture);
  for (const delayMs of [0, 20]) {
    const selected = await page.evaluate(async ({ delayMs, fixture }) => {
      const { densityParallel: plot } = window as unknown as { densityParallel: {
        commands: { clearBrushes(): void; commitBrushIntervals(intervals: object): void }; getWebgpuDiagnostics(): { selectedCount: number };
      } };
      plot.commands.commitBrushIntervals({ c: { min: 19, max: 25 } });
      if (delayMs > 0) await new Promise((done) => setTimeout(done, delayMs));
      const during = plot.getWebgpuDiagnostics().selectedCount;
      plot.commands.clearBrushes();
      await new Promise((done) => setTimeout(done, 200));
      await (await import(fixture)).settleDensityParallel();
      return { during, after: plot.getWebgpuDiagnostics().selectedCount };
    }, { delayMs, fixture });
    expect(selected.after).toBe(0);
    if (delayMs > 0) expect(selected.during).toBeGreaterThan(0);
  }
  await page.evaluate(() => (window as unknown as { densityParallel: { dispose(): void } }).densityParallel.dispose());
});

test('parallel density follows record colors that a client view adds and removes', async ({ page }) => {
  const shots: Record<string, Buffer[]> = {};
  for (const renderer of hardware ? ['webgl2', 'webgpu'] as const : ['webgl2'] as const) {
    const { box } = await page.evaluate(async ({ fixture, renderer }) =>
      (await import(fixture)).mountDensityParallel(renderer, { rows: 60_000, renderMode: 'density', clientView: true }), { fixture, renderer });
    const plain = await page.screenshot({ clip: box });
    await page.evaluate(async (fixture) => (await import(fixture)).styleDensityParallel(true), fixture);
    const styled = await page.screenshot({ clip: box });
    await page.evaluate(async (fixture) => (await import(fixture)).styleDensityParallel(false), fixture);
    const cleared = await page.screenshot({ clip: box });
    await page.evaluate(() => (window as unknown as { densityParallel: { dispose(): void } }).densityParallel.dispose());
    expect(cleared.equals(plain), `${renderer} returns to the theme color`).toBe(true);
    const colors = await page.evaluate(async ({ fixture, png }) => (await import(fixture)).countDensityColors(png),
      { fixture, png: styled.toString('base64') });
    expect(colors.blue).toBeGreaterThan(0.05);
    // They show where no opaque records are. Where both meet, the opaque ones have 25 times their weight.
    expect(colors.orange, `${renderer} keeps 4% opaque records visible`).toBeGreaterThan(0.005);
    expect(colors.green, `${renderer} ignores fully transparent records`).toBe(0);
    shots[renderer] = [plain, styled];
  }
  if (!hardware) return;
  for (let index = 0; index < 2; index++) {
    const difference = await page.evaluate(async ({ fixture, first, second }) => (await import(fixture)).comparePngs(first, second),
      { fixture, first: shots.webgl2![index]!.toString('base64'), second: shots.webgpu![index]!.toString('base64') });
    expect(difference.mean).toBeLessThan(0.5);
    expect(difference.strong).toBeLessThan(0.001);
  }
});

test('WebGL2 draws the last of many parallel rows like the first and zooms without uploads', async ({ page }) => {
  const result = await page.evaluate(async (url) => (await import(url)).checkParallelLastRow(), fixture);
  expect(result).toEqual({ identical: true, moved: true, highlighted: true, uploads: 0 });
});

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} scatter draws triangle glyphs pointing up`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { center } = await page.evaluate(async ({ fixture, renderer }) => {
      const mounted = await (await import(fixture)).mountTriangle(renderer);
      (window as unknown as { triangle: typeof mounted }).triangle = mounted;
      return { center: mounted.center };
    }, { fixture, renderer });
    const shot = await page.screenshot({ clip: { x: center.x - 45, y: center.y - 45, width: 90, height: 90 } });
    const halves = await page.evaluate(async ({ fixture, png }) => {
      (window as unknown as { triangle: { dispose(): void } }).triangle.dispose();
      return (await import(fixture)).countRedHalves(png);
    }, { fixture, png: shot.toString('base64') });
    // An up-pointing triangle has its tip on top and its wide base below.
    expect(halves.top + halves.bottom).toBeGreaterThan(20);
    expect(halves.bottom).toBeGreaterThan(halves.top * 1.5);
    // An unrotated glyph stands upright: its base is level.
    expect(halves.tilt).toBeLessThanOrEqual(1);
  });

  for (const deviceScaleFactor of [1, 2]) {
    test.describe(`device pixel ratio ${deviceScaleFactor}`, () => {
      test.use({ deviceScaleFactor });
      test(`${renderer} scatter draws a 24 px point at full size from columns and 8- and 12-byte styles`, async ({ page }) => {
        test.skip(renderer === 'webgpu' && !hardware);
        // Nine fillers make ten distinct sizes, more than WebGPU's eight size codes.
        const cases: { source: 'columns' | 8 | 12; fillers: number; growth?: number; pointSizeScale?: number; selected?: boolean }[] = [
          ...(['columns', 8, 12] as const).flatMap((source) => [0, 9].map((fillers) => ({ source, fillers }))),
          { source: 8, fillers: 9, pointSizeScale: 0.5 },
          { source: 12, fillers: 0, selected: true },
          { source: 'columns', fillers: 9, selected: true },
          { source: 'columns', fillers: 0, growth: 0, selected: true },
          { source: 'columns', fillers: 0, growth: 0.5, selected: true },
        ];
        for (const options of cases) {
          const { center } = await page.evaluate(async ({ fixture, renderer, options }) => {
            const mounted = await (await import(fixture)).mountSizedPoint(renderer, options.source, options);
            (window as unknown as { sized: typeof mounted }).sized = mounted;
            return { center: mounted.center };
          }, { fixture, renderer, options });
          const shot = await page.screenshot({
            clip: { x: center.x - 60, y: center.y - 60, width: 120, height: 120 }, scale: 'css',
          });
          const glyphs = await page.evaluate(async ({ fixture, png }) => {
            (window as unknown as { sized: { dispose(): void } }).sized.dispose();
            return (await import(fixture)).measureGlyphs(png);
          }, { fixture, png: shot.toString('base64') });
          const scale = options.pointSizeScale ?? 1;
          const label = JSON.stringify(options);
          if (options.selected) {
            // Selected glyphs grow 1.65x plus a 3 device-pixel outline, unless the theme sets another growth.
            const growth = options.growth ?? 1;
            const expected = 2 * (24 * (1 + 0.65 * growth) * scale + 3 * growth / deviceScaleFactor);
            expect(Math.abs(glyphs.selected.width - expected), `${label} selected width ${glyphs.selected.width}`).toBeLessThanOrEqual(2);
            expect(Math.abs(glyphs.selected.height - expected), `${label} selected height ${glyphs.selected.height}`).toBeLessThanOrEqual(2);
          } else {
            const expected = 2 * 24 * scale;
            expect(Math.abs(glyphs.red.width - expected), `${label} width ${glyphs.red.width}`).toBeLessThanOrEqual(2);
            expect(Math.abs(glyphs.red.height - expected), `${label} height ${glyphs.red.height}`).toBeLessThanOrEqual(2);
          }
        }
      });
    });
  }

  for (const scenario of ['clear-focus', 'no-navigator'] as const) {
    test(`${renderer} scatter draws points inside getLayout() plot rects (${scenario})`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const { box, focusedPlotId, plotRects } = await page.evaluate(async ({ fixture, renderer, scenario }) => {
        const mounted = await (await import(fixture)).mountLayoutScatter(renderer, scenario);
        (window as unknown as { layoutScatter: typeof mounted }).layoutScatter = mounted;
        return { box: mounted.box, focusedPlotId: mounted.focusedPlotId, plotRects: mounted.plotRects };
      }, { fixture, renderer, scenario });
      const shot = await page.screenshot({ clip: box });
      const points = await page.evaluate(async ({ fixture, png, plotRects }) => {
        (window as unknown as { layoutScatter: { dispose(): void } }).layoutScatter.dispose();
        return (await import(fixture)).locateRedPoints(png, plotRects);
      }, { fixture, png: shot.toString('base64'), plotRects });
      expect(focusedPlotId).toBeNull();
      expect(plotRects).toHaveLength(2);
      // Each plot's point sits at the center of the rect the engine reports.
      for (const [index, rect] of plotRects.entries()) {
        const point = points[index]!;
        expect(point.count, `red pixels in plot ${index}`).toBeGreaterThan(40);
        expect(Math.abs(point.x - (rect.x + rect.width / 2)), `x of plot ${index}`).toBeLessThan(2);
        expect(Math.abs(point.y - (rect.y + rect.height / 2)), `y of plot ${index}`).toBeLessThan(2);
      }
    });
  }

  test(`${renderer} histogram draws default-colored bars without a render call`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const { box } = await page.evaluate(async ({ fixture, renderer }) => {
      const mounted = await (await import(fixture)).mountUncoloredHistogram(renderer);
      (window as unknown as { uncolored: typeof mounted }).uncolored = mounted;
      return { box: mounted.box };
    }, { fixture, renderer });
    const shot = await page.screenshot({ clip: box });
    const bluePixels = await page.evaluate(async ({ fixture, png }) => {
      (window as unknown as { uncolored: { dispose(): void } }).uncolored.dispose();
      return (await import(fixture)).countDefaultBarPixels(png);
    }, { fixture, png: shot.toString('base64') });
    // Bars must use the theme's default blue, drawn without a host-triggered render.
    expect(bluePixels).toBeGreaterThan(500);
  });

  test(`${renderer} histogram redraws after update and setBinSizes without a render call`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    type Mounted = { dispose(): void; rebin(): Promise<void>; recolor(): Promise<void> };
    const { box } = await page.evaluate(async ({ fixture, renderer }) => {
      const mounted = await (await import(fixture)).mountUncoloredHistogram(renderer);
      (window as unknown as { uncolored: typeof mounted }).uncolored = mounted;
      return { box: mounted.box };
    }, { fixture, renderer });
    const blue = async () => {
      const png = (await page.screenshot({ clip: box })).toString('base64');
      return page.evaluate(async ({ fixture, png }) => (await import(fixture)).countDefaultBarPixels(png), { fixture, png });
    };
    expect(await blue()).toBeGreaterThan(500);
    const before = await page.screenshot({ clip: box });
    await page.evaluate(() => (window as unknown as { uncolored: Mounted }).uncolored.rebin());
    // The default axes redraw on layoutchange, so the bars must follow at once.
    expect((await page.screenshot({ clip: box })).equals(before)).toBe(false);
    await page.evaluate(() => (window as unknown as { uncolored: Mounted }).uncolored.recolor());
    expect(await blue()).toBeLessThan(50);
    await page.evaluate(() => (window as unknown as { uncolored: Mounted }).uncolored.dispose());
  });

  test(`${renderer} parallel draws brushed lines above unselected ones without dark hatching`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    for (const renderMode of ['direct', 'density', 'hybrid'] as const) {
      const { band, resolvedMode } = await page.evaluate(async ({ fixture, renderer, renderMode }) => {
        const mounted = await (await import(fixture)).mountBrushedParallel(renderer, renderMode);
        (window as unknown as { brushed: typeof mounted }).brushed = mounted;
        return { band: mounted.band, resolvedMode: mounted.renderMode };
      }, { fixture, renderer, renderMode });
      expect(resolvedMode).toBe(renderMode);
      const shot = await page.screenshot({ clip: band });
      const pixels = await page.evaluate(async ({ fixture, png }) => {
        (window as unknown as { brushed: { dispose(): void } }).brushed.dispose();
        return (await import(fixture)).countDarkBlendPixels(png);
      }, { fixture, png: shot.toString('base64') });
      // The region lies inside the selected bundle, and nothing dark may cover it.
      expect(pixels.orange, renderMode).toBeGreaterThan(pixels.total * 0.8);
      expect(pixels.dark, renderMode).toBeLessThan(pixels.total * 0.001);
    }
  });
}

for (const renderer of ['webgl2', 'webgpu'] as const) {
  test(`${renderer} line plot selects, hovers and filters across several lines`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const result = await page.evaluate(async ({ fixture, renderer }) =>
      (await import(fixture)).exerciseLine(renderer), { fixture, renderer });
    expect(result).toEqual({
      // The second line runs through the rectangle, the first one only with two rows.
      both: [1, 2, 3, 4, 5, 6], first: [2, 3],
      // The filter removes the hovered row, which ends the second hover.
      hovered: ['second', 'a', undefined, 'second', 'a', undefined], next: 7, requests: [[1, 1, 'wheel']], state: 'line',
      values: [['a', 'a', 6], ['Second', 'second', 2]],
    });
  });

  for (const look of ['opaque', 'transparent', 'gaps', 'area', 'selected'] as const) {
    test(`${renderer} prepares the same picture of many ${look} lines as with every segment`, async ({ page }) => {
      test.skip(renderer === 'webgpu' && !hardware);
      const shots: string[] = [];
      for (const isReference of [false, true]) {
        const plot = await page.evaluateHandle(async ({ fixture, renderer, look, isReference }) =>
          (await import(fixture)).mountManyLines(renderer, look, isReference), { fixture, renderer, look, isReference });
        shots.push((await page.locator('#host canvas').screenshot()).toString('base64'));
        await plot.evaluate((instance) => instance.dispose());
      }
      const difference = await page.evaluate(async ({ fixture, shots }) => (await import(fixture)).comparePngs(...shots), { fixture, shots });
      expect(difference.painted).toBeGreaterThan(0.2);
      // Wide lines have round ends. The selection gives them to every line of the reference, but not to those of a picture.
      // Without a GPU that changes three times as many pixels at the edges of the lines, each by about one sample of four.
      expect(difference.mean).toBeLessThan(look !== 'selected' ? 0.02 : hardware ? 1 : 2);
      expect(difference.strong).toBeLessThan(look === 'selected' ? 0.005 : 0.0002);
    });
  }

  test(`${renderer} line plot draws colors, gaps, dashes and areas where the data is`, async ({ page }) => {
    test.skip(renderer === 'webgpu' && !hardware);
    const canvas = page.locator('#host canvas');
    const capture = async (options: { selected?: number[]; [key: string]: unknown }, points: number[][] = [], offset = 0) => {
      const plot = await page.evaluateHandle(async ({ fixture, renderer, options: { selected, ...options }, offset }) =>
        (await import(fixture)).mountLine(renderer, {
          ...options, ...(selected && { selectedSourceIndices: Uint32Array.from(selected) }),
        }, offset), { fixture, renderer, options, offset });
      try {
        const rect = await plot.evaluate((instance) => instance.commands.getPlotRectAtPoint(400, 200));
        const png = await canvas.screenshot();
        const colors = await page.evaluate(async ({ png, points, rect }) => {
          const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
          context.drawImage(image, 0, 0);
          return points.map(([x, y]) => Array.from(context.getImageData(
            rect.xCssPx + rect.widthCssPx * x! / 10, rect.yCssPx + rect.heightCssPx * (1 - y! / 10), 1, 1,
          ).data.subarray(0, 3)));
        }, { png: png.toString('base64'), points, rect });
        return { colors, png };
      } finally {
        await plot.evaluate((instance) => instance.dispose());
        await plot.dispose();
      }
    };
    const near = (color: number[], expected: number[]) => expect(Math.max(...color.map((value, channel) =>
      Math.abs(value - expected[channel]!))), `${color} instead of ${expected}`).toBeLessThan(24);
    const spec = (line: object) => ({ spec: { plots: [{ id: 'p', label: 'P', lines: [{ yKey: 'b', color: [255, 0, 0, 255], width: 6, ...line }] }], xLabel: 'X' } });
    const background = [246, 249, 252];

    const solid = await capture(spec({}), [[5.5, 2], [5.5, 4]]);
    near(solid.colors[0]!, [255, 0, 0]);
    near(solid.colors[1]!, background);
    // Transparent segments do not add up where they meet.
    for (const color of (await capture(spec({ opacity: 0.5 }), [[5, 2], [5.5, 2]])).colors) near(color, [250, 124, 126]);
    const area = await capture({ ...spec({}), areaOpacity: 0.5, visualizationMode: 'area' }, [[5.5, 1], [5.5, 4]]);
    near(area.colors[0]!, [250, 124, 126]);
    near(area.colors[1]!, background);
    const dashed = await capture(spec({ dash: 'dashed' }), Array.from({ length: 300 }, (_, step) => [2 + step / 100, 2]));
    const share = dashed.colors.filter(([, green]) => green! < 128).length / dashed.colors.length;
    expect(share).toBeGreaterThan(0.55);
    expect(share).toBeLessThan(0.8);
    const selected = await capture({ ...spec({}), selected: [5, 6] }, [[5.5, 2]]);
    near(selected.colors[0]!, [255, 0, 0]);
    expect(selected.png.equals(solid.png)).toBe(false);

    // Timestamps keep the same pixels as small numbers.
    expect((await capture(spec({}), [], 1_700_000_000_000)).png.equals(solid.png)).toBe(true);
  });
}
