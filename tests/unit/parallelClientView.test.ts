import assert from 'node:assert/strict';

import { composeClientRowColors } from '../../packages/m-charts/src/client-data-view/core/chartProjection.ts';
import type { ClientDataPredicate, ClientDataViewState } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { createParallelClientDataView, evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import { createParallelPlotBuffers } from '../../packages/m-charts/src/plots/index.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const rowCount = KERNEL_ROWS * 2 + 77;
const x = Float32Array.from({ length: rowCount }, (_, row) => row % 50 === 0 ? NaN : random() * 100);
const y = Float32Array.from({ length: rowCount }, () => random() * 10 - 5);
const kind = Uint8Array.from({ length: rowCount }, () => random() * 6);
const source = createParallelPlotBuffers({
  axisOrder: ['x', 'y', 'kind', 'other'], ids: { length: rowCount } as unknown as string[], valuesByAxis: { kind, other: x, x, y },
});
const transformations = (factor: number): ClientDataViewState['transformations'] => [
  { expression: { left: { field: 'x', op: 'field' }, op: 'multiply', right: { field: 'y', op: 'field' } }, id: 'product', op: 'calculate', output: 'product' },
  { factor, id: 'scaled', input: 'x', offset: 1, op: 'affine', output: 'scaled' },
];
const styles = (last: string): ClientDataViewState['styles'] => [
  { channels: { color: { domain: [-300, 300], field: 'product', op: 'continuous', range: ['#102030', last] } }, id: 'color' },
  { channels: { opacity: { domain: [0, 100], field: 'x', op: 'continuous', range: [0.2, 1] } }, id: 'opacity', when: { field: 'kind', op: 'lt', value: 4 } },
];
const view = createParallelClientDataView({ buffers: source, state: { filters: [], styles: styles('#f0e0d0'), transformations: transformations(2) } });
const binding = { fieldByAxis: { other: 'scaled', y: 'product' }, view };
const change = (state: Partial<ClientDataViewState>) => {
  view.replaceState({ ...view.exportState(), ...state });
  return evaluateParallelClientView(binding, source);
};
const filterBy = (predicate: ClientDataPredicate) => change({ filters: [{ id: 'filter', predicate }] });

/** Compares values, domains and colors of the visible rows with plain loops. */
function check(evaluation: ReturnType<typeof evaluateParallelClientView>, factor: number) {
  const { activeMask, buffers: { domainsByAxis, rawValuesByAxis, styleBuffers } } = evaluation;
  const expected = { kind: (row: number) => kind[row]!, other: (row: number) => x[row]! * factor + 1, x: (row: number) => x[row]!, y: (row: number) => x[row]! * y[row]! };
  const colors = composeClientRowColors(evaluation, true, undefined, false, [25, 95, 170, 255])!;
  const isActive = (row: number) => (activeMask[row >>> 5]! >>> (row & 31) & 1) === 1;
  for (const [axis, read] of Object.entries(expected)) {
    let [max, min] = [-Infinity, Infinity];
    for (let row = 0; row < rowCount; row += 1) {
      if (!isActive(row)) continue;
      const value = read(row);
      assert.ok(Object.is(rawValuesByAxis[axis]![row], value), `${axis} ${row}`);
      if (Number.isNaN(value)) continue;
      max = Math.max(max, value);
      min = Math.min(min, value);
    }
    if (axis === 'y' || axis === 'other') assert.deepEqual(domainsByAxis[axis], { max, min, span: max - min });
  }
  const all = styleBuffers!.color!;
  for (let row = 0; row < rowCount; row += 1) {
    if (isActive(row)) assert.deepEqual(all.slice(row * 4, row * 4 + 4), colors.slice(row * 4, row * 4 + 4), `color ${row}`);
  }
}

// A filter changes which rows there are and the domains that follow from them, but no value and no color.
const first = evaluateParallelClientView(binding, source);
check(first, 2);
const filtered = filterBy({ field: 'x', max: 70, min: 20, op: 'between' });
check(filtered, 2);
assert.equal(filtered.buffers.styleBuffers, first.buffers.styleBuffers);
for (const axis of source.axisOrder) assert.equal(filtered.buffers.rawValuesByAxis[axis], first.buffers.rawValuesByAxis[axis]);
assert.notDeepEqual(filtered.buffers.domainsByAxis.other, first.buffers.domainsByAxis.other);
assert.equal(filtered.buffers.rawValuesByAxis.x, x, 'other axes keep the arrays of the source');

// Rows without an effect on any domain leave everything as it is.
const same = filterBy({ args: [{ field: 'x', max: 70, min: 20, op: 'between' }, { field: 'kind', op: 'gt', value: 9 }], op: 'or' });
assert.equal(same.buffers.rawValuesByAxis, filtered.buffers.rawValuesByAxis);
assert.equal(same.buffers.domainsByAxis, filtered.buffers.domainsByAxis);

// Colors change without the axes, and a formula without the other axes and colors.
const colored = change({ styles: styles('#30f040') });
check(colored, 2);
assert.notEqual(colored.buffers.styleBuffers, filtered.buffers.styleBuffers);
assert.equal(colored.buffers.rawValuesByAxis, same.buffers.rawValuesByAxis);
const scaled = change({ filters: [], transformations: transformations(3) });
check(scaled, 3);
assert.equal(scaled.buffers.styleBuffers, colored.buffers.styleBuffers);
assert.equal(scaled.buffers.rawValuesByAxis.y, colored.buffers.rawValuesByAxis.y);
assert.notEqual(scaled.buffers.rawValuesByAxis.other, colored.buffers.rawValuesByAxis.other);

// Without styles, the ones of the source come back.
assert.equal(change({ styles: [] }).buffers.styleBuffers, undefined);
check(change({ styles: styles('#30f040') }), 3);

// Axes in another order bring their own prepared lines, which only fit the values of the source.
{
  const prepared = { webglSegmentBuffers: {}, webgpuPackedData: {} } as unknown as Pick<typeof source, 'webglSegmentBuffers' | 'webgpuPackedData'>;
  for (const isCalculated of [false, true]) {
    const own = createParallelClientDataView({ buffers: source, state: { transformations: isCalculated ? transformations(2) : [] } });
    const ownBinding = { fieldByAxis: isCalculated ? { other: 'scaled' } : {}, view: own };
    evaluateParallelClientView(ownBinding, { ...source, ...prepared });
    const moved = { ...source, ...prepared, axisOrder: [...source.axisOrder].reverse() };
    const { buffers } = evaluateParallelClientView(ownBinding, moved);
    assert.deepEqual(buffers.axisOrder, moved.axisOrder);
    for (const key of ['webglSegmentBuffers', 'webgpuPackedData'] as const) assert.equal(buffers[key], isCalculated ? undefined : prepared[key], `${key}, ${isCalculated}`);
  }
}
