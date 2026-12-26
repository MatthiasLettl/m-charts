import type { NumberKernel } from '../../plot-engine/core/rowKernels.js';
import { createBlockReader, createRowReader, isNumberArray, measureColumn, withNumber } from './columnScan.js';
import { datetimeBigInt, finiteNumeric } from './expressions.js';
import { getFieldDecoding, setFieldDecoding, type FieldDecoding } from './fieldDecoding.js';
import { getFormula } from './formulaColumn.js';
import type { ClientDataField, ClientDataFieldKind, ClientDataValue } from './types.js';

export interface ClientAxisEncoding {
  kind: ClientDataFieldKind;
  categories?: readonly { encoded: number; label: string; value: string | number | boolean }[];
  datetimeOriginNs?: string;
  epochNsValues?: readonly (string | undefined)[];
  encodedScaleMs?: number;
  encodedScale?: number;
  encodedOffset?: number;
  domain?: { min: number; max: number };
}
/** Decode display coordinates when they are read; retain the original column for a no-op projection. */
export function decodeClientField(values: ArrayLike<ClientDataValue>, encoding?: ClientAxisEncoding, lazy = false): ClientDataField {
  const kind = encoding?.kind ?? 'numeric';
  if (kind === 'numeric' && encoding?.encodedScale === undefined && encoding?.encodedOffset === undefined) return { kind, values };
  const decoding = createDecoding(values, kind, encoding);
  const { decode, readSource } = decoding;
  if (!lazy) {
    // Filters read the numbers behind a field. Its own values can take many times their memory, so they wait for an application that wants them.
    let decoded: readonly ClientDataValue[] | undefined;
    const field: ClientDataField = {
      kind,
      get values() { return decoded ??= Array.from({ length: values.length }, (_, row) => decode(readSource(row), row)); },
    };
    setFieldDecoding(field, decoding);
    return field;
  }
  // Compact parallel columns can describe tens of millions of rows. Decode
  // semantics on access; an untouched view must not allocate boxed columns.
  const decoded: ArrayLike<ClientDataValue> = new Proxy({ length: values.length }, {
    get(target, property) {
      if (property === 'length') return target.length;
      if (typeof property !== 'string') return undefined;
      const row = Number(property);
      return Number.isInteger(row) && row >= 0 && row < target.length && String(row) === property ? decode(readSource(row), row) : undefined;
    },
  });
  setFieldDecoding(decoded, decoding);
  return { kind, values: decoded };
}

function createDecoding(values: ArrayLike<ClientDataValue>, kind: ClientDataFieldKind, encoding: ClientAxisEncoding | undefined): FieldDecoding {
  const categories = new Map(encoding?.categories?.map((c) => [c.encoded, c.value]));
  const origin = encoding?.datetimeOriginNs === undefined ? null : BigInt(encoding.datetimeOriginNs);
  const compactRead = (values as { __parallelCompactGetValue?: (index: number) => number }).__parallelCompactGetValue;
  const readSource = compactRead ?? ((row: number) => values[row]);
  const { encodedOffset = 0, encodedScale = 1, encodedScaleMs = 1, epochNsValues } = encoding ?? {};
  const isNumbers = compactRead !== undefined || isNumberArray(values);
  const read = compactRead === undefined ? createBlockReader(values) : createRowReader(compactRead);
  const hasOwnTimes = kind === 'datetime-ns' && Boolean(epochNsValues?.length);
  const apply = (op: 'add' | 'multiply', first: NumberKernel, second: number): NumberKernel => ({ numbers: [first, { op: 'number', value: second }], op });
  const convert = kind === 'numeric' ? (value: number) => value * encodedScale + encodedOffset
    : kind === 'datetime-ns' && isNumbers && origin !== null && !hasOwnTimes
      ? (value: number) => Math.round(value * encodedScaleMs * 1_000_000) : null;
  // The same steps as in `convert`.
  const number = read.number && (kind === 'numeric' ? apply('add', apply('multiply', read.number, encodedScale), encodedOffset)
    : { number: apply('multiply', apply('multiply', read.number, encodedScaleMs), 1_000_000), op: 'round' } as const);
  return {
    hasOwnTimes,
    length: values.length,
    numbers: convert && {
      convert, isFalling: (kind === 'numeric' ? encodedScale : encodedScaleMs) < 0, read, result: withNumber((start, count, out) => {
        read(start, count, out);
        for (let index = 0; index < count; index += 1) out[index] = convert(out[index]!);
      }, number),
    },
    origin: origin ?? undefined,
    readSource,
    source: values,
    // Encoded chart columns use numbers; semantic raw string arrays have no
    // reusable numeric representation and must be encoded on projection.
    sourceNumbers: ArrayBuffer.isView(values) || values.length === 0 || typeof values[0] === 'number' ? values as ArrayLike<number> : undefined,
    decode(value, row) {
      if (value == null || typeof value === 'number' && !Number.isFinite(value)) return null;
      if (kind === 'boolean') return value === true || value === 1 ? true : value === false || value === 0 ? false : null;
      if (kind === 'categorical') {
        return typeof value === 'number' && encoding?.categories !== undefined ? categories.get(value) ?? null : value;
      }
      if (kind === 'datetime-ns') {
        // The encoded values are all there is without an exact one.
        const exact = epochNsValues?.[row];
        if (exact) return datetimeBigInt(exact);
        if (typeof value === 'number' && origin !== null) return origin + BigInt(Math.round(value * encodedScaleMs * 1_000_000));
        return datetimeBigInt(value);
      }
      const numeric = finiteNumeric(value);
      return numeric === null ? null : numeric * encodedScale + encodedOffset;
    },
  };
}

