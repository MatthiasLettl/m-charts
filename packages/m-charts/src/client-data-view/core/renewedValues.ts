import { getFieldDecoding } from './fieldDecoding.js';
import { isFormulaField } from './formulaColumn.js';
import type { ClientDataField, ClientDataSet } from './types.js';

type Fields = ClientDataSet['fields'];
type Values = ClientDataField['values'];

/** The arrays of applications, by the objects that stand for them. */
const sources = new WeakMap<object, Values>();

/** The array of the application, for the object that stands for it. */
export const getGivenValues = (values: Values): Values => sources.get(values) ?? values;

/** Whether two arrays have the same values, as they are in the same place and nobody has filled it again in between. */
export function isSamePlace(left: ArrayBufferView & { readonly length: number }, right: ArrayBufferView & { readonly length: number }): boolean {
  return left === right || left.buffer === right.buffer && left.byteOffset === right.byteOffset && left.length === right.length &&
    left.constructor === right.constructor && !sources.has(left) && !sources.has(right);
}

const forgets: ((given: Values) => void)[] = [];

/** `forget` gets every array that an application has filled again, for what charts know about the array itself. */
export function onRenewedValues(forget: (given: Values) => void): void {
  forgets.push(forget);
}

/** Another object for the same values. An array of numbers keeps its memory. */
function renew(values: Values): Values {
  for (const forget of forgets) forget(getGivenValues(values));
  const renewed = ArrayBuffer.isView(values) ? (values as Uint8Array).subarray() : Array.isArray(values) ? values.slice() : values;
  if (renewed !== values) sources.set(renewed, getGivenValues(values));
  return renewed;
}

/** The array of an application behind a field. */
function getOwnValues(field: ClientDataField): Values | undefined {
  if (isFormulaField(field)) return undefined;
  const decoding = getFieldDecoding(field);
  if (decoding !== undefined) return decoding.renew && decoding.source;
  const { values } = field;
  return typeof values === 'object' && values !== null ? values : undefined;
}

const replaceValues = (field: ClientDataField, values: Values): ClientDataField => getFieldDecoding(field)?.renew?.(values) ?? { ...field, values };

function overlaps(left: Values, right: Values): boolean {
  return ArrayBuffer.isView(left) && ArrayBuffer.isView(right) && left.buffer === right.buffer &&
    left.byteOffset < right.byteOffset + right.byteLength && right.byteOffset < left.byteOffset + left.byteLength;
}

/**
 * Applications may fill an array again and pass it once more. A view, its charts and the graphics card know what they
 * have by the object, so they get another one for such an array, as if it was new.
 */
export function createFieldRenewal(fields: Fields) {
  /** All arrays so far, and the memory behind them. */
  const known = new WeakSet<object>();
  const remember = (added: Fields): void => {
    for (const field of Object.values(added)) {
      const values = getOwnValues(field);
      if (values === undefined) continue;
      known.add(getGivenValues(values));
      if (ArrayBuffer.isView(values)) known.add(values.buffer);
    }
  };
  remember(fields);
  return {
    /** Whether everything that follows from other fields than these stays the same. An object that is no array has nothing that tells. */
    canTell(added: Fields): boolean {
      return Object.values(added).map(getOwnValues).every((own) => ArrayBuffer.isView(own) || Array.isArray(own));
    },
    /** `added` replaces fields. Others with the same array or memory get its new values too. */
    merge(previous: Fields, added: Fields): Fields {
      const renewed = new Map<Values, Values>();
      for (const field of Object.values(added)) {
        const values = getOwnValues(field);
        if (values === undefined || renewed.has(getGivenValues(values))) continue;
        if (known.has(getGivenValues(values)) || ArrayBuffer.isView(values) && known.has(values.buffer)) renewed.set(getGivenValues(values), renew(values));
      }
      const fields: Record<string, ClientDataField> = { ...previous, ...added };
      if (renewed.size > 0) {
        for (const [name, field] of Object.entries(fields)) {
          const values = getOwnValues(field);
          if (values === undefined) continue;
          const given = getGivenValues(values);
          if (!renewed.has(given) && [...renewed.keys()].some((other) => overlaps(given, other))) renewed.set(given, renew(values));
          const next = renewed.get(given);
          if (next !== undefined) fields[name] = replaceValues(field, next);
        }
      }
      return fields;
    },
    remember,
  };
}
