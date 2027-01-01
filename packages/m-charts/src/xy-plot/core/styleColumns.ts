import { isSamePlace } from '../../client-data-view/core/renewedValues.js';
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
 * a time. The column of `previous` stays when its painting does the same. `first`
 * has the first rows of the same columns, so that `write` only has to add the others.
 */
export function defineStyleColumn<T extends StyleValues>(
  columns: XyColumns, keys: readonly XyStyleColumn[], write: (first?: T) => T, painting?: RowPainting, previous?: XyColumns, first?: XyColumns,
): void {
  const { length } = columns.x;
  const known = first && Object.getOwnPropertyDescriptor(first, keys[0]!)?.get;
  // Without a painting, hidden rows have no style that others could follow.
  let written = known && paintings.has(known) === (painting !== undefined) ? writtenValues.get(known)?.() as T | undefined : undefined;
  let get = () => written?.length === length ? written : written = write(written);
  writtenValues.set(get, () => written);
  if (painting !== undefined) {
    const known = previous?.x.length === length ? getStylePainting(previous, keys[0]!) : undefined;
    if (known !== undefined && known.fade === painting.fade && known.isBaseRedFirst === painting.isBaseRedFirst && isSameRule(known.base, painting.base) && isSameRule(known.paints, painting.paints)) {
      get = Object.getOwnPropertyDescriptor(previous!, keys[0]!)!.get as typeof get;
    } else paintings.set(get, painting);
  }
  for (const key of keys) Object.defineProperty(columns, key, { configurable: true, enumerable: true, get });
}

/** Whether a getter writes a column that a view has computed. */
export function isStyleGetter(get: () => unknown): boolean {
  return writtenValues.has(get);
}

/** Longer arrays are columns. */
const MAX_LIST_LENGTH = 2 ** 16;

/** Whether two descriptions of rules do the same. Columns count as the same when they are in the same place. */
function isSameRule(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null || left.constructor !== right.constructor) return false;
  if (ArrayBuffer.isView(left) && ArrayBuffer.isView(right)) {
    const [first, second] = [left, right] as unknown as [Uint8Array, Uint8Array];
    return first.length === second.length && (isSamePlace(first, second) ||
      (first.buffer !== second.buffer && first.length <= MAX_LIST_LENGTH && first.every((value, index) => Object.is(value, second[index]))));
  }
  const [first, second] = [left, right] as [Record<string, unknown>, Record<string, unknown>];
  const keys = Object.keys(first);
  return keys.length === Object.keys(second).length && keys.every((key) => key in second && isSameRule(first[key], second[key]));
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

const STYLE_COLUMNS = ['color', 'opacity', 'rotation', 'rotationRadians', 'shape', 'size', 'width'] as const;

export function hasSameStyles(left: StyledColumns, right: StyledColumns): boolean {
  return STYLE_COLUMNS.every((key) => getStyleColumnKey(left, key) === getStyleColumnKey(right, key));
}

/** Whether hidden rows have a style in both, or in neither of them. Only a painting gives them one. */
export function hasStylesAlike(left: StyledColumns, right: StyledColumns): boolean {
  return STYLE_COLUMNS.every((key) => (getStylePainting(left, key) === undefined) === (getStylePainting(right, key) === undefined));
}
