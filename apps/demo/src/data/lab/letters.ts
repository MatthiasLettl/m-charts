import { createRandom } from './random.ts';

/** The ink of a word, from 0 to 255 per pixel, row by row from the top. */
export interface Ink { readonly alpha: Uint8Array | Uint8ClampedArray; readonly height: number; readonly width: number }
export interface Places { readonly x: Float32Array; readonly y: Float32Array }
interface Size { readonly height: number; readonly width: number }

/** How far dust strays from the word, as a share of its largest height. */
const DUST = 0.3;

/**
 * Gives every point a place within the ink, the first ones on the left and the last ones on the right. So a point
 * stays in its part of the word when the word changes. The ink fills the size in one direction, around 0.
 */
export function placeLetters({ alpha, height, width }: Ink, count: number, size: Size): Places | null {
  const cells: number[] = [];
  let [top, bottom] = [height, -1];
  for (let column = 0; column < width; column += 1) {
    for (let row = 0; row < height; row += 1) {
      if (alpha[row * width + column]! < 128) continue;
      cells.push(column * height + row);
      [top, bottom] = [Math.min(top, row), Math.max(bottom, row)];
    }
  }
  if (cells.length === 0) return null;
  const [left, right] = [Math.floor(cells[0]! / height), Math.floor(cells.at(-1)! / height)];
  const scale = Math.min(size.width / (right - left + 1), size.height / (bottom - top + 1));
  const [middleX, middleY] = [(left + right + 1) / 2, (top + bottom + 1) / 2];
  const random = createRandom(count);
  const [x, y] = [new Float32Array(count), new Float32Array(count)];
  for (let point = 0; point < count; point += 1) {
    const cell = cells[Math.floor((point + random()) / count * cells.length)]!;
    const dust = random() < 0.012 ? size.height * DUST * random() : 0;
    x[point] = (Math.floor(cell / height) + random() - middleX) * scale + dust * (random() + random() - 1);
    y[point] = (middleY - cell % height - random()) * scale + dust * (random() + random() - 1);
  }
  return { x, y };
}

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
