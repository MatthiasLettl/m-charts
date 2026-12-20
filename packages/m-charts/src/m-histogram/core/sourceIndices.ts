// Bin memberships may be views into a renderer-owned buffer. Copy ranges
// without boxing every row or using each ID as a function argument.
export function collectSourceIndices(parts: readonly Uint32Array[]): Uint32Array {
  const result = new Uint32Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return sortUniqueSourceIndices(result);
}

/** Compacts an owned array. Never pass a borrowed membership view. */
export function sortUniqueSourceIndices(result: Uint32Array): Uint32Array {
  // An individual category is usually in source order. Mixed bins or
  // overlapping subplots need a sorted, duplicate-free union.
  let unique = 1;
  for (; unique < result.length; unique++) {
    if (result[unique]! <= result[unique - 1]!) break;
  }
  if (unique >= result.length) return result;
  result.sort();
  unique = 1;
  for (let i = 1; i < result.length; i++) {
    if (result[unique - 1] !== result[i]) result[unique++] = result[i]!;
  }
  return unique === result.length ? result : result.slice(0, unique);
}
