import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

/** A choice that stays in the address, so that a link opens the same experiment. The first value stays out of it. */
export function useLabParam<Value extends string>(name: string, values: readonly Value[], fallback: Value = values[0]!): [Value, (next: Value) => void] {
  const [params, setParams] = useSearchParams();
  const value = values.find((option) => option === params.get(name)) ?? fallback;
  const setValue = useCallback((next: Value) => setParams((before) => {
    const after = new URLSearchParams(before);
    if (next === fallback) after.delete(name);
    else after.set(name, next);
    return after;
  }, { replace: true }), [fallback, name, setParams]);
  return [value, setValue];
}
