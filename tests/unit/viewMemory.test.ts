import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { appendClientViewRows, createClientDataView } from '../../packages/m-charts/src/client-data-view/core/controller.ts';
import { projectClientField, type ClientProjection } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import type { ClientDataTransformation, ClientDataView } from '../../packages/m-charts/src/client-data-view/core/types.ts';

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;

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
    // References keep their objects until the end of a task.
    await new Promise((resolve) => { setTimeout(resolve); });
    collectGarbage();
    const count = results.filter((result) => result.deref() !== undefined).length;
    // The current ones, and a formula that is there with and without the filter.
    assert.ok(count <= 6, `${count} of ${results.length} results stay in memory: ${formula.op} with another ${name}`);
    assert.equal(view.getFilters().length, 2);
  }
}

// The kernels belong to all charts, so they do not keep the last column they have read.
function readColumn(): WeakRef<object> {
  const values = x.slice();
  const view = createClientDataView({ dataset: { fields: { x: { kind: 'numeric', values } }, rowCount: values.length }, state: { filters: [{ id: 'x', predicate: { field: 'x', op: 'gte', value: 9 } }] } });
  assert.ok(view.evaluate().metrics.activeRowCount < values.length);
  view.dispose();
  return new WeakRef(values);
}
const column = readColumn();
await new Promise((resolve) => { setTimeout(resolve); });
collectGarbage();
assert.ok(column.deref() === undefined, 'A column goes with its view.');

console.log('View memory passed.');
