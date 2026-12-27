import { createReadonlyArrayView, GrowingColumn, PartList, type NumberColumn } from '../../plot-engine/core/growingColumn.js';
import { isNumberArray } from './columnScan.js';
import { datetimeBigInt } from './expressions.js';
import { setFieldDecoding } from './fieldDecoding.js';
import type { ClientDataField, ClientDataFieldKind, ClientDataValue, CreateClientDataViewOptions } from './types.js';

export type ClientDataFields = Readonly<Record<string, ClientDataField>>;

/** Filters, formulas and styles for the rows of a stream. The stream creates the view and adds its rows to it. */
export interface StreamClientView {
  /** Gets the errors of listeners of the view. */
  readonly onListenerError?: CreateClientDataViewOptions['onListenerError'];
  /** Filters, formulas and styles at the start. */
  readonly state?: CreateClientDataViewOptions['state'];
}

/** The fields of a stream, whose values arrive in batches. A batch costs what it has, never what is already there. */
export class GrowingFields {
  private readonly fields: ReadonlyMap<string, { readonly kind: ClientDataFieldKind; readonly values: GrowingColumn | PartList<ClientDataValue> }>;

  /** Reads the names and types from the first batch, without its rows. */
  constructor(
    first: ClientDataFields = {}, private readonly options: { readonly capacity: number; readonly chart: string; readonly isExpected: boolean },
  ) {
    this.fields = new Map(Object.entries(first).map(([key, { kind, values }]) => [key, {
      kind, values: isNumberColumn(values) ? new GrowingColumn(values, options.capacity, options) : new PartList(),
    }]));
  }

  /** Throws without a change when the batch does not go with the ones before it. */
  check(batch: ClientDataFields = {}, rowCount: number): void {
    const { chart } = this.options;
    for (const key of Object.keys(batch)) if (!this.fields.has(key)) throw new Error(`Streamed ${chart} field "${key}" was missing in the first batch.`);
    for (const [key, { kind, values }] of this.fields) {
      const next = batch[key];
      if (next?.values.length !== rowCount) throw new Error(`Streamed ${chart} field "${key}" must contain ${rowCount} values.`);
      if (next.kind !== kind || (values instanceof GrowingColumn && !values.accepts(next.values))) {
        throw new Error(`Streamed ${chart} field "${key}" changed its type between batches.`);
      }
    }
  }

  append(batch: ClientDataFields = {}): void {
    for (const [key, { values }] of this.fields) {
      if (values instanceof GrowingColumn) values.append(batch[key]!.values as NumberColumn);
      else values.append(batch[key]!.values);
    }
  }

  /** The first rows, or all rows so far. */
  view(rowCount?: number): ClientDataFields {
    return Object.fromEntries([...this.fields].map(([key, { kind, values }]) => [key, values instanceof GrowingColumn
      ? { kind, values: values.view(0, rowCount) } : createListField(kind, rowCount ?? values.length, (row) => values.read(row))]));
  }
}

const isNumberColumn = (values: unknown): values is NumberColumn => isNumberArray(values) || values instanceof BigInt64Array;

/** The first `length` items of a list. An array of them takes a detour for every item, so filters read the list itself. */
export function createListField(kind: ClientDataFieldKind, length: number, readSource: (row: number) => ClientDataValue): ClientDataField {
  const field: ClientDataField = { kind, values: createReadonlyArrayView(length, readSource) };
  setFieldDecoding(field, {
    decode: kind === 'datetime-ns' ? datetimeBigInt : (value) => value,
    hasOwnTimes: false, length, numbers: null, readSource, source: field.values, sourceNumbers: undefined,
  });
  return field;
}
