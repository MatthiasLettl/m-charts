import { createRowPainter } from '../../plot-engine/core/rowKernels.js';
import {
  COLOR_COLUMNS, createColorPacker, createFormPacker, DEFAULT_POINT_SIZE, FORM_COLUMNS, getColorPainting, getFormPainting, getFormSize, hasOwnColors, hasOwnForms, hasPainting,
} from './pointStyles.js';
import type { FastScatterPointColumns } from './types.js';

/** Enough to tell how large the marks are on average. */
const SAMPLED_ROWS = 256;

/** What the marks look like on average, from some of the rows. */
export interface MarkSample {
  readonly opacity: number;
  readonly size: number;
  readonly squaredSize: number;
}

const samples = new WeakMap<FastScatterPointColumns, MarkSample>();

/** `largestSize` stands in for sizes that only a pass over all rows can read. */
export function sampleMarks(columns: FastScatterPointColumns, largestSize: number): MarkSample {
  let sample = samples.get(columns);
  if (sample === undefined) samples.set(columns, sample = readSample(columns, largestSize));
  return sample;
}

function readSample(columns: FastScatterPointColumns, largestSize: number): MarkSample {
  const { length } = columns.x;
  const stride = length / SAMPLED_ROWS;
  // Not at the same distance from each other, as styles often repeat after some rows.
  const rows = length <= SAMPLED_ROWS ? Uint32Array.from({ length }, (_, row) => row)
    : Uint32Array.from({ length: SAMPLED_ROWS }, (_, index) => Math.floor((index + index * 0.618034 % 1) * stride));
  const words = new Uint32Array(rows.length);
  const readWords = (keys: typeof COLOR_COLUMNS | typeof FORM_COLUMNS) => {
    if (hasPainting(columns, keys)) {
      const painting = keys === COLOR_COLUMNS ? getColorPainting(columns) : getFormPainting(columns);
      const painter = painting && createRowPainter(painting);
      painter?.paintRows(rows, words);
      return painter !== null;
    }
    const pack = keys === COLOR_COLUMNS ? createColorPacker(columns) : createFormPacker(columns);
    const word = new Uint32Array(1);
    for (const [index, row] of rows.entries()) {
      pack(word, row, 1);
      words[index] = word[0]!;
    }
    return true;
  };
  const getMean = (read: (word: number) => number) => rows.length === 0 ? 0 : words.reduce((sum, word) => sum + read(word), 0) / rows.length;
  const opacity = hasOwnColors(columns) && readWords(COLOR_COLUMNS) ? getMean((word) => (word >>> 24) / 255) : 1;
  let [size, squaredSize] = [DEFAULT_POINT_SIZE, DEFAULT_POINT_SIZE ** 2];
  if (hasOwnForms(columns)) {
    const isKnown = readWords(FORM_COLUMNS);
    size = isKnown ? getMean(getFormSize) : largestSize;
    squaredSize = isKnown ? getMean((word) => getFormSize(word) ** 2) : largestSize ** 2;
  }
  return { opacity, size, squaredSize };
}

/** Pixels of the square around a mark on average, for a radius of `scale` pixels per unit of size. */
export function getMarkAreaPx({ size, squaredSize }: MarkSample, scale: number): number {
  return Math.max(16, 4 * squaredSize * scale ** 2 + 8 * size * scale + 4);
}
