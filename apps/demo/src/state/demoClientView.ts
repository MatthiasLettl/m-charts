import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { ClientDataField, ClientDataViewInstance, RowMask } from '@matthiaslettl/m-charts';

import { loadRows } from '../data/loadRows.ts';
import { rowFieldMaker } from '../data/rowFields.ts';
import { narrowRows } from './selectedRows.ts';

export type DemoClientFields = Readonly<Record<'group' | 'isReferenceMember' | 'sourceRow', ClientDataField>>;

/** Three values per row that only the filters use. */
export async function loadDemoClientFields(rows: number, signal: AbortSignal): Promise<DemoClientFields> {
  const { group, isReferenceMember, sourceRow } = await loadRows(rowFieldMaker, { rows }, signal);
  return {
    group: { kind: 'categorical', values: group },
    isReferenceMember: { kind: 'boolean', values: isReferenceMember },
    sourceRow: { kind: 'numeric', values: sourceRow },
  };
}

/** The range of the numbers of a field, or of its visible rows. A million of them are enough for a suggestion. */
export function findRange(values: ArrayLike<unknown> | undefined, mask?: Uint32Array): { max: number; min: number } | null {
  let min = Infinity;
  let max = -Infinity;
  const count = values?.length ?? 0;
  for (let row = 0, step = Math.max(1, Math.floor(count / 1_000_000)); row < count; row += step) {
    if (mask !== undefined && (mask[row >>> 5]! & 1 << (row & 31)) === 0) continue;
    const value = values![row];
    if (typeof value === 'number' && Number.isFinite(value)) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  return min <= max ? { max, min } : null;
}

/** A rule lists its rows one by one. Millions of them would stop the page for seconds, so a mask hides the others. */
export const MAX_LISTED_ROWS = 100_000;

const keptRows = new WeakMap<ClientDataViewInstance, RowMask>();

export function hasKeptRows(view: ClientDataViewInstance): boolean {
  return keptRows.has(view);
}

export function keepRows(view: ClientDataViewInstance, selected: RowMask, isInside: boolean): void {
  const mask = narrowRows(keptRows.get(view) ?? null, selected, view.dataset.rowCount, isInside);
  keptRows.set(view, mask);
  view.setRowMask(mask);
}

export function removeKeptRows(view: ClientDataViewInstance): void {
  if (keptRows.delete(view)) view.setRowMask(null);
}

export function useClientViewState(view: ClientDataViewInstance | undefined) {
  const subscribe = useCallback((callback: () => void) => view?.on('change', callback) ?? (() => {}), [view]);
  const snapshot = useCallback(() => view?.getState() ?? null, [view]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const owners = new WeakMap<ClientDataViewInstance, number>();
export function useDisposeClientView(view: ClientDataViewInstance | null | undefined) {
  useEffect(() => {
    if (!view) return;
    owners.set(view, (owners.get(view) ?? 0) + 1);
    return () => {
      owners.set(view, (owners.get(view) ?? 1) - 1);
      // React StrictMode remounts effects synchronously; release only after all owners leave.
      queueMicrotask(() => { if (owners.get(view) === 0) view.dispose(); });
    };
  }, [view]);
}
