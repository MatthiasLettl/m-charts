/** Arrays and objects with the rows of an earlier one and new ones after them. */
const earlier = new WeakMap<object, object>();

/** Says that `next` starts with all rows of `previous`. Nothing keeps the ones before that. */
export function markAppended(next: object, previous: object): void {
  earlier.set(next, previous);
  earlier.delete(previous);
}

/** Whether both are the same, or `next` only has more rows. */
export function continues(next: object | null, previous: object | null): boolean {
  return next === previous || (next !== null && previous !== null && earlier.get(next) === previous);
}
