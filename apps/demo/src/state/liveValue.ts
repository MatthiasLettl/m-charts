import { type SetStateAction, useState, useSyncExternalStore } from 'react';

/** A value that changes with each frame. Only the components that read it with `useLiveValue` render again, not the page. */
export function createLiveValue<Value>(value: Value) {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: Value) {
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
export type LiveValue<Value> = ReturnType<typeof createLiveValue<Value>>;

export const useLiveValue = <Value>({ get, subscribe }: LiveValue<Value>) => useSyncExternalStore(subscribe, get);

const CALM_MS = 200;
const waiting = new Set<() => void>();
let timer: number | undefined;

/** One timer for all states, so that a page renders once for all of them. */
function applyWaiting() {
  timer = waiting.size === 0 ? undefined : window.setTimeout(applyWaiting, CALM_MS);
  const changes = [...waiting];
  waiting.clear();
  for (const apply of changes) apply();
}

/**
 * State with a second setter, for what a chart tells with each frame or each move of the pointer. That one renders the page at
 * most every `CALM_MS`, and with the last value in any case.
 */
export function useCalmState<Value>(initial: Value | (() => Value)) {
  const [value, setValue] = useState(initial);
  const [{ setCalmly, setNow }] = useState(() => {
    let changes: SetStateAction<Value>[] = [];
    const apply = () => {
      const all = changes;
      changes = [];
      for (const change of all) setValue(change);
    };
    return {
      setCalmly(change: SetStateAction<Value>) {
        changes.push(change);
        waiting.add(apply);
        if (timer === undefined) applyWaiting();
      },
      setNow(change: SetStateAction<Value>) {
        apply();
        setValue(change);
      },
    };
  });
  return [value, setNow, setCalmly] as const;
}
