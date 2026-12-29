import assert from 'node:assert/strict';

import { createRowMask, rowMaskToIndices } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import { materializeHistogramBinSourceIndices } from '../../packages/m-charts/src/m-histogram/core/aggregation.js';
import { assignBins, countBins, measureNumbers, type NumberColumn } from '../../packages/m-charts/src/m-histogram/core/binCounts.js';
import { classifyValue } from '../../packages/m-charts/src/m-histogram/core/binGrid.js';
import { BinRows } from '../../packages/m-charts/src/m-histogram/core/binRows.js';
import { encodeColors } from '../../packages/m-charts/src/m-histogram/core/colorClasses.js';
import { HistogramRows } from '../../packages/m-charts/src/m-histogram/core/histogramRows.js';
import { collectSourceIndices, getCollectedMask } from '../../packages/m-charts/src/m-histogram/core/sourceIndices.js';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.js';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.js';
import type { HistogramColumns, HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.js';

// More rows than a loop or a kernel counts at once.
const rowCount = 150_001;
let seed = 11;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const createRows = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));

const gaussian = () => 50 + (random() + random() + random() - 1.5) * 40;
const columnsByShape: Record<string, NumberColumn> = {
  ascending: Float64Array.from(createRows((row) => row / 7)),
  bytes: Uint8Array.from(createRows(() => random() * 200)),
  constant: Float32Array.from(createRows(() => 42)),
  // Nearly all values share a cell of the first split, and many also one of the next.
  crowded: Float64Array.from(createRows(() => random() < 0.99 ? 50 + Math.floor(random() * 400) * 1e-12 : random() * 1e6)),
  gaps: Float32Array.from(createRows(() => random() < 0.1 ? [NaN, Infinity, -Infinity][Math.floor(random() * 3)]! : gaussian())),
  // The range is larger than the largest number.
  huge: Float64Array.from(createRows(() => random() < 0.1 ? [NaN, Infinity, -Infinity][Math.floor(random() * 3)]! : (random() * 2 - 1) * 1.7e308)),
  skewed: Float64Array.from(createRows(() => Math.exp(random() * 200 - 180))),
  tenths: Float64Array.from(createRows(() => Math.round(gaussian() * 10) / 10)),
  zeros: Float64Array.from(createRows(() => random() < 0.5 ? random() < 0.5 ? 0 : -0 : random() - 0.5)),
};

