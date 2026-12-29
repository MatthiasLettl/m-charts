import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createRowPainter, KERNEL_ROWS, type CellPaint, type KernelRamp, type RowKernel, type RowPaint } from '../../plot-engine/core/rowKernels.js';
import { createSharedArray } from '../../plot-engine/core/rowKernelThreads.js';
import { BLOCK_ROWS, BLOCK_WORDS, isBlockEmpty, isNumberArray, type BlockReader, type BlockTest } from './columnScan.js';
import { createNumberReader, getColumnCodes, getColumnKey, type ColumnCache, type ValueStyles } from './fieldAccess.js';
import { createFieldReader, getFieldDecoding } from './fieldDecoding.js';
import { getFieldIdentity } from './formulaColumn.js';
import { canonicalValue, compileBlockTest, requireField, type RowPredicateCompiler } from './predicates.js';
import { getRowMaskCount, type RowMask } from './rowMask.js';
import { findFields } from './transformations.js';
import type {
  ClientComputedStyleChannel, ClientComputedStyles, ClientDataField, ClientDataValue, ClientDataViewEvaluation, ClientStyleChannel, ClientStyleExpression, ClientStyleRule, ClientStyleValue,
} from './types.js';

export const STYLE_CHANNELS: readonly ClientStyleChannel[] = ['color', 'opacity', 'rotation', 'shape', 'size'];

type StyleChannel = ClientComputedStyleChannel<Float32Array | Uint8Array | Uint32Array>;

/** Styles the marked rows of a block. */
type StyleWriter = (start: number, count: number, rows: Uint32Array) => void;

interface StyleTarget {
  readonly assigned: Uint8Array;
  readonly channel: ClientStyleChannel;
  readonly values: Float32Array | Uint8Array | Uint32Array;
  compileTest(predicate: Parameters<typeof compileBlockTest>[0]): BlockTest;
  readonly cache: ColumnCache;
  readonly fields: Readonly<Record<string, ClientDataField>>;
}

// Results of a lookup next to numbers, and NaN for a row that keeps its style.
const USE_FALLBACK = Infinity;
const INVALID_COLOR = -Infinity;
const MAX_CACHED_VALUES = 4096;

export function evaluateStyles(
  rules: readonly ClientStyleRule[], fields: Readonly<Record<string, ClientDataField>>, activeMask: RowMask, rowCount: number,
  compileNested: RowPredicateCompiler, cache: ColumnCache,
  /** Results of the same rules, for other rows. */
  known?: Pick<ClientDataViewEvaluation, 'fields' | 'styles'>,
  /** Styles of the same rules for the first rows, which have not changed. */
  before?: ClientComputedStyles,
): ClientComputedStyles {
  const enabledRules = rules.filter((rule) => rule.enabled !== false);
  const showsAll = getRowMaskCount(activeMask) === rowCount;
  const result: ClientComputedStyles = {};
  const compileTest: StyleTarget['compileTest'] = (predicate) => compileBlockTest(predicate, fields, compileNested, cache);
  for (const channel of STYLE_CHANNELS) {
    const channelRules = enabledRules.filter((rule) => rule.channels[channel] !== undefined);
    if (channelRules.length === 0) continue;
    const write = (first?: StyleChannel): StyleChannel => {
      const from = first === undefined ? 0 : first.values.length - first.values.length % BLOCK_ROWS;
      const assigned = first === undefined ? new Uint8Array(rowCount) : extendColumn(first.assigned, rowCount, from);
      const values = first !== undefined ? extendColumn(first.values, rowCount, from) : channel === 'color'
        ? new Uint32Array(rowCount) : channel === 'shape' ? new Uint8Array(rowCount) : new Float32Array(rowCount);
      const target: StyleTarget = { assigned, cache, channel, compileTest, fields, values };
      let constant: number | null = null;
      for (const { channels, when } of channelRules) {
        const expression = channels[channel]!;
        if (expression.op === 'constant' && when === undefined && showsAll) {
          const encoded = encodeStyleValue(channel, expression.value);
          if (encoded === null) continue;
          values.fill(encoded, from);
          assigned.fill(1, from);
          if (channelRules.length === 1) constant = encoded;
        } else writeRule(compileStyle(expression, target), when && compileTest(when), activeMask, from, rowCount);
      }
      return { assigned, values, ...(constant === null ? {} : { constant: values[0] ?? constant }) };
    };
    // No function here may mention `known`, as the result keeps them: each one would keep the one before it.
    const isKnown = known?.styles[channel] && hasSameFields(findFields(channelRules.map(({ channels, when }) => [channels[channel], when])), known.fields, fields);
    const paints = rowCount < MIN_PAINTED_ROWS ? null
      : isKnown && getStylePaints(known.styles[channel]!) || createPaints(channelRules, { cache, channel, compileTest, fields });
    const first = before?.[channel];
    Object.assign(result, { [channel]: paints === null ? write(first && getStylePaints(first) === undefined ? first : undefined)
      : createPaintedChannel(paints, () => writePaints(paints, channel, activeMask, rowCount) ?? write(), channelRules, channel, showsAll) });
  }
  return result;
}

