import { OPAQUE } from '../../client-data-view/core/chartProjection.js';
import { isSamePlace } from '../../client-data-view/core/renewedValues.js';
import { isRowMarked, type RowMask } from '../../client-data-view/core/rowMask.js';
import { getPaintedRows } from '../../client-data-view/core/styles.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { GrowingColumn } from '../../plot-engine/core/growingColumn.js';
import { findStart, roundUp } from '../../plot-engine/core/numberSteps.js';
import { getOnlyColumn, paintAll, replaceColumns } from '../../plot-engine/core/paintedColumns.js';
import type { CellPaint, KernelNumbers, RowPaint, RowPainting } from '../../plot-engine/core/rowKernels.js';
import { createRowPainter, createRowRunner, encodeRows, KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';

/**
 * The colors of a chart. Rules only have a few of them: one for a rule, for a
 * category or for a step of a ramp. Rows are counted by their class, so no row
 * needs its color.
 */
export interface RowColors {
  /** The color of each class. Several classes can have the same one. */
  readonly palette: Uint32Array;
  /** Null when all rows are in class zero. */
  readonly classes: RowClasses | null;
  /** The class of each color of a rule, so that later rows with new colors change none of them. */
  readonly numbers?: ReadonlyMap<string, number>;
}

export interface RowClasses {
  /** The column with these numbers, if there is one. */
  readonly codes?: Uint8Array;
  /** Gives each row the number of its class. */
  readonly painting: RowPainting;
  /** The same for the loops without a kernel. */
  read(start: number, target: Uint32Array): void;
}

/** Colors that are too many for a class each. */
export interface ManyColors {
  /** Null when only the loop without a kernel can do it. */
  readonly painting: RowPainting | null;
  /** The color of a row, for this loop. */
  read(row: number): number;
}

/** More classes than this do not fit into a byte for each row. */
const MAX_ENCODED_COLORS = 256;
/** With more classes, most of them are in no row of a bar. */
const MAX_PAINTED_CLASSES = 4096;

/** Classes that came from a color of each row. */
export interface EncodedColors extends RowColors {
  readonly codes: GrowingColumn<Uint8Array>;
  readonly rowCount: number;
}

/** Whether the colors have no classes. */
export const isMany = (colors: ManyColors | RowColors | null): colors is ManyColors => colors !== null && 'painting' in colors;

/** Rows that kernels look at before the next color can get a class. */
const ROWS_PER_ENCODING = KERNEL_ROWS * 128;

/**
 * Classes for a color of each row, or null for too many colors. Only looks at the rows after those that are `known`.
 * `painting` has the same colors as `readColors`, for all processor cores.
 */
export function encodeColors(
  rowCount: number, readColors: (start: number, target: Uint32Array) => void, known?: EncodedColors, painting: RowPainting | null = null,
): EncodedColors | null {
  const codes = known?.codes ?? new GrowingColumn(new Uint8Array(0), rowCount, { isExpected: true });
  // Kernels start at a multiple of 32.
  const firstRow = known === undefined ? 0 : known.rowCount - known.rowCount % 32;
  const found = codes.resize(rowCount, firstRow);
  const block = new Uint32Array(Math.min(rowCount - firstRow, 4096));
  // Open addressing, as a `Map` would take several times as long.
  const slots = new Uint32Array(MAX_ENCODED_COLORS * 4);
  const palette = new Uint32Array(MAX_ENCODED_COLORS);
  let count = 0;
  const findSlot = (color: number) => {
    let slot = (Math.imul(color, 0x9e37_79b1) >>> 15) % slots.length;
    while (slots[slot] !== 0 && palette[slots[slot]! - 1] !== color) slot = (slot + 1) % slots.length;
    return slot;
  };
  const addColor = (color: number) => {
    palette[count] = color;
    count += 1;
    slots[findSlot(color)] = count;
  };
  known?.palette.forEach(addColor);
  let lastColor = -1;
  let lastCode = 0;
  /** False for too many colors. */
  const encodeInLoop = (from: number, to: number): boolean => {
    for (let start = from; start < to; start += block.length) {
      const colors = block.subarray(0, Math.min(block.length, to - start));
      readColors(start, colors);
      for (let index = 0; index < colors.length; index += 1) {
        const color = colors[index]!;
        if (color !== lastColor) {
          const slot = findSlot(color);
          lastColor = color;
          lastCode = slots[slot]! - 1;
          if (lastCode < 0) {
            if (count === MAX_ENCODED_COLORS) return false;
            lastCode = count;
            addColor(color);
          }
        }
        found[start + index] = lastCode;
      }
    }
    return true;
  };
  for (let row = firstRow; row < rowCount;) {
    // A loop looks at the first rows and at those with a new color, so that the classes are in the order of their first rows.
    const end = painting === null ? rowCount : Math.min(rowCount, row + KERNEL_ROWS);
    if (!encodeInLoop(row, end)) return null;
    row = end;
    for (let isKnown = true; isKnown && row < rowCount;) {
      const to = Math.min(rowCount, row + ROWS_PER_ENCODING);
      const next = encodeRows(painting!, palette.subarray(0, count), row, to, found);
      if (next === null) painting = null;
      isKnown = next === to;
      row = next ?? row;
    }
  }
  const classes = count > 1 ? classifyCodes(found, count) : null;
  if (classes !== null && known?.classes) markAppended(classes, known.classes);
  return { classes, codes, palette: palette.slice(0, count), rowCount };
}

function classifyCodes(codes: Uint8Array, count: number): RowClasses {
  return {
    codes, painting: { base: 0, paints: [{ op: 'codes', palette: Uint32Array.from({ length: count }, (_, code) => code), rows: { op: 'all' }, values: codes }] },
    read(start, target) { for (let index = 0; index < target.length; index += 1) target[index] = codes[start + index]!; },
  };
}

/** With so few classes, all bins of a column of 16 bits follow from one count, see `createNumberBins`. */
const MAX_FEW_CLASSES = 4;

/**
 * Classes for the colors of a painting, or null when it has too many of them. `base` has classes of its own if it differs
 * by row. `known` are those of the same rules for fewer rows.
 */
export function classifyColors(painting: RowPainting, encodeBase: () => RowColors | null, known?: RowColors): RowColors | null {
  const colors = classifyPaints(painting, encodeBase, known);
  const column = colors !== null && colors.palette.length > MAX_FEW_CLASSES ? getOnlyColumn(painting) : null;
  if (!(column instanceof Uint8Array)) return colors;
  // With its numbers as classes, the counts stay the same for all colors that follow from them.
  const numbers = Uint8Array.from({ length: 256 }, (_, number) => number);
  return { classes: classifyCodes(column, numbers.length), palette: paintAll(replaceColumns(painting, () => numbers, (mask) => mask), numbers.length) };
}

function classifyPaints({ base, fade, paints }: RowPainting, encodeBase: () => RowColors | null, known?: RowColors): RowColors | null {
  if (fade !== undefined) return null;
  const numbers = new Map(known?.numbers);
  const palette: number[] = known?.numbers ? [...known.palette] : [];
  /** The first class of some colors that follow each other. */
  const findClass = (rule: number, ...colors: number[]): number => {
    const key = [rule, ...colors].join();
    let first = numbers.get(key);
    if (first === undefined) {
      numbers.set(key, first = palette.length);
      palette.push(...colors);
    }
    return first;
  };
  const classPaints: (CellPaint | RowPaint)[] = [];
  if (typeof base === 'number') findClass(-1, base);
  else {
    const colors = encodeBase();
    if (colors === null) return null;
    const classes = colors.palette.map((color) => findClass(-1, color));
    if (colors.classes !== null) classPaints.push(...colors.classes.painting.paints.map((paint) => ({ ...paint, palette: classes }) as RowPaint));
  }
  for (const [rule, paint] of paints.entries()) {
    if (paint.op === 'constant') classPaints.push({ ...paint, value: findClass(rule, paint.value) });
    else if (paint.op === 'codes') classPaints.push({ ...paint, palette: paint.palette.map((color) => findClass(rule, color)) });
    else if (paint.op === 'ramp' && 'colors' in paint.ramp.to) {
      const { cells, colors } = createRampCells(paint.values, paint.ramp.start, paint.ramp.span, paint.ramp.isClamped, paint.ramp.to.colors);
      const finite = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE, op: 'range', values: paint.values } as const;
      classPaints.push({ cells, first: findClass(rule, ...colors) - 1, op: 'cells', rows: { args: [paint.rows, finite], op: 'and' } });
    } else return null;
  }
  if (palette.length > MAX_PAINTED_CLASSES) return null;
  const painting: RowPainting = { base: 0, paints: classPaints };
  const painter = createRowPainter(painting);
  return painter && {
    classes: classPaints.length === 0 ? null : { painting, read: (start, target) => { painter.paint(start, start + target.length, target, 0); } }, numbers,
    palette: Uint32Array.from(palette),
  };
}

