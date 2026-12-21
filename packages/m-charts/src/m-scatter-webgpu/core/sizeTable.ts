/** Distinct sizes the 3-bit size code of a 4-byte WebGPU style word can index. */
export const FAST_SCATTER_WEBGPU_SIZE_CODES = 8;
/** Per-point size buffer value that tells the shader to use the size code instead. */
export const FAST_SCATTER_WEBGPU_SIZE_FROM_CODE = -1;

const ALL_CODES = 0xff;

/**
 * Maps the 3-bit size code of the internal 4-byte style word to a point size
 * in CSS pixels, per dataset.
 *
 * The table starts as the 4-byte input lattice (code `c` draws `c + 1` px), so
 * 4-byte packed styles pass through unchanged. Other sizes take a code that no
 * point uses yet; a code keeps its size once a point uses it. Up to eight
 * distinct sizes stay exact. `encode` returns -1 when a size has no free code,
 * and the renderer then stores the exact size in a per-point size buffer.
 */
export class FastScatterWebgpuSizeTable {
  readonly sizes: Float32Array;
  private usedCodes: number;
  private lastSize = Number.NaN;
  private lastCode = 0;

  constructor(source?: FastScatterWebgpuSizeTable) {
    this.sizes = source === undefined
      ? Float32Array.from({ length: FAST_SCATTER_WEBGPU_SIZE_CODES }, (_, code) => code + 1)
      : Float32Array.from(source.sizes);
    this.usedCodes = source?.usedCodes ?? 0;
  }

  /** True while every code still draws the 4-byte input lattice size. */
  get identity(): boolean {
    for (let code = 0; code < FAST_SCATTER_WEBGPU_SIZE_CODES; code += 1) {
      if (this.sizes[code] !== code + 1) return false;
    }
    return true;
  }

  /** Reserves the lattice codes of 4-byte words that are uploaded unchanged. */
  reserveIdentityCodes(words: Uint32Array): void {
    if (!this.identity) throw new Error('Packed 4-byte sizes need the identity size table.');
    for (let index = 0; index < words.length && this.usedCodes !== ALL_CODES; index += 1) {
      this.usedCodes |= 1 << (words[index]! >>> 29);
    }
  }

  /** Returns the exact code for `size`, assigning a free code if needed, or -1. */
  encode(size: number): number {
    const value = normalizeFastScatterWebgpuPointSize(size);
    if (value === this.lastSize) return this.lastCode;
    const sizes = this.sizes;
    let code = -1;
    // Lattice sizes keep their 4-byte code whenever that code is still free.
    if (value >= 1 && value <= FAST_SCATTER_WEBGPU_SIZE_CODES && Number.isInteger(value) &&
      sizes[value - 1] === value) {
      code = value - 1;
    } else {
      for (let candidate = 0; candidate < FAST_SCATTER_WEBGPU_SIZE_CODES; candidate += 1) {
        if ((this.usedCodes & (1 << candidate)) !== 0 && sizes[candidate] === value) {
          code = candidate;
          break;
        }
      }
      if (code < 0 && this.usedCodes !== ALL_CODES) code = this.claimFreeCode(value);
      if (code < 0) return -1;
    }
    this.usedCodes |= 1 << code;
    this.lastSize = value;
    this.lastCode = code;
    return code;
  }

  /** Code whose size is closest to `size`, for words whose exact size lives elsewhere. */
  nearest(size: number): number {
    const value = normalizeFastScatterWebgpuPointSize(size);
    let best = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let code = 0; code < FAST_SCATTER_WEBGPU_SIZE_CODES; code += 1) {
      const distance = Math.abs((this.sizes[code] ?? 0) - value);
      if (distance < bestDistance) {
        best = code;
        bestDistance = distance;
      }
    }
    return best;
  }

  private claimFreeCode(value: number): number {
    // Prefer the free code whose lattice size is nearest, which keeps small
    // integer sizes on their 4-byte codes where possible.
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let code = 0; code < FAST_SCATTER_WEBGPU_SIZE_CODES; code += 1) {
      if ((this.usedCodes & (1 << code)) !== 0) continue;
      const distance = Math.abs(code + 1 - value);
      if (distance < bestDistance) {
        best = code;
        bestDistance = distance;
      }
    }
    if (best >= 0) this.sizes[best] = value;
    return best;
  }
}

/** The size both renderers draw: finite, non-negative, float32. */
export function normalizeFastScatterWebgpuPointSize(size: number): number {
  return Number.isFinite(size) && size > 0 ? Math.fround(size) : 0;
}
