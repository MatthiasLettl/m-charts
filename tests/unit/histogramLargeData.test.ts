import assert from 'node:assert/strict';

import { createRowMask } from '../../packages/m-charts/src/client-data-view/core/rowMask.js';
import { materializeHistogramBinSourceIndices } from '../../packages/m-charts/src/m-histogram/core/aggregation.js';
import { ColorRanks, MarkedRanks } from '../../packages/m-charts/src/m-histogram/core/orderedRanks.js';
import {
  createTypescriptKernel, RowPasses, type NumberColumn,
} from '../../packages/m-charts/src/m-histogram/core/rowPasses.js';
import { collectSourceIndices, getCollectedMask } from '../../packages/m-charts/src/m-histogram/core/sourceIndices.js';
import { ValueOrder } from '../../packages/m-charts/src/m-histogram/core/valueOrder.js';
import { createWasmKernel } from '../../packages/m-charts/src/m-histogram/core/wasmRowKernel.js';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.js';
import type { HistogramColumns, HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.js';

// More rows than are put in order at once, so that all ways of counting take part.
const rowCount = 150_001;
let seed = 11;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const createRows = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
const passes = { 'rust-wasm': new RowPasses(createWasmKernel()), typescript: new RowPasses(createTypescriptKernel()) };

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

for (const [shape, values] of Object.entries(columnsByShape)) {
  const expected = createRows((row) => row).filter((row) => Number.isFinite(values[row]!))
    .sort((left, right) => values[left]! - values[right]! || left - right);
  const extents = Object.values(passes).map((pass) => pass.measure(values, -Number.MAX_VALUE, Number.MAX_VALUE));
  assert.deepEqual(extents[0], extents[1], shape);
  assert.equal(extents[0]!.isAscending, shape === 'ascending' || shape === 'constant', shape);

  const order = new ValueOrder(values, extents[0]!);
  const mask = createRowMask(expected.filter((row) => row % 3 === 0), rowCount);
  const codes = Uint8Array.from(createRows((row) => row * 7 % 5));
  const marked = new MarkedRanks(order, mask);
  const colored = new ColorRanks(order, codes, { codes, palette: new Uint32Array(5) }, mask);
  // Lookups come at any time, also while rows are still being sorted and ranks are half filled.
  let works = [marked.work(), colored.work()];
  for (let turn = 0; !order.isSorted || !marked.isReady || !colored.isReady; turn += 1) {
    order.sortSome();
    if (works.every((work) => work.next().done)) works = [marked.work(), colored.work()];
    if (turn % 9 !== 0) continue;
    const value = values[expected[Math.floor(random() * expected.length)]!]!;
    assert.equal(order.find(value), expected.findIndex((row) => values[row]! >= value), shape);
    assert.equal(order.find(value, true), 1 + expected.findLastIndex((row) => values[row]! <= value), shape);
    const start = Math.floor(random() * expected.length);
    order.sort(start, start + 100);
  }
  assert.deepEqual(order.getRows() ?? Uint32Array.from(expected.keys()), Uint32Array.from(expected), shape);
  assert.equal(order.getRows() === null, shape === 'ascending' || shape === 'constant', shape);
  for (let check = 0; check < 40; check += 1) {
    const [start, end] = [random(), random()].map((share) => Math.floor(share * (expected.length + 1))).sort((a, b) => a - b);
    const rows = expected.slice(start, end).filter((row) => row % 3 === 0);
    assert.equal(marked.count(end!) - marked.count(start!), rows.length, shape);
    const counts = new Uint32Array(5);
    colored.addCounts(start!, end!, counts, 0);
    assert.deepEqual([...counts], [0, 1, 2, 3, 4].map((code) => rows.filter((row) => codes[row] === code).length), shape);
    const firsts = new Uint32Array(5);
    colored.findFirst(start!, end!, counts, 0, firsts);
    assert.deepEqual([...firsts].map((position, code) => counts[code] === 0 ? undefined : expected[position]),
      [0, 1, 2, 3, 4].map((code) => rows.find((row) => codes[row] === code)), shape);
  }
}

// Rust and TypeScript run the same passes.
{
  const { gaps, tenths } = columnsByShape;
  const [always, base, selected] = [0.1, 0.8, 0.3].map((share) => createRowMask(createRows((row) => row).filter(() => random() < share), rowCount));
  const steps = Int16Array.from(createRows(() => random() * 34 - 1));
  const grid = { binCount: 40, firstBin: 20, last: 60, max: 60, min: 20.5, origin: 0, size: 1 };
  const colors = Uint32Array.from(createRows(() => Math.floor(random() * 255) * 0x010203));
  const results = Object.values(passes).map((pass) => {
    const encoded = pass.encodeColors(rowCount, (start, target) => target.set(colors.subarray(start, start + target.length)))!;
    const bins = new Int32Array(rowCount);
    pass.assign(gaps!, grid, (part, firstRow) => bins.set(part, firstRow));
    return {
      bins, encoded,
      counts: [null, base!].flatMap((mask) => [null, encoded].map((rowColors) => pass.count(gaps!, grid, mask, rowColors))),
      tiles: [null, always!].flatMap((rows) => [null, base!].map((mask) => pass.countTile({
        always: rows, base: mask, channelCount: 3, codes: Uint8Array.from(steps, (step) => Math.abs(step) % 2),
        grids: [{ grid, offset: 0, values: gaps! }, { grid, offset: 120, values: tenths! }], selected: selected!, stepCount: 33, steps, width: 240,
      }))),
    };
  });
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[0]!.encoded.codes!.map((code) => results[0]!.encoded.palette[code]! % 251), Uint8Array.from(colors, (color) => color % 251));
  assert.equal(passes.typescript.encodeColors(rowCount, (start, target) => target.forEach((_, index) => { target[index] = (start + index) % 256; })), null);
}

const rowIds = { length: rowCount } as readonly string[];
const palettes = { few: 4, many: 300, one: 1 };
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
}
