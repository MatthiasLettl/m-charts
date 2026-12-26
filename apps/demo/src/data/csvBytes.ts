import { CSV_WASM } from './csvWasmBinary.ts';

export interface CsvFormat {
  readonly delimiter: string;
  readonly encoding: string;
  /** Cells per row. */
  readonly width: number;
}

/** What decides how to store numbers. */
export interface NumberSummary {
  /** Digits after the point that all values get by with, or 8 for more than 7. */
  readonly decimals: number;
  readonly isInteger: boolean;
  /** Whether single precision holds every value as it is. */
  readonly isSingle: boolean;
  /** Larger than `min` when all values are missing. */
  readonly max: number;
  readonly min: number;
  readonly missing: number;
}

/** Numbers in half the memory, as long as every digit survives. */
export interface StoredNumbers {
  /** Restores the digits: rounded after multiplying, or null for values that are exact. */
  readonly scale: number | null;
  readonly values: Float32Array | Float64Array;
}

interface Exports {
  clear_names(index: number): void;
  find_cells(from: number, stop: number, length: number, isLast: boolean, maxRows: number): void;
  find_known(column: number, from: number, max: number): number;
  readonly memory: WebAssembly.Memory;
  names_size(): number;
  read_names(column: number, index: number): void;
  read_numbers(column: number, first: number, second: number): void;
  state_pointer(): number;
  summarize(values: number, count: number): void;
}

/** The fields of `State` in `csv-wasm`, in units of 4 bytes, and the first two of the last line in units of 8. */
const FIELD = {
  cells: 1, delimiter: 8, end: 11, firstDifference: 20, input: 0, isCut: 16, longRows: 13, names: 5, others: 3, otherUnreadable: 19,
  rowCount: 12, rows: 4, shortRows: 14, skip: 15, unreadable: 18, unusual: 17, values: 2, width: 6,
  decimals: 27, isInteger: 26, isSingle: 28, isStoredSingle: 29, missing: 30, max: 12, min: 11,
} as const;

/** Rows that are read at a time. Their cells and values fit into the cache of the processor. */
const MAX_BLOCK_ROWS = 16_384;
const MAX_BLOCK_CELLS = 131_072;
/** The parser reads a bit past the end. */
const PADDING = 128;
const ESCAPED = 2 ** 31;
const NONE = 2 ** 32 - 1;
const NAME_BYTES = 16;

let compiled: WebAssembly.Module | null = null;

/** Finds and reads the cells of a CSV file in its bytes, without a string for each of them. */
export class CsvBytes {
  readonly blockRows: number;
  length = 0;
  private readonly wasm: Exports;
  private readonly state: number;
  private readonly decoder: TextDecoder;
  private readonly places: Readonly<Record<'cells' | 'input' | 'names' | 'others' | 'rows' | 'values', number>>;
  private u32!: Uint32Array;
  private f64!: Float64Array;

  /** `columns` are those of the first cells of a row that anybody wants to read. */
  constructor(format: CsvFormat, private readonly columns: number) {
    compiled ??= new WebAssembly.Module(Uint8Array.from(atob(CSV_WASM), (character) => character.charCodeAt(0)));
    this.wasm = new WebAssembly.Instance(compiled).exports as unknown as Exports;
    this.state = this.wasm.state_pointer() / 4;
    this.decoder = new TextDecoder(format.encoding, { ignoreBOM: true });
    this.blockRows = Math.max(256, Math.min(MAX_BLOCK_ROWS, Math.floor(MAX_BLOCK_CELLS / columns)));
    // Everything after the first memory is free.
    let end = this.wasm.memory.buffer.byteLength;
    const take = (bytes: number) => {
      const start = end;
      end = Math.ceil((end + bytes) / 64) * 64;
      return start;
    };
    this.places = {
      cells: take(this.blockRows * columns * 8), values: take(this.blockRows * 8), others: take(this.blockRows * 8),
      rows: take(this.blockRows * 4), names: take(this.wasm.names_size() * columns), input: take(0),
    };
    this.reserve(0);
    for (const [name, place] of Object.entries(this.places)) this.u32[this.state + FIELD[name as keyof typeof this.places]] = place;
    const delimiter = encodeDelimiter(format);
    this.u32.set([format.width, columns, delimiter.reduce((word, byte, index) => word + byte * 256 ** index, 0), delimiter.length,
      Number(format.encoding === 'utf-8')], this.state + FIELD.width);
  }

  private reserve(bytes: number): void {
    const { memory } = this.wasm;
    const missing = this.places.input + bytes + PADDING - memory.buffer.byteLength;
    if (missing > 0) memory.grow(Math.ceil(missing / 65_536));
    if (this.u32?.buffer === memory.buffer) return;
    this.u32 = new Uint32Array(memory.buffer);
    this.f64 = new Float64Array(memory.buffer);
  }

  private get(field: keyof typeof FIELD): number {
    return this.u32[this.state + FIELD[field]]!;
  }