/** A ramp has at most 1,021 colors, as each part of a color goes up or down once. The cells are those between their first values. */
function createRampCells(
  values: KernelNumbers, start: number, span: number, isClamped: boolean, [from, to]: readonly [number, number],
): { readonly cells: CellPaint['cells']; readonly colors: readonly number[] } {
  const parts = [24, 16, 8, 0].map((shift) => {
    const first = from >>> shift & 255;
    const change = (to >>> shift & 255) - first;
    return {
      change, first, shift,
      read(value: number) {
        // The position can be infinite.
        if (change === 0) return first;
        const position = (value - start) / span;
        const place = isClamped ? Math.max(0, Math.min(1, position)) : position;
        return Math.max(0, Math.min(255, Math.round(first + change * place)));
      },
    };
  });
  const read = (value: number) => parts.reduce((color, part) => color | part.read(value) << part.shift, 0) >>> 0;
  const lowest = roundUp(values, -Number.MAX_VALUE);
  const starts = new Set([lowest, Infinity]);
  for (const { change, first, read: readPart } of parts) {
    const [low, high] = [readPart(lowest), readPart(Number.MAX_VALUE)];
    const step = Math.sign(high - low);
    for (let part = low; part !== high; part += step) {
      // The first value past this step.
      const guess = start + span * ((part + step / 2 - first) / change);
      starts.add(roundUp(values, findStart(
        guess, Math.max(Math.abs(start), Math.abs(span)), (value) => (readPart(value) - part) * step <= 0,
      )));
    }
  }
  const sorted = Float64Array.from(starts).sort();
  return { cells: { starts: sorted, values }, colors: Array.from(sorted.subarray(0, -1), read) };
}