// WebAssembly and plain loops give the same counts as this one, for grids whose edges are close to many values.
const grids = [
  { binCount: 40, firstBin: 20, last: 60, max: 60, min: 20.5, origin: 0, size: 1 },
  { binCount: 80, firstBin: 400, last: 48, max: 48, min: 40, origin: 0, size: 0.1 },
  { binCount: 30, firstBin: 0, last: 100, max: 100, min: 0, origin: 0, size: 100 / 30 },
  // The last bin goes on after its edge, and the first one starts before the view.
  { binCount: 3, firstBin: 7, last: 50, max: 55, min: 34.2, origin: -0.3, size: 5 },
  { binCount: 5, firstBin: 0, last: 1, max: -1, min: 1, origin: 0, size: 1 },
];
for (const [shape, values] of Object.entries(columnsByShape)) {
  const colors = Uint32Array.from(createRows(() => Math.floor(random() * 5) * 0x010203));
  const encoded = encodeColors(rowCount, (start, target) => target.set(colors.subarray(start, start + target.length)))!;
  assert.deepEqual(encoded.palette, Uint32Array.from(new Set(colors)), shape);
  const [mask, marks] = [0.7, 0.2].map((share) => createRowMask(createRows((row) => row).filter(() => random() < share), rowCount));
  const isIn = (rows: Uint32Array, row: number) => (rows[row >>> 5]! >>> (row & 31) & 1) === 1;
  for (const grid of grids) {
    const bins = Int32Array.from(values, (value) => classifyValue(grid, value));
    const expected = {
      counts: new Uint32Array(grid.binCount), dropped: 0, firstRows: new Map<number, number>(), marked: new Uint32Array(grid.binCount),
    };
    const classCounts = new Uint32Array(grid.binCount * 5);
    bins.forEach((bin, row) => {
      if (!isIn(mask!, row) || bin === -2) return;
      if (bin < 0) {
        expected.dropped += 1;
        return;
      }
      expected.counts[bin]! += 1;
      if (isIn(marks!, row)) expected.marked[bin]! += 1;
      const place = bin * 5 + encoded.palette.indexOf(colors[row]!);
      classCounts[place]! += 1;
      const first = expected.firstRows.get(place);
      if (first === undefined || values[row]! < values[first]!) expected.firstRows.set(place, row);
    });
    for (const usesKernels of [true, false]) {
      const label = JSON.stringify({ grid, shape, usesKernels });
      const plain = runNow(countBins(values, grid, { colors: null, marks: marks!, mask: mask! }, usesKernels));
      assert.deepEqual([plain.counts, plain.dropped, plain.marked], [expected.counts, expected.dropped, expected.marked], label);
      const colored = runNow(countBins(values, grid, { colors: encoded, marks: null, mask: mask! }, usesKernels));
      assert.deepEqual([colored.counts, colored.dropped, colored.marked], [classCounts, expected.dropped, null], label);
      for (const [place, row] of expected.firstRows) assert.deepEqual([colored.firstRows[place], colored.firstValues[place]! + 0], [row, values[row]! + 0], label);
      const assigned = new Int32Array(rowCount);
      assignBins(values, grid, usesKernels, (part, firstRow) => assigned.set(part, firstRow));
      assert.deepEqual(assigned, bins.map((bin) => Math.max(-1, bin)), label);
    }
  }
  const finite = [...values].filter(Number.isFinite);
  for (const [min, max] of [[-Number.MAX_VALUE, Number.MAX_VALUE], [10, 42]] as const) {
    const inside = finite.filter((value) => value >= min && value <= max);
    for (const usesKernels of [true, false]) assert.deepEqual(runNow(measureNumbers(values, min, max, usesKernels)), {
      invalidCount: rowCount - finite.length, max: inside.reduce((high, value) => Math.max(high, value), -Infinity),
      min: inside.reduce((low, value) => Math.min(low, value), Infinity), outsideCount: finite.length - inside.length,
    }, `${shape} ${min}`);
  }
}

const rowIds = { length: rowCount } as readonly string[];
const palettes = { few: 4, many: 300, one: 1, tooMany: 70_000 };
const createColors = (count: number) => Uint32Array.from(createRows(() => (Math.floor(random() * count) * 0x010305 + 255) >>> 0));
const views = [undefined, { max: 100, min: 0 }, { max: 61.7, min: 33.3 }, { max: 50.4, min: 50.1 }, { max: 50.4, min: 50.1 }, { max: 55, min: 45 }];

