import assert from 'node:assert/strict';
import { createScatterClientDataView, type ClientStyleRule } from '../../packages/m-charts/src/index.js';
import type { RowStyle } from '../../packages/m-charts/src/client-data-view/core/rowStyles.js';
import {
  createColorPacker, createFormPacker, getColorStyle, getFormStyle, getLargestSize,
} from '../../packages/m-charts/src/m-scatter/core/pointStyles.js';
import { RampValues } from '../../packages/m-charts/src/m-scatter/core/rampValues.js';
import { evaluateXyClientView } from '../../packages/m-charts/src/xy-plot/core/clientView.js';
import { getStyleColumnKey, hasSameStyles } from '../../packages/m-charts/src/xy-plot/core/styleColumns.js';

const count = 40_000;
const x = Float32Array.from({ length: count }, (_, row) => (row * 7919) % 1000 / 1000);
const mass = Float64Array.from({ length: count }, (_, row) => row % 97 === 0 ? Number.NaN : 1.7e12 + (row * 104_729) % 5_000);
const kinds = ['a', 'b', 'c', null];
const kind = Array.from({ length: count }, (_, row) => kinds[(row * 31) % 4]!);
const level = Uint8Array.from({ length: count }, (_, row) => (row * 7919) % 211);
const depth = Uint16Array.from({ length: count }, (_, row) => (row * 104_729) % 65_521);
const fields = {
  depth: { kind: 'numeric', values: depth }, kind: { kind: 'categorical', values: kind },
  level: { kind: 'numeric', values: level }, mass: { kind: 'numeric', values: mass },
} as const;
const source = { ids: [] as string[], x, y: { y: x } };

function evaluate(styles: readonly ClientStyleRule[], columns = source) {
  const view = createScatterClientDataView({ columns, fields, state: { styles } });
  return evaluateXyClientView({ view }, columns).renderColumns;
}

/** What the shaders do with a rule. */
function runStyle(style: RowStyle, isSize: boolean): Uint32Array | Float32Array {
  if (style.op === 'constant') return new Uint32Array(count).fill(style.value);
  if (style.op === 'codes') return Uint32Array.from(style.values, (code) => style.palette[code]!);
  const numbers = new RampValues(style.values, style.ramp);
  const values = new Float32Array(count);
  numbers.write(new Uint32Array(values.buffer), 0, count);
  const [start, rest, scale, isClamped] = numbers.getPlace(style.ramp);
  const { to } = style.ramp;
  const mix = (from: number, end: number, value: number) => {
    const place = Math.fround(Math.fround(Math.fround(value - start) - rest) * Math.fround(scale));
    return from + (end - from) * (isClamped ? Math.max(0, Math.min(1, place)) : place);
  };
  if (isSize && 'numbers' in to) return Float32Array.from(values, (value) => value - value === 0 ? mix(...to.numbers, value) : Number.NaN);
  assert.ok('colors' in to);
  const bytes = (word: number) => [0, 8, 16, 24].map((shift) => word >>> shift & 255);
  const [first, last] = to.colors.map(bytes) as [number[], number[]];
  return Uint32Array.from(values, (value) => value - value === 0
    ? first.reduce((word, from, part) => word | Math.max(0, Math.min(255, Math.floor(mix(from, last[part]!, value) + 0.5))) << part * 8, 0) >>> 0
    : style.base);
}

const colorByKind = { op: 'categorical', field: 'kind', values: { a: '#ff0000', b: '#00ff0080' } } as const;
const colorByMass = { op: 'continuous', field: 'mass', domain: [1.7e12 + 500, 1.7e12 + 4_000], range: ['#102030', '#f0e0d0'] } as const;
const opacityByKind = { op: 'categorical', field: 'kind', values: { a: 0.25, c: 0.7 } } as const;
const colorByLevel = { ...colorByMass, domain: [20, 180], field: 'level' } as const;
const isHigh = { field: 'level', max: 250, min: 100.5, op: 'between' } as const;
const isA = { field: 'kind', op: 'eq', value: 'a' } as const;
const rule = (channels: ClientStyleRule['channels'], when?: ClientStyleRule['when']): ClientStyleRule => ({ channels, id: JSON.stringify([channels, when]), when });
const constant = (value: number | string) => ({ op: 'constant', value }) as const;

