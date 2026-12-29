import { decodeClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { createTextColumns, findTexts, type TextPredicate } from '../../packages/m-charts/src/client-data-view/core/textColumn.ts';
import { createClientDataView, type ClientDataField, type ClientDataTransformation } from '../../packages/m-charts/src/client-data-view/index.ts';
import { createColumnSource } from '../../packages/m-charts/src/m-table/core/columns.ts';
import { countSelectedRows, createSelectionMarks, searchSelectionMarks } from '../../packages/m-charts/src/m-table/core/levels.ts';
import { filterOrder } from '../../packages/m-charts/src/m-table/core/rows.ts';
import { createSearchedOrder } from '../../packages/m-charts/src/m-table/core/search.ts';
import { getOrderedNumbers, sortRows, sortSomeRows } from '../../packages/m-charts/src/m-table/core/sort.ts';
import { countSeries, findLineRows, type LineRows } from '../../packages/m-charts/src/m-line/core/lineRows.ts';
import type { TableColumnKind } from '../../packages/m-charts/src/m-table/core/types.ts';
import { buildHistogramAggregation } from '../../packages/m-charts/src/m-histogram/core/aggregation.ts';
import type { HistogramColumns } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { createKernelOrder } from '../../packages/m-charts/src/m-map/core/kernelOrder.ts';
import type { PositionSource } from '../../packages/m-charts/src/m-map/core/mapKernels.ts';
import { encodePositions } from '../../packages/m-charts/src/m-map/core/positions.ts';
import type { SampledOrder } from '../../packages/m-charts/src/m-map/core/spatialOrder.ts';
import { cullPoints } from '../../packages/m-charts/src/m-map/core/pointCulling.ts';
import { createPointView } from '../../packages/m-charts/src/m-map/core/pointImages.ts';
import { MapScene, type MapPointPart } from '../../packages/m-charts/src/m-map/core/scene.ts';
import { resolveMapSpec } from '../../packages/m-charts/src/m-map/core/spec.ts';
import { createHistogramRowBins } from '../../packages/m-charts/src/m-histogram/core/linkTile.ts';
import { createAxisSteps, cutAxis } from '../../packages/m-charts/src/m-parallel/engine/linkAdapter.ts';
import { findBubblePlaces } from '../../packages/m-charts/src/m-scatter/core/bubblePlaces.ts';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.ts';
import { buildFastScatterWebgpuBubbleAggregation } from '../../packages/m-charts/src/m-scatter-webgpu/core/aggregation.ts';
import { createHistogramPlot } from '../../packages/m-charts/src/plots/index.ts';
import {
  countLinesAside, createLineCounter, createNumberCounter, createRowCounter, createRowPacker, createRowPainter, createRowRunner, encodeRows, KERNEL_ROWS, prepareRowKernels, writeRows, type LineCounter, type LineCounting,
  type KernelNumbers, type RowCounting, type RowKernel, type RowPacker, type RowPaint, type RowWriting,
} from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { countWorkers, hasThreads, isShared } from '../../packages/m-charts/src/plot-engine/core/rowKernelThreads.ts';
import { createRowGrouper, type GroupedRows } from '../../packages/m-charts/src/plot-engine/core/rowGroups.ts';
import { runNow, yieldToPage } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';
import { keepArrays, sortColumn, type SortNumbers } from '../../packages/m-charts/src/plot-engine/core/sortThreads.ts';

/** Other threads look through long columns before the chart starts, and see later changes of them. */
export async function startLongHistogram(renderer: 'webgl2' | 'webgpu') {
  const rowCount = 2 ** 25 + 5;
  const floats = new Float32Array(new SharedArrayBuffer(rowCount * 4));
  const columns = { bytes: new Uint8Array(new SharedArrayBuffer(rowCount)), floats, limited: new Float32Array(floats.buffer) };
  for (let row = 0; row < rowCount; row += 1) columns.bytes[row] = Math.imul(row, 0x9e3779b1) >>> 26;
  columns.floats.set(columns.bytes);
  const parameters = Object.keys(columns).map((key) => ({ key, kind: 'numeric' as const, label: key, ...(key === 'limited' && { domain: { max: 31, min: 0 } }) }));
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
  // Some blocks have no marked row at all.
  const mask = Uint32Array.from({ length: words }, (_, word) => word * 32 / KERNEL_ROWS % 5 >= 4 ? 0 : Math.imul(word + 1, 0x9e3779b1));
  if (rowCount % 32 > 0) mask[words - 1]! &= 2 ** (rowCount % 32) - 1;
  const kernels: Record<string, (columns: typeof plain) => RowKernel> = {
    combined: ({ codes, x, y }) => ({ args: [
      { arg: { mask, op: 'mask' }, op: 'measure', values: x },
      { args: [{ marks: Uint8Array.from({ length: 256 }, (_, code) => code % 3 & 1), op: 'codes', values: codes }, { max: 9e6, min: 0, op: 'range', values: y }], op: 'or' },
    ], op: 'and' }),
    range: ({ x }) => ({ max: 9e6, min: 1e5, op: 'range', values: x }),
    // They end in the middle of a block, after other blocks that filled the same place.
    shortColumn: ({ x }) => ({ max: 9e6, min: 1e5, op: 'range', values: x.subarray(0, rowCount - KERNEL_ROWS * 7.5) }),
    shortMask: ({ x }) => ({ args: [{ mask: mask.slice(0, words >> 1), op: 'mask' }, { max: 9e6, min: 1e5, op: 'range', values: x }], op: 'and' }),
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
  const lineKinds = ['lines', 'coloredLines', 'paintedLines'] as const;
  const createLines = (name: (typeof lineKinds)[number], columns: typeof plain): LineCounting => ({
    a: { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: 4e-5, values: columns.x },
    b: { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: 2e-5, values: columns.y },
    ...(name === 'lines' ? {} : { colors: { shift: 0, values: name === 'coloredLines' ? columns.colors : { base: 1, paints: paints(columns) } } }),
    rows: { mask, op: 'mask' }, width: side,
  });
  const counted = new Map<string, Int32Array>();
  const countLinesOf = (name: (typeof lineKinds)[number], counter: LineCounter, columns: typeof plain) => {
    const table = counter.clear(side * side, name === 'lines' ? 1 : 4);
    const add = counter.prepare(createLines(name, columns))!;
    add(0, KERNEL_ROWS);
    add(KERNEL_ROWS, rowCount);
    counter.finish();
    return table;
  };
  for (const name of lineKinds) {
    const count = (counter: LineCounter, columns: typeof plain) => countLinesOf(name, counter, columns);
    result[name] = {
      isSame: isSame(count(oneCounter, plain), count(allCounter, shared)),
      oneThreadMs: time(() => count(oneCounter, plain)), threadsMs: time(() => count(allCounter, shared)),
    };
    counted.set(name, count(oneCounter, plain).slice());
  }

  const [expected, tested] = [new Uint32Array(words), new Uint32Array(words)];
  createRowRunner(kernels.combined!(plain))!.run(0, rowCount, expected);
  const allRunner = createRowRunner(kernels.combined!(shared))!;
  onePainter.paint(0, rowCount, one);

  // The workers count these alone. The last ones share their colors, for all rows or for a part of them at a time.
  const painting = { base: 1, paints: paints(shared) };
  const out = new Uint32Array(new SharedArrayBuffer(rowCount * 4) as unknown as ArrayBuffer);
  for (const [title, names, paint, stageRows] of [
    ['aside', lineKinds], ['asideWithColors', ['paintedLines', 'lines', 'paintedLines'], { out, painting }],
    ['asideInStages', ['paintedLines', 'coloredLines', 'paintedLines'], { painting, rows: { mask, op: 'mask' } }, KERNEL_ROWS * 40],
  ] as const) {
    const countAside = () => countLinesAside(names.map((name) => {
      const lines = createLines(name, shared);
      return {
        length: side * side * (name === 'lines' ? 1 : 4),
        lines: name === 'paintedLines' ? { ...lines, colors: { shift: 0, values: painting } } : lines,
      };
    }), rowCount, paint, stageRows)!;
    // Some that still run when the next ones start.
    const cancelled = countAside();
    await new Promise((resolve) => setTimeout(resolve, 10));
    for (const table of cancelled) table.cancel();
    const startedAt = performance.now();
    const tables = countAside();
    // The page needs a test, colors and a table in the meantime. The workers go on with the others afterwards.
    let areJobsSame = true;
    for (let round = 0; tables.some(({ state }) => state === 'running'); round += 1) {
      if (round < 4) {
        allRunner.run(0, rowCount, tested);
        allPainter.paint(0, rowCount, all);
        areJobsSame &&= isSame(tested, expected) && isSame(all, one) && isSame(countLinesOf('coloredLines', allCounter, shared), counted.get('coloredLines')!);
      }
      await new Promise((resolve) => setTimeout(resolve));
    }
    result[title] = {
      isSame: areJobsSame && tables.every(({ state, table }, index) => state === 'done' && isSame(table, counted.get(names[index]!)!)),
      oneThreadMs: 0, threadsMs: Number((performance.now() - startedAt).toFixed(2)),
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

  // Thousands of colors in each cell of two columns, alone and in one pass. More rows can follow, also after a count on this thread.
  const group = ({ codes, colors, x }: Record<'codes' | 'x', KernelNumbers> & { readonly colors: Uint32Array }, names: string) => {
    const columns = {
      codes: { cells: { starts: Float64Array.of(0, 20, 40), values: codes }, lists: [[1], [2]] },
      x: { cells: { starts: Float64Array.from({ length: 9 }, (_, cell) => cell * 2 ** 21), values: x }, lists: [[1], [2, 3], [4], [5], [6], [7], [8]] },
    };
    return createRowGrouper({ colors: { base: colors, paints: [] }, rows: { mask, op: 'mask' } }, names.split(' ').map((name) => columns[name as 'codes' | 'x']))!;
  };
  const half = KERNEL_ROWS * 40;
  const readLists = (groups: readonly GroupedRows[]) => groups.flatMap(({ lists }) => lists);
  const startedAt = performance.now();
  const grouped = readLists(runNow(group(plain, 'x codes').group([[0, rowCount]])));
  const oneThreadMs = performance.now() - startedAt;
  const threaded = readLists((await group(shared, 'x codes').groupLater(0, rowCount))!);
  const threadsMs = performance.now() - startedAt - oneThreadMs;
  const known = runNow(group(plain, 'x codes').group([[0, half]])).map(({ parts }) => parts);
  const followed = [
    readLists((await group(shared, 'x codes').groupLater(half, rowCount, known))!),
    readLists((await Promise.all(['x', 'codes'].map((name, index) => group(shared, name).groupLater(half, rowCount, [known[index]!])))).flatMap((groups) => groups!)),
    readLists(runNow(group(plain, 'x codes').group([[half, rowCount]], (await group(shared, 'x codes').groupLater(0, half))!.map(({ parts }) => parts)))),
  ];
  // The page can need the other threads in between, and can stop a count that nobody needs any more.
  let isCounting = true;
  const { signal } = new AbortController();
  // A signal that lives as long as a chart does not keep the memory of a job.
  let listeners = 0;
  const [add, remove] = [signal.addEventListener.bind(signal), signal.removeEventListener.bind(signal)];
  Object.assign(signal, {
    addEventListener: (...args: Parameters<typeof add>) => { listeners += 1; add(...args); }, removeEventListener: (...args: Parameters<typeof remove>) => { listeners -= 1; remove(...args); },
  });
  const quiet = group(shared, 'x codes').groupLater(0, rowCount, undefined, signal).finally(() => { isCounting = false; });
  const markAll = (columns: typeof plain) => {
    const rows = new Uint32Array(Math.ceil(rowCount / 32));
    createRowRunner(kernels.combined!(columns))!.run(0, rowCount, rows);
    return rows;
  };
  const marked = markAll(plain);
  let isMarkedAlike = true;
  while (isCounting) {
    isMarkedAlike &&= isSame(markAll(shared), marked);
    await new Promise((resolve) => { setTimeout(resolve); });
  }
  followed.push(readLists((await quiet)!));
  isMarkedAlike &&= listeners === 0;
  const stop = new AbortController();
  const stopped = group(shared, 'x codes').groupLater(0, rowCount, undefined, stop.signal);
  setTimeout(() => { stop.abort(); }, 2);
  isMarkedAlike &&= await stopped === null && await group(shared, 'x codes').groupLater(0, rowCount, undefined, stop.signal) === null;
  // When most rows have the same color, threads share them. The other columns have wider numbers than the ones above.
  const mostly = {
    ...plain, codes: Uint16Array.from(plain.codes), colors: plain.colors.map((color, row) => row % 10 === 0 ? color : 7), x: Float64Array.from(plain.x),
  };
  const share = <T extends Float64Array | Uint16Array | Uint32Array>(values: T): T => {
    const copy = new (values.constructor as new (buffer: SharedArrayBuffer) => T)(new SharedArrayBuffer(values.byteLength));
    copy.set(values);
    return copy;
  };
  const mostlyShared = { ...shared, codes: share(mostly.codes), colors: share(mostly.colors), x: share(mostly.x) };
  const [oneColor, sharedColor] = [
    readLists(runNow(group(mostly, 'x codes').group([[0, rowCount]]))), readLists((await group(mostlyShared, 'x codes').groupLater(0, rowCount))!),
  ];
  isMarkedAlike &&= oneColor.length === 9 && oneColor.every((list, index) => list.length === sharedColor[index]!.length && isSame(list, sharedColor[index]!));
  const alone = ['x', 'codes'].flatMap((name) => readLists(runNow(group(plain, name).group([[0, rowCount]]))));
  result.groups = {
    isSame: isMarkedAlike && grouped.length === 9 && grouped.every((list, index) => list.length > 6 * 10_000 &&
      [alone, threaded, ...followed].every((lists) => lists[index]!.length === list.length && isSame(list, lists[index]!))),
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
  const palette = Uint32Array.from(new Set(plain.codes), (code) => code * 0x0101_0101);
  const colors = Array.from([ArrayBuffer, SharedArrayBuffer], (Memory) => new Uint32Array(new Memory(rowCount * 4) as ArrayBuffer));
  colors.forEach((values) => { for (let row = 0; row < rowCount; row += 1) values[row] = plain.codes[row]! * 0x0101_0101; });
  const encoded = colors.map((base) => {
    const out = new Uint8Array(rowCount);
    const time = performance.now();
    const end = encodeRows({ base, paints: [] }, palette, 0, rowCount, out);
    // The last color of the first block that has it is not known here.
    const early = encodeRows({ base, paints: [] }, palette.subarray(0, -1), 0, rowCount, new Uint8Array(rowCount));
    return { early, end, ms: performance.now() - time, out };
  });
  result.encoded = {
    isSame: encoded.every(({ early, end, out }) => end === rowCount && early === encoded[0]!.early && early !== null && early < rowCount && out.every((code, row) => palette[code] === colors[0]![row])),
    oneThreadMs: encoded[0]!.ms, threadsMs: encoded[1]!.ms,
  };
  result.numbers = {
    isSame: oneNumbers.every((value, row) => Object.is(value, allNumbers[row])) && counts.every((count) => count === rowCount) &&
      oneCodes.every((code, row) => code === allCodes[row] && code === plain.codes[row]),
    ...times,
  };
  return result;
}

/** Sorts the same numbers on all cores and with the sort of the browser. */
export async function compareSorts(rowCount: number) {
  const random = (row: number, seed: number) => Math.imul(row + 1, seed) >>> 0;
  const share = <T extends SortNumbers>(Type: new (buffer: SharedArrayBuffer) => T, length: number, value: (row: number) => bigint | number) => {
    const values = new Type(new SharedArrayBuffer(length * (Type as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT));
    for (let row = 0; row < length; row += 1) values[row] = value(row) as number;
    return values;
  };
  const numbers = (row: number) => random(row, 0x9e3779b1) / 7 - 3e8;
  const columns: Record<string, SortNumbers> = {
    // Nearly all of them share a key with others.
    close: share(Float64Array, rowCount, (row) => row % 1000 === 0 ? 1e300 : 1 + random(row, 0x85ebca6b) / 2 ** 50),
    codes: share(Uint8Array, rowCount, (row) => random(row, 0x27d4eb2f) >>> 27),
    equal: share(Float32Array, rowCount, () => 2.5),
    'equal and infinite': share(Float64Array, rowCount, (row) => row % 11 === 0 ? NaN : row % 13 === 0 ? Infinity : row % 17 === 0 ? -Infinity : 1e220),
    falling: share(Int32Array, rowCount, (row) => rowCount - row),
    float: share(Float32Array, rowCount, numbers),
    infinite: share(Float64Array, rowCount, (row) => row % 11 === 0 ? NaN : row % 13 === 0 ? Infinity : row % 17 === 0 ? -Infinity : numbers(row)),
    integers: share(Int32Array, rowCount, (row) => random(row, 0x9e3779b1)),
    // Doubles cannot tell the larger two apart as distances from the first row, which not every list has.
    edge: share(BigInt64Array, rowCount, (row) => row === 0 ? 0n : 2n ** 53n - 1n + BigInt(random(row, 0x9e3779b1) % 3)),
    // Doubles cannot tell many of these apart.
    long: share(BigInt64Array, rowCount, (row) => (row % 3 === 0 ? -9_223_372_036_854_775_808n : 9_223_372_036_000_000_000n) + BigInt(random(row, 0x9e3779b1) % 4000)),
    numbers: share(Float64Array, rowCount, numbers),
    small: share(Float64Array, rowCount, (row) => row % 2 === 0 ? 0 : numbers(row) * 1e-320),
    sorted: share(Float64Array, rowCount, (row) => row > rowCount - 9 ? NaN : row),
    times: share(BigInt64Array, rowCount, (row) => 1_766_000_000_000_000_000n + BigInt(random(row, 0x85ebca6b)) * 1_000_003n),
    unsigned: share(BigUint64Array, rowCount, (row) => BigInt(random(row, 0x27d4eb2f)) * BigInt(random(row, 0x9e3779b1))),
    whole: share(Uint32Array, rowCount, (row) => random(row, 0x85ebca6b) % 90_000),
    wide: share(Float64Array, rowCount, (row) => (random(row, 0x9e3779b1) / 2 ** 31 - 1) * 1.7e308),
  };
  createRowRunner({ max: 9e6, min: 1e5, op: 'range', values: columns.numbers as Float64Array })!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const some = share(Uint32Array, rowCount - 1000, (index) => index + (index % 2 === 0 ? 1 : -1) + 7) as Uint32Array;
  const result: Record<string, { isSame: boolean; ms: number }> = {};
  for (const [name, values] of Object.entries(columns)) for (const isDescending of [false, true]) for (const rows of [null, some]) {
    const compare = (left: number, right: number) => {
      const [a, b] = [values[left]!, values[right]!];
      return a === b ? 0 : Number.isNaN(a) ? Number.isNaN(b) ? 0 : 1 : Number.isNaN(b) ? -1 : a < b === isDescending ? 1 : -1;
    };
    const startedAt = performance.now();
    const sorted = runNow(sortColumn(values, { isDescending, rows }));
    const ms = Number((performance.now() - startedAt).toFixed(1));
    const own = rows ?? Uint32Array.from({ length: rowCount }, (_, row) => row);
    // Rows in order, those with equal numbers in their own one, and each row once.
    const place = new Uint32Array(rowCount).fill(0xffff_ffff);
    own.forEach((row, index) => { place[row] = index; });
    const order = sorted ?? own;
    let isSame = sorted !== undefined && order.length === own.length;
    for (let index = 0; index < order.length && isSame; index += 1) {
      if (place[order[index]!] === 0xffff_ffff) isSame = false;
      if (index > 0) {
        const difference = compare(order[index - 1]!, order[index]!);
        if (difference > 0 || difference === 0 && place[order[index - 1]!]! >= place[order[index]!]!) isSame = false;
      }
    }
    result[`${name}${isDescending ? ' descending' : ''}${rows ? ' some' : ''}`] = { isSame, ms };
  }
  return result;
}

/** Puts the rows of many lines in order on all cores and on one. */
export async function compareLineOrders(rowCount: number) {
  const random = (row: number) => Math.imul(row + 1, 0x9e3779b1) >>> 0;
  const partRows = 90_007;
  const parts = (row: number) => 13 - Math.floor(row / partRows);
  const inTurn = (row: number) => row % 700;
  const late = rowCount - 200;
  const tables: Record<string, readonly [x: (row: number) => number, series?: (row: number) => number]> = {
    'backwards at the end': [(row) => row === late ? 0 : row, parts],
    'in turn': [(row) => row >> 9, inTurn],
    'in turn without some positions': [(row) => row % 1009 === 0 ? NaN : row, inTurn],
    'no order': [(row) => random(row) >>> 8, inTurn],
    'no order and one line': [(row) => row % 4001 === 0 ? -Infinity : row % 4003 === 0 ? NaN : random(row) >>> 8],
    'one after the other': [(row) => row % partRows, parts],
    'one part too many': [(row) => row, (row) => row > late ? 13 : parts(row)],
    'some without a position': [(row) => row === late ? NaN : row, parts],
  };
  const create = (Memory: typeof ArrayBuffer, [readX, readSeries]: (typeof tables)[string]) => {
    const [x, series] = [new Float64Array(new Memory(rowCount * 8)), new Uint16Array(new Memory(rowCount * 2))];
    for (let row = 0; row < rowCount; row += 1) x[row] = readX(row);
    if (readSeries !== undefined) for (let row = 0; row < rowCount; row += 1) series[row] = readSeries(row);
    return { ids: [], x, y: {}, ...(readSeries && { series }) };
  };
  const SharedMemory = SharedArrayBuffer as unknown as typeof ArrayBuffer;
  createRowRunner({ max: 9e6, min: 1e5, op: 'range', values: new Float64Array(new SharedMemory(rowCount * 8)) })!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const toLines = ({ ends, order, starts, x }: LineRows) => Array.from(starts, (start, code) => {
    const own = { rows: order?.subarray(start, ends[code]) ?? Uint32Array.from({ length: ends[code]! - start }, (_, index) => start + index), x: (x as Float64Array).subarray(start, ends[code]) };
    return own;
  });
  const isSame = (left: ArrayLike<number>, right: ArrayLike<number>) => left.length === right.length && Array.prototype.every.call(left, (value, index) => value === right[index]);
  return Object.fromEntries(Object.entries(tables).map(([name, table]) => {
    const [one, all] = [ArrayBuffer, SharedMemory].map((Memory) => {
      const columns = create(Memory, table);
      const startedAt = performance.now();
      const rows = runNow(findLineRows(columns, countSeries(columns)));
      return { lines: toLines(rows), ms: Math.round(performance.now() - startedAt), order: rows.order };
    }) as [{ lines: ReturnType<typeof toLines>; ms: number; order: Uint32Array | null }, { lines: ReturnType<typeof toLines>; ms: number; order: Uint32Array | null }];
    return [name, {
      hasOrder: all.order !== null, isSame: one.lines.length === all.lines.length && one.lines.every((line, code) => isSame(line.rows, all.lines[code]!.rows) && isSame(line.x, all.lines[code]!.x)),
      isShared: all.order === null || isShared(all.order), oneThreadMs: one.ms, threadsMs: all.ms,
    }];
  }));
}

/** Marks of selected rows from counts on all cores, and from a list of all rows. */
export async function compareSelectionMarks(rowCount: number) {
  const random = (row: number, seed: number) => (Math.imul(row + 1, seed) >>> 0) / 2 ** 32;
  const values = {
    code: new Uint8Array(new SharedArrayBuffer(rowCount)), number: new Uint16Array(new SharedArrayBuffer(rowCount * 2)),
    skewed: new Float32Array(new SharedArrayBuffer(rowCount * 4)),
  };
  for (let row = 0; row < rowCount; row += 1) {
    const share = random(row, 0x9e3779b1);
    values.code[row] = share * share * 7;
    values.number[row] = random(row, 0x85ebca6b) * share * 60_000;
    values.skewed[row] = row % 101 === 0 ? NaN : -Math.log(random(row, 0x27d4eb2f) + 1e-9) * 8;
  }
  createRowRunner({ max: 9, min: 1, op: 'range', values: values.skewed })!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const select = (isSelected: (row: number) => boolean) => {
    const mask = new Uint32Array(Math.ceil(rowCount / 32));
    for (let row = 0; row < rowCount; row += 1) if (isSelected(row)) mask[row >>> 5]! |= 1 << (row & 31);
    return mask;
  };
  const filter = select((row) => row % 5 !== 0);
  const selections = {
    few: select((row) => row === 5 || row === 1_234_567), rows: select((row) => row > rowCount / 3 && row < rowCount / 2), scattered: select((row) => random(row, 0xc2b2ae35) < 0.3),
  };
  const result: Record<string, { hasThreads: boolean; isSame: boolean }> = {};
  const sorts: (keyof typeof values)[][] = [['code'], ['number'], ['skewed'], ['code', 'number'], ['code', 'skewed'], ['number', 'skewed']];
  for (const [index, names] of sorts.entries()) {
    const keys = names.map((name, at) => ({ isDescending: (index + at) % 2 === 1, source: createColumnSource(values[name], rowCount) }));
    const mask = index % 2 === 1 ? filter : null;
    const order = runNow(filterOrder(runNow(sortRows(keys, rowCount)), mask, rowCount));
    // With a list of some rows, and with a look at each number.
    for (const listed of [rowCount, 1000]) {
      const search = createSearchedOrder(keys, mask, rowCount, 'en', { flips: 2 ** 18, listed, page: 8192, sample: 2 ** 14, sorted: 2 ** 17 })!;
      for (const [name, selected] of Object.entries(selections)) {
        const marks = createSelectionMarks(order, selected, runNow(countSelectedRows(order, selected)), 700);
        const found = runNow(searchSelectionMarks(search, selected, 700));
        result[`${names.join()} ${name} ${listed}`] = {
          hasThreads: hasThreads(Object.values(values)),
          isSame: found !== null && marks.every((share, pixel) => share > 0 === found.shares[pixel]! > 0 && Math.abs(share - found.shares[pixel]!) < 1e-4),
        };
      }
    }
  }
  return result;
}

/** Finds the places that several rows share on all cores and on one. */
export async function comparePlaces(rowCount: number) {
  const random = (row: number, seed: number) => (Math.imul(Math.imul(row + 1, seed) ^ row >>> 7, 0x9e3779b1) >>> 0) / 2 ** 32;
  const gaps = [Number.NaN, Infinity, -Infinity, 0, -0];
  type Numbers = Float32Array | Float64Array | Int16Array | Uint8Array;
  type Create = new (buffer: ArrayBuffer) => Numbers;
  const tables: Record<string, readonly [x: Create, y: Create, value: (row: number, seed: number) => number]> = {
    'a grid': [Float32Array, Float64Array, (row, seed) => Math.floor(random(row, seed) * 300) / 7],
    'all different': [Float64Array, Float64Array, (row, seed) => row + random(row, seed)],
    'mostly different': [Float32Array, Float32Array, (row, seed) => Math.max(0.1, random(row, seed))],
    'one place': [Uint8Array, Int16Array, () => 3],
    'whole numbers': [Int16Array, Uint8Array, (row, seed) => Math.floor(random(row, seed) * 60_000 - 30_000)],
    'without a place': [Float32Array, Float32Array, (row, seed) => row % 9 === seed % 9 ? gaps[row % 5]! : Math.floor(random(row, seed) * 2_000)],
  };
  const result: Record<string, { hasThreads: boolean; isSame: boolean; ms: number[]; places: number }> = {};
  for (const [name, [X, Y, value]] of Object.entries(tables)) {
    const create = (Type: Create, seed: number) => {
      const own = new Type(new SharedArrayBuffer(rowCount * (Type as unknown as typeof Uint8Array).BYTES_PER_ELEMENT) as unknown as ArrayBuffer);
      for (let row = 0; row < rowCount; row += 1) own[row] = value(row, seed);
      return own;
    };
    const [x, y] = [create(X, 0x85eb_ca6b), create(Y, 0xc2b2_ae35)];
    await prepareRowKernels([x, y], Infinity);
    const ms: number[] = [];
    const [actual, expected] = [[x, y], [x.slice(), y.slice()]].map(([left, right]) => {
      // A copy is not in shared memory.
      const columns = left === x ? [x, y] : [Float64Array.from(left!), Float64Array.from(right!)];
      const startedAt = performance.now();
      const places = runNow(findBubblePlaces({ x: columns[0]! }, columns[1]!));
      ms.push(Math.round(performance.now() - startedAt));
      return places;
    });
    const isSame = (['count', 'counts', 'firstRows', 'isShared', 'isSingle', 'singleCount', 'x', 'y'] as const).every((key) => {
      const [left, right] = [actual![key], expected![key]];
      return typeof left === 'number' ? left === right : left.length === (right as Uint32Array).length && left.every((number, index) => number === (right as Uint32Array)[index]);
    });
    result[name] = { hasThreads: hasThreads([x, y]), isSame, ms, places: actual!.count };
  }
  return result;
}

/** The bubbles of rows that hide each other, from all cores and from one. */
export async function compareBubbles(rowCount: number) {
  const create = (Memory: typeof ArrayBuffer, isSorted: boolean) => {
    const [x, y] = [new Float32Array(new Memory(rowCount * 4)), new Float32Array(new Memory(rowCount * 4))];
    for (let row = 0; row < rowCount; row += 1) {
      x[row] = isSorted ? row / rowCount : (Math.imul(row + 1, 0x9e3779b1) >>> 0) / 2 ** 32;
      y[row] = (Math.imul(row + 1, 0x85ebca6b) >>> 0) / 2 ** 32;
    }
    return { ids: [], x, y: { y } } as unknown as FastScatterPointColumns;
  };
  const view = { max: 1, min: 0.01 };
  const count = (columns: FastScatterPointColumns, selectedSourceIndices: Uint32Array) => buildFastScatterWebgpuBubbleAggregation(columns, {
    mode: 'bubble', selectedSourceIndices, subplots: [{ plotHeightPx: 200, plotId: 'y', plotWidthPx: 300, yKey: 'y', yRange: view }], xRange: view,
  }, 100_000).subplots[0]!;
  const result: Record<string, { count: number; hasThreads: boolean; isSame: boolean }> = {};
  for (const isSorted of [true, false]) {
    const [plain, shared] = [create(ArrayBuffer, isSorted), create(SharedArrayBuffer as unknown as typeof ArrayBuffer, isSorted)];
    count(shared, new Uint32Array(0));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    for (const selected of [new Uint32Array(0), Uint32Array.from({ length: 5_000 }, (_, index) => index * 200)]) {
      const [one, all] = [count(plain, selected), count(shared, selected)];
      result[`${isSorted ? 'sorted' : 'mixed'} ${selected.length}`] = {
        count: one.aggregateCount, hasThreads: hasThreads([shared.x, shared.y.y]),
        isSame: one.totalAggregateCount === all.totalAggregateCount && (['centerX', 'centerY', 'counts', 'selectedCounts'] as const).every((name) =>
          one[name].length === all[name].length && one[name].every((value, index) => value === all[name][index])),
      };
    }
  }
  return result;
}

/** Counts of a few rows, from all cores and from one. */
export async function compareFewRows(rowCount: number) {
  const create = (Memory: typeof ArrayBuffer) => {
    const [x, y] = [new Float32Array(new Memory(rowCount * 4)), new Float64Array(new Memory(rowCount * 8))];
    const [codes, colors] = [new Uint8Array(new Memory(rowCount)), new Uint32Array(new Memory(rowCount * 4))];
    for (let row = 0; row < rowCount; row += 1) {
      x[row] = (Math.imul(row + 1, 0x9e3779b1) >>> 0) / 2 ** 32;
      y[row] = (Math.imul(row + 1, 0x85ebca6b) >>> 0) / 2 ** 32;
      codes[row] = Math.imul(row + 1, 0x27d4eb2f) >>> 29;
      colors[row] = Math.imul(row + 1, 0xc2b2ae35) >>> 12;
    }
    return { codes, colors, x, y };
  };
  const [plain, shared] = [create(ArrayBuffer), create(SharedArrayBuffer as unknown as typeof ArrayBuffer)];
  await prepareRowKernels([shared.x]);
  // The mask is in the memory of this thread alone, so that the others get a copy of their part.
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, (_, word) => word % 5 === 0 ? Math.imul(word + 1, 0x9e3779b1) : 0);
  if (rowCount % 32 > 0) mask[mask.length - 1]! &= 2 ** (rowCount % 32) - 1;
  const cells = (values: KernelNumbers) => ({ starts: Float64Array.of(0.1, 0.2, 0.5, 0.9), values });
  const paints = ({ codes, x }: typeof plain): RowPaint[] => [
    { op: 'ramp', ramp: { isClamped: true, span: 1, start: 0, to: { colors: [0x102030ff, 0xffee00ff] } }, rows: { max: 0.1, min: 0, op: 'range', values: x }, values: x },
    { op: 'codes', palette: Uint32Array.from({ length: 256 }, (_, code) => code * 0x01010101), rows: { max: 0.8, min: 0.7, op: 'range', values: x }, values: codes },
  ];
  const rows: RowKernel = { mask, op: 'mask' };
  const from = KERNEL_ROWS * 3 + 64;
  const side = 300;
  const steps = { above: side - 1, high: side - 2, low: 3, offset: 3, origin: 0, scale: side };
  const counts: Record<string, (columns: typeof plain) => Promise<unknown> | unknown> = {
    cells: (columns) => createRowCounter({
      cells: cells(columns.y), classes: { base: 0, count: 8, paints: [{ op: 'codes', palette: Uint32Array.from({ length: 256 }, (_, code) => code), rows: { op: 'all' }, values: columns.codes }] }, rows,
    })!.count(from, rowCount),
    colors: async (columns) => {
      const grouper = createRowGrouper({ colors: { base: columns.colors, paints: paints(columns) }, rows }, [{ cells: cells(columns.y), lists: [[1], [2, 3]] }])!;
      const groups = columns === plain ? runNow(grouper.group([[from, rowCount]])) : await grouper.groupLater(from, rowCount);
      return groups?.flatMap(({ lists }) => lists.map((list) => list.join()));
    },
    lines: (columns) => {
      const counter = createLineCounter()!;
      const table = counter.clear(side * side, 4);
      counter.prepare({ a: { ...steps, values: columns.x }, b: { ...steps, values: columns.y }, colors: { shift: 0, values: { base: 7, paints: paints(columns) } }, rows, width: side })!(from, rowCount);
      counter.finish();
      return table.join();
    },
  };
  const result: Record<string, { hasThreads: boolean; isSame: boolean; length: number }> = {};
  for (const [name, count] of Object.entries(counts)) {
    const [one, all] = [JSON.stringify(await count(plain)), JSON.stringify(await count(shared))];
    result[name] = { hasThreads: hasThreads([shared.x, shared.y, shared.codes, shared.colors]), isSame: one === all, length: one.length };
  }
  return result;
}

/** Places and looks of all points that show. */
async function cull(views: Parameters<typeof cullPoints>[0], hasKernels: boolean): Promise<Uint32Array> {
  const work = cullPoints(views, 4, hasKernels);
  for (;;) {
    const { done, value } = work.next();
    if (!done) {
      await new Promise((resolve) => setTimeout(resolve));
      continue;
    }
    const lists = value.flatMap((points) => (points === null ? [] : [points.places, points.looks]));
    const words = new Uint32Array(lists.reduce((sum, { count }) => sum + count * 2, 0));
    let at = 0;
    for (const { count, writeFromBack } of lists) {
      writeFromBack(0, count, words.subarray(at, at + count * 2));
      at += count * 2;
    }
    return words;
  }
}

/** The marks of a map that others do not hide, from all cores and from one without WebAssembly. */
export async function compareHiddenPoints(rowCount: number) {
  const random = (row: number, seed: number) => (Math.imul(row + 1, seed) >>> 0) / 2 ** 32;
  const create = (Values: typeof Float32Array | typeof Uint8Array, value: (row: number) => number) => {
    const values = new Values(new SharedArrayBuffer(rowCount * Values.BYTES_PER_ELEMENT) as unknown as ArrayBuffer);
    for (let row = 0; row < rowCount; row += 1) values[row] = value(row);
    return values;
  };
  const x = create(Float32Array, (row) => (random(row, 0x9e3779b1) - 0.5) * 60);
  const lat = create(Float32Array, (row) => (random(row, 0x85ebca6b) ** 2 - 0.4) * 40);
  const colors = new Uint32Array(new SharedArrayBuffer(rowCount * 4));
  for (let row = 0; row < rowCount; row += 1) colors[row] = Math.imul(row + 1, 0x27d4eb2f) | (row % 3 === 0 ? 0 : 255);
  const styles = {
    color: colors, colorFormat: 'rgba32', rotation: create(Float32Array, (row) => row % 7), shape: create(Uint8Array, (row) => row % 5), size: create(Float32Array, (row) => 0.5 + row % 11 / 2),
  } as const;
  const activeMask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, (_, word) => Math.imul(word + 1, 0x9e3779b1));
  await prepareRowKernels([x]);
  const result: Record<string, { count: number; isSame: boolean; workers: number }> = {};
  const cameras = { above: { zoom: 4 }, 'from the side': { bearing: 35, pitch: 55, zoom: 5 } };
  for (const [name, camera] of Object.entries(cameras)) {
    for (const [kind, columns] of Object.entries({ filtered: { ...styles, activeMask }, plain: {}, styled: styles })) {
      const scene = new MapScene({
        columns: { ids: [], x, y: { lat }, ...columns }, spec: resolveMapSpec({ layers: [{ id: 'a', opacity: 0.9, size: 2, type: 'point', yKey: 'lat' }] }),
      }, { viewport: { center: { x: 0, y: 0 }, ...camera } });
      scene.resize(640, 400, 2);
      scene.finishOrders();
      const frame = scene.getFrame(false);
      const views = (frame.parts as readonly MapPointPart[]).map((part) => createPointView(frame, { ...part, runs: part.allRuns ?? part.runs }));
      const [all, one] = [await cull(views, true), await cull(views, false)];
      result[`${kind} ${name}`] = { count: all.length / 4, isSame: all.length === one.length && all.every((value, index) => value === one[index]), workers: countWorkers() };
    }
  }
  return result;
}

/** The rows of a map in the order in which it draws them, from all cores and from one. */
export async function compareMapOrders(rowCount: number) {
  const random = (row: number, seed: number) => (Math.imul(row + 1, seed) >>> 0) / 2 ** 32;
  const create = (Values: typeof Float32Array | typeof Float64Array | typeof Int16Array, value: (row: number) => number) => {
    const values = new Values(new SharedArrayBuffer(rowCount * Values.BYTES_PER_ELEMENT) as unknown as ArrayBuffer);
    for (let row = 0; row < rowCount; row += 1) values[row] = value(row);
    return values;
  };
  const share = (values: Uint32Array) => {
    const shared = new Uint32Array(new SharedArrayBuffer(values.byteLength) as unknown as ArrayBuffer);
    shared.set(values);
    return shared;
  };
  const [x, y] = [create(Float64Array, (row) => (random(row, 0x9e3779b1) - 0.5) * 360), create(Float64Array, (row) => (random(row, 0x85ebca6b) - 0.5) * 180)];
  const places = encodePositions(x, y);
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, (_, word) => word % 1100 < 1030 ? 0 : Math.imul(word + 1, 0x9e3779b1));
  const [city, village] = [(row: number, seed: number) => (random(row, seed) - 0.5) * 0.01, (row: number, seed: number) => (random(row, seed) - 0.5) * 1e-5];
  const sources: Record<string, Omit<PositionSource, 'count'>> = {
    world: { isEncoded: false, x, y },
    filtered: { isEncoded: false, mask, x, y },
    encoded: { isEncoded: true, mask, x: share(places.x), y: share(places.y) },
    // Nearly all rows in a few squares, which have to be split again.
    cities: { isEncoded: false, x: create(Float64Array, (row) => row % 1000 === 0 ? x[row]! : row % 3 * 40 + city(row, 0x9e3779b1)), y: create(Float64Array, (row) => row % 1000 === 0 ? y[row]! : city(row, 0x85ebca6b)) },
    // And then once more.
    villages: { isEncoded: false, x: create(Float64Array, (row) => row % 1000 === 0 ? x[row]! : village(row, 0x9e3779b1)), y: create(Float64Array, (row) => row % 1000 === 0 ? y[row]! : 48 + village(row, 0x85ebca6b)) },
    'one place': { isEncoded: false, x: create(Float32Array, (row) => row === 0 ? -170 : 8), y: create(Float32Array, (row) => row === 0 ? -80 : 48) },
    'whole degrees': { isEncoded: false, x: create(Int16Array, (row) => row % 541), y: create(Int16Array, (row) => row % 190 - 95) },
    'no place': { isEncoded: false, x: create(Float32Array, () => Number.NaN), y: create(Float32Array, () => 0) },
  };
  await prepareRowKernels([x]);
  const result: Record<string, { isSame: boolean; isShared: boolean; length: number; ms: readonly number[] }> = {};
  const order = (source: PositionSource) => {
    const startedAt = performance.now();
    return { ...runNow(createKernelOrder(source)), ms: Math.round(performance.now() - startedAt) };
  };
  const isSame = (all: SampledOrder, one: SampledOrder) => all.length === one.length && String(all.starts) === String(one.starts) &&
    // Behind the rows with a position, there is room for more.
    ([['blocks', Infinity], ['order', one.length], ['places', Infinity]] as const).every(([key, end]) =>
      all[key].length === one[key].length && all[key].subarray(0, end).every((value, index) => value === one[key][index]));
  for (const [name, source] of Object.entries(sources)) {
    const all = order({ count: rowCount, ...source });
    const one = order({ count: rowCount, ...source, x: (source.x as Float64Array).slice(), y: (source.y as Float64Array).slice() });
    result[name] = {
      isSame: isSame(all, one),
      isShared: isShared(all.order) && !isShared(one.order), length: all.length, ms: [one.ms, all.ms],
    };
  }
  // The next order gets the memory of one that is given up, once no worker writes there any more.
  const { cities, world } = sources as Record<'cities' | 'world', Omit<PositionSource, 'count'>>;
  const one = order({ count: rowCount, ...world, x: (world.x as Float64Array).slice(), y: (world.y as Float64Array).slice() });
  const memories = new Set<ArrayBufferLike>();
  let sameCount = 0;
  for (let steps = 1; steps <= 40; steps += 1) {
    const work = createKernelOrder({ count: rowCount, ...cities });
    for (let step = 0; step < steps * 5; step += 1) {
      if (work.next().done === true) break;
      if (step % 5 === 4) await yieldToPage();
    }
    work.return(undefined as never);
    if (steps % 2 === 0) await new Promise((resolve) => { setTimeout(resolve, steps % 4 * 5); });
    const next = order({ count: rowCount, ...world });
    memories.add(next.order.buffer);
    if (isSame(next, one)) sameCount += 1;
    keepArrays([next.memory!]);
  }
  // Data that replace others so soon get an order in memory of its own, and still the same one.
  const spec = resolveMapSpec({ layers: [{ id: 'a', type: 'point', yKey: 'lat' }] });
  const getColumns = ({ x, y }: Omit<PositionSource, 'count'>) => ({ ids: [], x: x as Float64Array, y: { lat: y as Float64Array } });
  const scene = new MapScene({ columns: getColumns(world), spec }, { viewport: { center: { x: 0, y: 0 }, zoom: 1 } });
  const replaced = [world, cities, world].map((source, index) => {
    if (index > 0) scene.update({ columns: getColumns({ ...source, x: (source.x as Float64Array).subarray(0) }) });
    scene.finishOrders();
    const [{ order }] = scene.getLayers() as [ReturnType<MapScene['getLayers']>[number]];
    const [expected, count] = [createKernelOrder({ count: rowCount, ...source }), order.length];
    const { order: rows, places } = runNow(expected);
    return {
      isSame: count === rowCount && rows.subarray(0, count).every((row, position) => row === order.order[position]) && places.every((place, index) => place === order.places[index]),
      isShared: isShared(order.order),
    };
  });
  return { givenUp: { memoryCount: memories.size, sameCount }, orders: result, replaced };
}

/** Sorts the columns of a table on all cores and on one. */
export async function compareTableSorts(rowCount: number) {
  const random = (row: number, seed: number) => Math.imul(row + 1, seed) >>> 0;
  const create = (Memory: typeof ArrayBuffer) => {
    const [codes, longCodes] = [new Uint8Array(new Memory(rowCount)), new Uint16Array(new Memory(rowCount * 2))];
    const [flags, times] = [new Uint8Array(new Memory(rowCount)), new BigInt64Array(new Memory(rowCount * 8))];
    const [numbers, unsigned] = [new Float64Array(new Memory(rowCount * 8)), new BigUint64Array(new Memory(rowCount * 8))];
    for (let row = 0; row < rowCount; row += 1) {
      codes[row] = random(row, 0x9e3779b1) >>> 28;
      longCodes[row] = random(row, 0x85ebca6b) >>> 16;
      flags[row] = random(row, 0x27d4eb2f) >>> 30;
      times[row] = BigInt(random(row, 0x9e3779b1) - 2 ** 31) * 3_000_000_019n;
      numbers[row] = row % 19 === 0 ? NaN : random(row, 0x85ebca6b) / 3;
      unsigned[row] = BigInt(random(row, 0x27d4eb2f)) * BigInt(random(row, 0x9e3779b1));
    }
    const categories = Array.from({ length: 13 }, (_, code) => ({ encoded: code, label: `Item ${code * 7 % 11}`, value: `Item ${code * 7 % 11}` }));
    const zone = { categories, columnKey: 'codes', domain: { max: 1, min: 0 }, kind: 'categorical', parameterName: 'codes', title: 'Codes' } as const;
    const source = (values: ArrayLike<bigint | number>, kind: TableColumnKind, axis?: Parameters<typeof createColumnSource>[2]) => createColumnSource(values, rowCount, axis, kind);
    return {
      codes: source(codes, 'categorical', zone), flags: source(flags, 'boolean'), longCodes: source(longCodes, 'categorical'),
      numbers: source(numbers, 'numeric'),
      rounded: source(numbers, 'numeric', { columnKey: 'rounded', domain: { max: 1, min: 0 }, encodedOffset: -1.7e18, encodedScale: -1, kind: 'numeric', parameterName: 'rounded', title: 'Rounded' }),
      times: source(times, 'datetime-ns'), unsigned: source(unsigned, 'numeric'),
    };
  };
  const [plain, shared] = [create(ArrayBuffer), create(SharedArrayBuffer as unknown as typeof ArrayBuffer)];
  createRowRunner({ max: 9e6, min: 1e5, op: 'range', values: shared.numbers.values as Float64Array })!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, (_, word) => Math.imul(word + 1, 0x9e3779b1));
  if (rowCount % 32 > 0) mask[mask.length - 1]! &= 2 ** (rowCount % 32) - 1;
  const result: Record<string, { isSame: boolean; oneThreadMs: number; threadsMs: number }> = {};
  type Name = keyof typeof plain;
  for (const names of [...Object.keys(plain).map((name) => [name]), ['codes', 'numbers'], ['flags', 'times', 'longCodes']] as Name[][]) for (const isDescending of [false, true]) {
    const sort = (sources: typeof plain) => {
      const startedAt = performance.now();
      const rows = runNow(sortRows(names.map((name, index) => ({ isDescending: isDescending !== (index === 1), source: sources[name] })), rowCount))!;
      return { ms: Math.round(performance.now() - startedAt), rows };
    };
    const [one, all] = [sort(plain), sort(shared)];
    const [oneKept, allKept] = [one, all].map(({ rows }) => {
      const { count, read } = runNow(filterOrder(rows, mask, rowCount));
      return read(0, count);
    }) as [Uint32Array, Uint32Array];
    const isSame = (left: Uint32Array, right: Uint32Array) => left.length === right.length && left.every((row, index) => row === right[index]);
    // Both ways can share a mistake.
    const { kind, read } = plain[names[0]!];
    const isSorted = kind === 'categorical' || all.rows.every((row, position) => {
      if (position === 0) return true;
      const [value, before] = [read(row), read(all.rows[position - 1]!)];
      return value === before ? names.length > 1 || row > all.rows[position - 1]! : value == null || (before != null && value > before !== isDescending);
    });
    result[`${names.join()}${isDescending ? ' descending' : ''}`] = {
      isSame: all.rows.buffer instanceof SharedArrayBuffer && isSorted && isSame(one.rows, all.rows) && isSame(oneKept, allKept), oneThreadMs: one.ms, threadsMs: all.ms,
    };
  }
  return result;
}

/** How many rows are at a wrong place when a column in the middle of a sort changes nothing. */
export async function countLostRows(rowCount: number) {
  const create = (read: (row: number) => number) => {
    const values = new Int32Array(new SharedArrayBuffer(rowCount * 4));
    for (let row = 0; row < rowCount; row += 1) values[row] = read(row);
    return { isDescending: false, source: createColumnSource(values, rowCount) };
  };
  const keys = [create((row) => row), create(() => 0), create((row) => rowCount - row)];
  createRowRunner({ max: 9, min: 1, op: 'range', values: keys[0]!.source.values as Int32Array })!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const rows = new Uint32Array(new SharedArrayBuffer(rowCount * 4));
  for (let row = 0; row < rowCount; row += 1) rows[row] = row;
  const sorted = runNow(sortSomeRows(keys, rows, rowCount))!;
  return sorted.reduce((count, row, position) => count + Number(row !== position), 0);
}

/** Calculates differences between sorted and grouped rows on all cores and on one. */
export async function compareDifferences(rowCount: number) {
  const random = (row: number, seed: number) => Math.imul(row + 1, seed) >>> 0;
  const names = ['a', 'b', null, 'd', 'c'];
  const create = (Memory: typeof ArrayBuffer): Record<string, ClientDataField> => {
    const fill = <T extends SortNumbers>(Type: new (buffer: ArrayBuffer) => T, value: (row: number) => bigint | number) => {
      const values = new Type(new Memory(rowCount * (Type as unknown as { BYTES_PER_ELEMENT: number }).BYTES_PER_ELEMENT));
      for (let row = 0; row < rowCount; row += 1) values[row] = value(row) as number;
      return values;
    };
    const price = (row: number) => random(row, 0x9e3779b1) / 2 ** 20 - 900;
    return {
      below: { kind: 'numeric', values: fill(Float32Array, (row) => row % 91 === 0 ? -Infinity : price(row)) },
      category: { kind: 'categorical', values: Array.from({ length: rowCount }, (_, row) => names[random(row, 0x27d4eb2f) % 5]!) },
      customer: { kind: 'numeric', values: fill(Uint32Array, (row) => random(row, 0x85ebca6b) % 70_000) },
      encoded: decodeClientField(fill(Float64Array, (row) => row % 1000 === 0 ? NaN : random(row, 0x9e3779b1) >>> 4), { datetimeOriginNs: '1766000000123456789', encodedScaleMs: 1, kind: 'datetime-ns' }),
      epoch: { kind: 'datetime-ns', values: fill(BigInt64Array, (row) => 1_766_000_000_000_000_000n + BigInt(random(row, 0x85ebca6b)) * 7n) },
      price: { kind: 'numeric', values: fill(Float32Array, (row) => row % 89 === 0 ? NaN : row % 97 === 0 ? Infinity : price(row)) },
      scaled: decodeClientField(fill(Float32Array, (row) => random(row, 0x27d4eb2f) >>> 12), { encodedOffset: 5, encodedScale: -0.5, kind: 'numeric' }),
      sorted: { kind: 'numeric', values: fill(Float64Array, (row) => row >>> 2) },
    };
  };
  const calculate = (fields: Record<string, ClientDataField>, transformation: Partial<Extract<ClientDataTransformation, { op: 'difference' }>>) => {
    const startedAt = performance.now();
    const view = createClientDataView({ dataset: { fields, rowCount }, state: {
      filters: [{ id: 'filter', predicate: { field: 'customer', op: 'gt', value: 9000 } }],
      transformations: [{ direction: 'backward', id: 'change', input: 'price', op: 'difference', output: 'change', ...transformation }],
    } });
    const { values } = view.evaluate().fields.change!;
    return { ms: Math.round(performance.now() - startedAt), values: Float64Array.from(values as ArrayLike<number>) };
  };
  const [plain, shared] = [create(ArrayBuffer), create(SharedArrayBuffer as unknown as typeof ArrayBuffer)];
  createRowRunner({ max: 9e6, min: 1e5, op: 'range', values: shared.price!.values as Float32Array })!.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const result: Record<string, { isSame: boolean; oneThreadMs: number; threadsMs: number }> = {};
  for (const transformation of [
    { orderBy: 'below' }, { orderBy: 'category' }, { orderBy: 'encoded' }, { input: 'epoch', orderBy: 'epoch' }, { orderBy: 'price' }, { orderBy: 'scaled' }, { orderBy: 'sorted' },
    { partitionBy: ['category'] }, { partitionBy: ['customer'] }, { input: 'epoch', partitionBy: ['price'] }, { partitionBy: ['sorted', 'category'] },
    { orderBy: 'epoch', partitionBy: ['customer', 'category'] }, { direction: 'forward', orderBy: 'price', partitionBy: ['category'] },
  ] as const) {
    // Without this answer the library neither shares memory nor starts workers.
    Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: false });
    const one = calculate(plain, transformation as object);
    delete (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated;
    Object.defineProperty(globalThis, 'crossOriginIsolated', { configurable: true, value: true });
    const all = calculate(shared, transformation as object);
    result[JSON.stringify(transformation)] = {
      isSame: one.values.some((value) => value >= 0) && one.values.every((value, row) => Object.is(value, all.values[row])), oneThreadMs: one.ms, threadsMs: all.ms,
    };
  }
  return result;
}

/** Sorts a column with many different texts on all cores, and checks it with the collator of the browser. */
export async function checkTextSorts(rowCount: number) {
  const random = (row: number, seed: number) => Math.imul(row + 1, seed) >>> 0;
  const words = ['north', 'South', 'river', 'Straße', 'öl', 'Zürich', 'item 7', 'item 12', 'Item', 'Ødegård', '文字', ''];
  const create = (count: number, unknown: string) => Array.from({ length: rowCount }, (_, row) => {
    const number = random(row, 0x9e3779b1) % count;
    const word = (shift: number) => words[(random(number, 0x85ebca6b) >>> shift) % words.length]!;
    return row % 97 === 0 ? null : row % 501 === 0 ? `${word(0)} ${unknown}` : `${word(0)} ${word(8)} ${random(number, 0x27d4eb2f) >>> 12}${word(16)}`;
  });
  const started = createRowRunner({ max: 9e6, min: 1e5, op: 'range', values: new Float64Array(new SharedArrayBuffer(rowCount * 8)) })!;
  started.run(0, rowCount);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const result: Record<string, { hasRanks: boolean; isSorted: boolean; ms: number }> = {};
  for (const [name, texts] of Object.entries({ different: create(2 ** 32, '😀'), few: create(10_000, 'x'), repeated: create(rowCount / 4, '👍 1') })) {
    for (const isDescending of [false, true]) {
      const { compare } = new Intl.Collator('de', { numeric: true });
      const source = createColumnSource(texts, rowCount, undefined, 'categorical');
      const startedAt = performance.now();
      const rows = runNow(sortRows([{ isDescending, source }], rowCount, 'de'))!;
      const ms = Math.round(performance.now() - startedAt);
      const seen = new Uint8Array(rowCount);
      let isSorted = rows.length === rowCount;
      for (let index = 0; index < rowCount; index += 1) {
        const row = rows[index]!;
        seen[row] = 1;
        if (index === 0) continue;
        const [before, text] = [texts[rows[index - 1]!]!, texts[row]!];
        const order = before === null || text === null ? Number(before === null) - Number(text === null) : compare(before, text) * (isDescending ? -1 : 1);
        if (order > 0 || (order === 0 && rows[index - 1]! > row)) isSorted = false;
      }
      result[`${name}${isDescending ? ' descending' : ''}`] = { hasRanks: getOrderedNumbers(source, 'de') !== null, isSorted: isSorted && !seen.includes(0), ms };
    }
  }
  return result;
}

/** Searches a column with many different texts on all cores, and row by row. */
export async function compareTextFilters(rowCount: number) {
  const random = (row: number, seed: number) => Math.imul(row + 1, seed) >>> 0;
  const words = ['north', 'South', 'river', 'Straße', 'öl', 'ZÜRICH', '😀', 'İ', '', 'a\0b'];
  const create = (count: number) => Array.from({ length: rowCount }, (_, row) => {
    const word = (shift: number) => words[(random(row, 0x85ebca6b) >>> shift) % count]!;
    return row % 97 === 0 ? null : `${word(0)} ${word(8)} ${random(row, 0x9e3779b1).toString(36)}${word(16)}`;
  });
  const result: Record<string, { count: number; fastMs: number; hasTexts: boolean; isSame: boolean; slowMs: number }> = {};
  for (const [name, texts] of Object.entries({ ascii: create(3), mixed: create(words.length) })) {
    const columns = createTextColumns();
    findTexts(columns, texts, { op: 'eq', value: '' });
    findTexts(columns, texts, { caseSensitive: false, op: 'contains', value: '' });
    for (let round = 0; round < 200 && [columns.own, columns.lowered].some((known) => known.get(texts) === 'pending'); round += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    // The second look asks for texts in lower case.
    findTexts(columns, texts, { caseSensitive: false, op: 'contains', value: '' });
    for (let round = 0; round < 200 && columns.lowered.get(texts) === 'pending'; round += 1) await new Promise((resolve) => setTimeout(resolve, 50));
    const lowered = texts.map((text) => text?.toLowerCase());
    const needles = ['', 'r', 'river', 'North', 'north riv', 'öl', 'zürich', 'ß', '😀', '\ud83d', '\ufffd', 'i̇', 'a\0b', texts[1]!, texts[5]!.slice(-4), texts[7]!.slice(0, 9), 'h s', 'zz9'];
    const predicates: TextPredicate[] = needles.flatMap((value) => [
      ...(['contains', 'startsWith', 'endsWith'] as const).flatMap((op) => [{ op, value }, { caseSensitive: false, op, value }] as const), { op: 'eq', value } as const, { op: 'ne', value } as const,
    ]);
    for (const predicate of predicates) {
      const { caseSensitive, op, value } = predicate;
      const startedAt = performance.now();
      const mask = findTexts(columns, texts, predicate);
      const fastMs = performance.now() - startedAt;
      const needle = caseSensitive === false ? value.toLowerCase() : value;
      const expected = new Uint32Array(Math.ceil(rowCount / 32));
      let count = 0;
      for (let row = 0; row < rowCount; row += 1) {
        const text = caseSensitive === false ? lowered[row] : texts[row];
        if (text == null) continue;
        const passes = op === 'eq' ? text === needle : op === 'ne' ? text !== needle : op === 'contains' ? text.includes(needle) : op === 'startsWith' ? text.startsWith(needle) : text.endsWith(needle);
        if (!passes) continue;
        count += 1;
        expected[row >>> 5]! |= 1 << (row & 31);
      }
      result[`${name} ${op} ${JSON.stringify(value)}${caseSensitive === false ? ' any case' : ''}`] = {
        count, fastMs, hasTexts: mask !== null, isSame: mask === null || mask.every((word, index) => word === expected[index]), slowMs: performance.now() - startedAt - fastMs,
      };
    }
  }
  return result;
}

/** The step of each row for linked charts, worked out by all cores for shared columns and by a loop for others. */
export async function compareLinkSteps(rowCount: number) {
  const special = [Number.NaN, Infinity, -Infinity, 0, -0, 10, 90, 89.999999, 10.000001, 1e300, -1e300];
  const parameter = { key: 'value', kind: 'numeric' as const, label: 'Value' };
  const plotSpec = { parameters: [parameter], subplots: [{ id: 'value', label: 'Value', parameterKey: 'value' }] };
  const result: Record<string, { found: number; threads: boolean; wrong: number }> = {};
  // The columns of formulas also have values for the rows that a filter hides.
  const shown = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, (_, word) => word % 7 === 0 ? 0 : Math.imul(word + 1, 0x9e3779b1));
  for (const Type of [Float32Array, Float64Array, Uint8Array, Int16Array, Uint32Array]) {
    const shared = new Type(new SharedArrayBuffer(rowCount * Type.BYTES_PER_ELEMENT) as unknown as ArrayBuffer);
    for (let row = 0; row < rowCount; row += 1) shared[row] = special[row] ?? (row % 3 === 0 ? Math.imul(row, 0x9e3779b1) >>> 25 : (Math.imul(row, 0x9e3779b1) >>> 0) / 2 ** 25 - 10);
    const plain = shared.slice();
    const compare = async (name: string, create: (values: typeof plain) => Generator<unknown, Int16Array | Int32Array, void>) => {
      // The threads start with the first job, which takes longer on a busy computer.
      await prepareRowKernels([shared], Infinity);
      const [found, expected] = [shared, plain].map((values) => {
        const work = create(values);
        for (let step; ;) if ((step = work.next()).done) return step.value;
      }) as [Int16Array, Int16Array];
      result[`${Type.name} ${name}`] = {
        found: expected.reduce((sum, step) => sum + Number(step >= 0), 0), threads: hasThreads([shared]) && isShared(found),
        wrong: found.reduce((sum, step, row) => sum + Number(step !== expected[row]), 0),
      };
    };
    for (const domain of [{ max: 90, min: 10 }, { max: 0.3, min: 0.1 }, { max: 100, min: 100 }, { max: 300, min: -20 }]) {
      await compare(`axis ${domain.min} to ${domain.max}`, (values) => createAxisSteps(values, cutAxis(domain)));
    }
    await compare('axis with hidden rows', (values) => createAxisSteps(values, cutAxis({ max: 90, min: 10 }), shown));
    for (const [binSize, x] of [[0.7, { max: 90, min: 1 }], [3, { max: 73.3, min: 12.7 }], [10, { max: 100, min: 40 }]] as const) {
      const toColumns = (values: typeof plain) => ({ ids: { length: rowCount } as readonly string[], parameters: [parameter], valuesByParameter: { value: values } }) as HistogramColumns;
      const subplot = buildHistogramAggregation(toColumns(plain), {
        binSizes: [{ binSize, mode: 'continuous', parameterKey: 'value', subplotId: 'value' }], plotSpec: { ...plotSpec, parameters: [{ ...parameter, domain: x }] },
      }).subplots[0]!;
      await compare(`bins of ${binSize}`, (values) => createHistogramRowBins(toColumns(values), { ...parameter, domain: x }, subplot));
      if (binSize === 3) await compare('bins with hidden rows', (values) => createHistogramRowBins(toColumns(values), { ...parameter, domain: x }, subplot, shown));
    }
  }
  return result;
}

/** Some workers take a part of a job and die with it. The page does it alone then, and gets new workers for the next one. */
export async function loseWorkers(rowCount: number, losses: number) {
  const { Worker: BrowserWorker } = globalThis;
  let startedCount = 0;
  let isDying = false;
  const lostJobs = new Set<Int32Array>();
  globalThis.Worker = class extends BrowserWorker {
    constructor(...options: ConstructorParameters<typeof BrowserWorker>) {
      super(...options);
      startedCount += 1;
    }
    override postMessage(message: { readonly columns?: unknown; readonly control?: Int32Array }) {
      if (isDying && message.control !== undefined && !lostJobs.has(message.control)) {
        lostJobs.add(message.control);
        Atomics.add(message.control, 0, 1);
      } else super.postMessage(message);
    }
  };
  const values = Float32Array.from({ length: rowCount }, (_, row) => Math.imul(row, 0x9e3779b1) >>> 8);
  const shared = new Float32Array(new SharedArrayBuffer(values.byteLength));
  shared.set(values);
  const kernel = (column: Float32Array): RowKernel => ({ max: 9e6, min: 1e5, op: 'range', values: column });
  const run = (column: Float32Array) => {
    const mask = new Uint32Array(Math.ceil(rowCount / 32));
    const { markedCount } = createRowRunner(kernel(column))!.run(0, rowCount, mask);
    return { markedCount, mask };
  };
  const expected = run(values);
  const prepare = () => prepareRowKernels([shared], Infinity);
  const steps = [];
  for (let step = 0; step <= losses; step += 1) {
    await prepare();
    const hadThreads = hasThreads([shared]);
    // Both go on while the page runs the kernel, and must not wait for workers that are gone.
    const sort = sortColumn(shared, { isDescending: false, rows: null });
    for (let part = 0; part < 3; part += 1) sort.next();
    isDying = step < losses;
    const later = createRowRunner(kernel(shared))!.runLater(0, rowCount);
    await new Promise((resolve) => setTimeout(resolve));
    const { markedCount, mask } = run(shared);
    isDying = false;
    const startedAt = performance.now();
    const order = runNow(sort);
    const laterCount = (await later)?.markedCount;
    steps.push({
      hadThreads, isQuick: performance.now() - startedAt < 5000, isSame: markedCount === expected.markedCount && mask.every((word, index) => word === expected.mask[index]),
      isSorted: order == null ? null : order.every((row, index) => index === 0 || values[order[index - 1]!]! <= values[row]!),
      later: laterCount === undefined ? null : laterCount === expected.markedCount, startedCount,
    });
  }
  await prepare();
  globalThis.Worker = BrowserWorker;
  return { hasThreadsAtLast: hasThreads([shared]), steps };
}
