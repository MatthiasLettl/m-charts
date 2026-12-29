import assert from 'node:assert/strict';

import { composeClientRowColors, createClientRowPainting } from '../../packages/m-charts/src/client-data-view/core/chartProjection.ts';
import { evaluateClientDataView } from '../../packages/m-charts/src/client-data-view/core/evaluator.ts';
import { getStylePaints } from '../../packages/m-charts/src/client-data-view/core/styles.ts';
import type { ClientDataSet, ClientDataViewState, ClientStyleRule } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { packForm } from '../../packages/m-charts/src/m-scatter/core/pointStyles.ts';
import { createRowPainter, KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { createXyClientDataView, evaluateXyClientView } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const rowCount = KERNEL_ROWS + 1234;
const list = <T>(create: (row: number) => T) => Array.from({ length: rowCount }, (_, row) => create(row));
const a = Float32Array.from(list(() => random() < 0.02 ? NaN : random() * 100));
const b = Float64Array.from(list(() => random() * 10 - 5));
const kinds = list(() => ['one', 'two', 'three'][Math.floor(random() * 3)]!);
const dataset: ClientDataSet = {
  fields: { a: { kind: 'numeric', values: a }, b: { kind: 'numeric', values: b }, kind: { kind: 'categorical', values: kinds } }, rowCount,
};
const evaluate = (state: Partial<ClientDataViewState>) =>
  evaluateClientDataView(dataset, { filters: [], revision: 0, styles: [], transformations: [], version: 2, ...state } as ClientDataViewState);

const colors: readonly ClientStyleRule[][] = [
  [],
  [{ channels: { color: { op: 'constant', value: '#3366CC80' } }, id: 'color' }],
  [{ channels: { color: { op: 'constant', value: '#3366CC80' } }, id: 'color', when: { field: 'b', op: 'gt', value: 1 } }],
  [{ channels: { color: { domain: [0, 80], field: 'a', op: 'continuous', range: ['#10203040', '#F0E0D0C0'] } }, id: 'color' }],
  [
    { channels: { color: { field: 'kind', op: 'hashedColor' } }, id: 'color', when: { field: 'a', op: 'lt', value: 60 } },
    { channels: { color: { domain: [-5, 5], field: 'b', op: 'continuous', range: ['#ff000099', '#0000ff'] } }, id: 'other', when: { field: 'kind', op: 'eq', value: 'two' } },
  ],
];
const opacities: readonly ClientStyleRule[][] = [
  [],
  [{ channels: { opacity: { op: 'constant', value: 0.35 } }, id: 'opacity' }],
  [{ channels: { opacity: { domain: [0, 100], field: 'a', op: 'continuous', range: [0.1, 1] } }, id: 'opacity' }],
  [{ channels: { opacity: { fallback: { op: 'constant', value: 0.9 }, field: 'kind', op: 'categorical', values: { one: 0.25 } } }, id: 'opacity', when: { field: 'b', op: 'lt', value: 2 } }],
];
const ownOpacity = Float32Array.from(list((row) => [0, 1, NaN][row % 50] ?? random()));
const ownBytes = Uint8Array.from({ length: rowCount * 4 }, (_, at) => at % 4 === 3 && at % 5 === 0
  ? Math.round(255 * ownOpacity[at >>> 2]!) : random() * 256);
const ownWords = Uint32Array.from(list(() => random() * 2 ** 32));
const fallback = [25, 95, 170, 200];

// Kernels compose the same colors as a loop over arrays with a style for each row.
let count = 0;
for (const color of colors) for (const opacity of opacities) {
  if (color.length + opacity.length === 0) continue;
  const evaluation = evaluate({ styles: [...color, ...opacity] });
  const written = { ...evaluation, styles: Object.fromEntries(Object.entries(evaluation.styles).map(([key, { assigned, constant, values }]) =>
    [key, { assigned, ...(constant !== undefined && { constant }), values }])) };
  for (const [source, isPacked] of [[undefined, false], [ownBytes, false], [ownWords, true]] as const) {
    for (const own of [undefined, ownOpacity]) for (const preserve of [true, false]) {
      const name = JSON.stringify([color, opacity, isPacked, source !== undefined, own !== undefined, preserve]);
      const args = [preserve, source, isPacked, fallback, own] as const;
      const painting = createClientRowPainting(evaluation, ...args, true);
      assert.ok(painting, name);
      assert.equal(createClientRowPainting(written, ...args, true), null);
      const painted = new Uint8Array(rowCount * 4);
      createRowPainter(painting)!.paint(0, rowCount, new Uint32Array(painted.buffer));
      const expected = composeClientRowColors(written, ...args)!;
      const different = painted.findIndex((byte, at) => byte !== expected[at]);
      assert.equal(different, -1, `${name}: row ${different >>> 2}`);
      const other = new Uint32Array(rowCount);
      createRowPainter(createClientRowPainting(evaluation, ...args)!)!.paint(0, rowCount, other);
      assert.ok(other.every((rgba, row) => rgba === new DataView(expected.buffer).getUint32(row * 4)), name);
      count += 1;
    }
  }
}
assert.equal(count, 19 * 12);

// Shapes are painted as whole numbers, with or without shapes of the source below.
const shapeRules: readonly ClientStyleRule[] = [
  { channels: { shape: { domain: [0, 100], field: 'a', op: 'continuous', range: [0, 4] } }, id: 'ramp' },
  { channels: { shape: { field: 'b', op: 'field' } }, id: 'field', when: { field: 'kind', op: 'eq', value: 'one' } },
  { channels: { shape: { op: 'constant', value: 3 } }, id: 'constant', when: { field: 'a', op: 'gt', value: 95 } },
  { channels: { shape: { field: 'kind', op: 'categorical', values: { two: 2 } } }, id: 'kind', when: { field: 'b', op: 'gt', value: 0 } },
];
const { shape } = evaluate({ styles: shapeRules }).styles;
const paints = getStylePaints(shape!)!;
const numbers = new Float32Array(rowCount);
createRowPainter({ base: 0, paints })!.paint(0, rowCount, new Uint32Array(numbers.buffer));
assert.deepEqual([...new Set(numbers)].sort(), [0, 1, 2, 3, 4]);
assert.ok(numbers.every((value, row) => value === (shape!.assigned[row] === 0 ? 0 : shape!.values[row])));
const ownShapes = Uint8Array.from(list(() => random() * 5));
const columns = { ids: list(String), shape: ownShapes, x: a, xKey: 'a', y: { b } };
const view = createXyClientDataView({ columns, fields: { kind: dataset.fields.kind! }, state: { styles: shapeRules } });
const painted = view.evaluate().styles.shape!;
const own = { assigned: painted.assigned, values: painted.values };
const fail = { get: () => assert.fail('A chart that paints rows needs no styles of all rows.') };
Object.defineProperties(painted, { assigned: fail, values: fail });
const shapes = evaluateXyClientView({ view }, columns).renderColumns.shape!;
assert.ok(shapes instanceof Uint8Array && shapes.every((value, row) => value === (own.assigned[row] === 0 ? ownShapes[row] : own.values[row])));

// Forms are the same as the ones of the packer for single marks.
const rotations = Float32Array.from(list((row) => [0, -0, NaN, Infinity, 1e20, -1e9, Math.PI, 2 * Math.PI][row] ?? (random() - 0.5) * 40));
const sizes = Float32Array.from(list((row) => [0, -1, NaN, Infinity, 1e-6, 1e-4, 70_000, 65_504][row] ?? random() * 10 ** (random() * 6 - 3)));
const forms = new Uint32Array(rowCount);
createRowPainter({
  rotation: { base: new Uint32Array(rotations.buffer), paints: [] }, shape: { base: new Uint32Array(numbers.buffer), paints: [] },
  size: { base: new Uint32Array(sizes.buffer), paints: [] },
})!.paint(0, rowCount, forms);
forms.forEach((form, row) => {
  assert.equal(form, packForm(numbers[row]!, rotations[row]!, sizes[row]!), `row ${row}: ${numbers[row]} ${rotations[row]} ${sizes[row]}`);
});