for (const [name, styles, op] of [
  ['constant', [rule({ color: constant('#12345678') })], 'constant'],
  ['constant opacity', [rule({ color: constant('#12345678'), opacity: constant(0.5) })], 'constant'],
  ['categories', [rule({ color: colorByKind })], 'codes'],
  ['categories with a fallback', [rule({ color: { ...colorByKind, fallback: constant('#0000ff') } })], 'codes'],
  ['hashed colors', [rule({ color: { field: 'kind', op: 'hashedColor' } })], 'codes'],
  ['a rule over another', [rule({ color: colorByKind }), rule({ color: constant('#ffffff') }, isA)], 'codes'],
  ['a condition', [rule({ color: constant('#ffffff') }, isA)], 'codes'],
  ['categories with opacity', [rule({ color: colorByKind, opacity: opacityByKind })], 'codes'],
  ['only opacity', [rule({ opacity: opacityByKind })], 'codes'],
  ['a scale', [rule({ color: colorByMass })], 'ramp'],
  ['a scale over a color', [rule({ color: constant('#abcdef') }), rule({ color: colorByMass })], 'ramp'],
  ['a scale with opacity', [rule({ color: colorByMass, opacity: constant(0.4) })], 'ramp'],
  ['a scale without a clamp', [rule({ color: { ...colorByMass, clamp: false } })], 'ramp'],
  ['a scale of small numbers', [rule({ color: colorByLevel })], 'codes'],
  ['a scale of small numbers without a clamp', [rule({ color: { ...colorByLevel, clamp: false } })], 'codes'],
  ['a scale of 16-bit numbers', [rule({ color: { ...colorByMass, domain: [60_000, 500], field: 'depth' } })], 'codes'],
  ['a color for some small numbers', [rule({ color: constant('#123456') }), rule({ color: constant('#ffffff') }, isHigh)], 'codes'],
  ['two scales of small numbers', [rule({ color: colorByLevel }), rule({ color: { ...colorByLevel, range: ['#ff0000', '#00ff00'] } }, isHigh)], 'codes'],
  ['a color for some small numbers over another scale', [rule({ color: colorByMass }), rule({ color: constant('#ffffff') }, isHigh)], undefined],
  ['a scale for some rows', [rule({ color: colorByMass }, isA)], undefined],
  ['a scale with other opacities', [rule({ color: colorByMass, opacity: opacityByKind })], undefined],
] as const) {
  const columns = evaluate(styles);
  const style = getColorStyle(columns);
  assert.equal(style?.op, op, name);
  const packed = new Uint32Array(count);
  createColorPacker(columns)(packed, 0, count);
  assert.equal(typeof getStyleColumnKey(columns, styles.some(({ channels }) => channels.color) ? 'color' : 'opacity'), 'function', `${name} writes no column`);

  // The plain way, from the arrays that everybody can read.
  const { color, opacity } = columns;
  const expected = Uint32Array.from({ length: count }, (_, row) => {
    const rgba = color === undefined ? 0xffff_ffff : color[row]!;
    return ((rgba >>> 24) | ((rgba >>> 8) & 0xff00) | ((rgba << 8) & 0xff_0000) | (Math.round((rgba & 255) * (opacity?.[row] ?? 1)) << 24)) >>> 0;
  });
  assert.deepEqual(packed, expected, `${name}: packed`);
  // Uploads take a part of the rows at a time, and new rows can start anywhere.
  const pack = createColorPacker(columns);
  const parts = new Uint32Array(count - 77);
  for (let start = 0; start < parts.length; start += 9_001) pack(parts.subarray(start, start + 9_001), 77 + start, Math.min(9_001, parts.length - start));
  assert.deepEqual(parts, expected.subarray(77), `${name}: in parts`);
  if (style === null) continue;
  const actual = runStyle(style, false);
  let worst = 0;
  let different = 0;
  for (let row = 0; row < count; row += 1) {
    if (actual[row] === expected[row]) continue;
    different += 1;
    for (const shift of [0, 8, 16, 24]) worst = Math.max(worst, Math.abs((actual[row]! >>> shift & 255) - (expected[row]! >>> shift & 255)));
  }
  // The floats of a shader can end on the other side of a step.
  assert.ok(style.op === 'ramp' ? worst <= 1 && different < count / 100 : different === 0, `${name}: ${different} rows, by up to ${worst}`);
}