type Fields = Readonly<Record<string, ClientDataField>>;

export const hasSameFields = (names: readonly string[], left: Fields, right: Fields): boolean => names.every((name) =>
  left[name] === right[name] || left[name] !== undefined && right[name] !== undefined && getFieldIdentity(left[name]) === getFieldIdentity(right[name]));

/** With fewer rows, writing all of them at once costs nothing. */
const MIN_PAINTED_ROWS = KERNEL_ROWS;

/**
 * How to get a style, for charts that need it a block at a time. It has the
 * style of hidden rows too, so it stays the same when only a filter changes.
 */
const paintsByChannel = new WeakMap<object, readonly RowPaint[]>();

/** The steps that give all rows their style, or undefined when only the arrays of the channel have it. */
export function getStylePaints(channel: ClientComputedStyleChannel<ArrayBufferView>): readonly RowPaint[] | undefined {
  return paintsByChannel.get(channel);
}

/** The arrays of a channel for the active rows. Null when this browser needs the loops. */
function writePaints(
  paints: readonly RowPaint[], channel: ClientStyleChannel, activeMask: RowMask, rowCount: number,
): ClientComputedStyleChannel<Float32Array | Uint8Array | Uint32Array> | null {
  const active = paints.map((paint) => ({ ...paint, rows: { args: [{ mask: activeMask, op: 'mask' }, getPaintedRows(paint)], op: 'and' } as const }));
  const painters = [active.map(({ rows }) => ({ op: 'constant', rows, value: 1 }) as const), active]
    .map((steps) => createRowPainter({ base: 0, paints: steps }));
  if (painters.includes(null)) return null;
  const [assigned, bits] = painters.map((painter) => {
    const words = createSharedArray(Uint32Array, rowCount, rowCount);
    painter!.paint(0, rowCount, words);
    return words;
  }) as [Uint32Array<ArrayBuffer>, Uint32Array<ArrayBuffer>];
  const numbers = new Float32Array(bits.buffer);
  return { assigned: new Uint8Array(assigned), values: channel === 'color' ? bits : channel === 'shape' ? new Uint8Array(numbers) : numbers };
}

/** The rows that a paint changes. */
export function getPaintedRows(paint: CellPaint | RowPaint): RowKernel {
  const limits = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE };
  return paint.op === 'ramp' ? { args: [paint.rows, { ...limits, op: 'range', values: paint.values }], op: 'and' }
    : paint.op === 'formula' ? { args: [paint.rows, { ...limits, number: paint.number, op: 'between' }], op: 'and' } : paint.rows;
}

/** Writes the arrays only when something reads them. */
function createPaintedChannel(
  paints: readonly RowPaint[], write: () => StyleChannel, rules: readonly ClientStyleRule[], channel: ClientStyleChannel, showsAll: boolean,
): StyleChannel {
  let written: StyleChannel | undefined;
  const styles = {
    get assigned() { return (written ??= write()).assigned; },
    get values() { return (written ??= write()).values; },
  };
  const expression = rules[0]!.channels[channel]!;
  if (rules.length === 1 && rules[0]!.when === undefined && expression.op === 'constant' && showsAll) {
    const value = encodeStyleValue(channel, expression.value);
    if (value !== null) Object.assign(styles, { constant: channel === 'color' ? value : Math.fround(value) });
  }
  paintsByChannel.set(styles, paints);
  return styles;
}

