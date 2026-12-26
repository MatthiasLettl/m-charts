import type { RowPainting } from '../../plot-engine/core/rowKernels.js';
import type { XyColumns } from './types.js';

export type XyStyleColumn = 'color' | 'opacity' | 'rotation' | 'rotationRadians' | 'shape' | 'size' | 'width';
/** The columns of any chart with styles for its rows. */
export type StyledColumns = { readonly [Key in XyStyleColumn]?: ArrayLike<number> };

type StyleValues = Float32Array | Uint8Array | Uint32Array;

const paintings = new WeakMap<() => unknown, RowPainting>();
/** What the columns have written so far. */
const writtenValues = new WeakMap<() => unknown, () => StyleValues | undefined>();

/**
 * Columns that are written when something reads them. A copy has to keep them
 * that way, see `extendEvaluation`. `painting` gives the same values a block at
 * a time. The column of `previous` stays when it has the same painting. `first`
 * has the first rows of the same columns, so that `write` only has to add the others.
 */
export function defineStyleColumn<T extends StyleValues>(
  columns: XyColumns, keys: readonly XyStyleColumn[], write: (first?: T) => T, painting?: RowPainting, previous?: XyColumns, first?: XyColumns,
): void {
  const { length } = columns.x;
  const known = first && Object.getOwnPropertyDescriptor(first, keys[0]!)?.get;
  let written = known && writtenValues.get(known)?.() as T | undefined;
  let get = () => written?.length === length ? written : written = write(written);
  writtenValues.set(get, () => written);
  if (painting !== undefined) {
    const known = previous && getStylePainting(previous, keys[0]!);
    if (known?.paints === painting.paints && isSameBase(known.base, painting.base)) {
      get = Object.getOwnPropertyDescriptor(previous, keys[0]!)!.get as typeof get;
    } else paintings.set(get, painting);
  }
  for (const key of keys) Object.defineProperty(columns, key, { configurable: true, enumerable: true, get });
}

function isSameBase(left: RowPainting['base'], right: RowPainting['base']): boolean {
  return left === right || (typeof left !== 'number' && typeof right !== 'number' &&
    left.buffer === right.buffer && left.byteOffset === right.byteOffset && left.length === right.length);
}

/** Stays the same as long as the values of a column do, without writing them. */
export function getStyleColumnKey(columns: StyledColumns, key: XyStyleColumn): unknown {
  const property = Object.getOwnPropertyDescriptor(columns, key);
  return property?.get ?? property?.value;
}

/** How to get the values of a column a block at a time, or undefined when only the column has them. */
export function getStylePainting(columns: StyledColumns, key: XyStyleColumn): RowPainting | undefined {
  const get = Object.getOwnPropertyDescriptor(columns, key)?.get;
  return get && paintings.get(get);
}

/** Lines call their size a width. */
export function renameSizeToWidth(columns: XyColumns): XyColumns {
  const { size, ...others } = Object.getOwnPropertyDescriptors(columns);
  return Object.defineProperties({}, { ...others, ...(size && { width: size }) }) as XyColumns;
}

export function hasSameStyles(left: StyledColumns, right: StyledColumns): boolean {
  return (['color', 'opacity', 'rotation', 'rotationRadians', 'shape', 'size', 'width'] as const)
    .every((key) => getStyleColumnKey(left, key) === getStyleColumnKey(right, key));
}