for (const [name, styles, op] of [
  ['constant', [rule({ size: constant(7) })], 'constant'],
  ['categories', [rule({ rotation: { ...opacityByKind }, size: { ...opacityByKind, values: { a: 3, b: 9 } } })], 'codes'],
  ['a scale', [rule({ rotation: constant(1), size: { ...colorByMass, range: [2, 12] } })], 'ramp'],
  ['a scale without a clamp', [rule({ size: { ...colorByMass, clamp: false, range: [2, 12] } })], undefined],
  ['shapes', [rule({ shape: { ...opacityByKind, values: { a: 1, b: 2 } }, size: constant(5) })], undefined],
  ['a shape', [rule({ shape: constant(3) })], 'constant'],
  ['a shape and categories', [rule({ shape: constant(1), size: { ...opacityByKind, values: { a: 3, b: 9 } } })], 'codes'],
  ['a shape and a scale', [rule({ shape: constant(4), size: { ...colorByMass, range: [2, 12] } })], 'ramp'],
] as const) {
  const columns = evaluate(styles);
  const style = getFormStyle(columns);
  assert.equal(style?.op, op, name);
  const packed = new Uint32Array(count);
  const largest = createFormPacker(columns)(packed, 0, count);
  const { rotation, shape, size } = columns;
  const expected = new Uint32Array(count);
  const plain = { ids: [], rotation: rotation?.slice(), shape: shape?.slice(), size: size?.slice(), x, y: {} };
  assert.equal(createFormPacker(plain)(expected, 0, count), largest, name);
  assert.deepEqual(packed, expected, `${name}: packed`);
  if (style === null) continue;
  assert.ok(getLargestSize(style) >= largest && getLargestSize(style) <= largest * 1.01, name);
  if (style.op !== 'ramp') assert.equal(runStyle(style, true).findIndex((form, row) => form !== expected[row]), -1, name);
  else {
    const sizes = runStyle(style, true);
    for (let row = 0; row < count; row += 1) {
      if (Number.isNaN(sizes[row])) assert.equal(style.base, expected[row]);
      else assert.ok(Math.abs(sizes[row]! - size![row]!) < 1e-3, `${name} ${row}`);
    }
  }
}

// Columns of the app stay below the rules, and rows without a style keep them.
const colored = { ...source, color: Uint32Array.from({ length: count }, (_, row) => row * 0x1_0101), colorFormat: 'rgba32' as const };
const mixed = evaluate([rule({ color: colorByKind })], colored);
assert.equal(getColorStyle(mixed), null);
for (const row of [0, 1, 2, 3, 39_999]) {
  const expected = { a: 0xff00_00ff, b: 0x00ff_0080 }[kind[row]!] ?? colored.color[row];
  assert.equal(mixed.color![row], expected);
}
assert.ok(getColorStyle(evaluate([rule({ color: { ...colorByKind, values: { a: '#ff0000', b: '#00ff00', c: '#0000ff', null: '#000000' }, fallback: constant('#ffffff') } })], source)));

// A filter changes no style, and reading a column twice gives the same array.
const view = createScatterClientDataView({ columns: source, fields, state: { styles: [rule({ color: colorByMass })] } });
const before = evaluateXyClientView({ view }, source);
const binding = { view };
const first = evaluateXyClientView(binding, source);
view.addFilter({ id: 'x', predicate: { field: 'x', max: 0.5, min: 0, op: 'between' } });
const second = evaluateXyClientView(binding, source);
assert.ok(hasSameStyles(first.interactionColumns, second.renderColumns));
assert.ok(!hasSameStyles(before.interactionColumns, second.renderColumns));
assert.equal(first.interactionColumns.color, second.renderColumns.color);
assert.equal(first.interactionColumns.activeMask, first.activeMask);

// A column stays when its rule does the same, also in a new object and next to a style that changes.
{
  const [color, size] = [colorByKind, { ...colorByMass, range: [2, 12] }] as const;
  const styled = createScatterClientDataView({ columns: source, fields, state: { styles: [rule({ color, size }, isHigh)] } });
  const bound = { view: styled };
  const evaluateRule = (channels: ClientStyleRule['channels'], when = isHigh) => {
    styled.replaceState({ ...styled.getState(), styles: [rule(channels, when)] });
    const { renderColumns } = evaluateXyClientView(bound, source);
    return { color: getStyleColumnKey(renderColumns, 'color'), size: getStyleColumnKey(renderColumns, 'size') };
  };
  const known = evaluateRule({ color, size });
  assert.deepEqual(evaluateRule(structuredClone({ color, size }), structuredClone(isHigh)), known);
  const recolored = evaluateRule({ color: { ...color, values: { ...color.values, b: '#00ff0081' } }, size });
  assert.notEqual(recolored.color, known.color);
  assert.equal(recolored.size, known.size);
  assert.notEqual(evaluateRule({ color, size: { ...size, range: [2, 13] } }).size, known.size);
  assert.notEqual(evaluateRule({ color, size }, { ...isHigh, min: 101 } as unknown as typeof isHigh).size, known.size);
}
assert.equal(second.interactionColumns.color!.length, count);
