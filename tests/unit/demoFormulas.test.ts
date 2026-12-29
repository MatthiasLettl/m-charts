import assert from 'node:assert/strict';

import { FORMULA_CHARTS, type FormulaChart } from '../../apps/demo/src/data/formulas/charts.ts';
import { FormulaError, listFields, parseNumber, parseTest, type FormulaScope } from '../../apps/demo/src/data/formulas/parse.ts';
import { createFormulaRules, movesRows, replaceFormulaRules, settleFormulas, type Formulas } from '../../apps/demo/src/data/formulas/rules.ts';
import { createClientDataView, type ClientDataExpression, type ClientDataPredicate } from '../../packages/m-charts/src/client-data-view/index.ts';

const scope: FormulaScope = {
  constants: new Map([['a', 0.5]]), fields: new Map([['signal', 'signalValue'], ['zone', 'zone']]), ranges: new Map([['signalValue', { max: 90, min: 10 }]]),
};
const signalValue = [10, 30, 50, 70, 90];
const zone = ['Airport', 'City', 'City', 'Suburbs', 'Airport'];
const createView = () => createClientDataView({ dataset: { fields: { signalValue: { kind: 'numeric', values: signalValue }, zone: { kind: 'categorical', values: zone } }, rowCount: 5 } });
const calculate = (text: string) => {
  const view = createView();
  const expression: ClientDataExpression = parseNumber(text, scope);
  view.addTransformation({ expression, id: 'x', op: 'calculate', output: 'x' });
  return Array.from(view.evaluate().fields.x!.values, (value) => (typeof value === 'number' ? Math.round(value * 1e6) / 1e6 : value));
};
const keep = (text: string) => {
  const view = createView();
  const predicate: ClientDataPredicate = parseTest(text, scope);
  view.addFilter({ id: 'x', predicate });
  return [...view.evaluate().activeSourceIndices];
};

// The usual order of operations, and names in any case.
assert.deepEqual(calculate('1 + Signal * 2'), [21, 61, 101, 141, 181]);
assert.deepEqual(calculate('(1 + signal) * 2 - 2 ^ 3 / 4'), [20, 60, 100, 140, 180]);
assert.deepEqual(calculate('-signal ^ 2'), [-100, -900, -2500, -4900, -8100]);
assert.deepEqual(calculate('2 ^ -1 * signal'), [5, 15, 25, 35, 45]);
assert.deepEqual(calculate('100 - signal - 5 - .5e1'), [80, 60, 40, 20, 0]);
// The rest is never negative.
assert.deepEqual(calculate('(signal - 60) % 40'), [30, 10, 30, 10, 30]);
assert.deepEqual(calculate('share(signal)'), [0, 0.25, 0.5, 0.75, 1]);
assert.deepEqual(calculate('wave(share(signal))'), [0, 0.5, 1, 0.5, 0]);
assert.deepEqual(calculate('mix(100, 200, share(signal))'), [100, 125, 150, 175, 200]);
assert.deepEqual(calculate('if(signal > 40 and not zone = "City", max(signal, 80), min(signal, 20))'), [10, 20, 20, 80, 90]);
assert.deepEqual(calculate('round(sqrt(abs(signal - 90)))'), [9, 8, 6, 4, 0]);
// Constants are one number, whatever the formula does with them.
assert.deepEqual(parseNumber('(a * 4 + 1) % 2 + floor(2.7)', scope), { op: 'literal', value: 3 });

