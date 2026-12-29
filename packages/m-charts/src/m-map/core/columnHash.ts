const PRIME = 0x85eb_ca6b;
/** Values that are not 32 bits wide are copied before, this many at a time. */
const COPY_ROWS = 4096;

/**
 * Tells apart columns that an application fills again. Eight chains run side by
 * side, since every step of a chain has to wait for the one before.
 */
export class ColumnHash {
  private readonly chains = new Uint32Array(8);
  private copy: Float64Array | null = null;

  add(values: ArrayLike<number>, from: number, to: number): void {
    if (values instanceof Float32Array || values instanceof Int32Array || values instanceof Uint32Array) {
      // The same bits are other numbers in another type.
      this.chains[0]! ^= values instanceof Float32Array ? 1 : values instanceof Int32Array ? 2 : 3;
      this.addWords(new Uint32Array(values.buffer, values.byteOffset + from * 4, to - from));
      return;
    }
    if (values instanceof Float64Array) {
      this.addWords(new Uint32Array(values.buffer, values.byteOffset + from * 8, (to - from) * 2));
      return;
    }
    const copy = this.copy ??= new Float64Array(COPY_ROWS);
    for (let start = from; start < to; start += COPY_ROWS) {
      const count = Math.min(COPY_ROWS, to - start);
      for (let index = 0; index < count; index += 1) copy[index] = values[start + index]!;
      this.addWords(new Uint32Array(copy.buffer, 0, count * 2));
    }
  }

  equals({ chains }: ColumnHash): boolean {
    return this.chains.every((chain, index) => chain === chains[index]);
  }

  private addWords(words: Uint32Array): void {
    const { chains } = this;
    let [a, b, c, d, e, f, g, h] = chains as unknown as [number, number, number, number, number, number, number, number];
    const end = words.length - words.length % 8;
    for (let index = 0; index < end; index += 8) {
      a = Math.imul((a << 13 | a >>> 19) ^ words[index]!, PRIME);
      b = Math.imul((b << 13 | b >>> 19) ^ words[index + 1]!, PRIME);
      c = Math.imul((c << 13 | c >>> 19) ^ words[index + 2]!, PRIME);
      d = Math.imul((d << 13 | d >>> 19) ^ words[index + 3]!, PRIME);
      e = Math.imul((e << 13 | e >>> 19) ^ words[index + 4]!, PRIME);
      f = Math.imul((f << 13 | f >>> 19) ^ words[index + 5]!, PRIME);
      g = Math.imul((g << 13 | g >>> 19) ^ words[index + 6]!, PRIME);
      h = Math.imul((h << 13 | h >>> 19) ^ words[index + 7]!, PRIME);
    }
    for (let index = end; index < words.length; index += 1) a = Math.imul((a << 13 | a >>> 19) ^ words[index]!, PRIME);
    // Zeros after zeros would change nothing.
    a = a + words.length | 0;
    chains.set([a, b, c, d, e, f, g, h]);
  }
}