export function originalClientValues(field: ClientDataField): ArrayLike<number> | undefined {
  return getFieldDecoding(field)?.sourceNumbers;
}

/** Whether a field shows a column as it is. Reads its own values last, as that can decode all of them. */
export function isClientSource(field: ClientDataField, source: ArrayLike<ClientDataValue>): boolean {
  if (getFormula(field) !== undefined) return false;
  return originalClientValues(field) === source || field.values === source;
}

export function projectClientField(field: ClientDataField, source: ArrayLike<ClientDataValue>, encoding?: ClientAxisEncoding): {
  values: ArrayLike<number>;
  encoding: ClientAxisEncoding;
  changed: boolean;
} {
  if (isClientSource(field, source)) {
    return { values: source as ArrayLike<number>, encoding: encoding ?? { kind: field.kind }, changed: false };
  }
  if (field.kind === 'numeric') {
    // The values of hidden rows do not matter for the range, but they are there, so that a chart keeps the column after a filter.
    const formula = getFormula(field);
    const values = formula?.column.getValues() ?? field.values;
    if (values instanceof Float64Array || values instanceof Float32Array || values instanceof Uint32Array || values instanceof Uint16Array || values instanceof Uint8Array) {
      const domain = measureColumn(values.length, createBlockReader(values), formula?.activeMask) ?? { max: 1, min: 0 };
      return { changed: true, encoding: { domain, kind: 'numeric' }, values };
    }
  }
  const categories = field.kind === 'boolean'
    ? [{ encoded: 0, label: 'False', value: false }, { encoded: 1, label: 'True', value: true }]
    : field.kind === 'categorical' ? [...(encoding?.kind === 'categorical' ? encoding.categories ?? [] : [])] : undefined;
  const categoryCodes = new Map(categories?.map((c) => [`${typeof c.value}:${c.value}`, c.encoded]));
  const knownCodes = new Map<ClientDataValue, number>();
  let nextCode = categories?.reduce((max, c) => Math.max(max, c.encoded + 1), 0) ?? 0;
  const values = new Float64Array(field.values.length);
  let min = Infinity; let max = -Infinity;
  let origin: bigint | null = encoding?.kind === 'datetime-ns' && encoding.datetimeOriginNs !== undefined ? BigInt(encoding.datetimeOriginNs) : null;
  if (field.kind === 'datetime-ns' && origin === null) for (let row = 0; row < values.length; row++) {
    origin = datetimeBigInt(field.values[row]); if (origin !== null) break;
  }
  const epochs: string[] | undefined = field.kind === 'datetime-ns' ? [] : undefined;
  for (let row = 0; row < values.length; row++) {
    const value = field.values[row];
    let numeric = finiteNumeric(value) ?? NaN;
    if (field.kind === 'categorical' && value != null) {
      let code = knownCodes.get(value);
      if (code === undefined) {
        const key = `${typeof value}:${value}`;
        code = categoryCodes.get(key);
        if (code === undefined) { code = nextCode++; categoryCodes.set(key, code); categories!.push({ encoded: code, label: String(value), value: value as string | number | boolean }); }
        if (knownCodes.size < 65_536) knownCodes.set(value, code);
      }
      numeric = code;
    }
    if (field.kind === 'boolean') numeric = value === true || value === 1 ? 1 : value === false || value === 0 ? 0 : NaN;
    if (field.kind === 'datetime-ns') {
      const epoch = datetimeBigInt(value); epochs!.push(epoch?.toString() ?? '');
      numeric = epoch === null ? NaN : Number(epoch - (origin ?? 0n)) / 1_000_000;
    }
    values[row] = numeric;
    if (Number.isFinite(numeric)) { min = Math.min(min, numeric); max = Math.max(max, numeric); }
  }
  return { changed: true, values, encoding: {
    kind: field.kind, domain: { min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 1 },
    ...(categories === undefined ? {} : { categories }),
    ...(epochs === undefined ? {} : { datetimeOriginNs: String(origin ?? 0n), epochNsValues: epochs }),
  } };
}