for (const backend of ['rust-wasm', 'typescript'] as const) {
  for (const [shape, values] of Object.entries(columnsByShape)) {
    for (const [name, colorCount] of [['none', 0], ...Object.entries(palettes)] as const) {
      // The rare cases need not take part with every column.
      if (name !== 'none' && shape !== 'tenths' && shape !== 'gaps') continue;
      const spec: HistogramPlotSpec = {
        mode: 'histogram', parameters: [{ domain: { max: 100, min: 0 }, key: 'value', kind: 'numeric', label: 'Value' }],
        subplots: [{ id: 'value', label: 'Value', parameterKey: 'value' }],
      };
      const color = colorCount === 0 ? undefined : createColors(colorCount);
      const provider = new AutoHistogramAggregationProvider(backend);
      for (const activeMask of [undefined, createRowMask(createRows((row) => row).filter(() => random() < 0.4), rowCount)]) {
        const columns: HistogramColumns = { activeMask, color, colorFormat: 'rgba32', ids: rowIds, valuesByParameter: { value: values } };
        const preparedState = provider.prepare(columns, spec);
        const selected = Uint32Array.from(createRows((row) => row).filter((row) => row % 11 < 3));
        for (const view of views) {
          const request = {
            hoverSourceIndex: 1234, plotSpec: spec, preparedState, selectedSourceIndices: selected,
            viewport: view && { subplotById: { value: { x: view, y: { max: 1, min: 0 } } } },
          };
          const label = JSON.stringify({ backend, colors: name, hasMask: !!activeMask, shape, view });
          const [subplot] = provider.build(columns, request).subplots;
          const { effectiveBinSize: binSize } = subplot!.continuousBinResolution!;
          const { max, min } = view ?? { max: 100, min: 0 };
          const first = subplot!.bins[0]!.descriptor.index;
          const rowsByBin = subplot!.bins.map((): number[] => []);
          for (let row = 0; row < rowCount; row += 1) {
            const value = values[row]!;
            if (!(value >= min && value <= max) || (activeMask && (activeMask[row >>> 5]! >>> (row & 31) & 1) === 0)) continue;
            // A value at the right edge belongs to the last bar.
            const bin = value === subplot!.bins.at(-1)!.descriptor.max ? rowsByBin.length - 1 : Math.floor(value / binSize) - first;
            rowsByBin[bin]?.push(row);
          }
          for (const rows of rowsByBin) rows.sort((left, right) => values[left]! - values[right]! || left - right);
          assert.deepEqual(subplot!.bins.map((bin) => bin.totalCount), rowsByBin.map((rows) => rows.length), label);
          assert.deepEqual(subplot!.bins.map((bin) => bin.selectedCount),
            rowsByBin.map((rows) => rows.filter((row) => row % 11 < 3).length), label);
          assert.deepEqual(subplot!.bins.map((bin) => bin.hovered), rowsByBin.map((rows) => rows.includes(1234)), label);
          assert.deepEqual(subplot!.bins.map((bin) => bin.stack.map((segment) => [segment.color, segment.count])), rowsByBin.map((rows) => {
            const counts = new Map<number, number>();
            if (color) for (const row of rows) counts.set(color[row]!, (counts.get(color[row]!) ?? 0) + 1);
            return [...counts];
          }), label);
          const middle = rowsByBin.length >> 1;
          assert.deepEqual(materializeHistogramBinSourceIndices(subplot!, middle), Uint32Array.from(rowsByBin[middle]!), label);
          if (view === views[2]) assert.deepEqual(subplot!.sourceIndices, Uint32Array.from(rowsByBin.flat()), label);
        }
      }
      provider.dispose?.();
    }
  }
}

// A deep view far from the start of the domain has bin numbers past 32 bits.
for (const backend of ['rust-wasm', 'typescript'] as const) {
  const values = Float64Array.from({ length: 1000 }, (_, row) => 90 + row * 1e-10);
  const columns: HistogramColumns = { ids: { length: 1000 } as readonly string[], valuesByParameter: { value: values } };
  const spec: HistogramPlotSpec = {
    mode: 'histogram', parameters: [{ domain: { max: 100, min: 0 }, key: 'value', kind: 'numeric', label: 'Value' }],
    subplots: [{ id: 'value', label: 'Value', parameterKey: 'value' }],
  };
  const provider = new AutoHistogramAggregationProvider(backend);
  const { metrics, subplots } = provider.build(columns, {
    plotSpec: spec, preparedState: provider.prepare(columns, spec),
    viewport: { subplotById: { value: { x: { max: values[999]!, min: values[0]! }, y: { max: 1, min: 0 } } } },
  });
  assert.ok(subplots[0]!.bins[0]!.descriptor.index > 2 ** 32, backend);
  assert.equal(metrics.totalCount + metrics.outOfDomainValueCount, 1000, backend);
  assert.ok(metrics.totalCount > 990, backend);
}

// Rows of several bins: ascending and once each, however they come.
for (const size of [100, 60_000]) {
  const parts = [0, 1].map(() => Uint32Array.from({ length: size }, () => random() * size * 4));
  const expected = Uint32Array.from([...new Set(parts.flatMap((part) => [...part]))].sort((a, b) => a - b));
  const rows = collectSourceIndices(parts);
  assert.deepEqual(rows, expected);
  assert.equal(getCollectedMask(rows) !== undefined, size > 100);
  assert.deepEqual(collectSourceIndices([rows]), expected);
  // Empty bins between them change nothing.
  const none = new Uint32Array(0);
  assert.deepEqual(collectSourceIndices([none, parts[0]!, none, parts[1]!, none]), expected);
  assert.deepEqual(collectSourceIndices([rows.slice(20), none, rows.slice(0, 20)]), expected);
}

