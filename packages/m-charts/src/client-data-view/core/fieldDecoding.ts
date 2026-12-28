import type { BlockReader } from './columnScan.js';
import type { ClientDataField, ClientDataValue } from './types.js';

export interface DecodedNumbers {
  readonly read: BlockReader;
  /** Never goes down with a larger number, or with `isFalling` never up. */
  convert(value: number): number;
  readonly isFalling: boolean;
  /** Reads the converted numbers. */
  readonly result: BlockReader;
}

/** The first ones of a list, as an application can add others to it later. */
export interface CategoryList<Category> {
  readonly count: number;
  readonly list: readonly Category[];
}

/** Finds the category of a number, or undefined for other values. */
export function createCategoryFinder<Category extends { readonly encoded: number }>({ count, list }: CategoryList<Category>): (code: unknown) => Category | undefined {
  let places: ReadonlyMap<unknown, Category> | null | undefined;
  return (code) => {
    if (places === undefined) {
      // Usually their numbers are their places, and a stream with many of them does not need a table for each batch.
      let isInPlace = true;
      for (let index = 0; index < count && isInPlace; index += 1) isInPlace = list[index]!.encoded === index;
      places = isInPlace ? null : new Map(list.slice(0, count).map((category) => [category.encoded, category]));
    }
    if (places !== null) return places.get(code);
    return typeof code === 'number' && code < count ? list[code] : undefined;
  };
}

/** How the values of a field follow from the numbers that a chart draws. */
export interface FieldDecoding {
  /** What the numbers of a field with texts stand for. */
  readonly categories?: CategoryList<{ readonly encoded: number; readonly value: ClientDataValue }> | undefined;
  /** The numbers behind the field, or null when they do not tell the value of every row. */
  readonly numbers: DecodedNumbers | null;
  /** Nanoseconds since 1970 that `numbers` leaves out. */
  readonly origin?: bigint;
  readonly length: number;
  /** Exact times of single rows, so that equal source values can differ. */
  readonly ownTimes?: readonly (string | undefined)[] | undefined;
  /** Stands for the column. `readSource` reads it. */
  readonly source: ArrayLike<ClientDataValue>;
  /** The source, when a chart can draw it. */
  readonly sourceNumbers: ArrayLike<number> | undefined;
  decode(value: ClientDataValue, row: number): ClientDataValue;
  /** The same field for another source. */
  readonly renew?: (source: ArrayLike<ClientDataValue>) => ClientDataField;
  readSource(row: number): ClientDataValue;
}

const calculatedTimes = new WeakSet<object>();

/** Tells that a list of exact times only says what the numbers of the column say, so that nothing has to read it. */
export function markCalculatedTimes<Times extends readonly string[]>(times: Times): Times {
  calculatedTimes.add(times);
  return times;
}

export const areTimesCalculated = (times: object): boolean => calculatedTimes.has(times);

const decodings = new WeakMap<object, FieldDecoding>();

/** `owner` is the field, or its values when only they are passed on. */
export function setFieldDecoding(owner: object, decoding: FieldDecoding): void {
  decodings.set(owner, decoding);
}

export function getFieldDecoding(field: ClientDataField): FieldDecoding | undefined {
  // Reading the values of a decoded field would decode all of them.
  return decodings.get(field) ?? decodings.get(field.values);
}

/** Whether the field decodes its values when they are read. */
export function isFieldDecoded(field: ClientDataField): boolean {
  return decodings.has(field);
}

export function getFieldLength(field: ClientDataField): number {
  return decodings.get(field)?.length ?? field.values.length;
}

/** Reads single values, without decoding the whole column. */
export function createFieldReader(field: ClientDataField): (row: number) => ClientDataValue {
  const decoding = decodings.get(field);
  if (decoding === undefined) {
    const { values } = field;
    return (row) => values[row];
  }
  return (row) => decoding.decode(decoding.readSource(row), row);
}

/** The column behind a field, without decoding it. */
export function getSourceColumn(field: ClientDataField): ArrayLike<ClientDataValue> {
  return decodings.get(field)?.source ?? field.values;
}