type PaintTarget = Pick<StyleTarget, 'cache' | 'channel' | 'compileTest' | 'fields'>;

/** Null when a rule needs the arrays. */
function createPaints(rules: readonly ClientStyleRule[], target: PaintTarget): readonly RowPaint[] | null {
  const paints: RowPaint[] = [];
  for (const { channels, when } of rules) {
    const rows = when === undefined ? { op: 'all' } as const : target.compileTest(when).kernel;
    const added = rows && paintStyle(channels[target.channel]!, rows, target);
    if (!added) return null;
    paints.push(...added);
  }
  return createRowPainter({ base: 0, paints }) && paints;
}

const floatBits = new DataView(new ArrayBuffer(4));

/** The bits of a result, which are the ones of a 32-bit float for all channels but the color. */
function toBits(channel: ClientStyleChannel, value: number): number {
  if (channel === 'color') return value;
  floatBits.setFloat32(0, value);
  return floatBits.getUint32(0);
}

function paintStyle(expression: ClientStyleExpression, rows: RowKernel, target: PaintTarget): readonly RowPaint[] | null {
  const { cache, channel, compileTest, fields } = target;
  if (expression.op === 'constant') {
    const value = encodeStyleValue(channel, expression.value);
    return value === null ? [] : [{ op: 'constant', rows, value: toBits(channel, value) }];
  }
  if (expression.op === 'case') {
    // The first branch that matches wins, also when it has no value for the row.
    const paints: RowPaint[] = [];
    const earlier: RowKernel[] = [];
    if (expression.branches.length > MAX_BRANCHES) return null;
    for (const { value, when } of expression.branches) {
      const { kernel } = compileTest(when);
      const added = kernel && paintStyle(value, { args: [rows, kernel, ...earlier], op: 'and' }, target);
      if (!added) return null;
      paints.push(...added);
      earlier.push({ arg: kernel!, op: 'not' });
    }
    const fallback = expression.fallback ? paintStyle(expression.fallback, { args: [rows, ...earlier], op: 'and' }, target) : [];
    return fallback && [...paints, ...fallback];
  }
  const field = requireField(fields, expression.field);
  if (expression.op === 'continuous') {
    const read = createNumberReader(field);
    const { clamp, domain: [start, end], range: [first, last] } = expression;
    // Without a span, all values are at the start.
    const span = end - start === 0 ? Infinity : end - start;
    if (!Number.isFinite(start) || !Number.isFinite(end - start)) return null;
    const ramp = { isClamped: clamp !== false, span, start };
    if (typeof first !== 'number' || typeof last !== 'number') {
      return paintRamp(read, { ...ramp, to: { colors: [parseColor(String(first)), parseColor(String(last))] } }, rows);
    }
    if (channel === 'color') return null;
    return paintRamp(read, { ...ramp, to: { ...getLimits(channel), numbers: [first, last] } }, rows);
  }

  const isNumbers = hasOnlyNumbers(field);
  if (expression.op === 'field' && isNumbers && channel !== 'color') {
    // From minus zero, as that keeps the sign of a zero.
    return paintRamp(createNumberReader(field), { isClamped: false, span: 1, start: 0, to: { ...getLimits(channel), numbers: [-0, 1] } }, rows);
  }
  const codes = expression.op === 'field' && isNumbers ? null : getColumnCodes(field, cache);
  if (codes === null) return null;
  const { fallback: open, marks, palette, styles } = getValueStyles(expression, channel, codes.values, cache);
  // The loop over the rows tells whether a row has the invalid color.
  if (styles.includes(INVALID_COLOR)) return null;
  const select = (marks: Uint8Array): RowKernel => ({ args: [rows, { marks, op: 'codes', values: codes.codes }], op: 'and' });
  const paints: RowPaint[] = [{ op: 'codes', palette, rows: select(marks), values: codes.codes }];
  if (expression.op !== 'categorical' || expression.fallback === undefined || !open.includes(1)) return paints;
  const fallback = paintStyle(expression.fallback, select(open), target);
  return fallback && [...paints, ...fallback];
}

