import assert from 'node:assert/strict';

import { getStylePaints } from '../../packages/m-charts/src/client-data-view/core/styles.ts';
import type {
  ClientDataPredicate, ClientDataTransformation, ClientDataView, ClientDataViewState, ClientStyleRule,
} from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createClientDataView } from '../../packages/m-charts/src/client-data-view/index.ts';
import { createHistogramClientDataView, evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { createXyClientDataView, evaluateXyClientView } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';
import { getStyleColumnKey } from '../../packages/m-charts/src/xy-plot/core/styleColumns.ts';

let seed = 3;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const rowCount = KERNEL_ROWS * 2 + 321;
const a = Float32Array.from({ length: rowCount }, (_, row) => [NaN, Infinity, 0, -0, -3][row % 40] ?? random() * 100);
const b = Float64Array.from({ length: rowCount }, (_, row) => [NaN, 0, 2][row % 61] ?? random() * 10 - 5);
const field = (name: string) => ({ field: name, op: 'field' }) as const;
const literal = (value: number) => ({ op: 'literal', value }) as const;
const finite = (value: number) => value - value === 0 ? value : NaN;

const transformations: readonly ClientDataTransformation[] = [
  { expression: { left: field('a'), op: 'multiply', right: { input: field('b'), op: 'abs' } }, id: 'product', op: 'calculate', output: 'product' },
  { factor: 0.5, id: 'half', input: 'product', offset: -1, op: 'affine', output: 'half' },
  { expression: { branches: [{ value: field('half'), when: { field: 'product', op: 'gt', value: 100 } }], fallback: literal(-7), op: 'case' }, id: 'case', op: 'calculate', output: 'case' },
  { expression: { input: { left: field('b'), op: 'divide', right: field('a') }, op: 'sqrt' }, id: 'root', op: 'calculate', output: 'root' },
  { expression: { input: field('b'), op: 'round' }, id: 'step', op: 'calculate', output: 'step' },
  { direction: 'backward', id: 'change', input: 'half', op: 'difference', orderBy: 'row', output: 'change' },
] as const;
const product = (row: number) => finite(finite(a[row]!) * Math.abs(finite(b[row]!)));
const half = (row: number) => product(row) * 0.5 - 1;
const expected: Record<string, (row: number) => number> = {
  case: (row) => product(row) > 100 ? half(row) : -7,
  half, product,
  root: (row) => finite(Math.sqrt(finite(finite(b[row]!) / finite(a[row]!)))),
  step: (row) => Math.round(finite(b[row]!)),
};
const styles: readonly ClientStyleRule[] = [
  { channels: { color: { domain: [0, 300], field: 'product', op: 'continuous', range: ['#000000', '#ffffff'] } }, id: 'color' },
  { channels: { opacity: { fallback: { op: 'constant', value: 1 }, field: 'step', op: 'categorical', values: { 1: 0.25, 2: 0.5 } } }, id: 'opacity' },
  { channels: { size: { op: 'field', field: 'case' } }, id: 'size', when: { op: 'between', field: 'half', min: 0, max: 60 } },
];
const createFilter = (predicate: ClientDataPredicate) => [{ id: 'filter', predicate }];
const isActive = (mask: Uint32Array, row: number) => (mask[row >>> 5]! >>> (row & 31) & 1) === 1;

// Fields only have values for the active rows, and they are the ones of a loop.
const rows = Uint32Array.from({ length: rowCount }, (_, row) => row);
const view = createClientDataView({
  dataset: { fields: { a: { kind: 'numeric', values: a }, b: { kind: 'numeric', values: b }, row: { kind: 'numeric', values: rows } }, rowCount },
  state: { styles, transformations },
});
const filters: readonly ClientDataPredicate[] = [
  { field: 'b', op: 'gt', value: -1 }, { field: 'a', op: 'lt', value: 50 }, { op: 'and', args: [] },
];
const change = (target: ClientDataView, state: Partial<ClientDataViewState>) => { target.replaceState({ ...target.exportState(), ...state }); };
let first: ReturnType<typeof view.evaluate> | undefined;
for (const predicate of filters) {
  change(view, { filters: createFilter(predicate) });
  const evaluation = view.evaluate();
  const { activeMask, fields } = evaluation;
  for (const [name, read] of Object.entries(expected)) {
    const { values } = fields[name]!;
    for (let row = 0; row < rowCount; row += 1) {
      assert.ok(Object.is((values[row] as number) + 0, (isActive(activeMask, row) ? read(row) : NaN) + 0), `${name} ${row}: ${values[row]} ${read(row)}`);
    }
  }
  let previous = NaN;
  for (let row = 0; row < rowCount; row += 1) {
    if (!isActive(activeMask, row)) continue;
    assert.ok(Object.is(fields.change!.values[row], previous === previous && half(row) === half(row) ? half(row) - previous : NaN));
    previous = half(row);
  }
  const { color, opacity, size } = evaluation.styles;
  for (let row = 0; row < rowCount; row += 1) {
    const active = isActive(activeMask, row);
    const value = product(row);
    assert.equal(color!.assigned[row], Number(active && value === value));
    if (color!.assigned[row]) assert.equal(color!.values[row]! >>> 24, Math.round(Math.max(0, Math.min(1, value / 300)) * 255));
    const step = Math.round(finite(b[row]!));
    assert.equal(opacity!.values[row], active ? { 1: 0.25, 2: 0.5 }[step] ?? 1 : 0);
    assert.equal(size!.values[row], active && half(row) >= 0 && half(row) <= 60 ? Math.fround(Math.max(0, expected.case!(row))) : 0);
  }
  // A filter does not change how a style follows from the columns.
  if (first !== undefined) {
    for (const channel of ['color', 'opacity', 'size'] as const) assert.equal(getStylePaints(evaluation.styles[channel]!), getStylePaints(first.styles[channel]!));
  }
  first ??= evaluation;
}
// Another formula gives new ones, and only for the styles that need it.
change(view, { transformations: transformations.map((transformation) => transformation.id === 'step' ? { ...transformation, expression: { input: field('b'), op: 'floor' } } as ClientDataTransformation : transformation) });
const { fields: changed, styles: next } = view.evaluate();
assert.equal(getStylePaints(next.color!), getStylePaints(first!.styles.color!));
assert.notEqual(getStylePaints(next.opacity!), getStylePaints(first!.styles.opacity!));
assert.ok(b.every((value, row) => Object.is(changed.step!.values[row], Math.floor(finite(value)))));
// Filters on formulas, and a predicate that reads single rows.
change(view, { transformations });
change(view, { filters: [
  { id: 'range', predicate: { field: 'product', max: 200, min: 10, op: 'between' }, stage: 'transformed' },
  { id: 'polygon', predicate: { op: 'pointInPolygon', points: [{ x: 0, y: -4 }, { x: 120, y: 0 }, { x: 0, y: 4 }], xField: 'product', yField: 'b' }, stage: 'transformed' },
  { id: 'valid', predicate: { field: 'root', op: 'isValid' }, stage: 'transformed' },
] });
const { activeMask: found } = view.evaluate();
let count = 0;
for (let row = 0; row < rowCount; row += 1) {
  const x = product(row);
  const y = b[row]!;
  const inside = x >= 10 && x <= 200 && x <= 120 - 30 * Math.abs(y) && expected.root!(row) === expected.root!(row);
  assert.equal(isActive(found, row), inside, `row ${row}: ${x} ${y}`);
  count += Number(inside);
}
assert.ok(count > 1000);

// A formula on the result of another one reads times that are texts.
{
  const origin = 1_766_000_000_123_456_789n;
  const times = Array.from({ length: KERNEL_ROWS }, (_, row) => row % 20 === 0 ? 5 : String(origin + BigInt(row)));
  const { copy, scaled } = createClientDataView({ dataset: { fields: { time: { kind: 'datetime-ns', values: times } }, rowCount: KERNEL_ROWS }, state: { transformations: [
    { expression: field('time'), id: 'copy', op: 'calculate', output: 'copy' }, { factor: 1, id: 'scaled', input: 'copy', offset: -3, op: 'affine', output: 'scaled' },
  ] } }).evaluate().fields;
  assert.deepEqual([...copy!.values], times);
  assert.deepEqual([...scaled!.values], times.map((time) => Number(time) - 3));
}

// Charts keep the column of a formula and its styles when a filter changes. Its axis only spans the visible rows.
const columns = { ids: Array.from({ length: rowCount }, String), x: a, xKey: 'a', y: { b } };
const xyView = createXyClientDataView({ columns, state: { styles: [styles[0]!], transformations: [transformations[0]!] } });
const binding = { view: xyView, yFieldByKey: { b: 'product' } };
change(xyView, { filters: createFilter({ field: 'b', op: 'gt', value: 0 }) });
const before = evaluateXyClientView(binding, columns);
change(xyView, { filters: createFilter({ field: 'b', op: 'gt', value: 4 }) });
const after = evaluateXyClientView(binding, columns);
assert.equal(after.renderColumns.y.b, before.renderColumns.y.b);
assert.equal(getStyleColumnKey(after.renderColumns, 'color'), getStyleColumnKey(before.renderColumns, 'color'));
const visible = Array.from(a, (_, row) => product(row)).filter((value, row) => b[row]! > 4 && value === value);
const { axisByColumn } = after.renderColumns as unknown as { axisByColumn: Record<string, { domain: { max: number; min: number } }> };
assert.deepEqual(axisByColumn.b!.domain, { max: Math.max(...visible), min: Math.min(...visible) });

const histogram = { ids: columns.ids, valuesByParameter: { a, b } };
const histogramBinding = { fieldByParameter: { b: 'product' }, view: createHistogramClientDataView({ columns: histogram, state: { transformations: [transformations[0]!] } }) };
change(histogramBinding.view, { filters: createFilter({ field: 'b', op: 'gt', value: 4 }) });
const bars = evaluateHistogramClientView(histogramBinding, histogram).columns;
assert.equal(bars.parameters!.find(({ key }) => key === 'b')!.domain!.max, Math.max(...visible));
