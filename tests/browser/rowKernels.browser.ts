import { createHistogramPlot } from '../../packages/m-charts/src/plots/index.ts';
import {
  createLineCounter, createNumberCounter, createRowCounter, createRowPacker, createRowPainter, createRowRunner, KERNEL_ROWS, writeRows, type LineCounter, type LineCounting,
  type RowCounting, type RowKernel, type RowPacker, type RowPaint, type RowWriting,
} from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { createRowGrouper } from '../../packages/m-charts/src/plot-engine/core/rowGroups.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

/** Other threads look through long columns before the chart starts, and see later changes of them. */
export async function startLongHistogram(renderer: 'webgl2' | 'webgpu') {
  const rowCount = 2 ** 25 + 5;
  const columns = { bytes: new Uint8Array(new SharedArrayBuffer(rowCount)), floats: new Float32Array(new SharedArrayBuffer(rowCount * 4)) };
  for (let row = 0; row < rowCount; row += 1) columns.bytes[row] = Math.imul(row, 0x9e3779b1) >>> 26;
  columns.floats.set(columns.bytes);
  const parameters = Object.keys(columns).map((key) => ({ key, kind: 'numeric' as const, label: key }));
  const host = document.createElement('div');
  host.style.cssText = 'width:900px;height:600px';
  document.body.append(host);
  const options = (first: number) => {
    columns.bytes[0] = first;
    columns.floats[0] = first;
    return {
      columns: { ids: { length: rowCount } as readonly string[], valuesByParameter: { ...columns } }, renderer,
      spec: { mode: 'histogram' as const, parameters, subplots: parameters.map(({ key, label }) => ({ id: key, label, parameterKey: key })) },
    };
  };
  const results = [];
  for (const first of [0, 255]) {
    const plot = await createHistogramPlot(host, options(first));
    const { aggregation } = plot.commands.getStateSnapshot();
    results.push({
      counts: aggregation.subplots.map(({ bins }) => bins.reduce((sum, { totalCount }) => sum + totalCount, 0)),
      maxima: aggregation.subplots.map(({ domain }) => domain?.max),
    });
    plot.dispose();
  }
  host.remove();
  return { results, rowCount };
}

/**
 * Runs kernels over the same rows in shared and in ordinary memory. Only the
 * shared ones can use all cores.
 */
