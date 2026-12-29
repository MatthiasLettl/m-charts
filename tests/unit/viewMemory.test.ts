import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { projectClientField, type ClientProjection } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import type { ClientDataTransformation, ClientDataView } from '../../packages/m-charts/src/client-data-view/core/types.ts';
import { evaluateHistogramClientView } from '../../packages/m-charts/src/m-histogram/core/clientView.ts';
import type { HistogramPlotSpec } from '../../packages/m-charts/src/m-histogram/core/index.ts';
import { AutoHistogramAggregationProvider } from '../../packages/m-charts/src/m-histogram/engine/aggregationProvider.ts';
import { evaluateParallelClientView } from '../../packages/m-charts/src/m-parallel/core/clientView.ts';
import { createParallelPlotBuffers, selectParallelRecordIdsByBrushes } from '../../packages/m-charts/src/m-parallel/core/index.ts';
import { evaluateXyClientView } from '../../packages/m-charts/src/xy-plot/core/clientView.ts';
import { createRowRunner } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
/** Counts the results that stay. One pass can leave some that nothing refers to any more. */
async function countKept(results: readonly WeakRef<object>[], limit: number): Promise<number> {
  let count = results.length;
  for (let pass = 0; pass < 5 && count > limit; pass++) {
    // References keep their objects until the end of a task.
    await new Promise((resolve) => { setTimeout(resolve); });
    gc();
    count = results.filter((result) => result.deref() !== undefined).length;
  }
  return count;
}

// A view lets go of what it has calculated before. Each result can take many bytes per row.
const STEPS = 20;
const ROWS = 33_000;
const x = Float64Array.from({ length: ROWS + STEPS * 100 }, (_, row) => row * 7_919 % 1_000);
const kinds = Array.from(x, (_, row) => `kind ${row % 5}`);
const read = (count: number) => ({ kind: { kind: 'categorical', values: kinds.slice(0, count) }, x: { kind: 'numeric', values: x.subarray(0, count) } }) as const;
const field = (name: string) => ({ field: name, op: 'field' }) as const;
const formulas: readonly ClientDataTransformation[] = [
  { factor: 2, id: 'formula', input: 'x', offset: 1, op: 'affine', output: 'result' },
  { expression: { left: field('x'), op: 'multiply', right: field('x') }, id: 'formula', op: 'calculate', output: 'result' },
  { expression: { branches: [{ value: field('x'), when: { field: 'kind', op: 'eq', value: 'kind 1' } }], fallback: { op: 'literal', value: 3 }, op: 'case' }, id: 'formula', op: 'calculate', output: 'result' },
  { expression: { args: [field('kind'), field('x')], op: 'concat' }, id: 'formula', op: 'calculate', output: 'result' },
  { direction: 'backward', id: 'formula', input: 'x', op: 'difference', orderBy: 'x', output: 'result', partitionBy: ['kind'] },
];
const changes: Record<string, (view: ClientDataView, step: number) => void> = {
  filter: (view, step) => { view.updateFilter('source', { id: 'source', predicate: { field: 'x', op: 'gte', value: step } }); },
  rows: (view) => { appendClientViewRows(view, read(view.dataset.rowCount + 100), view.dataset.rowCount + 100); },
};

/** Weak references to the results of each step. */
function change(view: ClientDataView, run: (view: ClientDataView, step: number) => void, isLonger: boolean): readonly WeakRef<object>[] {
  let projection: ClientProjection | undefined;
  return Array.from({ length: STEPS }, (_, step) => {
    run(view, step);
    const evaluation = view.evaluate();
    projection = projectClientField(evaluation.fields.result!, [], undefined, isLonger ? projection : undefined);
    return [evaluation, evaluation.fields.result!, projection].map((result) => new WeakRef(result));
  }).flat();
}

