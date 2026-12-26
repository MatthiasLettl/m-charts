import assert from 'node:assert/strict';

import type { ClientDataPredicate, ClientStyleRule } from '../../packages/m-charts/src/client-data-view/index.ts';
import { composeClientRowColors } from '../../packages/m-charts/src/client-data-view/core/chartProjection.ts';
import { createParallelWebgpuBuffers, type ParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import { createParallelClientDataView, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import { CpuLineCount, countActiveRows, gatherLines, type LineRows } from '../../packages/m-charts/src/m-parallel/core/lineCounting.ts';
import { createRowGrid, createRowSteps, readLineColors } from '../../packages/m-charts/src/m-parallel/core/lineTables.ts';
import { getPaintedRows } from '../../packages/m-charts/src/m-parallel/core/paintedStyles.ts';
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
const rules: Record<string, ClientStyleRule[]> = {
  constant: [{ channels: { color: { op: 'constant', value: '#12345678' } }, id: 'all' }],
  faded: [{ channels: { color: groups, opacity: { op: 'constant', value: 0.4 } }, id: 'groups' }],
  groups: [{ channels: { color: groups }, id: 'groups' }],
  numbers: [{ channels: { color: { ...ramp, domain: [0, 500], field: 'number' } }, id: 'numbers', when: { arg: { op: 'or', args: [between, polygon] }, op: 'not' } }],
  ramp: [{ channels: { color: ramp }, id: 'ramp' }],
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

for (const [name, styles] of Object.entries(rules)) {
  const view = createParallelClientDataView({ buffers: source, fields });
  for (const rule of styles) view.addStyle(rule);
  const evaluation = evaluateParallelClientView({ view }, source);
  const painted = evaluation.buffers;
  assert.ok(getPaintedRows(painted.styleBuffers), `${name} needs no array`);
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
      const counters = [lineCounter, null].map((counter) => {
        const lineCount = new CpuLineCount(request, counter);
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
