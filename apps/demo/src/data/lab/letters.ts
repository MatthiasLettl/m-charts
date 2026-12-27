import { type RowMaker, splitRows } from '../rowMaker.ts';
import { createChunkRandom } from './random.ts';

/** The pixels of a word that have ink, column by column from the left: the column times the height, plus the row from the top. */
export interface Ink { readonly cells: Uint32Array; readonly height: number }
export interface Places { readonly x: Float32Array; readonly y: Float32Array }
export interface LetterRequest {
  readonly count: number;
  readonly ink: Ink;
  readonly size: { readonly height: number; readonly width: number };
}

/** How far dust strays from the word, as a share of its largest height. */
const DUST = 0.3;

/**
 * Gives every point a place within the ink, the first ones on the left and the last ones on the right. So a point
 * stays in its part of the word when the word changes. The ink fills the size in one direction, around 0.
 */
export const letterMaker: RowMaker<LetterRequest, Places> = {
  countRows: ({ count }) => count,
  getColumns: () => ({ x: 'f32', y: 'f32' }),
  kind: 'word-letters',
  start({ count, ink: { cells, height }, size }) {
    const starts = splitRows(count);
    let [top, bottom] = [height, -1];
    for (const cell of cells) {
      const row = cell % height;
      if (row < top) top = row;
      if (row > bottom) bottom = row;
    }
    const [left, right] = [Math.floor(cells[0]! / height), Math.floor(cells.at(-1)! / height)];
    const scale = Math.min(size.width / (right - left + 1), size.height / (bottom - top + 1));
    const [middleX, middleY] = [(left + right + 1) / 2, (top + bottom + 1) / 2];
    return {
      fill(chunk, { x, y }) {
        const random = createChunkRandom(count, chunk);
        for (let index = 0; index < x.length; index += 1) {
          const cell = cells[Math.floor((starts[chunk]! + index + random()) / count * cells.length)]!;
          const dust = random() < 0.012 ? size.height * DUST * random() : 0;
          x[index] = (Math.floor(cell / height) + random() - middleX) * scale + dust * (random() + random() - 1);
          y[index] = (middleY - cell % height - random()) * scale + dust * (random() + random() - 1);
        }
      },
      starts,
    };
  },
};

/** Breaks a text into lines of similar length, one word at least in each. */
export function breakLines(text: string, lines: number): readonly string[] {
  const words = text.split(/\s+/u).filter(Boolean);
  const count = Math.min(lines, words.length);
  if (count <= 1) return [words.join(' ')];
  const target = words.join(' ').length / count;
  const result: string[] = [];
  let line = '';
  for (const [index, word] of words.entries()) {
    const isFull = line !== '' && result.length < count - 1 && (line.length + word.length / 2 >= target || words.length - index < count - result.length);
    if (isFull) {
      result.push(line);
      line = word;
    } else line = line === '' ? word : `${line} ${word}`;
  }
  return [...result, line];
}
