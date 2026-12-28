import { createReadonlyArrayView, type NumberColumn } from './growingColumn.js';

type ColumnType =
  | BigInt64ArrayConstructor | BigUint64ArrayConstructor | Float32ArrayConstructor | Float64ArrayConstructor | Int16ArrayConstructor
  | Int32ArrayConstructor | Int8ArrayConstructor | Uint16ArrayConstructor | Uint32ArrayConstructor | Uint8ArrayConstructor;

export interface ColumnBatchOptions<Types extends Readonly<Record<string, ColumnType>>> {
  /** The type of each column, in the order in which the server sends them: `{ time: Float64Array, load: Float32Array }`. */
  readonly columns: Types;
  /**
   * The server sends blocks of this many rows, and in each block one column after the other. The last block can be shorter.
   * By default 1: one row after the other. Blocks of about 65,536 rows are read several times faster.
   */
  readonly rowsPerBlock?: number;
  /** Stops reading, and the request with it. */
  readonly signal?: AbortSignal;
}

export interface ColumnBatch<Types extends Readonly<Record<string, ColumnType>>> {
  readonly columns: { readonly [Name in keyof Types]: InstanceType<Types[Name]> };
  readonly count: number;
  /** Row numbers as text for charts that ask for ids. A text is only made when somebody reads it. */
  readonly ids: readonly string[];
}

/**
 * Reads the columns of a binary response while it arrives, such as the `body` of a `fetch`. Its numbers have no
 * bytes between them, and the lowest byte of each comes first. The next part is only read when the chart is ready for
 * it, so a fast server waits.
 */
export function readColumnBatches<Types extends Readonly<Record<string, ColumnType>>>(
  body: ReadableStream<Uint8Array>, { columns, rowsPerBlock = 1, signal }: ColumnBatchOptions<Types>,
): AsyncGenerator<ColumnBatch<Types>, void, undefined> {
  const layout = Object.entries(columns).map(([name, Column]) => ({ Column, name, size: Column.BYTES_PER_ELEMENT }));
  const rowBytes = layout.reduce((sum, { size }) => sum + size, 0);
  if (rowBytes === 0) throw new TypeError('Reading a response needs at least one column.');
  if (!Number.isSafeInteger(rowsPerBlock) || rowsPerBlock < 1) throw new RangeError('rowsPerBlock must be a positive whole number.');
  const reader = body.getReader();
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => undefined); };
  const leave = () => {
    if (hasLeft) return;
    hasLeft = true;
    signal?.removeEventListener('abort', stop);
    cancel();
    reader.releaseLock();
  };
  let hasLeft = false;
  let isOver = false;
  let isReading = false;
  // A generator that waits for the network would only stop with its next part. Otherwise it waits for somebody who may never ask for more.
  const stop = () => {
    if (isReading) cancel();
    else leave();
  };
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  const batches = readBatches();
  const [finish, fail] = [batches.return.bind(batches), batches.throw.bind(batches)];
  batches.return = (value) => {
    isOver = true;
    stop();
    return finish(value);
  };
  batches.throw = (error) => {
    isOver = true;
    stop();
    return fail(error);
  };
  return batches;

  async function* readBatches(): AsyncGenerator<ColumnBatch<Types>, void, undefined> {
    let restBytes = 0;
    let firstRow = 0;
    const read = (blocks: readonly { readonly bytes: Uint8Array; readonly rows: number }[]): ColumnBatch<Types> => {
      const count = blocks.reduce((sum, { rows }) => sum + rows, 0);
      const values = layout.map(({ Column }) => new Column(count) as NumberColumn);
      let place = 0;
      for (const { bytes, rows } of blocks) {
        let offset = 0;
        for (const [index, { size }] of layout.entries()) {
          if (rowsPerBlock === 1) copyEvery(bytes, offset, rowBytes, values[index]!, place, rows);
          else new Uint8Array(values[index]!.buffer).set(bytes.subarray(offset, offset + rows * size), place * size);
          offset += rowsPerBlock === 1 ? size : rows * size;
        }
        place += rows;
      }
      const start = firstRow;
      firstRow += count;
      return {
        columns: Object.fromEntries(layout.map(({ name }, index) => [name, values[index]])) as ColumnBatch<Types>['columns'],
        count, ids: createReadonlyArrayView(count, (row) => String(start + row)),
      };
    };
    try {
      /** Bytes that are not a whole block yet, in memory for one. */
      const rest = new Uint8Array(rowBytes * rowsPerBlock);
      for (;;) {
        signal?.throwIfAborted();
        isReading = true;
        const { done, value } = await reader.read();
        isReading = false;
        signal?.throwIfAborted();
        if (isOver) return;
        if (done) break;
        let bytes = value;
        const blocks: { bytes: Uint8Array; rows: number }[] = [];
        if (restBytes > 0) {
          const missing = bytes.subarray(0, rest.length - restBytes);
          rest.set(missing, restBytes);
          restBytes += missing.length;
          bytes = bytes.subarray(missing.length);
          if (restBytes < rest.length) continue;
          blocks.push({ bytes: rest, rows: rowsPerBlock });
        }
        const whole = Math.floor(bytes.length / rest.length);
        if (rowsPerBlock === 1) {
          if (whole > 0) blocks.push({ bytes, rows: whole });
        } else for (let block = 0; block < whole; block += 1) blocks.push({ bytes: bytes.subarray(block * rest.length), rows: rowsPerBlock });
        if (blocks.length > 0) yield read(blocks);
        const end = bytes.subarray(whole * rest.length);
        rest.set(end);
        restBytes = end.length;
      }
      if (restBytes % rowBytes !== 0) throw new Error(`The response ends in the middle of a row of ${rowBytes} bytes.`);
      if (restBytes > 0) yield read([{ bytes: rest, rows: restBytes / rowBytes }]);
    } finally {
      leave();
    }
  }
}

/** Copies one value of every row, in the largest words that its place allows. */
function copyEvery(bytes: Uint8Array, offset: number, rowBytes: number, target: NumberColumn, place: number, rows: number): void {
  const size = target.BYTES_PER_ELEMENT;
  const start = bytes.byteOffset + offset;
  const Word = [Uint32Array, Uint16Array].find(({ BYTES_PER_ELEMENT: length }) => (start | rowBytes | size) % length === 0) ?? Uint8Array;
  const [step, words] = [rowBytes / Word.BYTES_PER_ELEMENT, size / Word.BYTES_PER_ELEMENT];
  const source = new Word(bytes.buffer as ArrayBuffer, start, (rows - 1) * step + words);
  const out = new Word(target.buffer as ArrayBuffer, target.byteOffset + place * size, rows * words);
  for (let word = 0; word < words; word += 1) copyWords(source, out, word, step, words);
}

function copyWords(source: Uint32Array | Uint16Array | Uint8Array, out: Uint32Array | Uint16Array | Uint8Array, first: number, step: number, words: number): void {
  for (let from = first, to = first; from < source.length; from += step, to += words) out[to] = source[from]!;
}
