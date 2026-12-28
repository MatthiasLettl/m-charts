import { encodeWithKernels } from './mapKernels.js';
import { CURVE_ERROR, CURVE_LATITUDE, CURVE_SCALE, getCurves, isPosition, latToRowUnits, lonToUnits, type MapPositions } from './mercator.js';

/** Fewer rows are done before a kernel has started. */
const MIN_KERNEL_ROWS = 1024;

/** Longitudes and latitudes in degrees as integers, one per row. */
export function encodePositions(
  longitudes: ArrayLike<number>, latitudes: ArrayLike<number>,
  { capacity = 0, end, isTail = false, previous, start = 0 }: {
    /** Rows that will follow. By default none. */
    readonly capacity?: number;
    readonly end?: number;
    /** The arrays begin with the row `start`. */
    readonly isTail?: boolean;
    /** Positions of the rows before `start`, in arrays with room for more. */
    readonly previous?: MapPositions;
    readonly start?: number;
  } = {},
): MapPositions {
  const offset = isTail ? start : 0;
  const count = end ?? longitudes.length + offset;
  let x = previous?.x;
  let y = previous?.y;
  if (x === undefined || y === undefined || x.length < count) {
    const length = Math.max(count, capacity, previous === undefined ? 0 : previous.x.length * 2);
    x = new Uint32Array(length);
    y = new Uint32Array(length);
    if (previous !== undefined) {
      x.set(previous.x.subarray(0, start));
      y.set(previous.y.subarray(0, start));
    }
  }
  let valid = previous?.valid ?? null;
  if (valid !== null && valid.length * 32 < count) valid = resizeMask(valid, x.length);
  // The kernels write whole words of the mask.
  const first = Math.ceil(start / 32) * 32;
  const hasKernels = count - first >= MIN_KERNEL_ROWS && encodeWithKernels(longitudes, latitudes, first - offset, count - offset, { x, y }, first, (row, words) => {
    if (valid === null) {
      const rest = count - row & 31;
      const isFull = words.every((word, index) => word === (index === words.length - 1 && row + words.length * 32 > count ? 0xffff_ffff >>> 32 - rest : 0xffff_ffff));
      if (isFull) return;
      valid = createFullMask(x.length, row);
    }
    valid.set(words, row / 32);
  });
  const parts = getCurves();
  for (let row = start; row < (hasKernels ? Math.min(first, count) : count); row += 1) {
    const longitude = longitudes[row - offset]!;
    const latitude = latitudes[row - offset]!;
    if (isPosition(longitude, latitude)) {
      x[row] = Math.floor(lonToUnits(longitude)) >>> 0;
      let units = -1;
      if (latitude > -CURVE_LATITUDE && latitude < CURVE_LATITUDE) {
        const place = (latitude + CURVE_LATITUDE) * CURVE_SCALE;
        const part = place | 0;
        const share = place - part;
        const at = part * 4;
        const value = ((parts[at + 3]! * share + parts[at + 2]!) * share + parts[at + 1]!) * share + parts[at]!;
        const whole = value >>> 0;
        // Close to a whole number the exact value can be on the other side.
        if (value - whole > CURVE_ERROR && value - whole < 1 - CURVE_ERROR) units = whole;
      }
      y[row] = units < 0 ? latToRowUnits(latitude) : units;
      if (valid !== null) valid[row >>> 5]! |= 1 << (row & 31);
    } else {
      // The kernels are done with the rows behind.
      valid ??= createFullMask(x.length, hasKernels ? count : row);
      valid[row >>> 5]! &= ~(1 << (row & 31));
    }
  }
  return { count, valid, x, y };
}

/** Some rows of a column, which can also be a list. */
export const readRows = (values: ArrayLike<number>, from: number, to: number): Float64Array => ArrayBuffer.isView(values)
  ? (values as Float64Array).subarray(from, to) : Float64Array.from({ length: to - from }, (_, index) => values[from + index]!);

/** With a bit for each of the first rows. */
export function createFullMask(capacity: number, count: number): Uint32Array {
  const mask = new Uint32Array(Math.ceil(capacity / 32));
  mask.fill(0xffff_ffff, 0, count >>> 5);
  if ((count & 31) > 0) mask[count >>> 5] = 0xffff_ffff >>> (32 - (count & 31));
  return mask;
}

function resizeMask(mask: Uint32Array, count: number): Uint32Array {
  const next = new Uint32Array(Math.ceil(count / 32));
  next.set(mask);
  return next;
}