  load(bytes: Uint8Array): void {
    this.reserve(bytes.length);
    this.length = bytes.length;
    const input = this.bytes(0, bytes.length + PADDING);
    input.set(bytes);
    // Ends every search.
    input.fill(10, bytes.length);
  }

  bytes(from: number, to: number): Uint8Array {
    return new Uint8Array(this.wasm.memory.buffer, this.places.input + from, to - from);
  }

  /** Leaves out the next rows. */
  skip(rows: number): void {
    this.u32[this.state + FIELD.skip] = rows;
  }

  /** Finds the cells of rows that start before `stop`. The methods below read them. */
  findRows(from: number, stop: number, isLast: boolean, maxRows: number) {
    this.wasm.find_cells(from, stop, this.length, isLast, Math.min(maxRows, this.blockRows));
    return {
      /** Where the next row starts. */
      end: this.get('end'),
      /** Whether that row ends behind the bytes. */
      isCut: this.get('isCut') === 1,
      longRows: this.get('longRows'), rowCount: this.get('rowCount'), shortRows: this.get('shortRows'), skip: this.get('skip'),
    };
  }

  /** The text of a cell without white space around it. */
  text(row: number, column: number): string {
    const at = this.places.cells / 4 + (row * this.columns + column) * 2;
    return this.decode(this.u32[at]!, this.u32[at + 1]!).trim();
  }

  private decode(start: number, end: number): string {
    const text = this.decoder.decode(this.bytes(start % ESCAPED, end));
    return start >= ESCAPED ? text.replaceAll('""', '"') : text;
  }

  /** The texts of a column that are not missing. */
  findKnown(column: number, max: number): string[] {
    const count = this.wasm.find_known(column, 0, max);
    return Array.from(this.u32.subarray(this.places.rows / 4, this.places.rows / 4 + count), (row) => this.text(row, column));
  }

  /** Reads a column in one or two ways into the targets, but leaves out the rows in `unusual`. */
  readNumbers(column: number, [first, second = -1]: readonly number[]) {
    this.wasm.read_numbers(column, first!, second);
    const rows = this.places.rows / 4;
    const difference = this.get('firstDifference');
    return {
      /** The first row that both readings understand differently. */
      firstDifference: difference === NONE ? Infinity : difference,
      unreadable: [this.get('unreadable'), this.get('otherUnreadable')] as [number, number],
      unusual: this.u32.subarray(rows, rows + this.get('unusual')),
    };
  }

  /** Room for the numbers of a block, until the next call reads another column. */
  getTargets(rowCount = this.get('rowCount')): readonly [Float64Array, Float64Array] {
    const view = (place: number) => this.f64.subarray(place / 8, place / 8 + rowCount);
    return [view(this.places.values), view(this.places.others)];
  }

  /** Copies numbers out of a target, which it changes. */
  storeNumbers(numbers: Float64Array): { stored: StoredNumbers; summary: NumberSummary } {
    this.wasm.summarize(numbers.byteOffset, numbers.length);
    const [decimals, isInteger, isSingle] = [this.get('decimals'), this.get('isInteger') === 1, this.get('isSingle') === 1];
    const start = this.state / 2;
    const summary = { decimals, isInteger, isSingle, max: this.f64[start + FIELD.max]!, min: this.f64[start + FIELD.min]!, missing: this.get('missing') };
    const isStoredSingle = this.get('isStoredSingle') === 1;
    return {
      stored: {
        scale: isStoredSingle && !isInteger && !isSingle ? 10 ** decimals : null,
        values: isStoredSingle ? new Float32Array(numbers.buffer, numbers.byteOffset, numbers.length).slice() : numbers.slice(),
      },
      summary,
    };
  }

  clearNames(index: number): void {
    this.wasm.clear_names(index);
  }

  /** The number of the name in each row, counted in the order in which they appear, or null for too many names. */
  readNames(column: number, index: number): Uint16Array | null {
    this.wasm.read_names(column, index);
    if (this.u32[this.namesAt(index) + 1] === 1) return null;
    return new Uint16Array(this.wasm.memory.buffer, this.places.values, this.get('rowCount')).slice();
  }

  countNames(index: number): number {
    return this.u32[this.namesAt(index)]!;
  }

  getNames(index: number): { counts: number[]; names: string[] } {
    const start = this.namesAt(index) + 2;
    const places = Array.from({ length: this.countNames(index) }, (_, name) => start + name * NAME_BYTES / 4);
    return {
      counts: places.map((at) => this.u32[at + 3]!), names: places.map((at) => this.decode(this.u32[at]!, this.u32[at + 1]!)),
    };
  }

  private namesAt(index: number): number {
    return (this.places.names + index * this.wasm.names_size()) / 4;
  }
}

function encodeDelimiter({ delimiter, encoding }: CsvFormat): readonly number[] {
  if (encoding === 'utf-8') return [...new TextEncoder().encode(delimiter)];
  const decoder = new TextDecoder(encoding);
  return [Array.from({ length: 256 }, (_, byte) => decoder.decode(Uint8Array.of(byte))).indexOf(delimiter)];
}
