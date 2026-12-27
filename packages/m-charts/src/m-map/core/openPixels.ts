import type { HiddenPoints } from './hiddenPoints.js';

/** Tells where a mark that reaches some pixels to each side can still show. One bit per pixel. */
export class OpenPixels {
  private bits: Uint32Array;
  private other: Uint32Array;
  private readonly words: number;

  constructor(private readonly hidden: Pick<HiddenPoints, 'columns' | 'left' | 'lines' | 'room'>, public reach = 0) {
    const { columns, left, lines } = hidden;
    this.words = columns / 32;
    this.bits = new Uint32Array(this.words * lines);
    this.other = new Uint32Array(this.words * lines);
    if (reach > 0) return;
    const fours = new Uint32Array(left.buffer, left.byteOffset, left.length / 4);
    for (let word = 0; word < this.bits.length; word += 1) {
      let own = 0;
      for (let four = 0; four < 8; four += 1) {
        const pixels = fours[word * 8 + four]!;
        if (pixels === 0) continue;
        own |= (Number((pixels & 0xff) !== 0) | Number((pixels & 0xff00) !== 0) << 1 | Number((pixels & 0xff_0000) !== 0) << 2 | Number(pixels >>> 24 !== 0) << 3) << four * 4;
      }
      this.bits[word] = own;
    }
  }

  /** The same for marks with a larger reach. Every pass goes up to three times as far as the one before. */
  widen(reach: number): OpenPixels {
    const wide = new OpenPixels(this.hidden, this.reach || 1);
    wide.bits.set(this.bits);
    wide.reach = this.reach;
    while (wide.reach < reach) {
      const step = Math.min(wide.reach * 2 + 1, reach - wide.reach, 31);
      wide.widenLines(step);
      wide.widenColumns(step);
      wide.reach += step;
    }
    return wide;
  }

  /** Whether a mark can show at places that follow each other in even steps. */
  readLine(column: number, line: number, stepX: number, stepY: number, out: Uint8Array): void {
    const { bits, hidden: { columns, lines, room }, reach, words } = this;
    for (let index = 0; index < out.length; index += 1) {
      const [x, y] = [column + stepX * index, line + stepY * index];
      out[index] = x >= 0 && x < columns && y >= 0 && y < lines ? bits[(y | 0) * words + (x >>> 5)]! >>> (x & 31) & 1
        : Number(reach > room + Math.max(-x, x - columns, -y, y - lines));
    }
  }

  private widenLines(step: number): void {
    const { bits, words } = this;
    for (let start = 0; start < bits.length; start += words) {
      let before = 0;
      for (let at = start; at < start + words; at += 1) {
        const own = bits[at]!;
        const next = at + 1 < start + words ? bits[at + 1]! : 0;
        bits[at] = own | own << step | before >>> (32 - step) | own >>> step | next << (32 - step);
        before = own;
      }
    }
  }

  private widenColumns(step: number): void {
    const { bits, hidden: { lines }, other, words } = this;
    for (let line = 0; line < lines; line += 1) {
      const above = line < step ? null : (line - step) * words;
      const below = line + step >= lines ? null : (line + step) * words;
      for (let word = 0; word < words; word += 1) {
        const at = line * words + word;
        other[at] = bits[at]! | (above === null ? 0 : bits[above + word]!) | (below === null ? 0 : bits[below + word]!);
      }
    }
    [this.bits, this.other] = [other, bits];
  }
}
