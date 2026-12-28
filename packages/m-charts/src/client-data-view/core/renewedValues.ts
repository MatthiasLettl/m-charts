import { getFieldDecoding } from './fieldDecoding.js';
import { isFormulaField } from './formulaColumn.js';
import type { ClientDataField, ClientDataSet } from './types.js';

type Fields = ClientDataSet['fields'];
type Values = ClientDataField['values'];

/** The arrays of applications, by the objects that stand for them. */
const sources = new WeakMap<object, Values>();

const getSource = (values: Values): Values => sources.get(values) ?? values;

/** Whether two arrays have the same values, as they are in the same place and nobody has filled it again in between. */
export function isSamePlace(left: ArrayBufferView & { readonly length: number }, right: ArrayBufferView & { readonly length: number }): boolean {
  return left === right || left.buffer === right.buffer && left.byteOffset === right.byteOffset && left.length === right.length &&
    left.constructor === right.constructor && !sources.has(left) && !sources.has(right);
}

/** Another object for the same values. An array of numbers keeps its memory. */
function renew(values: Values): Values {
  const renewed = ArrayBuffer.isView(values) ? (values as Uint8Array).subarray() : Array.isArray(values) ? values.slice() : values;
  if (renewed !== values) sources.set(renewed, getSource(values));
  return renewed;
}

/** The values, unless they follow from others. */
function getOwnValues(field: ClientDataField): Values | undefined {
  if (isFormulaField(field) || getFieldDecoding(field) !== undefined) return undefined;
  const { values } = field;
  return typeof values === 'object' && values !== null ? values : undefined;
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
      known.add(getSource(values));
      if (ArrayBuffer.isView(values)) known.add(values.buffer);
    }
  };
  remember(fields);
  return {
    /** `added` replaces fields. Others with the same array get its new values too. */
    merge(previous: Fields, added: Fields): Fields {
      const renewed = new Map<Values, Values>();
      for (const field of Object.values(added)) {
        const values = getOwnValues(field);
        if (values === undefined || renewed.has(getSource(values))) continue;
        if (known.has(getSource(values)) || ArrayBuffer.isView(values) && known.has(values.buffer)) renewed.set(getSource(values), renew(values));
      }
      const fields: Record<string, ClientDataField> = { ...previous, ...added };
      if (renewed.size > 0) {
        for (const [name, field] of Object.entries(fields)) {
          const values = getOwnValues(field);
          const next = values && renewed.get(getSource(values));
          if (next) fields[name] = { ...field, values: next };
        }
      }
      return fields;
    },
    remember,
  };
}
