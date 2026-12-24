import assert from 'node:assert/strict';

import { getNumberedRuleId, getRuleId } from '../../apps/demo/src/state/ruleIds.ts';
import { createTableClientDataView } from '../../packages/m-charts/src/index.ts';

// Filters, transformations and styles share their ids, so an import of any kind takes one.
const view = createTableClientDataView({ columns: { values: { value: [1, 2] } } });
assert.equal(getNumberedRuleId(view, 'style', 2), 'style-2');
view.addStyle({ channels: { opacity: { op: 'constant', value: 1 } }, id: 'style-2' });
view.addFilter({ id: 'style-3', predicate: { field: 'value', op: 'gt', value: 0 } });
view.addTransformation({ factor: 2, id: 'style-4', input: 'value', offset: 0, op: 'affine', output: 'value' });
assert.equal(getNumberedRuleId(view, 'style', 2), 'style-5');
view.addStyle({ channels: { opacity: { op: 'constant', value: 0.5 } }, id: getNumberedRuleId(view, 'style', 2) });
assert.equal(getRuleId(view, 'airport'), 'airport');
assert.equal(getRuleId(view, 'style-3'), 'style-3-1');
