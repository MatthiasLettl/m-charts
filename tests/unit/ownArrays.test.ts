import assert from 'node:assert/strict';
import { ScatterAggregationProvider } from '../../packages/m-charts/src/m-scatter/core/aggregationProvider.ts';
import { replaceHeatmapArrays } from '../../packages/m-charts/src/m-scatter/core/heatmap.ts';
import { findScatterRow } from '../../packages/m-charts/src/m-scatter/core/sourceSelection.ts';
import type { FastScatterPointColumns } from '../../packages/m-charts/src/m-scatter/core/types.ts';
import { getColumnPaths, takeColumns } from '../../packages/m-charts/src/m-scatter/core/waitingCounts.ts';
import { OwnArrays } from '../../packages/m-charts/src/plot-engine/core/ownArrays.ts';
import { hasOwnSource } from '../../packages/m-charts/src/plot-engine/core/rowNumbers.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

interface Columns { readonly ids: readonly string[]; readonly x: Float32Array; readonly y: Record<string, Float32Array> }
const create = (x: Float32Array, y: Float32Array): Columns => ({ ids: ['a', 'b'], x, y: { value: y } });
const values = () => Float32Array.of(1, 2);

// Other arrays need no copy.
const own = new OwnArrays<Columns>();
const first = create(values(), values());
assert.equal(own.check(first, create(values(), values()), true), false);
assert.equal(own.take(first), first);
assert.equal(own.giveBack(), null);

// Nothing waits for a single change, so that it needs none either.
assert.equal(own.check(first, create(first.x, values()), false), true);
assert.equal(own.take(first), first);

// A part of the same memory can change too.
const next = create(first.x.subarray(0, 1), values());
assert.equal(own.check(first, next, true), true);
const taken = own.take(next);
assert.notEqual(taken, next);
assert.notEqual(taken.x.buffer, next.x.buffer);
assert.deepEqual(taken.x, next.x);
assert.equal(taken.y, next.y);
assert.equal(taken.ids, next.ids);

// The next rows have nothing in common with the copy.
assert.equal(own.check(taken, create(first.x, values()), true), false);
const find = own.giveBack()!;
assert.equal(find(taken), next);
assert.equal(find(taken.x), next.x);
assert.equal(find(taken.y.value), next.y.value);
// Other columns can have come without waiting, as after a lost device.
assert.equal(find(first), first);
assert.equal(own.giveBack(), null);
assert.equal(own.take(next), next);

// Arrays that take turns: the next rows always have another one again.
const [a, b] = [create(values(), values()), create(values(), values())];
own.check(a, create(a.x, b.y.value!), true);
const second = own.take(create(b.x, b.y.value!));
assert.equal(second.x, b.x);
assert.equal(own.check(second, create(values(), b.y.value!), true), true);
const third = own.take(create(b.x, a.y.value!));
assert.equal(own.check(third, create(b.x, a.y.value!), true), false);
assert.notEqual(own.giveBack(), null);
assert.equal(own.take(b), b);

// Two names of one array need one copy.
own.check(first, create(first.x, first.x), true);
const twice = own.take(create(first.x, first.x));
assert.notEqual(twice.x, first.x);
assert.equal(twice.y.value, twice.x);

// Columns that are written once something reads them stay that way.
let reads = 0;
const lazy = Object.defineProperty(create(first.x, values()), 'color', { enumerable: true, get() { reads += 1; return values(); } });
own.check(first, lazy, true);
const copied = own.take(lazy);
assert.equal(reads, 0);
assert.equal(typeof Object.getOwnPropertyDescriptor(copied, 'color')!.get, 'function');

