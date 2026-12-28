import { invalidateRows } from './sourceSelection.js';
import type { XyColumns } from './types.js';
import { invalidateXOrder } from './xOrder.js';

type IndexedColumns = Pick<XyColumns, 'sourceIndex' | 'x'>;

// Only a bound client view guarantees immutable source buffers across updates.
// Ordinary applications can pass their own activeMask and refill typed arrays.
export const boundColumns = new WeakSet<XyColumns>();

// Indexes are keyed by the arrays, even when two plots use different wrappers.
const boundBuffers = new WeakMap<object, number>();

export function retainColumnIndexes(columns: IndexedColumns): () => void {
  const buffers = columns.sourceIndex ? [columns.x, columns.sourceIndex] : [columns.x];
  for (const buffer of buffers) boundBuffers.set(buffer, (boundBuffers.get(buffer) ?? 0) + 1);
  return () => {
    for (const buffer of buffers) {
      const remaining = boundBuffers.get(buffer)! - 1;
      if (remaining === 0) boundBuffers.delete(buffer);
      else boundBuffers.set(buffer, remaining);
    }
  };
}

export function resetColumnIndexes(columns: IndexedColumns, reuseBound = false): void {
  if (!reuseBound || !boundBuffers.has(columns.x)) invalidateXOrder(columns.x);
  if (columns.sourceIndex && (!reuseBound || !boundBuffers.has(columns.sourceIndex))) {
    invalidateRows(columns.sourceIndex);
  }
}
