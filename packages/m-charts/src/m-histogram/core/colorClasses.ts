import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { GrowingColumn } from '../../plot-engine/core/growingColumn.js';
import { findStart, roundUp } from '../../plot-engine/core/numberSteps.js';
import { getOnlyColumn, paintAll, replaceColumns } from '../../plot-engine/core/paintedColumns.js';
import type { CellPaint, KernelNumbers, RowPaint, RowPainting } from '../../plot-engine/core/rowKernels.js';
import { createRowPainter } from '../../plot-engine/core/rowKernels.js';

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
}

export interface RowClasses {
  /** The column with these numbers, if there is one. */
  readonly codes?: Uint8Array | Uint16Array;
  /** Gives each row the number of its class. */
  readonly painting: RowPainting;
  /** The same for the loops without a kernel. */
  read(start: number, target: Uint32Array): void;
}

/** More classes than this do not fit into two bytes for each row. */
const MAX_COLORS = 0x1_0000;

/** Classes that came from a color of each row. */
export interface EncodedColors extends RowColors {
  readonly codes: GrowingColumn<Uint8Array | Uint16Array>;
}

/** Classes for a color of each row, or null for too many colors. Only looks at the rows after those that are `known`. */
export function encodeColors(
  rowCount: number, readColors: (start: number, target: Uint32Array) => void, known?: EncodedColors,
): EncodedColors | null {
  let codes = known?.codes ?? new GrowingColumn<Uint8Array | Uint16Array>(new Uint8Array(0), rowCount, { isExpected: true });
  const firstRow = codes.view().length;
  const block = new Uint32Array(Math.min(rowCount - firstRow, 4096));
  const found = new Uint16Array(block.length);
  // Open addressing, as a `Map` would take several times as long.
  let slots = new Uint32Array(1024);
  let palette = new Uint32Array(slots.length / 2);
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
    if (count < palette.length) return;
    const before = palette;
    palette = new Uint32Array(count * 2);
    palette.set(before);
    slots = new Uint32Array(count * 4);
    for (let code = 0; code < count; code += 1) slots[findSlot(before[code]!)] = code + 1;
  };
  known?.palette.forEach(addColor);
  let lastColor = -1;
  let lastCode = 0;
  for (let start = firstRow; start < rowCount; start += block.length) {
    const colors = block.subarray(0, Math.min(block.length, rowCount - start));
    readColors(start, colors);
    for (let index = 0; index < colors.length; index += 1) {
      const color = colors[index]!;
      if (color !== lastColor) {
        const slot = findSlot(color);
        lastColor = color;
        lastCode = slots[slot]! - 1;
        if (lastCode < 0) {
          if (count === MAX_COLORS) return null;
          lastCode = count;
          addColor(color);
        }
      }
      found[index] = lastCode;
    }
    const before = codes.view();
    if (count > 256 && before instanceof Uint8Array) {
      codes = new GrowingColumn<Uint8Array | Uint16Array>(new Uint16Array(0), codes.capacity, { isExpected: true });
      codes.append(before);
    }
    codes.append(found.subarray(0, colors.length));
  }
  const classes = count > 1 ? classifyCodes(codes.view(), count) : null;
  if (classes !== null && known?.classes) markAppended(classes, known.classes);
  return { classes, codes, palette: palette.slice(0, count) };
}

function classifyCodes(codes: Uint8Array | Uint16Array, count: number): RowClasses {
  return {
    codes, painting: { base: 0, paints: [{ op: 'codes', palette: Uint32Array.from({ length: count }, (_, code) => code), rows: { op: 'all' }, values: codes }] },
    read(start, target) { for (let index = 0; index < target.length; index += 1) target[index] = codes[start + index]!; },
  };
}

/** With so few classes, all bins of a column of 16 bits follow from one count, see `createNumberBins`. */
const MAX_FEW_CLASSES = 4;

/** Classes for the colors of a painting, or null when it has too many of them. `base` has classes of its own if it differs by row. */
export function classifyColors(painting: RowPainting, encodeBase: () => RowColors | null): RowColors | null {
  const colors = classifyPaints(painting, encodeBase);
  const column = colors !== null && colors.palette.length > MAX_FEW_CLASSES ? getOnlyColumn(painting) : null;
  if (!(column instanceof Uint8Array)) return colors;
  // With its numbers as classes, the counts stay the same for all colors that follow from them.
  const numbers = Uint8Array.from({ length: 256 }, (_, number) => number);
  return { classes: classifyCodes(column, numbers.length), palette: paintAll(replaceColumns(painting, () => numbers, (mask) => mask), numbers.length) };
}

function classifyPaints({ base, fade, paints }: RowPainting, encodeBase: () => RowColors | null): RowColors | null {
  if (fade !== undefined) return null;
  const palette: number[] = [];
  const classPaints: (CellPaint | RowPaint)[] = [];
  if (typeof base === 'number') palette.push(base);
  else {
    const colors = encodeBase();
    if (colors === null) return null;
    palette.push(...colors.palette);
    if (colors.classes !== null) classPaints.push(...colors.classes.painting.paints);
  }
  for (const paint of paints) {
    const first = palette.length;
    if (paint.op === 'constant') {
      classPaints.push({ ...paint, value: first });
      palette.push(paint.value);
    } else if (paint.op === 'codes') {
      const known = new Map<number, number>();
      classPaints.push({
        ...paint, palette: paint.palette.map((color) => {
          if (!known.has(color)) known.set(color, first + known.size);
          return known.get(color)!;
        }),
      });
      palette.push(...known.keys());
    } else if (paint.op === 'ramp' && 'colors' in paint.ramp.to) {
      const { cells, colors } = createRampCells(paint.values, paint.ramp.start, paint.ramp.span, paint.ramp.isClamped, paint.ramp.to.colors);
      const finite = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE, op: 'range', values: paint.values } as const;
      classPaints.push({ cells, first: first - 1, op: 'cells', rows: { args: [paint.rows, finite], op: 'and' } });
      palette.push(...colors);
    } else return null;
  }
  if (palette.length > MAX_COLORS) return null;
  const painting: RowPainting = { base: 0, paints: classPaints };
  const painter = createRowPainter(painting);
  return painter && {
    classes: classPaints.length === 0 ? null : { painting, read: (start, target) => { painter.paint(start, start + target.length, target, 0); } },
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
        return Math.max(0, Math.min(255, Math.floor(first + change * place + 0.5)));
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

/** Large arrays are only equal when they are the same. */
const MAX_COMPARED_BYTES = 1 << 20;

function isEqual(left: unknown, right: unknown): boolean {
  if (left === right || typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) return left === right;
  if (ArrayBuffer.isView(left) && ArrayBuffer.isView(right)) {
    const [first, second] = [left, right].map((array) => new Uint8Array(array.buffer, array.byteOffset, array.byteLength)) as [Uint8Array, Uint8Array];
    return left.constructor === right.constructor && first.length === second.length && first.length <= MAX_COMPARED_BYTES &&
      first.every((byte, index) => byte === second[index]);
  }
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length &&
    keys.every((key) => isEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

/** Whether a painting gives any row another color than `color`. */
export function hasOtherColor(painting: RowPainting, rowCount: number, color: number): boolean {
  const painter = createRowPainter(painting)!;
  const block = new Uint32Array(Math.min(rowCount, 1 << 15));
  for (let start = 0; start < rowCount; start += block.length) {
    const colors = block.subarray(0, Math.min(block.length, rowCount - start));
    painter.paint(start, start + colors.length, colors, 0);
    if (colors.some((found) => found !== color)) return true;
  }
  return false;
}