export async function compareThreads(rowCount: number, rounds = 5) {
  const words = Math.ceil(rowCount / 32);
  const create = (buffer: (bytes: number) => ArrayBufferLike) => {
    const x = new Float32Array(buffer(rowCount * 4));
    const y = new Float64Array(buffer(rowCount * 8));
    const codes = new Uint8Array(buffer(rowCount));
    for (let row = 0; row < rowCount; row += 1) {
      x[row] = Math.imul(row, 0x9e3779b1) >>> 8;
      y[row] = Math.imul(row, 0x85ebca6b) >>> 7;
      codes[row] = Math.imul(row, 0x27d4eb2f) >>> 27;
    }
    x[5] = NaN;
    const colors = new Uint32Array(buffer(rowCount * 4));
    for (let row = 0; row < rowCount; row += 1) colors[row] = Math.imul(row, 0x9e3779b1);
    return { codes, colors, x, y };
  };
  const plain = create((bytes) => new ArrayBuffer(bytes));
  const shared = create((bytes) => new SharedArrayBuffer(bytes));
  const mask = Uint32Array.from({ length: words }, (_, word) => Math.imul(word + 1, 0x9e3779b1));
  if (rowCount % 32 > 0) mask[words - 1]! &= 2 ** (rowCount % 32) - 1;
  const kernels: Record<string, (columns: typeof plain) => RowKernel> = {
    combined: ({ codes, x, y }) => ({ args: [
      { arg: { mask, op: 'mask' }, op: 'measure', values: x },
      { args: [{ marks: Uint8Array.from({ length: 256 }, (_, code) => code % 3 & 1), op: 'codes', values: codes }, { max: 9e6, min: 0, op: 'range', values: y }], op: 'or' },
    ], op: 'and' }),
    range: ({ x }) => ({ max: 9e6, min: 1e5, op: 'range', values: x }),
  };
  const paints = ({ codes, x }: typeof plain): RowPaint[] => [
    { op: 'ramp', ramp: { isClamped: true, span: 1.6e7, start: 0, to: { colors: [0x102030ff, 0xffee00ff] } }, rows: { op: 'all' }, values: x },
    { op: 'codes', palette: new Uint32Array(256).fill(0x123456ff), rows: { max: 5e6, min: 0, op: 'range', values: x }, values: codes },
  ];
  const time = (run: () => void) => {
    let best = Infinity;
    for (let round = 0; round < rounds; round += 1) {
      const startedAt = performance.now();
      run();
      best = Math.min(best, performance.now() - startedAt);
    }
    return Number(best.toFixed(2));
  };
  const isSame = (left: Int32Array | Uint32Array, right: Int32Array | Uint32Array) => left.every((value, index) => value === right[index]);

  // The first job with shared columns starts the workers.
  createRowRunner(kernels.range!(shared))!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const result: Record<string, { isSame: boolean; oneThreadMs: number; threadsMs: number }> = {};
  for (const [name, create] of Object.entries(kernels)) {
    const [one, all] = [new Uint32Array(words), new Uint32Array(words)];
    const [oneRunner, allRunner] = [createRowRunner(create(plain))!, createRowRunner(create(shared))!];
    // From a later row on, too.
    oneRunner.run(KERNEL_ROWS, rowCount, one);
    allRunner.run(KERNEL_ROWS, rowCount, all);
    const isPart = isSame(one, all);
    const [oneResult, allResult] = [oneRunner.run(0, rowCount, one), allRunner.run(0, rowCount, all)];
    result[name] = {
      isSame: isPart && isSame(one, all) && JSON.stringify(oneResult) === JSON.stringify(allResult),
      oneThreadMs: time(() => oneRunner.run(0, rowCount, one)), threadsMs: time(() => allRunner.run(0, rowCount, all)),
    };
  }
  const [one, all] = [new Uint32Array(rowCount), new Uint32Array(rowCount)];
  const [onePainter, allPainter] = [createRowPainter({ base: 1, paints: paints(plain) })!, createRowPainter({ base: 1, paints: paints(shared) })!];
  result.paint = {
    isSame: true,
    oneThreadMs: time(() => onePainter.paint(0, rowCount, one)), threadsMs: time(() => allPainter.paint(0, rowCount, all)),
  };
  result.paint.isSame = isSame(one, all);
  const [onePacker, allPacker] = [plain, shared].map(({ y }) => createRowPacker({ offset: 0.5, origin: 0, scale: 1e-3, values: y })!) as [RowPacker, RowPacker];
  result.pack = {
    isSame: onePacker.pack(0, rowCount, one) === allPacker.pack(0, rowCount, all) && isSame(one, all),
    oneThreadMs: time(() => onePacker.pack(0, rowCount, one)), threadsMs: time(() => allPacker.pack(0, rowCount, all)),
  };
  const [oneCounter, allCounter] = [createLineCounter()!, createLineCounter()!];
  const side = 700;
  for (const name of ['lines', 'coloredLines', 'paintedLines'] as const) {
    const lines = (columns: typeof plain): LineCounting => ({
      a: { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: 4e-5, values: columns.x },
      b: { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: 2e-5, values: columns.y },
      ...(name === 'lines' ? {} : { colors: { shift: 0, values: name === 'coloredLines' ? columns.colors : { base: 1, paints: paints(columns) } } }), rows: { mask, op: 'mask' }, width: side,
    });
    const count = (counter: LineCounter, columns: typeof plain) => {
      const table = counter.clear(side * side * (name === 'lines' ? 1 : 4))!;
      const add = counter.prepare(lines(columns))!;
      add(0, KERNEL_ROWS);
      add(KERNEL_ROWS, rowCount);
      return table;
    };
    result[name] = {
      isSame: isSame(count(oneCounter, plain), count(allCounter, shared)),
      oneThreadMs: time(() => count(oneCounter, plain)), threadsMs: time(() => count(allCounter, shared)),
    };
  }

  const count = ({ codes, x, y }: typeof plain): RowCounting => ({
    cells: { starts: Float64Array.from({ length: 65 }, (_, cell) => cell * 2 ** 18), values: x },
    classes: { base: 0, count: 256, paints: [{ op: 'codes', palette: Uint32Array.from({ length: 256 }, (_, code) => code), rows: { op: 'all' }, values: codes }] },
    marked: { max: 5e6, min: 0, op: 'range', values: y }, rows: { mask, op: 'mask' },
  });
  const [oneRowCounter, allRowCounter] = [createRowCounter(count(plain))!, createRowCounter(count(shared))!];
  const toText = ({ counts, firstRows, firstValues, marked }: ReturnType<typeof oneRowCounter.count>) => JSON.stringify([counts, firstRows, firstValues, marked]);
  result.count = {
    isSame: toText(oneRowCounter.count(0, rowCount)) === toText(allRowCounter.count(0, rowCount)),
    oneThreadMs: time(() => oneRowCounter.count(0, rowCount)), threadsMs: time(() => allRowCounter.count(0, rowCount)),
  };

  // The page does not wait for these.
  const { codes } = shared;
  const [later, measured, tallied] = await Promise.all([
    createNumberCounter({ counted: codes, rows: { mask, op: 'mask' } })!.countLater(0, rowCount),
    createRowRunner(kernels.combined!(shared))!.runLater(0, rowCount), allRowCounter.countLater(0, rowCount),
  ]);
  const byNumber = (values: Uint8Array) => createNumberCounter({ counted: values, rows: { mask, op: 'mask' } })!;
  result.later = {
    isSame: later !== null && tallied !== null && isSame(later, byNumber(plain.codes).count(0, rowCount)) && toText(tallied) === toText(oneRowCounter.count(0, rowCount)) &&
      JSON.stringify(measured) === JSON.stringify(createRowRunner(kernels.combined!(plain))!.run(0, rowCount)),
    oneThreadMs: time(() => byNumber(plain.codes).count(0, rowCount)), threadsMs: time(() => byNumber(codes).count(0, rowCount)),
  };
  result.later.isSame &&= await byNumber(plain.codes).countLater(0, rowCount) === null;

  // Thousands of colors in each cell. More rows can follow, also after a count on this thread.
  const group = ({ colors, x }: typeof plain) => {
    const starts = Float64Array.from({ length: 9 }, (_, cell) => cell * 2 ** 21);
    return createRowGrouper({ cells: { starts, values: x }, colors: { base: colors, paints: [] }, rows: { mask, op: 'mask' } }, [[1], [2, 3], [4], [5], [6], [7], [8]])!;
  };
  const half = KERNEL_ROWS * 40;
  const oneGrouper = group(plain);
  const startedAt = performance.now();
  const grouped = runNow(oneGrouper.group([[0, rowCount]])).lists;
  const oneThreadMs = performance.now() - startedAt;
  const threaded = (await group(shared).groupLater(0, rowCount))!.lists;
  const threadsMs = performance.now() - startedAt - oneThreadMs;
  const followed = (await group(shared).groupLater(half, rowCount, runNow(oneGrouper.group([[0, half]])).parts))!.lists;
  result.groups = {
    isSame: grouped.length === 7 && grouped.every((list, index) => list.length > 6 * 10_000 &&
      [threaded, followed].every((lists) => lists[index]!.length === list.length && isSame(list, lists[index]!))),
    oneThreadMs, threadsMs,
  };

  const calculate = ({ x, y }: typeof plain): RowWriting => ({
    number: { numbers: [{ op: 'column', values: x }, { op: 'column', values: y }], op: 'divide' }, rows: { mask, op: 'mask' },
  });
  const [oneNumbers, allNumbers] = [new Float64Array(rowCount), new Float64Array(new SharedArrayBuffer(rowCount * 8))];
  const times = {
    oneThreadMs: time(() => writeRows(calculate(plain), rowCount, oneNumbers)), threadsMs: time(() => writeRows(calculate(shared), rowCount, allNumbers)),
  };
  const [oneCodes, allCodes] = [new Uint8Array(rowCount), new Uint8Array(rowCount)];
  const encode = ({ codes }: typeof plain): RowWriting => ({ codes: Uint8Array, number: { op: 'column', values: codes }, rows: { op: 'all' } });
  const counts = [writeRows(encode(plain), rowCount, oneCodes)!.count, writeRows(encode(shared), rowCount, allCodes)!.count];
  result.numbers = {
    isSame: oneNumbers.every((value, row) => Object.is(value, allNumbers[row])) && counts.every((count) => count === rowCount) &&
      oneCodes.every((code, row) => code === allCodes[row] && code === plain.codes[row]),
    ...times,
  };
  return result;
}
