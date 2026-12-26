/** A copy with other fields. Unlike a spread, it does not read fields that are only computed when somebody needs them. */
export function copyFields<T extends object, Changes extends object>(source: T, changes: Changes): Changes & Omit<T, keyof Changes> {
  return Object.defineProperties({}, {
    ...Object.getOwnPropertyDescriptors(source), ...Object.getOwnPropertyDescriptors(changes),
  } as PropertyDescriptorMap) as Changes & Omit<T, keyof Changes>;
}

/** Computes a value the first time that somebody needs it. */
export function once<T>(compute: () => T): () => T {
  let work: (() => T) | null = compute;
  let value: T;
  return () => {
    if (work !== null) {
      value = work();
      work = null;
    }
    return value;
  };
}