/** Null for values that no kernel can read. */
function paintRamp({ number, values }: BlockReader, ramp: KernelRamp, rows: RowKernel): readonly RowPaint[] | null {
  return values !== undefined ? [{ op: 'ramp', ramp, rows, values }] : number !== undefined ? [{ number, op: 'formula', ramp, rows }] : null;
}

/** The results that a channel can have, as in `encodeStyleValue`. */
function getLimits(channel: ClientStyleChannel): { readonly isWhole?: boolean; readonly max: number; readonly min: number } {
  if (channel === 'shape') return { isWhole: true, max: 4, min: 0 };
  return channel === 'opacity' ? { max: 1, min: 0 } : { max: Infinity, min: channel === 'size' ? 0 : -Infinity };
}

/** Each branch tests the ones before it again. */
const MAX_BRANCHES = 8;

/** Lists can also have bigints and texts, which are no numbers for a style. */
const hasOnlyNumbers = (field: ClientDataField): boolean =>
  isNumberArray(getColumnKey(field)) || field.kind === 'numeric' && getFieldDecoding(field)?.numbers != null;

function writeRule(write: StyleWriter, when: BlockTest | undefined, activeMask: RowMask, from: number, rowCount: number): void {
  const rows = new Uint32Array(BLOCK_WORDS);
  for (let start = from; start < rowCount; start += BLOCK_ROWS) {
    const count = Math.min(BLOCK_ROWS, rowCount - start);
    const first = start >>> 5;
    if (isBlockEmpty(count, activeMask, first)) continue;
    if (when === undefined) rows.set(activeMask.subarray(first, first + BLOCK_WORDS));
    else {
      when(start, count, rows, 0);
      for (let word = 0; word < Math.ceil(count / 32); word += 1) rows[word]! &= activeMask[first + word]!;
    }
    write(start, count, rows);
  }
}

function compileStyle(expression: ClientStyleExpression, target: StyleTarget): StyleWriter {
  const { cache, channel, compileTest, fields } = target;
  const block = new Float64Array(BLOCK_ROWS);
  if (expression.op === 'constant') {
    block.fill(encodeStyleValue(channel, expression.value) ?? NaN);
    return (start, count, rows) => { store(target, start, count, rows, block); };
  }
  if (expression.op === 'case') {
    const branches = expression.branches.map(({ value, when }) => ({ test: compileTest(when), write: compileStyle(value, target) }));
    const writeFallback = expression.fallback && compileStyle(expression.fallback, target);
    const found = new Uint32Array(BLOCK_WORDS);
    return (start, count, rows) => {
      // The first branch that matches wins, also when it has no value for the row.
      const rest = rows.slice();
      for (const { test, write } of branches) {
        test(start, count, found, 0);
        for (let word = 0; word < Math.ceil(count / 32); word += 1) {
          found[word]! &= rest[word]!;
          rest[word]! &= ~found[word]!;
        }
        write(start, count, found);
      }
      writeFallback?.(start, count, rest);
    };
  }
  const field = requireField(fields, expression.field);
  if (expression.op === 'continuous') {
    const read = createNumberReader(field);
    const scale = createScale(expression, channel);
    return (start, count, rows) => {
      read(start, count, block);
      scale(block, count);
      store(target, start, count, rows, block);
    };
  }

  if (expression.op === 'field' && hasOnlyNumbers(field)) {
    const read = createNumberReader(field);
    return (start, count, rows) => {
      read(start, count, block);
      for (let index = 0; index < count; index += 1) {
        const value = block[index]!;
        block[index] = value - value === 0 ? encodeStyleValue(channel, value)! : NaN;
      }
      store(target, start, count, rows, block);
    };
  }

  // Different values repeat, so each of them needs its style only once.
  const encode = createValueStyle(expression, channel);
  const codes = getColumnCodes(field, cache);
  const read = createFieldReader(field);
  let fill: (start: number, count: number) => void;
  if (codes !== null) {
    const { styles } = getValueStyles(expression, channel, codes.values, cache);
    const block16 = new Uint16Array(BLOCK_ROWS);
    fill = (start, count) => {
      block16.set(codes.codes.subarray(start, start + count));
      for (let index = 0; index < count; index += 1) block[index] = styles[block16[index]!]!;
    };
  } else {
    const known = new Map<ClientDataValue, number>();
    fill = (start, count) => {
      for (let index = 0; index < count; index += 1) {
        const value = read(start + index);
        let style = known.get(value);
        if (style === undefined) {
          style = encode(value);
          if (known.size < MAX_CACHED_VALUES) known.set(value, style);
        }
        block[index] = style;
      }
    };
  }
  const writeFallback = expression.op === 'categorical' && expression.fallback !== undefined
    ? compileStyle(expression.fallback, target) : undefined;
  const missing = new Uint32Array(BLOCK_WORDS);
  return (start, count, rows) => {
    fill(start, count);
    const invalid = store(target, start, count, rows, block, missing);
    if (invalid >= 0) parseColor(String(read(invalid)));
    if (writeFallback !== undefined && !isBlockEmpty(count, missing, 0)) writeFallback(start, count, missing);
  };
}

