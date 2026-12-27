import type { RowColumns } from './rowMaker.ts';

/** A column of 32-bit floats that the rows are sorted by. All its values lie between `min` and `max`. */
export interface RowOrder { readonly key: string; readonly max: number; readonly min: number }

/** Rows that are sorted together, from the first of these cells up to but not including the last one. */
export interface OrderPart { readonly endCell: number; readonly firstCell: number; readonly start: number }

/** Equal parts of the range. Each chunk notes where the rows of each of them start, and where the last ones end. */
const CELLS = 4096;
export const CELL_STARTS = CELLS + 1;
/** Few enough for the caches of a CPU core. */
const PART_ROWS = 131_072;

/** Brings the rows of one chunk into the order of their cells. */
export function groupRows(columns: RowColumns, { key, max, min }: RowOrder, cellStarts: Uint32Array): void {
  const values = columns[key]!;
  const cells = new Uint16Array(values.length);
  const scale = CELLS / (max - min);
  cellStarts.fill(0);
  for (let row = 0; row < cells.length; row += 1) {
    const cell = Math.max(0, Math.min(CELLS - 1, Math.floor((values[row]! - min) * scale)));
    cells[row] = cell;
    cellStarts[cell + 1]! += 1;
  }
  for (let cell = 0; cell < CELLS; cell += 1) cellStarts[cell + 1]! += cellStarts[cell]!;
  const next = cellStarts.slice();
  const rows = new Uint32Array(cells.length);
  for (let row = 0; row < cells.length; row += 1) rows[next[cells[row]!]!++] = row;
  for (const column of Object.values(columns)) {
    const before = column.slice();
    for (let place = 0; place < rows.length; place += 1) column[place] = before[rows[place]!]!;
  }
}

/** Shares the cells out in parts of similar size. */
export function planParts(cellStarts: Uint32Array): readonly OrderPart[] {
  const counts = new Uint32Array(CELLS);
  for (let chunk = 0; chunk < cellStarts.length; chunk += CELL_STARTS) {
    for (let cell = 0; cell < CELLS; cell += 1) counts[cell]! += cellStarts[chunk + cell + 1]! - cellStarts[chunk + cell]!;
  }
  const parts: OrderPart[] = [];
  let [firstCell, start, rows] = [0, 0, 0];
  for (let cell = 0; cell < CELLS; cell += 1) {
    rows += counts[cell]!;
    if (rows - start < PART_ROWS && cell < CELLS - 1) continue;
    parts.push({ endCell: cell + 1, firstCell, start });
    [firstCell, start] = [cell + 1, rows];
  }
  return parts;
}

/** Writes the rows of one part to their final places. Rows with the same value keep their order. */
export function sortPart(from: RowColumns, to: RowColumns, { key }: RowOrder, chunkStarts: ArrayLike<number>, cellStarts: Uint32Array, { endCell, firstCell, start }: OrderPart): void {
  const chunks = chunkStarts.length - 1;
  let count = 0;
  for (let chunk = 0; chunk < chunks; chunk += 1) count += cellStarts[chunk * CELL_STARTS + endCell]! - cellStarts[chunk * CELL_STARTS + firstCell]!;
  let rows = new Uint32Array(count);
  let place = 0;
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const end = chunkStarts[chunk]! + cellStarts[chunk * CELL_STARTS + endCell]!;
    for (let row = chunkStarts[chunk]! + cellStarts[chunk * CELL_STARTS + firstCell]!; row < end; row += 1) rows[place++] = row;
  }
  const values = from[key]!;
  const bits = new Uint32Array(values.buffer, values.byteOffset, values.length);
  let keys = new Uint32Array(count);
  for (let index = 0; index < count; index += 1) {
    const value = bits[rows[index]!]!;
    // The bits of floats sort like numbers once negative ones are turned around.
    keys[index] = value >>> 31 === 1 ? ~value : value | 0x8000_0000;
  }
  let [nextKeys, nextRows] = [new Uint32Array(count), new Uint32Array(count)];
  const starts = new Uint32Array(2049);
  for (const shift of [0, 11, 22]) {
    starts.fill(0);
    for (let index = 0; index < count; index += 1) starts[(keys[index]! >>> shift & 2047) + 1]! += 1;
    // The rows of a part often have the same upper digits.
    if (count === 0 || starts[(keys[0]! >>> shift & 2047) + 1] === count) continue;
    for (let digit = 0; digit < 2048; digit += 1) starts[digit + 1]! += starts[digit]!;
    for (let index = 0; index < count; index += 1) {
      const value = keys[index]!;
      const target = starts[value >>> shift & 2047]!++;
      nextKeys[target] = value;
      nextRows[target] = rows[index]!;
    }
    [keys, nextKeys] = [nextKeys, keys];
    [rows, nextRows] = [nextRows, rows];
  }
  for (const [name, column] of Object.entries(from)) {
    const target = to[name]!;
    for (let index = 0; index < count; index += 1) target[start + index] = column[rows[index]!]!;
  }
}
