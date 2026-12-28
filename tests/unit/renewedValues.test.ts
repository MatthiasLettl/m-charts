import assert from 'node:assert/strict';

import { decodeClientField } from '../../packages/m-charts/src/client-data-view/core/encoding.ts';
import { createClientDataView, type ClientDataField } from '../../packages/m-charts/src/client-data-view/index.ts';

const numeric = (values: ClientDataField['values']): ClientDataField => ({ kind: 'numeric', values });
const load = Float64Array.of(1, 2, 3);
const names = ['a', 'b', 'c'];
const time = decodeClientField(Float64Array.of(1, 2, 3), { encodedScale: 2, kind: 'numeric' });
const createView = () => createClientDataView({
  dataset: { fields: { load: numeric(load), name: { kind: 'categorical', values: names }, other: numeric(load), time }, rowCount: 3 },
  state: { filters: [{ id: 'some', predicate: { field: 'load', op: 'gt', value: 1 } }], styles: [], transformations: [{ factor: 2, id: 'double', input: 'time', offset: 0, op: 'affine', output: 'double' }] },
});

// Charts know an array by the object. So one that was filled again is another object for them, and the same one for the application.
{
  const view = createView();
  const before = view.evaluate();
  assert.equal(before.fields.load!.values, load);
  load.set([5, 0, 7]);
  names[1] = 'z';
  view.updateFields({ load: numeric(load), name: { kind: 'categorical', values: names } });
  const { activeMask, fields } = view.evaluate();
  assert.equal(activeMask[0], 0b101);
  assert.ok(fields.load!.values !== load && fields.name!.values !== names);
  assert.deepEqual([...fields.load!.values as Float64Array], [5, 0, 7]);
  assert.equal((fields.load!.values as Float64Array).buffer, load.buffer, 'numbers are not copied');
  assert.deepEqual(fields.name!.values, ['a', 'z', 'c']);
  assert.equal(fields.other!.values, fields.load!.values, 'fields with one array still have one');
  assert.equal(fields.time, time, 'what follows from other values stays');
  assert.equal(view.dataset.fields.load!.values, load);
  assert.equal(view.dataset.fields.name!.values, names);
  // Once more, also with another array for the same memory.
  for (const values of [load, new Float64Array(load.buffer)]) {
    view.updateFields({ load: numeric(values) });
    const { fields: next } = view.evaluate();
    assert.ok(next.load!.values !== fields.load!.values && next.load!.values !== values);
    assert.equal(view.dataset.fields.load!.values, values);
  }
  // New arrays, and fields that a view has made, are what they are.
  const fresh = Float64Array.of(1, 2, 3);
  const { double } = view.evaluate().fields;
  view.updateFields({ copy: double!, fresh: numeric(fresh), time });
  assert.equal(view.evaluate().fields.fresh!.values, fresh);
  assert.equal(view.evaluate().fields.time, time);
  assert.equal(view.evaluate().fields.copy, double);
}

// A listener can fill an array again that is new for the view.
{
  const view = createView();
  const fresh = Float64Array.of(1, 2, 0);
  let next: unknown;
  const stop = view.on('change', () => {
    stop();
    fresh.set([2, 0, 1]);
    view.updateFields({ load: numeric(fresh) });
    next = view.evaluate().fields.load!.values;
  });
  view.updateFields({ load: numeric(fresh) });
  assert.ok(next !== fresh && (next as Float64Array).buffer === fresh.buffer);
}

// A chart can refuse the new values. Then all stays as it was.
{
  const view = createView();
  const { dataset } = view;
  const { fields } = view.evaluate();
  const stop = view.validateWith((evaluation) => { if (evaluation.fields.load!.values !== fields.load!.values) throw new Error('no'); });
  assert.throws(() => view.updateFields({ load: numeric(load) }), /no/);
  assert.equal(view.dataset, dataset);
  assert.equal(view.evaluate().fields.load, fields.load);
  stop();
}

// A worker gets the values that the view has.
{
  let seen: ClientDataField | undefined;
  const view = createClientDataView({
    asyncEvaluator: { evaluate(dataset) { seen = dataset.fields.load; return Promise.resolve(view.evaluate()); } },
    dataset: { fields: { load: numeric(load) }, rowCount: 3 },
  });
  view.updateFields({ load: numeric(load) });
  await view.replaceStateAsync(view.getState());
  assert.equal(seen, view.evaluate().fields.load);
}

console.log('Renewed values passed.');
