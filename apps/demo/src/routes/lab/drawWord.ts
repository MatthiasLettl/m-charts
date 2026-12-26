import { breakLines, type Ink } from '../../data/lab/letters.ts';
import { allocate } from '../../data/loadRows.ts';

const FONT_PX = 320;
const LINE_PX = FONT_PX * 0.98;
const MAX_LINES = 3;

/** Writes the text on a canvas of its own, in as many lines as fill a frame of this shape best. */
export function drawWord(text: string, fontFamily: string, aspect: number): Ink {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const font = `800 ${FONT_PX}px ${fontFamily}`;
  context.font = font;
  const layouts = Array.from({ length: MAX_LINES }, (_, index) => {
    const lines = breakLines(text, index + 1);
    const width = Math.max(1, ...lines.map((line) => context.measureText(line).width));
    return { lines, scale: Math.min(aspect / width, 1 / (lines.length * LINE_PX)), width };
  });
  const { lines, width } = layouts.reduce((best, next) => (next.scale > best.scale ? next : best));
  canvas.width = Math.ceil(width) + FONT_PX;
  canvas.height = Math.ceil(lines.length * LINE_PX + FONT_PX * 0.6);
  // Another size forgets the font.
  Object.assign(context, { fillStyle: '#000', font, textAlign: 'center', textBaseline: 'alphabetic' });
  lines.forEach((line, index) => context.fillText(line, canvas.width / 2, FONT_PX * 1.1 + index * LINE_PX));
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  // Every pixel has four bytes, and the last one tells how much ink it has.
  const hasInk = (column: number, row: number) => data[(row * canvas.width + column) * 4 + 3]! >= 128;
  let count = 0;
  for (let pixel = 3; pixel < data.length; pixel += 4) count += Number(data[pixel]! >= 128);
  const cells = new Uint32Array(allocate(count * 4));
  let cell = 0;
  for (let column = 0; column < canvas.width; column += 1) {
    for (let row = 0; row < canvas.height; row += 1) if (hasInk(column, row)) cells[cell++] = column * canvas.height + row;
  }
  return { cells, height: canvas.height };
}
