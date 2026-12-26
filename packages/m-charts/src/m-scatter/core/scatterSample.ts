import { createXValueReader } from './xOrder.js';
import { createRowPainter, type FormPainting, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import {
  createColorPacker, createFormPacker, getColorPainting, getFormPainting, getFormSize, hasOwnColors, hasOwnForms, ROTATION_STEPS,
} from './pointStyles.js';
import type { FastScatterPointColumns } from './types.js';

/** Fewer rows are on the GPU before the next frame. */
const MIN_ROWS = 4_000_000;
/** Rows next to each other are read much faster than single ones. A multiple of 32. */
const RUN_ROWS = 64;
const RUN_COUNT = 4_096;

/**
 * Some of the rows, to look at until all of them are on the GPU. Null when there are only few.
 * They come from all parts of the data, in their order, and hidden ones have no position.
 */
export function createScatterSample(columns: FastScatterPointColumns, yKeys: readonly string[]): FastScatterPointColumns | null {
  const { activeMask, x, y } = columns;
  const rowCount = x.length;
  if (rowCount < MIN_ROWS) return null;
  const runWords = Math.floor(rowCount / RUN_COUNT / 32);
  const starts = Uint32Array.from({ length: RUN_COUNT }, (_, run) => {
    // Runs at different places of their parts, so that no pattern in the order of the rows shows.
    const place = (Math.imul(run, 0x9e37_79b1) >>> 0) / 2 ** 32;
    return (run * runWords + Math.floor(place * (runWords - RUN_ROWS / 32 + 1))) * 32;
  });
  const count = RUN_COUNT * RUN_ROWS;
  const pick = (values: ArrayLike<number>) => {
    const read = createXValueReader(values);
    const picked = values instanceof Float32Array ? new Float32Array(count) : new Float64Array(count);
    for (let row = 0; row < count; row += 1) picked[row] = read(starts[Math.floor(row / RUN_ROWS)]! + row % RUN_ROWS);
    return picked;
  };
  const list = () => Uint32Array.from({ length: count }, (_, row) => starts[Math.floor(row / RUN_ROWS)]! + row % RUN_ROWS);
  let rows: Uint32Array | undefined;
  const pack = (painting: FormPainting | RowPainting | null, write: (words: Uint32Array, start: number, rows: number) => unknown) => {
    const words = new Uint32Array(count);
    const painter = painting && createRowPainter(painting);
    if (painter) {
      painter.paintRows(rows ??= list(), words);
      return words;
    }
    for (const [run, start] of starts.entries()) write(words.subarray(run * RUN_ROWS, (run + 1) * RUN_ROWS), start, RUN_ROWS);
    return words;
  };
  const positions = pick(x);
  if (activeMask !== undefined) {
    for (let row = 0; row < count; row += 1) {
      const from = starts[Math.floor(row / RUN_ROWS)]! + row % RUN_ROWS;
      if ((activeMask[from >>> 5]! >>> (from & 31) & 1) === 0) positions[row] = Number.NaN;
    }
  }
  const forms = hasOwnForms(columns) ? pack(getFormPainting(columns), createFormPacker(columns)) : null;
  return {
    ids: [], x: positions, y: Object.fromEntries(yKeys.flatMap((key) => y[key] === undefined ? [] : [[key, pick(y[key])]])),
    ...hasOwnColors(columns) && { color: new Uint8Array(pack(getColorPainting(columns), createColorPacker(columns)).buffer) },
    ...forms && {
      rotationRadians: Float32Array.from(forms, (form) => (form >>> 3 & ROTATION_STEPS - 1) * (Math.PI * 2 / ROTATION_STEPS)),
      shape: Uint8Array.from(forms, (form) => form & 7), size: Float32Array.from(forms, getFormSize),
    },
  };
}
