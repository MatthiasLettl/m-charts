/** Arrays and objects that follow each other, each with the rows of those before it and new ones after them. */
const places = new WeakMap<object, { readonly at: number; readonly line: { last: number } }>();

/** Says that `next` starts with all rows of `previous`. */
export function markAppended(next: object, previous: object): void {
  if (continues(next, previous)) return;
  let place = places.get(previous);
  // When something else follows already, a new line starts here.
  if (place === undefined || place.line.last !== place.at) places.set(previous, place = { at: 0, line: { last: 0 } });
  place.line.last += 1;
  places.set(next, { at: place.line.last, line: place.line });
}

/** The same object for everything that follows each other, for whoever has to recognize it without keeping it in memory. */
export function getLine(rows: object): object {
  let place = places.get(rows);
  if (place === undefined) places.set(rows, place = { at: 0, line: { last: 0 } });
  return place.line;
}

/** Whether both are the same, or `next` only has more rows. */
export function continues(next: object | null, previous: object | null): boolean {
  if (next === previous) return true;
  const place = next === null ? undefined : places.get(next);
  const before = previous === null ? undefined : places.get(previous);
  return place !== undefined && place.line === before?.line && place.at > before.at;
}