// The same numbers as JavaScript, to the last digit, so that people can compare them.
{
  const [ride, count] = [Float64Array.from({ length: 4900 }, (_, row) => row + 1), 4900];
  const rideScope = { constants: new Map([['a', 0.1]]), fields: new Map([['ride', 'ride']]), ranges: new Map([['ride', { max: 49, min: 0 }]]) };
  for (const [text, run] of [
    ['ride / 49', (x) => x / 49], ['ride % 49', (x) => x % 49], ['ride / 0.3 / 7', (x) => x / 0.3 / 7], ['ride + 0.1 + 0.2', (x) => x + 0.1 + 0.2], ['ride - 0.7 + 0.1', (x) => x - 0.7 + 0.1],
    ['ride * 0.1 * 3', (x) => x * 0.1 * 3], ['ride * 0.1 * -4', (x) => x * 0.1 * -4], ['-ride * 0.3', (x) => -x * 0.3], ['ride / 8 * 0.7 / 0.5', (x) => x / 8 * 0.7 / 0.5], ['share(ride) * 3 + a', (x) => x / 49 * 3 + 0.1],
  ] as const satisfies readonly (readonly [string, (x: number) => number])[]) {
    const view = createClientDataView({ dataset: { fields: { ride: { kind: 'numeric', values: ride } }, rowCount: count } });
    view.addTransformation({ expression: parseNumber(text, rideScope), id: 'x', op: 'calculate', output: 'x' });
    assert.deepEqual(Array.from(view.evaluate().fields.x!.values as ArrayLike<number>), Array.from(ride, run), text);
  }
  for (const [text, rows] of [['ride % 49 = 0', 100], ['ride / 49 = 1', 1], ['share(ride) = 1', 1], ['ride % 1 = 0', 4900]] as const) {
    const view = createClientDataView({ dataset: { fields: { ride: { kind: 'numeric', values: ride } }, rowCount: count } });
    view.addFilter({ id: 'x', predicate: parseTest(text, rideScope) });
    assert.equal(view.evaluate().metrics.activeRowCount, rows, text);
  }
  // Powers of two never round, so those factors still are one.
  assert.deepEqual(parseNumber('ride * 0.3 / 4 * 2', rideScope), { left: { field: 'ride', op: 'field' }, op: 'multiply', right: { op: 'literal', value: 0.15 } });
}

assert.deepEqual(keep('signal > 40'), [2, 3, 4]);
assert.deepEqual(keep('40 >= signal'), [0, 1]);
assert.deepEqual(keep('signal > 40 and signal < 80 or zone = "airport"'), [2, 3]);
assert.deepEqual(keep('(signal > 40 and signal < 80) or zone == \'Airport\''), [0, 2, 3, 4]);
assert.deepEqual(keep('not (signal != 30)'), [1]);
assert.deepEqual(keep('contains(zone, "PORT")'), [0, 4]);
assert.deepEqual(keep('signal * 2 <= 100 * a + 50'), [0, 1, 2]);
assert.deepEqual([...listFields(parseTest('signal > 1 and contains(zone, "a")', scope))], ['signalValue', 'zone']);

for (const [text, problem, name] of [
  ['1 +', 'end', ''], ['', 'end', ''], ['(1 + 2', 'end', ''], ['1 2', 'sign', '2'], ['1 + * 2', 'sign', '*'], ['signal $', 'sign', '$'], ['heat', 'name', 'heat'],
  ['sin(1)', 'name', 'sin'], ['min(1)', 'call', 'min()'], ['share(3)', 'column', 'share()'], ['signal > 3', 'number', ''],
  // No view takes numbers without an end, and none can work through millions of steps.
  ['signal + 1 / 0', 'result', '1 / 0'], ['sqrt(-1)', 'result', '1 / 0'], ['1e999', 'result', '1 / 0'], ['signal * (1 % (a - a))', 'result', '1 / 0'],
  [`${'wave('.repeat(60)}signal${')'.repeat(60)}`, 'long', ''], [`${'('.repeat(30_000)}1`, 'long', ''], [`1${' + signal'.repeat(300)}`, 'long', ''],
] as const) {
  assert.throws(() => parseNumber(text, scope), (error) => error instanceof FormulaError && error.problem === problem && error.values.name === name, text);
}
assert.equal(calculate(`signal${' + signal'.repeat(200)}`)[0], 2010);
assert.throws(() => parseTest('signal', scope), (error) => error instanceof FormulaError && error.problem === 'test');

const countSteps = (part: unknown, steps: ReadonlyMap<string, number>): number => {
  if (typeof part !== 'object' || part === null) return 0;
  const { field, op } = part as { field?: string; op?: string };
  if (op === 'field') return steps.get(field!) ?? 1;
  return Object.values(part).reduce((sum: number, inner) => sum + countSteps(inner, steps), op === undefined ? 0 : 1);
};
// Every preset works with the columns that the page names.
for (const [chart, isLarge] of (Object.keys(FORMULA_CHARTS) as FormulaChart[]).flatMap((name) => [[name, false], [name, true]] as const)) {
  const { channels, getFields, preset } = FORMULA_CHARTS[chart];
  const fields = getFields(1000, isLarge);
  const { problems, rules } = createFormulaRules(preset, fields);
  assert.deepEqual(problems, {}, chart);
  assert.equal(rules.filters.length, 2, chart);
  assert.deepEqual(Object.keys(rules.styles[0]!.channels).sort(), [...channels].sort(), chart);
  assert.equal(movesRows(rules, fields.map(({ key }) => key)), false, chart);
  // The library works out longer formulas on the page, which takes a second with ten million rows instead of a frame.
  const steps = new Map<string, number>();
  for (const { expression, output } of rules.transformations as { expression: ClientDataExpression; output: string }[]) {
    steps.set(output, countSteps(expression, steps));
    assert.ok(steps.get(output)! <= 64, `${chart}: ${output} has ${steps.get(output)} steps`);
  }
}

