import { CELL_STARTS, groupRows, planParts, type RowOrder, sortPart } from './rowOrder.ts';

export const COLUMN_TYPES = { f32: Float32Array, f64: Float64Array, u16: Uint16Array, u32: Uint32Array, u8: Uint8Array } as const;
export type ColumnType = keyof typeof COLUMN_TYPES;
export type RowColumn = Float32Array | Float64Array | Uint16Array | Uint32Array | Uint8Array;
export type RowColumns = Readonly<Record<string, RowColumn>>;

/** Rows that several workers make at the same time, chunk by chunk. */
export interface RowMaker<Request, Columns = RowColumns> {
  readonly countRows: (request: Request) => number;
  /** The columns of these rows. */
  readonly getColumns: (request: Request) => { readonly [Key in keyof Columns]: ColumnType };
  /** For requests with whole columns. Without shared memory they only go to one worker, once. */
  readonly isLarge?: true;
  /** Tells the worker which rows to make. */
  readonly kind: string;
  /** For rows that come sorted. Their chunks are all of the usual size. */
  readonly order?: RowOrder;
  readonly start: (request: Request) => {
    /** Fills the columns of one chunk. The rows of a chunk only depend on its number. */
    readonly fill: (chunk: number, columns: Columns) => void;
    /** First row of each chunk, and at the end the number of rows. */
    readonly starts: ArrayLike<number>;
  };
}

export const CHUNK_ROWS = 65_536;

/** Chunks of equal size. */
export const splitRows = (rows: number, chunkRows = CHUNK_ROWS): readonly number[] =>
  Array.from({ length: Math.ceil(rows / chunkRows) + 1 }, (_, chunk) => Math.min(rows, chunk * chunkRows));

export function createColumns(types: Readonly<Record<string, ColumnType>>, rows: number, allocate: (bytes: number) => ArrayBufferLike): RowColumns {
  return Object.fromEntries(Object.entries(types).map(([key, type]) => {
    const Column = COLUMN_TYPES[type] as { readonly BYTES_PER_ELEMENT: number; new(buffer: ArrayBufferLike): RowColumn };
    return [key, new Column(allocate(rows * Column.BYTES_PER_ELEMENT))];
  }));
}

/** All rows at once on this thread. The memory of `spare` takes them when it has the right size. */
export function makeRows<Request, Columns>(maker: RowMaker<Request, Columns>, request: Request, spare?: Columns): Columns {
  const rows = maker.countRows(request);
  const types = maker.getColumns(request);
  const allocate = (bytes: number) => new ArrayBuffer(bytes);
  const isSpare = spare !== undefined && Object.values(spare as RowColumns).every(({ length }) => length === rows);
  const columns = isSpare ? spare as RowColumns : createColumns(types, rows, allocate);
  if (rows === 0) return columns as Columns;
  const { order } = maker;
  const { fill, starts } = maker.start(request);
  const chunks = starts.length - 1;
  const cellStarts = new Uint32Array(order === undefined ? 0 : chunks * CELL_STARTS);
  for (let chunk = 0; chunk < chunks; chunk += 1) {
    const slice = sliceColumns(columns, starts[chunk]!, starts[chunk + 1]!);
    fill(chunk, slice as Columns);
    if (order !== undefined) groupRows(slice, order, cellStarts.subarray(chunk * CELL_STARTS, (chunk + 1) * CELL_STARTS));
  }
  if (order === undefined) return columns as Columns;
  const sorted = createColumns(types, rows, allocate);
  for (const part of planParts(cellStarts)) sortPart(columns, sorted, order, starts, cellStarts, part);
  return sorted as Columns;
}

export const sliceColumns = (columns: RowColumns, start: number, end: number): RowColumns =>
  Object.fromEntries(Object.entries(columns).map(([key, values]) => [key, values.subarray(start, end)]));

/** What the state of the random numbers grows by with each one. */
export const RANDOM_STEP = 0x6d2b_79f5;

/**
 * The n-th number from 0 to 1 of a seed, without the ones before it. This is Mulberry32 by Tommy Ettinger, which is in
 * the public domain: https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
 */
export function randomAt(seed: number, n: number): number {
  const state = seed + Math.imul(n + 1, RANDOM_STEP) | 0;
  let value = Math.imul(state ^ state >>> 15, state | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 4_294_967_296;
}

/** The same numbers one after the other, from the n-th on. */
export function createRandomFrom(seed: number, n: number): () => number {
  let state = seed + Math.imul(n, RANDOM_STEP) | 0;
  return () => {
    state = state + RANDOM_STEP | 0;
    let value = Math.imul(state ^ state >>> 15, state | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4_294_967_296;
  };
}

/** Close to a normal distribution, and much faster. No number is further away than 3. */
export const createNormal = (random: () => number) => () => (random() + random() + random() - 1.5) * 2;

// Browsers may round `Math.sin` and the like differently. These only use exact operations, so every device gets the same
// rows. All of them are Taylor series.
const SINE_TERMS = [2, 4, 6, 8, 10, 12, 14, 16, 18].map((term) => 1 / (term * (term + 1)));
const [S1, S2, S3, S4, S5, S6, S7, S8, S9] = SINE_TERMS as [number, number, number, number, number, number, number, number, number];

export function sine(angle: number): number {
  const turns = angle / Math.PI;
  const half = Math.round(turns);
  const x = (turns - half) * Math.PI;
  const z = x * x;
  // Exact to the last digits between -pi/2 and pi/2.
  const value = x * (1 - z * S1 * (1 - z * S2 * (1 - z * S3 * (1 - z * S4 * (1 - z * S5 * (1 - z * S6 * (1 - z * S7 * (1 - z * S8 * (1 - z * S9)))))))));
  return (half & 1) === 0 ? value : -value;
}
export const cosine = (angle: number) => sine(angle + Math.PI / 2);

/** The angle of a point in radians, exact to nine digits. */
export function arctangent(y: number, x: number): number {
  const high = Math.abs(y);
  const wide = Math.abs(x);
  if (high === 0 && wide === 0) return 0;
  const isSteep = high > wide;
  let t = isSteep ? wide / high : high / wide;
  // Half of the angle, and again half of it, so that the series needs few terms.
  t /= 1 + Math.sqrt(1 + t * t);
  t /= 1 + Math.sqrt(1 + t * t);
  const z = t * t;
  let angle = 4 * t * (1 - z * (1 / 3 - z * (1 / 5 - z * (1 / 7 - z * (1 / 9 - z / 11)))));
  if (isSteep) angle = Math.PI / 2 - angle;
  if (x < 0) angle = Math.PI - angle;
  return y < 0 ? -angle : angle;
}
