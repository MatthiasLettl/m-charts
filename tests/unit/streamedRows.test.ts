import assert from 'node:assert/strict';

import type { HistogramColumns, HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { HistogramStreamStorage } from '../../packages/m-charts/src/m-histogram-webgpu/adapters/streamStorage.ts';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.ts';
import { hasRow as isMarked } from '../../packages/m-charts/src/m-histogram/core/binCounts.ts';
import { findBin, type BinGrid } from '../../packages/m-charts/src/m-histogram/core/binGrid.ts';
import { BinRows } from '../../packages/m-charts/src/m-histogram/core/binRows.ts';
import { encodeColors, isMany, type EncodedColors, type ManyColors } from '../../packages/m-charts/src/m-histogram/core/colorClasses.ts';
import { markAppended } from '../../packages/m-charts/src/plot-engine/core/appendedRows.ts';
import { ParallelStreamStorage } from '../../packages/m-charts/src/m-parallel-webgpu/adapters/streamStorage.ts';
import type { ParallelWebgpuStreamBatch } from '../../packages/m-charts/src/m-parallel-webgpu/index.ts';
import { createParallelWebgpuBuffers, type ParallelBuffers } from '../../packages/m-charts/src/m-parallel/index.ts';
import { boundParallelBuffers, KeptLineCounts } from '../../packages/m-charts/src/m-parallel/core/keptLineCounts.ts';
import { CpuLineCount, type LineCountRequest } from '../../packages/m-charts/src/m-parallel/core/lineCounting.ts';
import { createRowGrid, createRowSteps } from '../../packages/m-charts/src/m-parallel/core/lineTables.ts';
import { extendColumn, GrowingColumn, PartList } from '../../packages/m-charts/src/plot-engine/core/growingColumn.ts';
import { XyStreamStorage } from '../../packages/m-charts/src/xy-plot/engine/streamColumns.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};

// A column that grows has the same numbers as one array with all parts, whatever the parts are.
for (const isExpected of [false, true]) {
  for (const width of [1, 4]) {
    const column = new GrowingColumn(new Uint16Array(0), 10, { isExpected, width });
    const all: number[] = [];
    let longest = 0;
    for (let round = 0; round < 300; round += 1) {
      const part = Uint16Array.from({ length: Math.floor(random() * 40) * width * (round === 200 ? 100 : 1) }, () => random() * 65_536);
      const before = column.view();
      column.append(part);
      all.push(...part);
      assert.deepEqual([...before], all.slice(0, before.length), 'parts before stay as they are');
      longest = Math.max(longest, part.length);
    }
    assert.deepEqual([...column.view()], all);
    assert.deepEqual([...column.view(100)], all.slice(100 * width));
    assert.ok(column.capacity * width >= all.length && column.capacity * width < Math.max(all.length, longest) * 2 + 10 * width);
  }
}
// The last word of a mask changes when the next rows arrive, whatever the size of the parts is.
for (let round = 0; round < 200; round += 1) {
  let words = Uint32Array.from({ length: 1 + Math.floor(random() * 40) }, () => random() * 2 ** 32);
  const all = [...words];
  for (let step = 0; step < 8; step += 1) {
    const kept = Math.max(0, all.length - Math.floor(random() * 5));
    all.length = kept;
    all.push(...Array.from({ length: words.length - kept + Math.floor(random() * 30) }, () => Math.floor(random() * 2 ** 32)));
    words = extendColumn(words, all.length, kept);
    words.set(all.slice(kept), kept);
    assert.deepEqual([...words], all);
  }
}
// A long column stays where it is, also for views from before.
{
  const column = new GrowingColumn(new Float32Array(0), 1000);
  const part = Float32Array.from({ length: 1_500_000 }, (_, index) => index);
  let count = 0;
  let long: Float32Array | null = null;
  for (let round = 0; round < 40; round += 1) {
    const size = 1 + Math.floor(random() * part.length);
    column.append(part.subarray(0, size));
    const view = column.view();
    count += size;
    assert.deepEqual([view.length, view[count - size], view[count - 1]], [count, 0, size - 1]);
    if (long === null && column.capacity > 2 ** 23) long = view;
    if (long === null) continue;
    view[7] = round;
    assert.equal(long[7], round, 'no copy');
  }
  assert.ok(long !== null && count > long.length * 1.5);
}
// Memory for more rows is not longer than the rows so far, until they need it.
{
  const { Memory } = WebAssembly;
  const bytes: number[] = [];
  WebAssembly.Memory = class extends Memory {
    constructor(descriptor: WebAssembly.MemoryDescriptor) {
      super(descriptor);
      bytes.push(this.buffer.byteLength);
    }
  };
  const column = new GrowingColumn(new Uint8Array(0), 2 ** 25, { isInternal: true });
  for (const rows of [2 ** 27, 2 ** 28 + 9, 2 ** 28 + 2 ** 27]) column.resize(rows, 0);
  WebAssembly.Memory = Memory;
  assert.deepEqual(bytes, [2 ** 25, 2 ** 28 + 2 ** 16]);
}
// It prepares nothing that no browser has room for.
{
  const lengths: number[] = [];
  class Bytes extends Uint8Array {
    constructor(...values: [number]) {
      super(...values);
      lengths.push(this.length);
    }
  }
  const column = new GrowingColumn<Uint8Array>(new Bytes(0), 2 ** 31);
  // One of the pages is written, so that this takes no memory.
  column.resize(2 ** 31 + 7, 0)[2 ** 31] = 1;
  assert.ok(Math.max(...lengths) < 2 ** 32);
}
// Where a page may not share memory, applications still get columns that they can send to a worker. What the library keeps for itself grows in place.
{
  const shared = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer')!;
  Object.defineProperty(globalThis, 'SharedArrayBuffer', { ...shared, value: undefined });
  try {
    const column = new GrowingColumn(new Float32Array(0), 2 ** 23);
    column.append(new Float32Array(3));
    assert.ok(column.view().buffer instanceof ArrayBuffer);
    const own = extendColumn(new Float32Array(3), 2 ** 23);
    assert.ok(!(own.buffer instanceof ArrayBuffer));
    assert.equal(extendColumn(own, 2 ** 24).buffer.byteLength >= 2 ** 26, true);
    own[1] = 7;
    assert.equal(extendColumn(own, 2 ** 23 + 1)[1], 7);
  } finally {
    Object.defineProperty(globalThis, 'SharedArrayBuffer', shared);
  }
}
{
  const list = new PartList<string>();
  for (let part = 0; part < 5; part += 1) list.append(Array.from({ length: 30_000 }, (_, index) => `${part}:${index}`));
  const view = list.view();
  list.append(['late']);
  assert.equal(view.length, 150_000);
  assert.equal(view[70_001], '2:10001');
  assert.equal(view[150_000], undefined);
  assert.deepEqual([...list.view(149_999)], ['4:29999', 'late']);
}

// A histogram source can bring lists of ids and records, or know its rows by their numbers.
for (const knowsIds of [false, true]) {
  const spec: HistogramPlotSpec = { mode: 'histogram', parameters: [], subplots: [] };
  const createBatch = (start: number, count: number): HistogramColumns => ({
    color: Uint32Array.from({ length: count }, (_, row) => start + row),
    ids: Array.from({ length: count }, (_, row) => `row ${start + row}`),
    recordIdentityBySourceIndex: Array.from({ length: count }, (_, row) => ({ id: `record ${start + row}`, sourceIndex: row, table: 'rides' })),
    valuesByParameter: { bytes: Uint8Array.from({ length: count }, (_, row) => start + row), names: Array.from({ length: count }, (_, row) => (row === 1 ? null : `name ${start + row}`)) },
  });
  const source = { batches: (async function* () {})(), expectedCount: 40, spec, ...(knowsIds && { idAt: (row: number) => `known ${row}` }) };
  const first = createBatch(0, 7);
  const storage = new HistogramStreamStorage(first, source, 7);
  storage.append(first);
  const before = storage.getColumns();
  storage.append(createBatch(7, 33));
  const all = createBatch(0, 40);
  const expected = {
    ...all, ids: knowsIds ? all.ids.map((_, row) => `known ${row}`) : all.ids,
    valuesByParameter: { ...all.valuesByParameter, names: Array.from({ length: 40 }, (_, row) => (row === 1 || row === 8 ? null : `name ${row}`)) },
  };
  for (const [columns, count] of [[before, 7], [storage.getColumns(), 40], [storage.getColumns(12), 12]] as const) {
    assert.deepEqual([...columns.ids], expected.ids.slice(0, count));
    assert.deepEqual([...columns.recordIdentityBySourceIndex!], expected.recordIdentityBySourceIndex!.slice(0, count));
    assert.deepEqual([...columns.color!], [...expected.color!].slice(0, count));
    assert.deepEqual([...columns.valuesByParameter.names!], expected.valuesByParameter.names.slice(0, count));
    assert.deepEqual([...columns.valuesByParameter.bytes as Uint8Array], [...all.valuesByParameter.bytes as Uint8Array].slice(0, count));
  }
}

// Parallel columns that arrive in parts, also as compact views and with a type that does not hold later values.
{
  const compact = (values: readonly number[]) => ({
    __parallelCompactGetValue: (row: number) => values[row]!, __parallelCompactNumericView: true, length: values.length,
  }) as unknown as Float32Array;
  const all: Record<string, number[]> = { bytes: [], compact: [], number: [] };
  const colors: number[] = [];
  const domain = { max: 1000, min: 0, span: 1000 };
  let storage: ParallelStreamStorage | undefined;
  let earlier: { buffers: ParallelBuffers; count: number } | undefined;
  for (let part = 0; part < 40; part += 1) {
    const count = 1 + Math.floor(random() * 3000);
    const draw = () => Array.from({ length: count }, () => Math.floor(random() * 200));
    const values = { bytes: draw().map((value) => part < 20 ? value : value + 0.5), compact: draw(), number: draw() };
    const color = Uint8Array.from({ length: count * 4 }, () => random() * 256);
    const start = all.number!.length;
    const batch: ParallelWebgpuStreamBatch = { columns: {
      axisOrder: ['bytes', 'compact', 'number'], color, colorFormat: 'rgba8', ids: Array.from({ length: count }, (_, row) => `r${start + row}`),
      preselectedSourceIndices: Uint32Array.of(count - 1), tableBySourceIndex: new Array<string>(count).fill(`t${part}`),
      ...(part % 2 === 0 && { recordIdentityBySourceIndex: Array.from({ length: count }, (_, row) => ({ id: `i${start + row}`, sourceIndex: row, table: 'x' })) }),
      valuesByAxis: {
        bytes: part < 20 ? Uint8Array.from(values.bytes) : Float32Array.from(values.bytes), compact: compact(values.compact), number: Float32Array.from(values.number),
      },
    } };
    for (const [axis, items] of Object.entries(values)) all[axis]!.push(...items);
    colors.push(...color);
    if (storage === undefined) storage = new ParallelStreamStorage(batch, { batches: (async function* () {})(), domainsByAxis: { bytes: domain, compact: domain, number: domain } });
    else assert.equal(storage.append(batch), count);
    const buffers = storage.getBuffers();
    const total = buffers.recordCount;
    assert.equal(total, start + count);
    for (const [axis, items] of Object.entries(all)) assert.deepEqual(Array.from(buffers.rawValuesByAxis[axis]!), items);
    assert.deepEqual([...buffers.styleBuffers!.color as Uint8Array], colors);
    assert.equal(buffers.ids.length, total);
    assert.equal(buffers.ids[total - 1], `r${total - 1}`);
    assert.equal(buffers.preselectedSourceIndices.at(-1), total - 1);
    assert.equal(buffers.preselectedCount, part + 1);
    assert.deepEqual(buffers.recordIdentityBySourceIndex![total - 1], part % 2 === 0
      ? { id: `i${total - 1}`, sourceIndex: total - 1, table: 'x' } : { id: `r${total - 1}`, sourceIndex: total - 1, table: `t${part}` });
    if (earlier !== undefined) {
      const { buffers: { ids, rawValuesByAxis: { compact, number } }, count } = earlier;
      assert.deepEqual([ids.length, number!.length, compact!.length], [count, count, count], 'buffers before stay as they are');
      assert.equal(compact![count], undefined);
    }
    earlier = { buffers, count: total };
  }
}

// Lists of names can end before the last row of their batch, or go on behind it. The next batch still starts with its own.
{
  let storage: XyStreamStorage | undefined;
  const names: (string | undefined)[] = [];
  for (const [count, length] of [[2, 1], [1, 1], [3, 0], [2, 5], [1, 1]] as const) {
    const start = names.length;
    const values = Float64Array.from({ length: count }, (_, row) => start + row);
    const items = Array.from({ length }, (_, row) => `t${start + row}`);
    const batch = { columns: {
      ids: Array.from(values, String), recordIdentityBySourceIndex: items.map((id) => ({ id, table: 'x' })), tableBySourceIndex: items, x: values, y: { y: values },
    } } as never;
    storage ??= new XyStreamStorage(batch, { capacity: 1, chart: { name: 'line' } as never, isExpected: false });
    storage.append(batch);
    names.push(...Array.from(values, (row) => row - start < length ? `t${row}` : undefined));
    const { ids, recordIdentityBySourceIndex: identities, tableBySourceIndex: tables } = storage.getColumns();
    assert.deepEqual(Array.from(ids), names.map((_, row) => String(row)));
    assert.deepEqual(Array.from(tables!), names);
    assert.deepEqual(Array.from(identities!, (identity) => identity?.id), names);
    assert.deepEqual(Array.from(storage.getColumns(start).tableBySourceIndex!), names.slice(start));
  }
}

// Lines that only count new rows are the same as lines that count all rows.
{
  const total = 900_000;
  const column = () => Float32Array.from({ length: total }, () => random() < 0.01 ? Number.NaN : random() ** 2 * 100);
  const color = new Uint8Array(total * 4).map((_, index) => index % 28 === 3 ? 0 : random() * 256);
  const values = { a: column(), b: column() };
  const show = (count: number, styled: boolean) => createParallelWebgpuBuffers({
    axisOrder: ['a', 'b'], ...(styled && { color: color.subarray(0, count * 4), colorFormat: 'rgba8' as const }),
    ids: { length: count } as unknown as string[], valuesByAxis: { a: values.a.subarray(0, count), b: values.b.subarray(0, count) },
  });
  const selected = new Uint32Array(Math.ceil(total / 32)).fill(0x5555_5555);
  const [a, b] = [createRowGrid(90), createRowGrid(61)].map((grid) => createRowSteps({ max: 80, min: 10 }, grid));
  for (const styled of [false, true]) {
    const kept = new KeptLineCounts<Int32Array>();
    const take = kept.take.bind(kept);
    let followed = 0;
    kept.take = (request) => {
      const earlier = take(request);
      if (earlier !== null) followed += 1;
      return earlier;
    };
    let version = 0;
    const earlier: { buffers?: ParallelBuffers; mask?: Uint32Array } = {};
    for (let count = 240_000; count < total; count += 1 + Math.floor(random() * 90_000)) {
      const buffers = show(count, styled);
      if (earlier.buffers !== undefined) {
        for (const axis of buffers.axisOrder) markAppended(buffers.rawValuesByAxis[axis]!, earlier.buffers.rawValuesByAxis[axis]!);
        if (styled) markAppended(buffers.styleBuffers!, earlier.buffers.styleBuffers!);
      }
      earlier.buffers = buffers;
      // The two layers of a chart, and other steps after a zoom.
      for (const layer of [0, 1]) {
        const marked = layer === 0 ? undefined : selected.slice(0, Math.ceil(count / 32));
        if (marked !== undefined) {
          if (earlier.mask !== undefined) markAppended(marked, earlier.mask);
          earlier.mask = marked;
        }
        const own: ParallelBuffers = { ...buffers, activeMask: marked };
        boundParallelBuffers.add(own);
        const request: LineCountRequest = {
          a: a!, axisA: 'a', axisB: 'b', b: count > 600_000 ? a! : b!, motion: false,
          layer: { buffers: own, count: marked ? Math.ceil(count / 2) : count, grows: true, layer, styled: styled && layer === 0, version: version++ },
        };
        const counter = new CpuLineCount(request, undefined, kept);
        while (!counter.run(0)) assert.ok(counter.started);
        const expected = new CpuLineCount(request);
        assert.ok(expected.run(Infinity));
        assert.deepEqual(counter.table, expected.table, `${count} rows, layer ${layer}, with colors: ${styled}`);
        assert.deepEqual(counter.heavy, expected.heavy);
      }
    }
    assert.ok(followed > 10, `${followed} counts have followed the stream`);
  }
}

// Bins that only count new rows are the same as bins that count all rows.
const spec: HistogramPlotSpec = {
  mode: 'histogram',
  parameters: [
    { key: 'free', kind: 'numeric', label: 'Free' },
    { domain: { max: 0.8, min: 0 }, key: 'fixed', kind: 'numeric', label: 'Fixed' },
    { domain: { max: 3, min: 0 }, key: 'mixed', kind: 'numeric', label: 'Mixed' },
    { categories: [{ encoded: 0, label: 'A', value: 'a' }, { encoded: 1, label: 'B', value: 'b' }], key: 'text', kind: 'categorical', label: 'Text' },
    { categories: [{ encoded: 0, label: 'A', value: 0 }, { encoded: 1, label: 'B', value: 1 }], domain: { max: 1, min: 0 }, key: 'code', kind: 'categorical', label: 'Code' },
  ],
  subplots: ['free', 'fixed', 'mixed', 'text', 'code'].map((key) => ({ id: key, label: key, parameterKey: key })),
} as HistogramPlotSpec;
const wasmSpec = { ...spec, parameters: [spec.parameters[1]!, spec.parameters[4]!], subplots: [spec.subplots[1]!, spec.subplots[4]!] };

const total = 40_000;
const colorCounts = [0, 1, 3, 300];
for (const colorCount of colorCounts) {
  const source = {
    code: Uint8Array.from({ length: total }, () => random() * 3),
    fixed: Float32Array.from({ length: total }, () => (random() < 0.01 ? NaN : random() * 1.1 - 0.1)),
    free: Float64Array.from({ length: total }, (_, row) => (random() < 0.01 ? Infinity : random() * (row < 20_000 ? 5 : 9))),
    mixed: Array.from({ length: total }, () => (random() < 0.1 ? null : random() < 0.1 ? 'x' : random() < 0.1 ? 2n : random() * 3)),
    text: Array.from({ length: total }, () => ['a', 'b', 'c', null, undefined][Math.floor(random() * 5)]),
  };
  // Later rows have colors that earlier ones do not have.
  const color = Uint32Array.from({ length: total }, (_, row) => 0xff + (Math.floor(random() * Math.min(colorCount, 1 + row / 4000)) << 8));
  const ids = new Array<string>(total).fill('');
  const show = (count: number): HistogramColumns => ({
    ...(colorCount > 0 && { color: color.subarray(0, count), colorFormat: 'rgba32' as const }),
    ids: ids.slice(0, count),
    valuesByParameter: Object.fromEntries(Object.entries(source).map(([key, values]) =>
      [key, ArrayBuffer.isView(values) ? values.subarray(0, count) : values.slice(0, count)])),
  });
  for (const [backend, plotSpec] of [['typescript', spec], ['auto', wasmSpec]] as const) {
    const selections = [undefined, Uint32Array.from({ length: 900 }, () => random() * total)];
    const streamed = new AutoHistogramAggregationProvider(backend);
    let columns: HistogramColumns | undefined;
    let count = 0;
    let selectedSourceIndices: Uint32Array | undefined;
    for (let step = 0; count < total; step += 1) {
      count = Math.min(total, count + 1 + Math.floor(random() * 6000));
      const next = show(count);
      if (columns !== undefined) markAppended(next, columns);
      columns = next;
      if (step % 4 === 0) selectedSourceIndices = selections[step / 4 % 2];
      const request = {
        hoverSourceIndex: 77, includeMembership: false, plotSpec, selectedSourceIndices,
        // Another view needs new bins.
        ...(step % 5 === 4 && { viewport: { subplotById: { fixed: { x: { max: 0.6, min: 0.2 }, y: { max: 1, min: 0 } } } } }),
      };
      const found = streamed.build(columns, { ...request, preparedState: streamed.prepare(columns, plotSpec) });
      const { metrics, subplots } = new AutoHistogramAggregationProvider(backend).build(show(count), request);
      const label = `${backend}, ${colorCount} colors, ${count} rows`;
      assert.deepEqual(found.subplots.map(({ bins, domain }) => ({ bins, domain })), subplots.map(({ bins, domain }) => ({ bins, domain })), label);
      assert.deepEqual({ ...found.metrics, aggregateBuildMs: 0 }, { ...metrics, aggregateBuildMs: 0 }, label);
    }
    assert.equal(streamed.getDiagnostics().backend, backend === 'typescript' ? 'typescript' : 'rust-wasm');
    streamed.dispose();
  }
}

// Bins go on from the counts of the first rows, also with hidden, marked and colored rows, until another view needs new bins.
for (const usesKernels of [true, false]) {
  const count = usesKernels ? 400_000 : 60_000;
  const values = Float32Array.from({ length: count }, (_, row) => (random() < 0.01 ? NaN : random() < 0.01 ? 0.5 : random() * (row < count / 2 ? 1 : 1.5)));
  // Later rows have colors that earlier ones do not have.
  const colors = Uint32Array.from({ length: count }, (_, row) => Math.floor(random() * Math.min(300, 1 + row / count * 400)));
  const [allShown, allMarked] = [0, 1].map(() => Uint32Array.from({ length: Math.ceil(count / 32) }, () => random() * 2 ** 32)) as [Uint32Array, Uint32Array];
  /** The bits of the first rows. */
  const cut = (mask: Uint32Array, length: number): Uint32Array => {
    const words = mask.slice(0, Math.ceil(length / 32));
    if (length % 32 > 0) words[words.length - 1]! &= 2 ** (length % 32) - 1;
    return words;
  };
  const means = { usesKernels };
  for (const has of [{}, { mask: true }, { marks: true }, { colors: true }, { colors: true, marks: true, mask: true }] as { colors?: true; marks?: true; mask?: true }[]) {
    let earlier: { colors: EncodedColors | ManyColors | null; marks: Uint32Array | null; mask: Uint32Array | null; rows: BinRows } | null = null;
    let grid!: BinGrid;
    let followed = 0;
    for (let length = 1000, step = 0; length < count; step += 1) {
      length = Math.min(count, length + 1 + Math.floor(random() * count / 20));
      if (step % 8 === 0) {
        const min = random() * 0.7;
        const max = min + random() * 0.7;
        const size = [0.01, 0.1, 0.037][step / 8 % 3]!;
        const firstBin = Math.floor(min / size);
        grid = { binCount: Math.floor(max / size) - firstBin + 1, firstBin, last: max, max, min, origin: 0, size };
      }
      const before = earlier?.colors ?? null;
      const encoded = has.colors && !isMany(before)
        ? encodeColors(length, (start, target) => target.set(colors.subarray(start, start + target.length)), before as EncodedColors | null ?? undefined) : null;
      // At some point, there are too many for classes.
      const many: ManyColors = { painting: { base: colors, paints: [] }, read: (row) => colors[row]! };
      if (isMany(before)) markAppended(many, before);
      const next: NonNullable<typeof earlier> = {
        colors: has.colors ? encoded ?? many : null,
        marks: has.marks ? cut(allMarked, length) : null, mask: has.mask ? cut(allShown, length) : null,
        rows: new BinRows(values.subarray(0, length), grid, means),
      };
      const { marks, mask, rows } = next;
      if (earlier !== null) {
        if (marks) markAppended(marks, earlier.marks!);
        if (mask) markAppended(mask, earlier.mask!);
        if (step % 8 > 0) rows.extend(earlier.rows);
      }
      if (Math.max(rows.countOpenRows(next), rows.countOpenColors(next)) < length) followed += 1;
      const { counts, dropped, marked, stacks } = rows.count(next).read();
      const expected = { counts: new Array<number>(grid.binCount).fill(0), dropped: 0, marked: new Array<number>(grid.binCount).fill(0) };
      const firsts = Array.from({ length: grid.binCount }, () => new Map<number, { count: number; row: number; value: number }>());
      for (let row = 0; row < length; row += 1) {
        const value = values[row]!;
        if (mask && !isMarked(mask, row) || !(value >= grid.min && value <= grid.max)) continue;
        const bin = findBin(grid, value);
        if (bin < 0) {
          expected.dropped += 1;
          continue;
        }
        expected.counts[bin]! += 1;
        if (marks && isMarked(marks, row)) expected.marked[bin]! += 1;
        const known = firsts[bin]!.get(colors[row]!);
        if (known === undefined) firsts[bin]!.set(colors[row]!, { count: 1, row, value });
        else Object.assign(known, { count: known.count + 1, ...(value < known.value && { row, value }) });
      }
      const label = `${Object.keys(has).join()}, ${length} rows, step ${step}, with kernels: ${usesKernels}`;
      assert.deepEqual({ counts: [...counts], dropped, marked: marked && [...marked] }, { ...expected, marked: has.marks ? expected.marked : null }, label);
      if (has.colors) {
        assert.deepEqual(stacks!.map(({ segments }) => segments.map(({ color, count }) => [color, count])), firsts.map((bin) =>
          [...bin].sort(([, left], [, right]) => left.value - right.value || left.row - right.row).map(([color, { count }]) => [color, count])), label);
      }
      earlier = next;
    }
    assert.ok(followed > 10, `${followed} counts have followed the stream`);
  }
}

console.log('Streamed row tests passed');
