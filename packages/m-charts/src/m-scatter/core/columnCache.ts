import { invalidateScatterRows } from './sourceSelection.js';
import type { FastScatterPointColumns } from './types.js';
import { invalidateScatterXOrder } from './xOrder.js';

// Only a bound client view guarantees immutable source buffers across updates.
// Ordinary applications can pass their own activeMask and refill typed arrays.
export const boundScatterColumns = new WeakSet<FastScatterPointColumns>();

export function resetScatterIndexes(columns: FastScatterPointColumns): void {
  invalidateScatterXOrder(columns.x);
  if (columns.sourceIndex) invalidateScatterRows(columns.sourceIndex);
}