// One broken line changes nothing else. Later columns can use earlier ones, and one with the name of a column replaces it.
const fields = [{ key: 'signalValue', name: 'signal', range: { max: 90, min: 10 } }];
const { problems, rules } = createFormulaRules({
  channels: { color: 'half / 45', opacity: 'nothing', size: 'signal' }, columns: [{ id: 'c1', name: 'half', text: 'signal / 2' }, { id: 'c2', name: 'Signal', text: 'half + a' }, { id: 'c3', name: 'other', text: '1 +' }],
  filters: [{ id: 'f1', text: 'half > 10' }, { id: 'f2', text: 'signal >' }, { id: 'f3', text: ' ' }], palette: 'sea', sliders: { a: 1, b: 0, c: 0 },
}, fields);
assert.deepEqual(Object.keys(problems).sort(), ['c3', 'f2', 'opacity']);
assert.ok(movesRows(rules, ['signalValue']));
const view = createView();
view.addFilter({ id: 'mine', predicate: { field: 'signalValue', op: 'lt', value: 90 } });
view.replaceState(replaceFormulaRules(view.exportState(), rules));
const { activeSourceIndices, fields: calculated, styles } = view.evaluate();
assert.deepEqual([...activeSourceIndices], [1, 2, 3]);
assert.deepEqual([...calculated.signalValue!.values as number[]].slice(1, 4), [16, 26, 36]);
assert.deepEqual([...styles.size!.values].slice(1, 4), [16, 26, 36]);
assert.equal(new Set([...styles.color!.values].slice(1, 4)).size, 3);
// Without formulas only the rules of others are left.
view.replaceState(replaceFormulaRules(view.exportState(), { filters: [], styles: [], transformations: [] }));
assert.deepEqual(view.getFilters().map(({ id }) => id), ['mine']);
assert.equal(view.getTransformations().length + view.getStyles().length, 0);

// With a formula for everything, nothing of the look of the dataset is left to mix in.
const full = createFormulaRules({ ...FORMULA_CHARTS.scatter.preset, columns: [], filters: [], channels: { color: 'a', opacity: 'a', rotation: 'a', shape: 'a', size: 'a' } }, fields).rules;
view.replaceState(replaceFormulaRules(view.exportState(), full));
assert.equal(view.getState().sourceStyleMode, 'ignore');
view.replaceState(replaceFormulaRules(view.exportState(), rules));
assert.equal(view.getState().sourceStyleMode, 'preserve');

// While somebody types, the chart keeps what the line said before.
const typing = (channels: Formulas['channels'], columns: Formulas['columns'] = []): Formulas => ({ channels, columns, filters: [], palette: 'sea', sliders: { a: 0, b: 0, c: 0 } });
const before = settleFormulas(typing({ color: 'half', size: 'signal' }, [{ id: 'c1', name: 'half', text: 'signal / 2' }]), typing({}), fields);
const now = settleFormulas(typing({ color: 'half * ', size: '2' }, [{ id: 'c1', name: 'half', text: 'signal /' }]), before.valid, fields);
assert.deepEqual(Object.keys(now.problems).sort(), ['c1', 'color']);
assert.deepEqual([now.valid.channels.color, now.valid.channels.size, now.valid.columns[0]!.text], ['half', '2', 'signal / 2']);
assert.equal(now.rules.styles.length, 2);
for (const name of ['1x', 'a', 'wave', 'and', '']) {
  assert.equal(createFormulaRules(typing({}, [{ id: 'c1', name, text: '1' }]), fields).problems.c1!.problem, 'taken', name);
}
console.log('demo formula tests passed');
