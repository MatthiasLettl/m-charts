/** Translates every text inside a constant, such as the list of gestures of a page. */
export function translateAll<Value>(value: Value, t: { readonly known: (text: string) => string }): Value {
  if (typeof value === 'string') return t.known(value) as Value;
  if (Array.isArray(value)) return value.map((item: unknown) => translateAll(item, t)) as Value;
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, translateAll(item, t)])) as Value;
  }
  return value;
}
