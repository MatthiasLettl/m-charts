import assert from 'node:assert/strict';

import { composeClientRowColors } from '../../packages/m-charts/src/client-data-view/core/chartProjection.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { getStylePaints } from '../../packages/m-charts/src/client-data-view/core/styles.ts';
import type {
  ClientDataset, ClientDataViewState, ClientStyleChannel, ClientStyleRule,
} from '../../packages/m-charts/src/client-data-view/index.ts';
import { createRowPainter, KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

let seed = 3;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;
const rowCount = KERNEL_ROWS * 2 + 777;
const list = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
const wild = () => random() < 0.02 ? pick([NaN, Infinity, -Infinity]) : random() * 12 - 1;
const dataset: ClientDataset = {
  fields: {
    bytes: { kind: 'numeric', values: Uint8Array.from(list(() => random() * 9)) },
    group: { kind: 'categorical', values: list(() => pick(['a', 'b', 'c', null])) },
    narrow: { kind: 'numeric', values: Float32Array.from(list(wild)) },
    wide: { kind: 'numeric', values: Float64Array.from(list(wild)) },
  },
  rowCount,
};
const evaluate = (styles: readonly ClientStyleRule[], filters: ClientDataViewState['filters'] = []) =>
  evaluateClientDataView(dataset, { filters, revision: 0, styles, transformations: [], version: 2 });
const filter = { id: 'f', predicate: { field: 'wide', op: 'lt', value: 6 } } as const;
const places = Uint32Array.from({ length: KERNEL_ROWS + 1001 }, () => random() * rowCount);
const hasRow = (mask: Uint32Array, row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;

const colors: readonly ClientStyleRule[] = [
  { channels: { color: { domain: [0, 10], field: 'wide', op: 'continuous', range: ['#102030', '#ff8800aa'] } }, id: 'ramp' },
  { channels: { color: { clamp: false, domain: [2, 7], field: 'narrow', op: 'continuous', range: ['#ffffff', '#003366'] } }, id: 'open', when: { field: 'bytes', op: 'gt', value: 3 } },
  { channels: { color: { domain: [4, 4], field: 'bytes', op: 'continuous', range: ['#123456', '#abcdef'] } }, id: 'point', when: { field: 'group', op: 'eq', value: 'b' } },
  { channels: { color: { fallback: { op: 'constant', value: '#010203' }, field: 'group', op: 'categorical', values: { a: '#ff0000', c: '#00ff0080' } } }, id: 'groups', when: { field: 'wide', op: 'lt', value: 2 } },
  { channels: { color: { field: 'bytes', op: 'hashedColor' } }, id: 'hash', when: { field: 'narrow', op: 'gt', value: 9 } },
  { channels: { color: { branches: [
    { value: { op: 'constant', value: '#aaaaaa' }, when: { field: 'bytes', op: 'eq', value: 1 } },
    { value: { domain: [0, 1], field: 'narrow', op: 'continuous', range: ['#000000', '#ffffff'] }, when: { field: 'bytes', op: 'lte', value: 2 } },
  ], fallback: { field: 'group', op: 'categorical', values: { b: '#0000ff' } }, op: 'case' } }, id: 'case', when: { field: 'wide', op: 'between', max: 5, min: 4 } },
];
const numbers = (channel: 'opacity' | 'rotation' | 'size'): readonly ClientStyleRule[] => [
  { channels: { [channel]: { clamp: false, domain: [0, 10], field: 'wide', op: 'continuous', range: [-0.3, 1.7] } }, id: 'ramp' },
  { channels: { [channel]: { op: 'constant', value: 0.35 } }, id: 'constant', when: { field: 'bytes', op: 'eq', value: 5 } },
  { channels: { [channel]: { field: 'group', op: 'categorical', values: { a: 0.1, b: 3 } } }, id: 'groups', when: { field: 'bytes', op: 'gt', value: 6 } },
  { channels: { [channel]: { field: 'wide', op: 'field' } }, id: 'column', when: { field: 'bytes', op: 'eq', value: 2 } },
  { channels: { [channel]: { field: 'narrow', op: 'field' } }, id: 'narrow', when: { field: 'bytes', op: 'eq', value: 3 } },
];

// Painted rows have the same style as the arrays of the channel, bit by bit, for each rule and for all of them.
const check = (channel: Exclude<ClientStyleChannel, 'shape'>, rules: readonly ClientStyleRule[]) => {
  const { activeMask, styles } = evaluate(rules, [filter]);
  const computed = styles[channel]!;
  const paints = getStylePaints(computed);
  assert.ok(paints, `${channel}: ${rules.map(({ id }) => id).join()}`);
  const words = new Uint32Array(rowCount);
  const painter = createRowPainter({ base: 7, paints })!;
  // Parts can start in the middle of a block.
  painter.paint(0, 4096, words);
  painter.paint(4096, rowCount, words);
  // The same rows in any order.
  const picked = new Uint32Array(places.length);
  painter.paintRows(places, picked);
  places.forEach((row, index) => { if (picked[index] !== words[row]) assert.fail(`${channel} of row ${row} in a list`); });
  const painted = channel === 'color' ? words : new Float32Array(words.buffer);
  const { assigned, values } = computed;
  const base = channel === 'color' ? 7 : new Float32Array(Uint32Array.of(7).buffer)[0]!;
  for (let row = 0; row < rowCount; row += 1) {
    if (!hasRow(activeMask, row)) assert.equal(assigned[row], 0);
    else if (painted[row] !== (assigned[row] ? values[row] : base)) assert.fail(`${rules.map(({ id }) => id).join()} row ${row}: ${painted[row]} instead of ${values[row]}`);
  }
};
for (const rule of colors) check('color', [rule]);
check('color', colors);
for (const channel of ['opacity', 'rotation', 'size'] as const) {
  for (const rule of numbers(channel)) check(channel, [rule]);
  check(channel, numbers(channel));
}

// The composition with source colors and one opacity does not depend on the way it is computed.
{
  const source = Uint32Array.from(list(() => random() * 2 ** 32));
  const opacity: ClientStyleRule = { channels: { opacity: { op: 'constant', value: 0.5 } }, id: 'opacity' };
  const opaque: readonly ClientStyleRule[] = [
    { channels: { color: { domain: [0, 10], field: 'wide', op: 'continuous', range: ['#102030', '#ff8800'] } }, id: 'ramp' }, colors[3]!,
  ];
  for (const { preserve, rules } of [
    { preserve: true, rules: colors }, { preserve: false, rules: colors }, { preserve: false, rules: [...opaque, opacity] },
  ]) {
    const evaluation = evaluate(rules);
    const fast = composeClientRowColors(evaluation, preserve, source, true, [1, 2, 3, 200]);
    // Plain arrays have no paints.
    const { color, opacity: faded } = evaluation.styles;
    const slow = composeClientRowColors({
      ...evaluation, styles: { color: { assigned: color!.assigned, values: color!.values }, opacity: faded },
    }, preserve, source, true, [1, 2, 3, 200]);
    assert.deepEqual(fast, slow);
  }
}

// The largest number below a half does not round up.
{
  const halves = Float64Array.from({ length: KERNEL_ROWS }, (_, row) => [0.49999999999999994, 0.5, 0.2, 1][row % 4]!);
  const rule = { channels: { color: { domain: [0, 1], field: 'halves', op: 'continuous', range: ['#000000', '#010101'] } }, id: 'halves' } as const;
  const { styles } = evaluateClientDataView({ fields: { halves: { kind: 'numeric', values: halves } }, rowCount: KERNEL_ROWS }, { filters: [], revision: 0, styles: [rule], transformations: [], version: 2 });
  assert.deepEqual([...styles.color!.values.subarray(0, 4)], [0xff, 0x0101_01ff, 0xff, 0x0101_01ff]);
}

// One color for all rows stays known without looking at them, and errors still come at once.
assert.equal(evaluate([{ channels: { color: { op: 'constant', value: '#11223344' } }, id: 'one' }]).styles.color!.constant, 0x11223344);
assert.equal(evaluate([{ channels: { color: { op: 'constant', value: '#11223344' } }, id: 'one' }], [filter]).styles.color!.constant, undefined);
assert.throws(() => evaluate([{ channels: { color: { field: 'group', op: 'field' } }, id: 'bad' }]), /must use #RRGGBB/u);

console.log('Row paint tests passed');