/** Writes the marked rows that have a value and marks the ones that need a fallback. Returns a row with an invalid color, or -1. */
function store(
  { assigned, values }: StyleTarget, start: number, count: number, rows: Uint32Array, block: Float64Array, missing?: Uint32Array,
): number {
  let invalid = -1;
  for (let word = 0, first = 0; first < count; word += 1, first += 32) {
    let rest = rows[word]!;
    let open = 0;
    while (rest !== 0) {
      const lowest = rest & -rest;
      const index = first + 31 - Math.clz32(lowest);
      rest ^= lowest;
      const value = block[index]!;
      if (value - value === 0) {
        values[start + index] = value;
        assigned[start + index] = 1;
      } else if (value === USE_FALLBACK) open |= lowest;
      else if (value === INVALID_COLOR && invalid < 0) invalid = start + index;
    }
    if (missing !== undefined) missing[word] = open;
  }
  return invalid;
}

type ValueStyleExpression = Extract<ClientStyleExpression, { readonly op: 'categorical' | 'field' | 'hashedColor' }>;

/** The style of each value. A stream with many categories only needs those of the new ones for each batch. */
function getValueStyles(expression: ValueStyleExpression, channel: ClientStyleChannel, values: readonly ClientDataValue[], { styles }: ColumnCache): ValueStyles {
  let byChannel = styles.get(expression);
  if (byChannel === undefined) styles.set(expression, byChannel = new Map());
  const known = byChannel.get(channel);
  if (known?.values === values) return known;
  const encode = createValueStyle(expression, channel);
  const count = values.length;
  const next = { fallback: new Uint8Array(count), marks: new Uint8Array(count), palette: new Uint32Array(count), styles: new Float64Array(count), values };
  for (let code = 0; code < count; code += 1) {
    const value = values[code];
    const style = known !== undefined && code < known.values.length && value === known.values[code] ? known.styles[code]! : encode(value);
    next.styles[code] = style;
    if (style - style === 0) {
      next.marks[code] = 1;
      next.palette[code] = toBits(channel, style);
    } else if (style === USE_FALLBACK) next.fallback[code] = 1;
  }
  byChannel.set(channel, next);
  return next;
}

/** The style of a value, NaN for none, or what else to do with its rows. */
function createValueStyle(
  expression: ValueStyleExpression,
  channel: ClientStyleChannel,
): (value: ClientDataValue) => number {
  if (expression.op === 'field') {
    return (value) => {
      if (typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) return NaN;
      return channel === 'color' && typeof value === 'string' && !isColor(value) ? INVALID_COLOR : encodeStyleValue(channel, value) ?? NaN;
    };
  }
  if (expression.op === 'hashedColor') {
    return (value) => value == null ? NaN : parseColor(hashedColor(canonicalValue(value)));
  }
  const { values } = expression;
  return (value) => {
    if (value == null) return NaN;
    const canonical = canonicalValue(value);
    const plain = String(value);
    const mapped = values !== undefined && Object.hasOwn(values, canonical)
      ? values[canonical]
      : values !== undefined && Object.hasOwn(values, plain) ? values[plain] : undefined;
    return mapped === undefined ? USE_FALLBACK : encodeStyleValue(channel, mapped) ?? NaN;
  };
}

