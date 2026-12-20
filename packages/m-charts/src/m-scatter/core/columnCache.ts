import { invalidateScatterRows } from './sourceSelection.js';
import type { FastScatterPointColumns } from './types.js';
import { invalidateScatterXOrder } from './xOrder.js';

// Only a bound client view guarantees immutable source buffers across updates.
// Ordinary applications can pass their own activeMask and refill typed arrays.
export const boundScatterColumns = new WeakSet<FastScatterPointColumns>();

// Indexes are keyed by the arrays, even when two plots use different wrappers.
const boundBuffers = new WeakMap<object, number>();

export function retainScatterIndexes(columns: FastScatterPointColumns): () => void {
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

export function resetScatterIndexes(columns: FastScatterPointColumns, reuseBound = false): void {
  if (!reuseBound || !boundBuffers.has(columns.x)) invalidateScatterXOrder(columns.x);
  if (columns.sourceIndex && (!reuseBound || !boundBuffers.has(columns.sourceIndex))) {
    invalidateScatterRows(columns.sourceIndex);
  }
}