// Getters count on the way to what a picture needs, also the ones of a class, and no others.
class Given {
  readonly #values = values();
  readonly ids = ['a', 'b'];
  constructor(readonly x: Float32Array) {}
  get size() { return this.#values; }
  get y() { const b = this.#values; return { get b() { return b; }, get other() { reads += 1; return b; } }; }
}
const paths = getColumnPaths({ plots: [{ id: 'b', label: 'B', yKey: 'b' }], xLabel: 'X' });
const ownGiven = new OwnArrays<Given>();
const given = new Given(values());
assert.equal(ownGiven.check(given, given, true), true);
assert.equal(new OwnArrays<Given>().check({ ...given, get y() { return given.y; } } as Given, { x: values(), get y() { return given.y; } } as Given, true), false);
assert.equal(ownGiven.check(new Given(given.x), given, true, paths), true);
assert.equal(ownGiven.check({ x: values(), get y() { return given.y; } } as Given, given, true, paths), true);
const ownOfGiven = ownGiven.take(given, paths);
assert.notEqual(ownOfGiven.x, given.x);
assert.notEqual(ownOfGiven.y.b, given.y.b);
assert.deepEqual(ownOfGiven.y.b, given.y.b);
// It is the same column as `b`, and stays that.
assert.equal(ownOfGiven.size, ownOfGiven.y.b);
// Renderers only draw styles that belong to the columns themselves, which a copy must not change.
assert.equal(Object.hasOwn(ownOfGiven, 'size'), false);
assert.equal(reads, 0);

// Each of both has the columns of its own plots.
const otherPaths = getColumnPaths({ plots: [{ id: 'other', label: 'Other', yKey: 'other' }], xLabel: 'X' });
const shared = values();
const failing = { get b(): Float32Array { throw new Error('Not needed.'); }, other: shared };
assert.equal(new OwnArrays<Partial<Given>>().check({ y: failing }, { y: { get b() { return shared; }, get other(): never { throw new Error('Not needed.'); } } }, true, otherPaths, paths), true);

// So does the source index behind a getter.
const sourceIndex = Uint32Array.of(1, 0);
const createIndexed = () => ({ x: values(), get sourceIndex() { return sourceIndex; } });
const ownIndexed = new OwnArrays<ReturnType<typeof createIndexed>>();
assert.equal(ownIndexed.check(createIndexed(), createIndexed(), true, paths), true);
assert.notEqual(ownIndexed.take(createIndexed(), paths).sourceIndex, sourceIndex);

// Values of a base object stay.
const derived = Object.assign(Object.create({ sourceIndex }) as { sourceIndex: Uint32Array }, { x: values() });
const ownDerived = new OwnArrays<typeof derived>();
ownDerived.check(derived, derived, true);
const ownOfDerived = ownDerived.take(derived);
assert.notEqual(ownOfDerived.x, derived.x);
assert.deepEqual(ownOfDerived.sourceIndex, sourceIndex);
assert.notEqual(ownOfDerived.sourceIndex, sourceIndex);

// Columns can have any name, a getter can use a symbol, and an object can have itself in it.
const secret = Symbol('sizes');
const createNamed = (shared: Float32Array) => {
  const named = { x: values(), y: { constructor: shared, toString: shared }, get size() { return this[secret]; }, [secret]: shared, self: {} };
  named.self = { named };
  return named;
};
const ownNamed = new OwnArrays<ReturnType<typeof createNamed>>();
const sharedValues = values();
assert.equal(ownNamed.check(createNamed(sharedValues), createNamed(sharedValues), true), true);
const ownOfNamed = ownNamed.take(createNamed(sharedValues));
for (const own of [ownOfNamed.y.constructor, ownOfNamed.y.toString]) {
  assert.deepEqual(own, sharedValues);
  assert.notEqual(own, sharedValues);
}
assert.equal(ownOfNamed.size, sharedValues);

// A proxy can have columns without describing them, and a copy has them as well.
const undescribed = Float32Array.of(7, 8);
const proxy = { x: values(), y: new Proxy({ a: sharedValues } as Record<string, Float32Array>, { get: (target, key) => key === 'b' ? undescribed : target[key as string], ownKeys: () => ['a', 'b'] }) };
const proxyPaths = [['x'], ['y', 'a'], ['y', 'b'], ['y', 'missing']];
const ownProxy = new OwnArrays<typeof proxy>();
assert.equal(ownProxy.check({ x: values(), y: { a: sharedValues } }, proxy, true, proxyPaths), true);
const ownOfProxy = ownProxy.take(proxy, proxyPaths);
assert.deepEqual(ownOfProxy.y.a, sharedValues);
assert.notEqual(ownOfProxy.y.a, sharedValues);
assert.deepEqual(ownOfProxy.y.b, undescribed);
assert.notEqual(ownOfProxy.y.b, undescribed);
assert.equal(ownOfProxy.y.missing, undefined);
assert.equal(new OwnArrays<typeof proxy>().check({ x: values(), y: { a: undescribed } }, proxy, true, proxyPaths), true);

const sharedPlaceholder = values();
// It also has columns that no plot showed yet, and the values that it gives count, not the ones that it describes. So do copies of copies.
// That also holds when the described values come again.
for (const placeholder of [undefined, null, values(), sharedPlaceholder]) {
  const described = { a: sharedValues, b: placeholder, d: placeholder };
  // Nothing else may be read before a plot shows it.
  let isLoaded = false;
  const lazyColumns = { x: values(), y: new Proxy(described, {
    get: (target, key) => {
      if (key === 'a') return target.a;
      assert.ok(isLoaded);
      return undescribed;
    },
  }) as unknown as Record<string, Float32Array> };
  const ownLazy = new OwnArrays<typeof lazyColumns>();
  ownLazy.check({ x: values(), y: { a: sharedValues, b: sharedPlaceholder } }, lazyColumns, true, [['x'], ['y', 'a']]);
  const ownOfLazy = ownLazy.take(lazyColumns, [['x'], ['y', 'a']]);
  ownLazy.check({ x: values(), y: { a: sharedValues } }, ownOfLazy, true, [['x'], ['y', 'a']]);
  ownLazy.take(ownOfLazy, [['x'], ['y', 'a']]);
  isLoaded = true;
  const nextOfLazy = ownLazy.take(ownOfLazy, [['x'], ['y', 'a'], ['y', 'c'], ['y', 'd']]);
  for (const { y } of [ownOfLazy, nextOfLazy]) {
    assert.deepEqual(y.a, sharedValues);
    assert.notEqual(y.a, sharedValues);
    for (const key of ['b', 'c', 'd']) assert.deepEqual(y[key], undescribed);
  }
  const findLazy = ownLazy.giveBack()!;
  assert.equal(findLazy(nextOfLazy), lazyColumns);
  assert.equal(findLazy(nextOfLazy.y.a), sharedValues);
}

// A column that no plot shows yet is copied as well when its own values come again.
const unplotted = { x: values(), y: { a: values(), b: sharedPlaceholder } };
const ownUnplotted = new OwnArrays<typeof unplotted>();
ownUnplotted.check({ x: values(), y: { a: values(), b: sharedPlaceholder } }, unplotted, true, [['x'], ['y', 'a']]);
const ownOfUnplotted = ownUnplotted.take(unplotted, [['x'], ['y', 'a']]);
assert.notEqual(ownOfUnplotted.y.b, sharedPlaceholder);
assert.deepEqual(ownOfUnplotted.y.b, sharedPlaceholder);

// The copy leads back to what was given, also after takes that did not need it.
const ownOfUnplottedTwice = ownUnplotted.take(ownUnplotted.take(ownOfUnplotted, [['x'], ['y', 'a']]), [['x'], ['y', 'a'], ['y', 'b']]);
const findUnplotted = ownUnplotted.giveBack()!;
assert.notEqual(ownOfUnplottedTwice.y.b, sharedPlaceholder);
assert.equal(findUnplotted(ownOfUnplottedTwice.y.b), sharedPlaceholder);
assert.equal(findUnplotted(ownOfUnplottedTwice), unplotted);

// A column with an inherited placeholder is not read either before a plot shows it, and comes from what was given when no plot showed any before.
for (const firstPaths of [[['x'], ['y', 'a']], [['x']]]) {
  let isInheritedLoaded = false;
  const inheriting = { x: sharedValues, y: new Proxy(Object.assign(Object.create({ b: null }) as object, { a: sharedPlaceholder }), {
    get: (target, key) => {
      if (key !== 'b') return Reflect.get(target, key) as unknown;
      assert.ok(isInheritedLoaded);
      return undescribed;
    },
  }) as Record<string, Float32Array> };
  const ownInheriting = new OwnArrays<typeof inheriting>();
  ownInheriting.check({ x: sharedValues, y: { a: sharedPlaceholder } }, inheriting, true, firstPaths);
  const ownOfInheriting = ownInheriting.take(inheriting, firstPaths);
  isInheritedLoaded = true;
  assert.notEqual(ownOfInheriting.x, sharedValues);
  assert.deepEqual(ownInheriting.take(ownOfInheriting, [['x'], ['y', 'b']]).y.b, undescribed);
}

// Getters that no plot needed yet are also called on the very object that was given.
const privateColumns = new WeakMap<object, Float32Array>();
const keyed = { x: values(), y: { a: sharedPlaceholder, get b() { return privateColumns.get(this)!; } } };
privateColumns.set(keyed.y, undescribed);
const ownKeyed = new OwnArrays<typeof keyed>();
ownKeyed.check({ x: values(), y: { a: sharedPlaceholder, b: values() } }, keyed, true, [['x'], ['y', 'a']]);
const ownOfKeyed = ownKeyed.take(keyed, [['x'], ['y', 'a']]);
assert.notEqual(ownOfKeyed.y.a, sharedPlaceholder);
assert.deepEqual(ownKeyed.take(ownOfKeyed, [['x'], ['y', 'b']]).y.b, undescribed);

// The same holds for styles, which are compared by their getters. Those that a view has written need no object and stay.
const getWritten = () => undescribed;
const styled = Object.defineProperty({ x: sharedPlaceholder, y: {}, get size() { return privateColumns.get(this)!; } }, 'color', { configurable: true, enumerable: true, get: getWritten });
privateColumns.set(styled, undescribed);
const ownStyled = new OwnArrays<typeof styled>((get) => get === getWritten);
ownStyled.check(styled, styled, true, [['x']]);
const ownOfStyled = ownStyled.take(ownStyled.take(styled, [['x']]), [['x']]);
const getSizes = (columns: object) => Object.getOwnPropertyDescriptor(columns, 'size')!.get;
assert.notEqual(ownOfStyled.x, sharedPlaceholder);
assert.equal(ownOfStyled.size, undescribed);
assert.equal(Object.getOwnPropertyDescriptor(ownOfStyled, 'color')!.get, getWritten);
assert.equal(ownStyled.giveBack()!(getSizes(ownOfStyled)), getSizes(styled));

// Styles that a picture needs are as new as its rows, also when they come from a column or are computed from one.
for (const isNeeded of [true, false]) {
  const score = values();
  const scored = { x: sharedPlaceholder, y: { score }, get size() { return this.y.score; }, get opacity() { return this.y.score.map((value) => value * 2); }, get activeMask() { return privateColumns.get(this); } };
  const ownScored = new OwnArrays<typeof scored>();
  const scoredPaths = [['x'], ['activeMask'], ['y', 'score']];
  ownScored.check(scored, scored, true, scoredPaths);
  const ownOfScored = ownScored.take(scored, scoredPaths, isNeeded ? [['opacity'], ['shape'], ['size']] : []);
  const before = [...score];
  score.fill(9);
  assert.deepEqual([...ownOfScored.size], before);
  assert.equal(ownOfScored.size, ownOfScored.y.score);
  if (isNeeded) assert.deepEqual([...ownOfScored.opacity], before.map((value) => value * 2));
  // What was asked for is known, also when there is nothing.
  assert.deepEqual(Object.getOwnPropertyDescriptor(ownOfScored, 'activeMask')?.get, undefined);
  const findScored = ownScored.giveBack()!;
  assert.equal(findScored(ownOfScored), scored);
  for (const key of ['size', 'opacity']) assert.equal(findScored(Object.getOwnPropertyDescriptor(ownOfScored, key)!.get), Object.getOwnPropertyDescriptor(scored, key)!.get);
}

// Columns that are computed stay with the others when only those are copied.
const times = values();
const timed = { x: times, y: { get delta() { return times.map((value, index) => value - (times[index - 1] ?? value)); } } };
const ownTimed = new OwnArrays<typeof timed>();
ownTimed.check(timed, timed, true, [['x'], ['y', 'delta']]);
const ownOfTimed = ownTimed.take(timed, [['x'], ['y', 'delta']]);
const delta = [...timed.y.delta];
times.fill(3);
times[1] = 30;
assert.deepEqual([...ownOfTimed.y.delta], delta);
assert.equal(ownTimed.giveBack()!(ownOfTimed), timed);

// A proxy can also give other styles than it describes. Plain ones stay the same arrays.
const defaults = values();
const overridden = new Proxy({ color: defaults, size: defaults, x: sharedPlaceholder, y: {} }, { get: (target, key) => key === 'size' ? undescribed : Reflect.get(target, key) as unknown }) as Record<'color' | 'size' | 'x', Float32Array>;
const ownOverridden = new OwnArrays<typeof overridden>();
ownOverridden.check({ ...overridden, color: values(), size: values() }, overridden, true, [['x']]);
const ownOfOverridden = ownOverridden.take(overridden, [['x']], [['color'], ['size']]);
assert.deepEqual(ownOfOverridden.size, undescribed);
assert.equal(Object.getOwnPropertyDescriptor(ownOfOverridden, 'color')!.value, defaults);
assert.equal(ownOverridden.giveBack()!(getSizes(ownOfOverridden)), defaults);

// Styles that a class computes only count next to one of the columns themselves, and then stay with the others.
class Scored {
  constructor(readonly x: Float32Array, readonly y: { readonly score: Float32Array }, readonly shape: Float32Array) {}
  get size() { return this.y.score.map((value) => value * 2); }
  get opacity(): Float32Array { throw new Error('Not needed.'); }
}
const classScore = values();
const classScored = new Scored(values(), { score: classScore }, values());
const ownClassScored = new OwnArrays<Scored>();
ownClassScored.check(classScored, classScored, true, [['x'], ['y', 'score']]);
const ownOfClassScored = ownClassScored.take(classScored, [['x'], ['y', 'score']], [['shape'], ['size']]);
classScore.fill(9);
assert.deepEqual([...ownOfClassScored.size], [...ownOfClassScored.y.score].map((value) => value * 2));
assert.equal(Object.hasOwn(ownOfClassScored, 'size'), false);
assert.equal(ownClassScored.giveBack()!(ownOfClassScored), classScored);

// Only the styles that points read are asked for, and once.
const notNeeded = { configurable: true, get(): never { throw new Error('Not needed.'); } };
const takeStyled = (inheritedStyles: PropertyDescriptorMap, styles: object, visualizationMode?: 'bubble' | 'heatmap') => {
  const columns = Object.assign(Object.create(Object.create(Object.prototype, inheritedStyles) as object) as object, { x: sharedPlaceholder, y: { score: values() } }, styles) as FastScatterPointColumns;
  const ownArrays = new OwnArrays<FastScatterPointColumns>();
  ownArrays.check(columns, columns, true, scorePaths);
  const options = { columns, spec: scoreSpec, viewport: { x: { max: 1, min: 0, span: 1 }, yByPlot: {} }, visualizationMode };
  const own = takeColumns(ownArrays, options);
  assert.notEqual(own.x, sharedPlaceholder);
  return [own, takeColumns(ownArrays, { ...options, columns: own })] as const;
};
const scoreSpec = { plots: [{ id: 'score', label: 'Score', yKey: 'score' }], xLabel: 'X' };
const scorePaths = getColumnPaths(scoreSpec);
takeStyled({ size: notNeeded }, { shape: undefined });
takeStyled({ color: notNeeded, opacity: notNeeded }, { colorFormat: 'rgba8' });
takeStyled({ rotationRadians: notNeeded }, { rotation: values() });
for (const mode of ['bubble', 'heatmap'] as const) takeStyled({ size: notNeeded }, { shape: values() }, mode);
const [ownSized, ownSizedAgain] = takeStyled({ size: { configurable: true, get: () => values() } }, { shape: values() });
assert.deepEqual(ownSized.size, values());
assert.equal(ownSizedAgain.size, ownSized.size);

// Whether the source index only has the numbers of the rows is looked at again once the array comes back.
const numbers = Uint32Array.of(0, 1);
let numberReads = 0;
const numbered = { get sourceIndex() { numberReads += 1; return numbers; }, x: values(), y: { score: values() } };
assert.equal(hasOwnSource(numbered), true);
numbers.reverse();
const ownNumbered = new OwnArrays<FastScatterPointColumns>();
ownNumbered.check(numbered, numbered, true, scorePaths);
numberReads = 0;
const ownOfNumbered = takeColumns(ownNumbered, { columns: numbered, spec: scoreSpec, viewport: { x: { max: 1, min: 0, span: 1 }, yByPlot: {} } });
assert.equal(numberReads, 1);
assert.equal(hasOwnSource(ownOfNumbered), false);
assert.equal(hasOwnSource(ownNumbered.giveBack()!(ownOfNumbered)), false);
// So are the rows that were found by their numbers.
numbers.set([100, 200]);
assert.equal(findScatterRow(numbers, 200), 1);
numbers.reverse();
ownNumbered.copyAll();
takeColumns(ownNumbered, { columns: numbered, spec: scoreSpec, viewport: { x: { max: 1, min: 0, span: 1 }, yByPlot: {} } });
assert.equal(findScatterRow(numbers, 200), 0);

// Columns that came back are copied without any array that came again, and those that are left alone have nothing to give back.
const back = create(values(), values());
const ownBack = new OwnArrays<Columns>();
const ownOfBack = ownBack.take(back);
assert.equal(ownOfBack, back);
ownBack.copyAll();
const copyOfBack = ownBack.take(back);
assert.notEqual(copyOfBack.y.value, back.y.value);
assert.equal(ownBack.giveBack()!(copyOfBack), back);
const untouched = { x: values(), y: { score: values() }, get size() { return values(); } };
ownStyled.check(styled, styled, true, [['x']]);
assert.equal((ownStyled as unknown as OwnArrays<object>).take(untouched, [['x']]), untouched);
assert.equal(ownStyled.giveBack(), null);

// What a proxy does not describe is read once, and a mask that comes later belongs to later rows.
const later: { mask?: Uint8Array } = {};
let sourceReads = 0;
const filtered = new Proxy({ x: sharedPlaceholder, y: {} }, { get: (target, key) => {
  if (key === 'sourceIndex') sourceReads += 1;
  return key === 'activeMask' ? later.mask : key === 'sourceIndex' ? Uint32Array.of(1, 0) : Reflect.get(target, key) as unknown;
} }) as unknown as { activeMask?: Uint8Array; sourceIndex: Uint32Array; x: Float32Array };
const ownFiltered = new OwnArrays<typeof filtered>();
ownFiltered.copyAll();
const ownOfFiltered = ownFiltered.take(filtered, [['activeMask'], ['sourceIndex'], ['x']]);
later.mask = Uint8Array.of(1, 0);
assert.equal(ownOfFiltered.activeMask, undefined);
assert.deepEqual([...ownOfFiltered.sourceIndex], [1, 0]);
assert.equal(sourceReads, 1);

// Rows behind getters can have changed with the next ones, without any memory in common. Once they are copied, they no longer do.
const livePaths = [['x'], ['y', 'b']];
const createLive = () => ({ x: values(), y: { get b() { return values(); } } });
const ownLive = new OwnArrays<ReturnType<typeof createLive>>();
const live = createLive();
assert.equal(ownLive.check(live, createLive(), true, livePaths), true);
const ownOfLive = ownLive.take(live, livePaths);
assert.equal(ownOfLive.x, live.x);
assert.equal(ownOfLive.y.b, ownOfLive.y.b);
assert.equal(ownLive.check(ownOfLive, createLive(), true, livePaths), false);

// An array behind a getter is copied before it comes again, as columns whose plots do not need it do not tell that they have it.
const ownAsked = new OwnArrays<Given>();
ownAsked.check(given, given, true, [['x']]);
const ownOfAsked = ownAsked.take(given, paths);
assert.notEqual(ownOfAsked.y.b, given.y.b);
const lookedUp = { x: sharedPlaceholder, get y() { return { b: sharedValues }; } };
ownAsked.check(lookedUp as unknown as Given, lookedUp as unknown as Given, true, [['x']]);
assert.notEqual(ownAsked.take(lookedUp as unknown as Given, paths).y.b, sharedValues);

// A copy of a copy can still read what only the object of the class has.
ownGiven.check(given, given, true, paths);
const ownTwice = ownGiven.take(ownGiven.take(given, paths), paths);
assert.deepEqual(ownTwice.size, given.size);
assert.deepEqual(ownTwice.y.b, given.y.b);
assert.equal(ownGiven.giveBack()!(ownTwice), given);

// Copies that come again lead to what was given first.
const again = ownDerived.take(ownOfDerived);
const findFirst = ownDerived.giveBack()!;
assert.equal(findFirst(again), derived);
assert.equal(findFirst(again.x), derived.x);

// A heat map that has counted copies lists its rows from what was given once it is back.
own.check(first, first, true);
const counted = own.take(first);
const range = { max: 3, min: 0, span: 3 };
const heatmap = runNow(new ScatterAggregationProvider().start(counted, {
  heatBinPx: 10, hoverSourceIndex: null, mode: 'heatmap', selectedSourceIndices: new Uint32Array(0),
  subplots: [{ plotHeightPx: 30, plotId: 'value', plotWidthPx: 30, yKey: 'value', yRange: range }], xRange: range,
}));
assert.equal(heatmap.kind, 'heatmap');
const findGiven = own.giveBack()!;
for (const subplot of heatmap.kind === 'heatmap' ? heatmap.subplots : []) {
  replaceHeatmapArrays(subplot, findGiven);
  counted.x.fill(Number.NaN);
  assert.deepEqual([...subplot.sourceIndices], [0, 1]);
}

console.log('Own arrays tests passed');
