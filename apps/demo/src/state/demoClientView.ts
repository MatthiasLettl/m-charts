import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { createClientDataViewWorkerEvaluator, type ClientDataAsyncEvaluator, type ClientDataViewInstance, type ClientDataField } from '@matthiaslettl/m-charts';

import { loadRows } from '../data/loadRows.ts';
import { rowFieldMaker } from '../data/rowFields.ts';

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
export function useClientViewState(view: ClientDataViewInstance | undefined) {
  const subscribe = useCallback((callback: () => void) => view?.on('change', callback) ?? (() => {}), [view]);
  const snapshot = useCallback(() => view?.getState() ?? null, [view]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function createDemoAsyncEvaluator(): ClientDataAsyncEvaluator {
  let evaluator: ClientDataAsyncEvaluator | undefined;
  return {
    evaluate(dataset, state) {
      evaluator ??= createClientDataViewWorkerEvaluator(new Worker(
        new URL('../../../../packages/m-charts/src/client-data-view/core/worker.ts', import.meta.url), { type: 'module' },
      ));
      return evaluator.evaluate(dataset, state);
    },
    dispose() { evaluator?.dispose?.(); evaluator = undefined; },
  };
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
