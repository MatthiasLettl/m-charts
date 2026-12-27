import type { ClientDataView } from './types.js';

/** Reject incompatible edits before they invalidate a mounted chart. */
export function validateBinding(view: ClientDataView, getRowCount: () => number, fields: readonly string[]) {
  return view.validateWith((next) => {
    if (next.metrics.rowCount !== getRowCount()) throw new TypeError('Client view must retain source row identities.');
    for (const key of fields) {
      if (!Object.hasOwn(next.fields, key)) {
        throw new TypeError(`Cannot remove plotted client field "${key}" while a chart is attached.`);
      }
    }
  });
}