for (const formula of formulas) {
  for (const [name, run] of Object.entries(changes)) {
    const view = createClientDataView({ dataset: { fields: read(ROWS), rowCount: ROWS }, state: {
      filters: [{ id: 'source', predicate: { field: 'x', op: 'gte', value: 0 } }, { id: 'result', predicate: { field: 'result', op: 'ne', value: 5 }, stage: 'transformed' }],
      styles: [{ channels: { color: { field: 'result', op: 'hashedColor' } }, id: 'color' }], transformations: [formula],
    } });
    const results = change(view, run, name === 'rows');
    const count = await countKept(results, 6);
    // The current ones, and a formula that is there with and without the filter.
    assert.ok(count <= 6, `${count} of ${results.length} results stay in memory: ${formula.op} with another ${name}`);
    assert.equal(view.getFilters().length, 2);
  }
}

// The same for what charts make of a view, which itself remembers the rows of its last filters.
{
  const steps = STEPS * 4;
  const [ids, values] = [{ length: ROWS } as readonly string[], x.subarray(0, ROWS)];
  const createBinding = () => ({ view: createClientDataView({ dataset: { fields: { x: { kind: 'numeric', values } }, rowCount: ROWS } }) });
  const [histogram, parallel, xy] = [createBinding(), createBinding(), createBinding()];
  const buffers = createParallelPlotBuffers({ axisOrder: ['x'], ids, valuesByAxis: { x: values } });
  const bars = { ids, valuesByParameter: { x: values } };
  const points = { ids, x: values, xKey: 'x', y: { x: values } };
  const provider = new AutoHistogramAggregationProvider('auto');
  const plotSpec: HistogramPlotSpec = {
    mode: 'histogram', parameters: [{ domain: { max: 1_000, min: 0 }, key: 'x', kind: 'numeric', label: 'X' }], subplots: [{ id: 'x', label: 'X', parameterKey: 'x' }],
  };
  const charts: Record<string, readonly [ClientDataView, () => object]> = {
    histogram: [histogram.view, () => {
      const { columns } = evaluateHistogramClientView(histogram, bars);
      assert.ok(provider.build(columns, { plotSpec }).subplots[0]!.bins.length > 0);
      return columns;
    }],
    parallel: [parallel.view, () => {
      const result = evaluateParallelClientView(parallel, buffers).buffers;
      assert.ok(selectParallelRecordIdsByBrushes(result, { x: { max: 500, min: 100 } }).selectedCount > 0);
      return result;
    }],
    xy: [xy.view, () => evaluateXyClientView(xy, points, [0, 0, 0, 255], 4).renderColumns],
  };
  for (const [name, [view, read]] of Object.entries(charts)) {
    const results = Array.from({ length: steps }, (_, step) => {
      view.replaceState({
        ...view.getState(), filters: [{ id: 'x', predicate: { field: 'x', op: 'gte', value: step } }],
        styles: [{ channels: { color: { domain: [0, 1_000 + step], field: 'x', op: 'continuous', range: ['#ff0000', '#0000ff'] } }, id: 'color' }],
      });
      return [view.evaluate().activeMask, read()].map((result) => new WeakRef(result));
    }).flat();
    const count = await countKept(results, steps / 2);
    assert.ok(count <= steps / 2, `${count} of ${results.length} results stay in memory: ${name}`);
  }
}

// Kernels do not keep the columns of their last job.
{
  const run = () => {
    const values = Float64Array.from({ length: ROWS }, (_, row) => row % 7);
    const mask = new Uint32Array(Math.ceil(ROWS / 32));
    assert.ok(createRowRunner({ max: 3, min: 1, op: 'range', values })!.run(0, ROWS, mask).markedCount > 0);
    return new WeakRef(values);
  };
  assert.equal(await countKept([run()], 0), 0, 'the column of the last kernel stays in memory');
}

// A chart shows a small column of a view without a larger copy.
{
  const values = Int16Array.from({ length: ROWS }, (_, row) => row % 1_000 - 500);
  const own = Float64Array.from(values);
  const view = createClientDataView({ dataset: { fields: { load: { kind: 'numeric', values }, x: { kind: 'numeric', values: own } }, rowCount: ROWS } });
  const { x: shown, y } = evaluateXyClientView({ view, yFieldByKey: { y: 'load' } }, { ids: [], x: own, xKey: 'x', y: { y: own } }, [0, 0, 0, 255], 4).renderColumns;
  assert.ok(shown === own && y.y === values);
}

console.log('View memory passed.');