/** The new colors with the known classes when they are the same ones, as after a change of a palette. Then their counts are known as well. */
export function reuseClasses(known: RowColors | null, next: RowColors): RowColors {
  return known?.classes && next.classes && known.palette.length === next.palette.length &&
    isEqual(known.classes.painting, next.classes.painting) ? { classes: known.classes, palette: next.palette } : next;
}

/** Large arrays are only equal when they are the same. So are two objects for one that was filled again in between. */
const MAX_COMPARED_BYTES = 1 << 20;

function isEqual(left: unknown, right: unknown): boolean {
  if (left === right || typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return left === right;
  if (ArrayBuffer.isView(left) && ArrayBuffer.isView(right)) {
    const [first, second] = [left, right].map((array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength)) as [Uint8Array, Uint8Array];
    return isSamePlace(left as Uint8Array, right as Uint8Array) || first.buffer !== second.buffer && left.constructor === right.constructor &&
      first.length === second.length && first.length <= MAX_COMPARED_BYTES && first.every((byte, index) => byte === second[index]);
  }
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => isEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

/** Says that `next` has the colors of `known` for its first rows. */
export function followColors(next: ManyColors | RowColors, known: ManyColors | RowColors): void {
  if (isMany(next) || isMany(known)) {
    if (isMany(next) && isMany(known)) markAppended(next, known);
  } else if (next.classes !== null && known.classes !== null && !continues(next.classes, known.classes) &&
    isLonger(known.classes.painting, next.classes.painting)) markAppended(next.classes, known.classes);
}

/** Classes are for so many rows, so longer arrays are columns and masks, whose first rows never change. */
const MAX_LIST_LENGTH = KERNEL_ROWS / 32 - 1;

/** Whether both say the same about the rows of `known`. */
function isLonger(known: unknown, next: unknown): boolean {
  if (known === next || typeof known !== 'object' || typeof next !== 'object' || known === null || next === null) return known === next;
  if (ArrayBuffer.isView(known) && ArrayBuffer.isView(next)) {
    const [first, second] = [known, next] as unknown as [Uint8Array, Uint8Array];
    return known.constructor === next.constructor && first.length <= second.length &&
      (first.length > MAX_LIST_LENGTH || first.every((value, index) => Object.is(value, second[index])));
  }
  const keys = Object.keys(known);
  // The zones of a column follow from its values.
  return keys.length === Object.keys(next).length && keys.every((key) => key === 'zones' || isLonger((known as Record<string, unknown>)[key], (next as Record<string, unknown>)[key]));
}

/** Whether a painting gives one of the rows from `from` on another color than `color`. With a mask, only its rows count. */
export function hasOtherColor(painting: RowPainting, rowCount: number, color: number, from = 0, mask?: RowMask): boolean {
  const { base, fade, paints } = painting;
  const changed = [...paints, ...fade?.paints ?? []].filter((paint) => !(paint.op === 'constant' && fade?.paints.includes(paint) && paint.value === OPAQUE));
  const isPlain = base === color && (fade === undefined || fade.base === OPAQUE);
  // Only looks at colors where a rule changes a row.
  const runner = createRowRunner({ args: [
    mask === undefined ? { op: 'all' } : { mask, op: 'mask' },
    !isPlain ? { op: 'all' } : changed.length === 0 ? { op: 'none' } : { args: changed.map(getPaintedRows), op: 'or' },
  ], op: 'and' });
  const painter = createRowPainter(painting)!;
  const block = new Uint32Array(Math.min(rowCount, KERNEL_ROWS));
  const first = from - from % 32;
  for (let start = first, end; start < rowCount; start = end) {
    // Mostly, one of the first rows has a color.
    end = Math.min(rowCount, start + (start === first ? KERNEL_ROWS : ROWS_PER_ENCODING));
    if (runner?.run(start, end).markedCount === 0) continue;
    for (let at = start; at < end; at += block.length) {
      const colors = block.subarray(0, Math.min(block.length, end - at));
      painter.paint(at, at + colors.length, colors, 0);
      if (colors.some((found, index) => found !== color && (mask === undefined || isRowMarked(mask, at + index)))) return true;
    }
  }
  return false;
}
