import assert from 'node:assert/strict';

import type { ClientDataPredicate, ClientStyleRule } from '../../packages/m-charts/src/client-data-view/index.ts';
import { composeClientRowColors } from '../../packages/m-charts/src/client-data-view/core/chartProjection.ts';
import { createParallelWebgpuBuffers, type ParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import { createParallelClientDataView, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import { CpuLineCount, countActiveRows, gatherLines, type LineRows } from '../../packages/m-charts/src/m-parallel/core/lineCounting.ts';
import { createRowGrid, createRowSteps, readLineColors } from '../../packages/m-charts/src/m-parallel/core/lineTables.ts';
import { readColumnRange, type NumericColumn } from '../../packages/m-charts/src/m-parallel/core/columnRange.ts';
import { createPalette, getPaintedRows, getStoredColors } from '../../packages/m-charts/src/m-parallel/core/paintedStyles.ts';
import { getOnlyColumn } from '../../packages/m-charts/src/plot-engine/core/paintedColumns.ts';
import { createColumnPacker, createStoredColumn } from '../../packages/m-charts/src/m-parallel-webgpu/core/gpuPages.ts';
import { createLineCounter } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

/** Colors that are painted part by part are the ones of the array for all rows. */

let seed = 5;
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
const count = 150_019;
const column = () => Float32Array.from({ length: count }, () => random() < 0.02 ? Number.NaN : random() * 100);
const source = createParallelWebgpuBuffers({ axisOrder: ['a', 'b'], ids: { length: count } as unknown as string[], valuesByAxis: { a: column(), b: column() } });
const fields = {
  group: { kind: 'categorical', values: Array.from({ length: count }, () => ['x', 'y', 'z', null][Math.floor(random() * 4)]!) },
  number: { kind: 'numeric', values: Int16Array.from({ length: count }, () => random() * 500) },
} as const;

const ramp = { domain: [0, 100], field: 'a', op: 'continuous', range: ['#3b82f600', '#e11d48'] } as const;
const groups = { field: 'group', op: 'categorical', values: { x: '#ff0000', y: '#00ff0080' } } as const;
const between: ClientDataPredicate = { field: 'b', max: 60, min: 20, op: 'between' };
const polygon: ClientDataPredicate = { op: 'pointInPolygon', points: [{ x: 10, y: 10 }, { x: 90, y: 20 }, { x: 50, y: 95 }], xField: 'a', yField: 'b' };
const [a, b, number] = ['a', 'b', 'number'].map((field) => ({ field, op: 'field' }) as const);
const distance = { input: { left: number!, op: 'subtract', right: { op: 'literal', value: 250 } }, op: 'abs' } as const;
const rules: Record<string, ClientStyleRule[]> = {
  calculated: [{
    channels: { color: { op: 'constant', value: '#ff8800' } }, id: 'near',
    when: { comparison: 'lt', left: distance, op: 'compare', right: { left: number!, op: 'divide', right: { op: 'literal', value: 2 } } },
  }],
  compared: [{ channels: { color: groups }, id: 'larger', when: { comparison: 'gt', left: a!, op: 'compare', right: b! } }],
  constant: [{ channels: { color: { op: 'constant', value: '#12345678' } }, id: 'all' }],
  faded: [{ channels: { color: groups, opacity: { op: 'constant', value: 0.4 } }, id: 'groups' }],
  groups: [{ channels: { color: groups }, id: 'groups' }],
  numbers: [{ channels: { color: { ...ramp, domain: [0, 500], field: 'number' } }, id: 'numbers', when: { arg: { op: 'or', args: [between, polygon] }, op: 'not' } }],
  ramp: [{ channels: { color: ramp }, id: 'ramp' }],
  rampOfSome: [{ channels: { color: ramp }, id: 'ramp', when: { field: 'a', max: 50, min: 10, op: 'between' } }],
  someNumbers: [
    { channels: { color: { ...ramp, domain: [100, 130], field: 'number' } }, id: 'ramp' },
    { channels: { color: { op: 'constant', value: '#00ff00' } }, id: 'green', when: { field: 'number', op: 'in', values: [3, 110, 499] } },
  ],
  steepRamp: [{ channels: { color: { ...ramp, domain: [50, 50.01] } }, id: 'ramp' }],
  several: [
    { channels: { color: ramp }, id: 'ramp' },
    { channels: { color: groups }, id: 'groups', when: between },
    { channels: { color: { op: 'constant', value: '#abcdef' } }, id: 'polygon', when: { args: [polygon, { field: 'number', op: 'in', values: [3, 7, 200, 201] }], op: 'and' } },
  ],
};

const steps = [createRowGrid(90), createRowGrid(61)].map((grid) => createRowSteps({ max: 80, min: 10 }, grid));
const lineCounter = createLineCounter()!;
const mask = new Uint32Array(Math.ceil(count / 32)).map((_, word) => word % 9 < 3 ? 0xffff_ffff : word % 9 < 5 ? 0 : random() * 2 ** 32);
mask[mask.length - 1]! &= 2 ** (count % 32) - 1;
const listed = Uint32Array.from({ length: 70_000 }, () => random() * count).sort();

/** How far the colors of a palette may be off, or null for colors that need more than a palette. */
const palettes: Record<string, number | null> = { calculated: 0, compared: null, constant: 0, faded: 0, groups: 0, numbers: null, ramp: 1, rampOfSome: null, several: null, someNumbers: 0, steepRamp: null };
assert.deepEqual(Object.keys(palettes), Object.keys(rules).sort());

let exactPalettes = 0;
function checkPalette(name: string, buffers: ParallelBuffers, most = palettes[name]!): void {
  const { painter, painting } = getPaintedRows(buffers.styleBuffers)!;
  const only = getOnlyColumn(painting);
  const column = (only === undefined ? buffers.rawValuesByAxis.a : only) as NumericColumn | null;
  const range = column && readColumnRange(column)!;
  const palette = column && createPalette(painting, column, createStoredColumn(undefined, range!));
  assert.equal(palette !== null, most !== null, `${name} has a palette`);
  if (palette === null) return;
  const words = new Uint32Array(Math.ceil(count / 2));
  createColumnPacker(column as Float32Array, range!)(0, count, words);
  const colors = new Uint32Array(count);
  painter.paint(0, count, colors);
  const expected = new Uint8Array(colors.buffer);
  const check = (stored: ArrayLike<number>, table: Uint32Array, limit: number) => {
    const found = new Uint8Array(Uint32Array.from({ length: count }, (_, row) => table[stored[row]!]!).buffer);
    const farthest = expected.reduce((most, part, index) => Math.max(most, Math.abs(part - found[index]!)), 0);
    assert.ok(farthest <= limit, `${name} is off by ${farthest}`);
  };
  check(new Uint16Array(words.buffer, 0, count), palette, most);
  const asIs = createStoredColumn(column, range!);
  if (!asIs.exact) return;
  exactPalettes++;
  check(column, createPalette(painting, column, asIs)!, 0);
}

// Colors of the rows themselves are no values that a palette could follow, also when a rule makes all of them lighter.
for (const own of ['color', 'opacity', 'color and opacity']) {
  const styleBuffers = {
    color: Uint8Array.from({ length: count * 4 }, () => random() * 256), colorFormat: 'rgba8' as const,
    opacity: own === 'color' ? new Float32Array(0) : Float32Array.from({ length: count }, random), styledRecordCount: count,
  };
  const buffers = { ...source, styleBuffers: own === 'opacity' ? { ...styleBuffers, color: undefined } as unknown as typeof styleBuffers : styleBuffers };
  for (const channels of [{ opacity: { op: 'constant', value: 0.4 } }, { opacity: { ...groups, values: { x: 0.2, y: 0.7 } } }] as const) {
    const view = createParallelClientDataView({ buffers, fields });
    view.addStyle({ channels, id: 'lighter' });
    const { buffers: painted } = evaluateParallelClientView({ view }, buffers);
    checkPalette(`own ${own}, ${channels.opacity.op}`, painted, null);
  }
}

for (const [name, styles] of Object.entries(rules)) {
  const view = createParallelClientDataView({ buffers: source, fields });
  for (const rule of styles) view.addStyle(rule);
  const evaluation = evaluateParallelClientView({ view }, source);
  const painted = evaluation.buffers;
  assert.ok(getPaintedRows(painted.styleBuffers), `${name} needs no array`);
  checkPalette(name, painted);
  const color = composeClientRowColors(evaluation, true, undefined, false, [25, 95, 170, 255])!;
  const plain: ParallelBuffers = { ...painted, styleBuffers: { color, colorFormat: 'rgba8', opacity: new Float32Array(0), styledRecordCount: count } };
  const lazyColor = Object.getOwnPropertyDescriptor(painted.styleBuffers, 'color')!;
  // Nothing here may write the array for all rows.
  Object.defineProperty(painted.styleBuffers, 'color', { configurable: true, get: () => assert.fail(`${name} read all colors`) });

  const packed = new Uint32Array(color.buffer);
  for (const [from, to] of [[0, count], [33, 40_000], [count - 5, count], [64, 96]] as const) {
    const { colors, shift } = readLineColors(painted, from, to, () => new Uint32Array(to - from + 32))!;
    assert.deepEqual(colors.subarray(from - shift, to - shift), packed.subarray(from, to), name);
  }

  for (const [kind, { activeMask, rows }] of Object.entries({ all: {}, listed: { rows: listed }, some: { activeMask: mask } } as Record<string, { activeMask?: Uint32Array; rows?: Uint32Array }>)) {
    const [counts, lines] = [painted, plain].map((buffers) => {
      const layer: LineRows = {
        buffers: { ...buffers, activeMask }, count: rows?.length ?? countActiveRows(activeMask, count), styled: true, version: 1, ...(rows ? { rows } : {}),
      };
      const request = { a: steps[0]!, axisA: 'a', axisB: 'b', b: steps[1]!, layer, motion: false };
      // With more than two axes, all colors are painted before the first count.
      const more = { ...request, layer: { ...layer, buffers: { ...layer.buffers, axisCount: 3 } } };
      const counters = [[request, lineCounter], [more, lineCounter], [request, null]].map(([lines, counter]) => {
        const lineCount = new CpuLineCount(lines as typeof request, counter as typeof lineCounter | null);
        while (!lineCount.run(0));
        return { heavy: lineCount.heavy, table: lineCount.table.slice() };
      });
      const range = { max: 80, min: 10 };
      const parts = [];
      for (let from = 0; from < 100_000;) {
        const part = gatherLines(layer, 'a', 'b', range, range, createRowGrid(500), from, 30_011);
        parts.push({ ...part, colors: part.colors!.slice(0, part.count * 2), positions: part.positions.slice(0, part.count * 2) });
        if (part.count === 0) break;
        from = part.next;
      }
      return [counters, parts] as const;
    }).reduce<[unknown[], unknown[]]>((all, [counters, parts]) => [[...all[0], ...counters], [...all[1], parts]], [[], []]);
    for (const other of counts.slice(1)) assert.deepEqual(other, counts[0], `${name}, ${kind} rows`);
    assert.deepEqual(lines[0], lines[1], `${name}, lines of ${kind} rows`);
  }

  assert.deepEqual(getStoredColors(painted.styleBuffers), packed, `${name}, stored colors`);
  // An app can still read it.
  Object.defineProperty(painted.styleBuffers, 'color', lazyColor);
  assert.deepEqual(painted.styleBuffers!.color, color, name);
  assert.equal(painted.styleBuffers!.color, painted.styleBuffers!.color);
}

// The colors of the data itself stay as they are.
{
  const color = new Uint8Array(count * 4).map(() => random() * 256);
  const colored = createParallelWebgpuBuffers({
    axisOrder: ['a', 'b'], color, colorFormat: 'rgba8', ids: { length: count } as unknown as string[], valuesByAxis: { a: column(), b: column() },
  });
  const view = createParallelClientDataView({ buffers: colored });
  assert.equal(evaluateParallelClientView({ view }, colored).buffers.styleBuffers, colored.styleBuffers);
  view.addStyle({ channels: { color: { op: 'constant', value: '#ff0000' } }, id: 'red', when: between });
  const { buffers: { rawValuesByAxis, styleBuffers } } = evaluateParallelClientView({ view }, colored);
  const packed = new Uint32Array(color.buffer);
  const values = rawValuesByAxis.b as Float32Array;
  assert.deepEqual(new Uint32Array((styleBuffers!.color as Uint8Array).buffer), packed.map((rgba, row) => values[row]! >= 20 && values[row]! <= 60 ? 0xff00_00ff : rgba));
}

assert.ok(exactPalettes > 0, "some colors come from a column that is stored as it is");