/** Turns values into styles. Values without a finite number stay without one. */
function createScale(
  { clamp, domain: [domainStart, domainEnd], range: [rangeStart, rangeEnd] }: Extract<ClientStyleExpression, { readonly op: 'continuous' }>,
  channel: ClientStyleChannel,
): (values: Float64Array, count: number) => void {
  const span = domainEnd - domainStart;
  const isClamped = clamp !== false;
  /** Turns values into positions from zero to one, or beyond without a clamp. */
  const place = (values: Float64Array, count: number) => {
    if (span === 0) for (let index = 0; index < count; index += 1) values[index] = values[index]! * 0;
    else for (let index = 0; index < count; index += 1) values[index] = (values[index]! * 0 + values[index]! - domainStart) / span;
    if (isClamped) for (let index = 0; index < count; index += 1) values[index] = Math.max(0, Math.min(1, values[index]!));
  };
  if (typeof rangeStart === 'number' && typeof rangeEnd === 'number') {
    return (values, count) => {
      place(values, count);
      for (let index = 0; index < count; index += 1) {
        const position = values[index]!;
        values[index] = position === position ? encodeStyleValue(channel, rangeStart + (rangeEnd - rangeStart) * position) ?? NaN : NaN;
      }
    };
  }
  const start = parseColor(String(rangeStart));
  const end = parseColor(String(rangeEnd));
  const [r, g, b, a] = [24, 16, 8, 0].map((shift) => start >>> shift & 255) as [number, number, number, number];
  const [toR, toG, toB, toA] = [24, 16, 8, 0].map((shift) => (end >>> shift & 255) - (start >>> shift & 255)) as [number, number, number, number];
  const limit = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
  return (values, count) => {
    place(values, count);
    for (let index = 0; index < count; index += 1) {
      const position = values[index]!;
      values[index] = position === position
        ? (limit(r + toR * position) << 24 | limit(g + toG * position) << 16 | limit(b + toB * position) << 8 | limit(a + toA * position)) >>> 0
        : NaN;
    }
  };
}

function encodeStyleValue(channel: ClientStyleChannel, value: ClientStyleValue): number | null {
  if (channel === 'color') return typeof value === 'string' ? parseColor(value) : value >>> 0;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return null;
  if (channel === 'opacity') return Math.max(0, Math.min(1, numeric));
  if (channel === 'shape') return Math.max(0, Math.min(4, Math.round(numeric)));
  if (channel === 'size') return Math.max(0, numeric);
  return numeric;
}

function hashedColor(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const hue = hash % 360;
  const saturation = 58 + ((hash >>> 9) % 24);
  const lightness = 43 + ((hash >>> 17) % 18);
  return hslToHex(hue, saturation / 100, lightness / 100);
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = hue / 60;
  const second = chroma * (1 - Math.abs((section % 2) - 1));
  const [r1, g1, b1] = section < 1 ? [chroma, second, 0]
    : section < 2 ? [second, chroma, 0]
      : section < 3 ? [0, chroma, second]
        : section < 4 ? [0, second, chroma]
          : section < 5 ? [second, 0, chroma]
            : [chroma, 0, second];
  const match = lightness - chroma / 2;
  return `#${[r1, g1, b1].map((channel) =>
    Math.round((channel + match) * 255).toString(16).padStart(2, '0')).join('')}`;
}

const getHexDigits = (value: string) => value.startsWith('#') ? value.slice(1) : value;
const isColor = (value: string) => /^[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(getHexDigits(value));

export function parseColor(value: string): number {
  if (!isColor(value)) {
    throw new TypeError(`Client style color "${value}" must use #RRGGBB or #RRGGBBAA.`);
  }
  const hex = getHexDigits(value);
  return Number.parseInt(hex.length === 6 ? `${hex}ff` : hex, 16) >>> 0;
}
