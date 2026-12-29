type SourceColumns = { readonly sourceIndex?: Uint32Array; readonly x: { readonly length: number } };

const ROWS_AT_ONCE = 1 << 14;
const answers = new WeakMap<Uint32Array, boolean>();
const searches = new WeakMap<Uint32Array, object>();

/** Whether every value is the number of its row. Four rows at a time without a branch. A comparison for every row takes more than twice as long. */
function isCounting(values: Uint32Array, from: number, to: number): boolean {
  let difference = 0;
  let row = from;
  for (; row + 4 <= to; row += 4) {
    difference |= (values[row]! ^ row) | (values[row + 1]! ^ (row + 1)) | (values[row + 2]! ^ (row + 2)) | (values[row + 3]! ^ (row + 3));
  }
  for (; row < to; row += 1) difference |= values[row]! ^ row;
  return difference === 0;
}

/** Whether a source index only has the numbers of the rows. */
export function hasRowNumbers(sourceIndex: Uint32Array): boolean {
  if (sourceIndex.length > 0 && sourceIndex[0] !== 0) return false;
  for (let row = 0; row < sourceIndex.length; row += ROWS_AT_ONCE) {
    if (!isCounting(sourceIndex, row, Math.min(sourceIndex.length, row + ROWS_AT_ONCE))) return false;
  }
  return true;
}

/** Whether all rows are their own source, as without a source index. Looks at the numbers once, until `forgetRowNumbers`. */
export function hasOwnSource({ sourceIndex, x }: SourceColumns): boolean {
  if (sourceIndex === undefined) return true;
  if (sourceIndex.length < x.length) return false;
  let answer = answers.get(sourceIndex);
  if (answer === undefined) answers.set(sourceIndex, answer = hasRowNumbers(sourceIndex));
  return answer;
}

/** The same as `hasRowNumbers` in steps. */
export async function findRowNumbers(values: Uint32Array, pause: () => Promise<void> | undefined): Promise<boolean> {
  for (let row = 0; row < values.length; row += ROWS_AT_ONCE) {
    if (!isCounting(values, row, Math.min(values.length, row + ROWS_AT_ONCE))) return false;
    await pause();
  }
  return true;
}

/** Looks at a source index in steps, so that nobody else has to, unless an application fills the array again meanwhile. */
export async function findOwnSource(sourceIndex: Uint32Array, pause: () => Promise<void> | undefined): Promise<boolean> {
  const search = {};
  searches.set(sourceIndex, search);
  const answer = await findRowNumbers(sourceIndex, pause);
  if (searches.get(sourceIndex) === search) answers.set(sourceIndex, answer);
  return answer;
}

/** For the columns of a stream, which only takes such numbers. */
export function setRowNumbers(sourceIndex: Uint32Array): void {
  answers.set(sourceIndex, true);
}

/** An application can fill the same array again. */
export function forgetRowNumbers(sourceIndex: Uint32Array): void {
  answers.delete(sourceIndex);
  searches.delete(sourceIndex);
}