// Row numbers as the source index do not change which rows are selected, also in a stream whose later rows come from elsewhere.
{
  const count = 5000;
  const ids = (length: number) => ({ length }) as unknown as string[];
  const values = Float64Array.from({ length: count }, () => random());
  const plain = Uint32Array.from(values, (_, row) => row);
  const mixed = plain.map((row) => row < 3000 ? row : 9000 - row);
  for (const [first, whole, isPlain] of [[plain, plain, true], [plain, mixed, false], [mixed, mixed, false], [plain.slice(0, 100), plain, true]] as const) {
    const rows = new HistogramRows({ a: values.slice(0, 2000) }, 2000);
    assert.equal(rows.isPlain(first.slice(0, 2000)), true);
    assert.equal(rows.extend({ ids: ids(count), valuesByParameter: { a: values } }).isPlain(whole), isPlain);
    assert.equal(new HistogramRows({ a: values }, count).isPlain(whole), isPlain);
    const selected = Uint32Array.of(5, 70, 2999, 4001);
    const mask = new HistogramRows({ a: values }, count).getSelectedRows(selected, { ids: ids(count), sourceIndex: whole, valuesByParameter: { a: values } });
    assert.deepEqual(rowMaskToIndices(mask as Uint32Array), Uint32Array.of(5, 70, 2999, isPlain ? 4001 : 4999));
    // The same for the row under the pointer.
    const all = new HistogramRows({ a: values }, count);
    for (const id of [0, 5, 2999, 3001, 4001, count, count + 5, -1, 1.5]) {
      assert.deepEqual(all.getHoveredRows(id, whole), Array.from(whole, (source, row) => source === id ? [row] : []).flat(), `row of ${id}`);
    }
  }
  assert.equal(new HistogramRows({ a: values }, count).isPlain(plain.slice(0, 10)), true);
  assert.deepEqual([3, 12, count].map((id) => new HistogramRows({ a: values }, count).getHoveredRows(id, plain.slice(0, 10))), [[3], [12], []]);
}

// The first rows of a bin, whichever way the numbers go. Equal ones need no look at all rows.
{
  const values = { equal: () => 2, falling: (row: number) => 3 - row / rowCount * 3, rising: (row: number) => row / rowCount * 3, scattered: () => random() * 3 };
  const mask = Uint32Array.from({ length: Math.ceil(rowCount / 32) }, () => random() * 2 ** 32);
  let looks = 0;
  const { findBin } = BinRows.prototype;
  BinRows.prototype.findBin = function (row) {
    looks += 1;
    return findBin.call(this, row);
  };
  for (const [name, create] of Object.entries(values)) {
    const column = Float32Array.from(createRows(create));
    const rows = column.reduce<number[]>((list, value, row) => {
      if (value >= 2 && (mask[row >>> 5]! >>> (row & 31) & 1) === 1) list.push(row);
      return list;
    }, []);
    const sorted = [...rows].sort((left, right) => column[left]! - column[right]! || left - right);
    for (const usesKernels of [true, false]) {
      const bins = new BinRows(column, { binCount: 3, firstBin: 0, last: 3, max: 3, min: 0, origin: 0, size: 1 }, { usesKernels });
      for (const limit of [5, 2_000, Infinity]) {
        looks = 0;
        assert.deepEqual([...bins.read(new Set([2]), mask, { isOrdered: true, limit })], sorted.slice(0, limit), `${name}, the first ${limit}`);
        assert.ok(name !== 'equal' || limit === Infinity || looks < rowCount / 2, `${looks} looks for ${limit} rows`);
        assert.deepEqual([...bins.read(new Set([2]), mask, { isOrdered: false, limit })], rows.slice(0, limit), `${name}, any ${limit}`);
      }
    }
  }
  BinRows.prototype.findBin = findBin;
}
