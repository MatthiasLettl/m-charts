import { decodeBase64 } from './aggregationWasm.js';
import { ROW_KERNELS_WASM_BASE64 } from './rowKernelsBinary.js';

/**
 * Tests over whole columns in WebAssembly, for as many rows per instruction as
 * the processor allows. `packages/m-charts-kernels` has the code.
 */

/** Rows of one step. A step is short enough for its columns to stay in the caches of the processor. */
export const KERNEL_ROWS = 32_768;

export type KernelNumbers =
  | Float32Array | Float64Array | Int8Array | Int16Array | Int32Array
  | Uint8Array | Uint8ClampedArray | Uint16Array | Uint32Array;
type KernelColumn = BigInt64Array | KernelNumbers;

/** What is known about each `rows` rows of a column. */
export interface KernelZones {
  readonly max: Float64Array;
  readonly min: Float64Array;
  readonly rows: number;
  /** One where all values are finite. */
  readonly whole: Uint8Array;
}

/** Cells of a grid over a polygon and the sides next to each line of it, see `polygonGrid.ts`. */
export interface KernelPolygon {
  readonly cells: Uint8Array;
  readonly cellHeight: number;
  readonly cellWidth: number;
  readonly minX: number;
  readonly minY: number;
  /** A power of two. */
  readonly size: number;
  readonly outline: {
    readonly cellHeight: number;
    readonly minY: number;
    /** Four coordinates for each side near a line, one line after the other. */
    readonly sides: Float64Array;
    /** Where the sides of each line start, counted in sides, and where the last ones end. */
    readonly starts: Uint32Array;
    readonly startsAtLast: boolean;
  };
}

/** Describes which rows to mark. */
export type RowKernel =
  | { readonly op: 'all' | 'none' }
  /** Both ends are included and finite. */
  | { readonly op: 'range'; readonly max: number; readonly min: number; readonly values: KernelNumbers; readonly zones?: KernelZones }
  | { readonly op: 'epochs'; readonly max: bigint; readonly min: bigint; readonly values: BigInt64Array }
  /** Rows whose code has a one in `marks`. */
  | { readonly op: 'codes'; readonly marks: Uint8Array; readonly values: Uint8Array | Uint16Array }
  /** Rows whose value is an integer with a bit in `members`. */
  | { readonly op: 'members'; readonly members: Uint32Array; readonly values: KernelNumbers }
  /** The rows of `arg` that are inside. They have to be finite. */
  | { readonly op: 'polygon'; readonly arg: RowKernel; readonly polygon: KernelPolygon; readonly x: KernelNumbers; readonly y: KernelNumbers }
  | { readonly op: 'and' | 'or'; readonly args: readonly RowKernel[] }
  | { readonly op: 'not'; readonly arg: RowKernel }
  | { readonly op: 'mask'; readonly mask: Uint32Array }
  /** Also counts the rows of `arg`, see `KernelResult.count`. */
  | { readonly op: 'count'; readonly arg: RowKernel }
  /** Also finds the smallest and largest finite value in the rows of `arg`. */
  | { readonly op: 'measure'; readonly arg: RowKernel; readonly values: KernelNumbers };

/** Gives each marked row 32 bits: a color as in 0xRRGGBBAA, or the bits of a 32-bit float. */
export type RowPaint =
  | { readonly op: 'constant'; readonly rows: RowKernel; readonly value: number }
  /** `palette` has the bits for each code. */
  | { readonly op: 'codes'; readonly palette: Uint32Array; readonly rows: RowKernel; readonly values: Uint8Array | Uint16Array }
  /** All rows without a finite value stay as they are. */
  | { readonly op: 'ramp'; readonly ramp: KernelRamp; readonly rows: RowKernel; readonly values: KernelNumbers };

/** Gives each marked row the number of its cell, counted from `first`. */
export interface CellPaint {
  readonly op: 'cells';
  readonly cells: KernelCells;
  /** Multiplies the number of the cell. */
  readonly factor?: number;
  readonly first: number;
  /** Adds the result to what the row has already. */
  readonly isAdded?: boolean;
  readonly rows: RowKernel;
}

/** Values from `start` to `start + span` go from the first to the last color, or from the first to the last number. */
export interface KernelRamp {
  readonly isClamped: boolean;
  readonly span: number;
  readonly start: number;
  readonly to:
    | { readonly colors: readonly [first: number, last: number] }
    | { readonly max: number; readonly min: number; readonly numbers: readonly [first: number, last: number] };
}

/**
 * Sorts values into cells between ascending numbers. A value is in cell `i + 1`
 * from `starts[i]` up to the next start. All others are in cell zero, also those
 * from the last start on. The starts have to be different ones, and 32-bit
 * floats for a column of them.
 */
export interface KernelCells {
  readonly starts: Float64Array;
  readonly values: KernelNumbers;
}

export interface KernelResult {
  /** Rows of `count`. */
  readonly count: number;
  readonly markedCount: number;
  /** For each `measure`, from the first to the last, with the number of finite values. Without one, `min` is larger than `max`. */
  readonly ranges: readonly { readonly count: number; readonly max: number; readonly min: number }[];
}

const OP_BYTES = 32;
const SLOT_COUNT = 16;
const SLOT_BYTES = KERNEL_ROWS * 8;
const MAX_DEPTH = 16;
const MAX_MEASURED = 20;
/** The numbers of the steps, as in `lib.rs`. */
const FILL = 0;
const RANGE = 1;
const CODES = 2;
const MEMBERS = 3;
const POLYGON = 4;
const AND = 5;
const OR = 6;
const NOT = 7;
const SKIP_NONE = 8;
const SKIP_ALL = 9;
const COUNT = 10;
const MASK = 11;
const MEASURE = 12;
const FILL_PAINT = 13;
const COPY_PAINT = 14;
const PAINT = 15;
const PAINT_CODES = 16;
const PAINT_RAMP = 17;
const SWAP_PAINT = 18;
const PAINT_CELLS = 19;
const TALLY = 20;
const ADD_CELLS = 21;
const TYPES = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array] as const;
const F32 = 6;
const POLYGON_BYTES = 88;
const CELLS_BYTES = 56;
const TALLY_BYTES = 80;
/** Starts that one place of a guide can have. Each of them costs a step for every row. */
const MAX_CELL_STEPS = 32;
const MAX_GUIDE = 4096;
/** How far from a whole number the position of a start can be. */
const MAX_MARGIN = 0.25;
/** Tables that rows without classes are counted in, in turns. */
const TABLES = 4;

export interface KernelModule {
  readonly module: WebAssembly.Module;
  /** Where programs start in the memory of every instance. */
  readonly base: number;
  readonly columns: number;
  readonly found: number;
  readonly mask: number;
  readonly painted: number;
}

interface Kernels extends KernelModule {
  readonly memory: WebAssembly.Memory;
  run(ops: number, count: number, rows: number): number;
  /** Is called for each column that a block needs. */
  load: (slot: number) => void;
  /** The one that is in the memory. */
  program?: KernelProgram;
}

let kernels: Kernels | null | undefined;

function getKernels(): Kernels | null {
  if (kernels !== undefined) return kernels;
  try {
    const module = new WebAssembly.Module(decodeBase64(ROW_KERNELS_WASM_BASE64));
    const instance = new WebAssembly.Instance(module, { host: { load: (slot: number) => { engine.load(slot); } } });
    const { columns, found, mask, memory, painted, program, run } = instance.exports as Pick<Kernels, 'memory' | 'run'> &
      Record<'columns' | 'found' | 'mask' | 'painted' | 'program', () => number>;
    const engine: Kernels = {
      base: Math.ceil(program() / 16) * 16, columns: columns(), found: found(), load: () => {}, mask: mask(), memory, module,
      painted: painted(), run,
    };
    kernels = engine;
  } catch {
    // An old browser, or a page whose rules do not allow WebAssembly.
    kernels = null;
  }
  return kernels;
}

/** Whether this browser can run kernels at all. */
export function hasRowKernels(): boolean {
  return getKernels() !== null;
}

interface Step {
  readonly code: number;
  readonly a?: number;
  readonly b?: number;
  readonly c?: number;
  /** Data that `c` points to. */
  readonly table?: Uint8Array;
  /** Places in the table that point to other places in it. */
  readonly pointers?: readonly number[];
  readonly min?: number | bigint;
  readonly max?: number | bigint;
  readonly zones?: KernelZones;
}

export interface ProgramColumn {
  /** Masks have one word for 32 rows, which is a shift of five. */
  readonly shift: number;
  readonly values: KernelColumn;
}

export interface KernelProgram {
  /** The steps and their tables. */
  readonly bytes: Uint8Array;
  readonly columns: readonly ProgramColumn[];
  readonly opCount: number;
  /** Numbers next to the marked rows of each block: the counted rows, and three for each measured column. */
  readonly foundCount: number;
  /** Steps that the zones of a column can decide. `at` is the byte that says so. */
  readonly zoned: readonly { readonly at: number; readonly step: ZonedStep }[];
  /** Where the counts of a `RowCounting` are, after its steps. */
  readonly tally?: number;
}

type ZonedStep = Pick<Extract<RowKernel, { readonly op: 'range' }>, 'max' | 'min'> & { readonly zones: KernelZones };

const typeOf = (values: KernelColumn): number =>
  values instanceof Uint8ClampedArray ? 0 : TYPES.findIndex((type) => values instanceof type);

const toBytes = (values: ArrayBufferView): Uint8Array => new Uint8Array(values.buffer, values.byteOffset, values.byteLength);

/** Null for more columns or levels than a program can have, or for cells that are too close to each other. */
function compile(kernel: RowCounting | RowKernel | RowPainting, base: number): KernelProgram | null {
  const columns: ProgramColumn[] = [];
  let measureCount = 0;
  let depth = 0;
  let deepest = 0;
  let isPossible = true;
  const slot = (values: KernelColumn, shift = 0): number => {
    const known = columns.findIndex((column) => column.values === values && column.shift === shift);
    return known >= 0 ? known : columns.push({ shift, values }) - 1;
  };
  const push = (step: Step): Step[] => {
    depth += 1;
    deepest = Math.max(deepest, depth);
    return [step];
  };
  const write = (node: RowKernel): Step[] => {
    switch (node.op) {
      case 'all': return push({ a: 1, code: FILL });
      case 'none': return push({ a: 0, code: FILL });
      case 'range': return push({
        a: slot(node.values), b: typeOf(node.values), c: 1, code: RANGE, max: node.max, min: node.min, zones: node.zones,
      });
      case 'epochs': return push({ a: slot(node.values), b: typeOf(node.values), c: 1, code: RANGE, max: node.max, min: node.min });
      case 'codes': return push({
        a: slot(node.values), b: typeOf(node.values), code: CODES, table: createCodeTable(node.values, node.marks),
      });
      case 'members': return push({
        a: slot(node.values), b: typeOf(node.values), code: MEMBERS, max: node.members.length * 32, table: toBytes(node.members),
      });
      case 'mask': return push({ a: slot(node.mask, 5), code: MASK });
      case 'not': return [...write(node.arg), { code: NOT }];
      case 'count': return [...write(node.arg), { code: COUNT }];
      case 'measure': {
        const steps = write(node.arg);
        steps.push({ a: slot(node.values), b: typeOf(node.values), c: 1 + measureCount * 3, code: MEASURE });
        measureCount += 1;
        return steps;
      }
      case 'polygon': return [
        ...write(node.arg),
        {
          a: slot(node.x), b: slot(node.y), code: POLYGON, pointers: [48, 56, 60],
          table: createPolygonTable(node.polygon, typeOf(node.x), typeOf(node.y)),
        },
      ];
      case 'and':
      case 'or': {
        if (node.args.length === 0) return push({ a: Number(node.op === 'and'), code: FILL });
        const [first, ...rest] = node.args.map((arg, index) => {
          const steps = write(arg);
          if (index > 0) depth -= 1;
          return steps;
        }) as [Step[], ...Step[][]];
        // The rows of the first tests can already decide a whole block.
        return first.concat(rest.reduceRight<Step[]>((later, steps) => {
          const last = [...steps, { code: node.op === 'and' ? AND : OR }, ...later];
          return [{ a: last.length, code: node.op === 'and' ? SKIP_NONE : SKIP_ALL }, ...last];
        }, []));
      }
    }
  };
  const paint = (node: CellPaint | RowPaint): Step[] => {
    const rows = node.op === 'ramp'
      ? write({ args: [node.rows, { max: Number.MAX_VALUE, min: -Number.MAX_VALUE, op: 'range', values: node.values }], op: 'and' })
      : write(node.rows);
    depth -= 1;
    if (node.op === 'constant') return [...rows, { a: node.value, code: PAINT }];
    if (node.op === 'cells') {
      const { values } = node.cells;
      const table = createCellsTable(node.cells);
      isPossible &&= table !== null;
      return [...rows, {
        a: slot(values), b: typeOf(values), code: node.isAdded ? ADD_CELLS : PAINT_CELLS, max: node.factor ?? 1, min: node.first,
        pointers: CELLS_POINTERS, table: table ?? undefined,
      }];
    }
    const values = { a: slot(node.values), b: typeOf(node.values) };
    return [...rows, node.op === 'codes'
      ? { ...values, code: PAINT_CODES, table: toBytes(node.palette) } : { ...values, code: PAINT_RAMP, table: createRampTable(node.ramp) }];
  };
  const paintAll = ({ base: first, isRedFirst, paints }: RowPainting): Step[] => [
    typeof first === 'number' ? { a: first, code: FILL_PAINT } : { a: slot(first), code: COPY_PAINT },
    ...paints.flatMap(paint),
    ...(isRedFirst ? [{ code: SWAP_PAINT }] : []),
  ];
  const tally = ({ cells, classes, marked, rows }: RowCounting): Step[] => {
    const table = createTallyTable(cells, classes?.count ?? 0);
    isPossible &&= table !== null;
    const steps = [...(marked === undefined ? [] : write(marked)), ...write(rows)];
    const last: Step[] = [...(classes === undefined ? [] : paintAll(classes)), {
      a: slot(cells.values), b: typeOf(cells.values), code: TALLY, max: Number(marked !== undefined), pointers: TALLY_POINTERS, table: table ?? undefined,
    }];
    return [...steps, { a: last.length, code: SKIP_NONE }, ...last];
  };
  const steps = 'op' in kernel ? write(kernel) : 'cells' in kernel ? tally(kernel) : paintAll(kernel);
  if (!isPossible || columns.length > SLOT_COUNT || deepest > MAX_DEPTH || measureCount > MAX_MEASURED) return null;

  // Tables follow the steps, each at a multiple of 16 bytes.
  let size = steps.length * OP_BYTES;
  const tables = steps.map(({ table }) => {
    const at = size;
    size += Math.ceil((table?.byteLength ?? 0) / 16) * 16;
    return at;
  });
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  const zoned: KernelProgram['zoned'][number][] = [];
  steps.forEach(({ a = 0, b = 0, c = 0, code, max = 0, min = 0, pointers = [], table, zones }, index) => {
    const at = index * OP_BYTES;
    view.setUint32(at, code, true);
    view.setUint32(at + 4, a, true);
    view.setUint32(at + 8, b, true);
    view.setUint32(at + 12, table === undefined ? c : base + tables[index]!, true);
    if (typeof min === 'bigint') view.setBigInt64(at + 16, min, true);
    else view.setFloat64(at + 16, min, true);
    if (typeof max === 'bigint') view.setBigInt64(at + 24, max, true);
    else view.setFloat64(at + 24, max, true);
    if (table !== undefined) {
      const start = tables[index]!;
      bytes.set(table, start);
      for (const pointer of pointers) view.setUint32(start + pointer, view.getUint32(start + pointer, true) + base + start, true);
    }
    if (zones !== undefined) zoned.push({ at: base + at + 12, step: { max: max as number, min: min as number, zones } });
  });
  return {
    bytes, columns, foundCount: 1 + measureCount * 3, opCount: steps.length, tally: 'cells' in kernel ? base + tables.at(-1)! : undefined, zoned,
  };
}

/** What the zones of a column say about some rows: zero for no row, one for some and two for all. */
export function checkZones({ max, min, zones }: ZonedStep, start: number, end: number): number {
  let hasSome = false;
  let hasAll = true;
  for (let zone = Math.floor(start / zones.rows); zone * zones.rows < end; zone += 1) {
    const low = zones.min[zone]!;
    const high = zones.max[zone]!;
    hasSome ||= high >= min && low <= max;
    hasAll &&= low >= min && high <= max && zones.whole[zone] === 1;
  }
  return hasAll ? 2 : Number(hasSome);
}

function createCodeTable(values: Uint8Array | Uint16Array, marks: Uint8Array): Uint8Array {
  if (values instanceof Uint8Array) {
    // The low half of a code picks a byte, the high half a bit in it. Codes from 128 on have bytes of their own.
    const table = new Uint8Array(32);
    for (let code = 0; code < Math.min(256, marks.length); code += 1) {
      table[(code & 15) + (code >>> 7 << 4)]! |= marks[code]! << (code >>> 4 & 7);
    }
    return table;
  }
  const table = new Uint32Array(0x1_0000 / 32);
  marks.forEach((mark, code) => { table[code >>> 5]! |= mark << (code & 31); });
  return toBytes(table);
}

function createRampTable({ isClamped, span, start, to }: KernelRamp): Uint8Array {
  const isColor = 'colors' in to;
  const [first, last] = isColor
    ? to.colors.map((color) => [24, 16, 8, 0].map((shift) => color >>> shift & 255)) as [number[], number[]]
    : to.numbers.map((value) => [value, 0, 0, 0]) as [number[], number[]];
  return toBytes(Float64Array.of(
    start, span, Number(isClamped), ...first, ...last.map((value, part) => value - first[part]!),
    isColor ? 0 : to.min, isColor ? 0 : to.max, Number(!isColor),
  ));
}

/** One structure for the kernel, then the cells and the sides. Their places are relative to the table until it has its own. */
function createPolygonTable(
  { cellHeight, cells, cellWidth, minX, minY, outline, size }: KernelPolygon, xType: number, yType: number,
): Uint8Array {
  const sidesAt = Math.ceil(POLYGON_BYTES / 16) * 16;
  const startsAt = sidesAt + outline.sides.byteLength;
  const cellsAt = startsAt + outline.starts.byteLength;
  const bytes = new Uint8Array(cellsAt + cells.byteLength);
  const view = new DataView(bytes.buffer);
  [minX, minY, 1 / cellWidth, 1 / cellHeight, outline.minY, outline.cellHeight]
    .forEach((value, index) => { view.setFloat64(index * 8, value, true); });
  // 32-bit floats need some steps left within a cell.
  const isTooFine = (min: number, cell: number) =>
    Math.max(Math.abs(min), Math.abs(min + cell * size)) * 2 ** -23 * 16 > cell || cell < 1e-30 || cell > 1e30;
  const isPrecise = xType !== F32 || yType !== F32 || isTooFine(minX, cellWidth) || isTooFine(minY, cellHeight);
  [cellsAt, Math.log2(size), startsAt, sidesAt, xType, yType, Number(isPrecise), Number(outline.startsAtLast)]
    .forEach((value, index) => { view.setUint32(48 + index * 4, value, true); });
  bytes.set(toBytes(outline.sides), sidesAt);
  bytes.set(toBytes(outline.starts), startsAt);
  bytes.set(cells, cellsAt);
  return bytes;
}

const CELLS_POINTERS = [40, 48];
/** The smallest value of each narrow type. */
const FIRST_VALUES = [0, -128, 0, -32_768];

/**
 * One structure for the kernel, then the guide and the starts. The guide says
 * for each place how many starts are in the places before it, so the starts
 * that a value still needs to pass are those of its own place.
 */
function createCellsTable({ starts, values }: KernelCells, size = CELLS_BYTES): Uint8Array | null {
  const type = typeOf(values);
  const guideAt = Math.ceil(size / 16) * 16;
  const last = starts.at(-1)!;
  const first = starts[0]!;
  if (type < FIRST_VALUES.length) {
    const guide = new Uint32Array(type < 2 ? 256 : 0x1_0000);
    let cell = 0;
    for (let index = 0; index < guide.length; index += 1) {
      while (index + FIRST_VALUES[type]! >= starts[cell]!) cell += 1;
      guide[index] = cell === starts.length ? 0 : cell;
    }
    const bytes = new Uint8Array(guideAt + guide.byteLength);
    new DataView(bytes.buffer).setUint32(40, guideAt, true);
    bytes.set(toBytes(guide), guideAt);
    return bytes;
  }
  const round = type === F32 ? Math.fround : Number;
  const inner = starts.subarray(1, -1);
  const span = inner.length > 0 ? inner.at(-1)! - inner[0]! : 0;
  /** The cell between two starts gets this many positions. */
  const plan = (placeCount: number) => {
    const step = span / placeCount || 1;
    const [low, scale] = [round((inner[0] ?? 0) - step * 2), round(1 / step)];
    return { end: placeCount + 2, find: (start: number) => round(round(start - low) * scale), low, scale };
  };
  let { end, find, low, scale } = plan(Math.max(1, inner.length - 1));
  // Rounding when the margin is added needs some room as well.
  let margin = inner.reduce((most, start, index) => Math.max(most, Math.abs(find(start) - index - 2)), 0) * 2 + end * 2 ** -21;
  let guide = new Uint32Array(0);
  let stepCount = 1;
  end = starts.length - 1;
  if (!(margin < MAX_MARGIN)) {
    margin = 0;
    ({ end, find, low, scale } = plan(MAX_GUIDE));
    guide = new Uint32Array(end + 1);
    for (const start of inner) guide[Math.trunc(Math.max(1, Math.min(end, find(start))))]! += 1;
    // The first start is before all positions.
    let passed = 1;
    guide.forEach((count, place) => {
      guide[place] = passed;
      passed += count;
      stepCount = Math.max(stepCount, count);
    });
  }
  if (!(stepCount <= MAX_CELL_STEPS && Number.isFinite(low) && scale > 0 && scale < Infinity)) return null;
  const limits = (type === F32 ? Float32Array : Float64Array).of(...starts, Number.NaN);
  const startsAt = Math.ceil((guideAt + guide.byteLength) / 16) * 16;
  const bytes = new Uint8Array(startsAt + limits.byteLength);
  const view = new DataView(bytes.buffer);
  [first, last, low, scale, margin].forEach((value, index) => { view.setFloat64(index * 8, value, true); });
  [guideAt, end, startsAt, stepCount].forEach((value, index) => { view.setUint32(40 + index * 4, value, true); });
  bytes.set(toBytes(guide), guideAt);
  bytes.set(toBytes(limits), startsAt);
  return bytes;
}

const TALLY_POINTERS = [...CELLS_POINTERS, 56, 64, 68, 72];

/** Where the counts are, in bytes from the start of the table. */
function planTally(cellCount: number, classCount: number): Record<'counts' | 'end' | 'marked' | 'rows' | 'values', number> {
  const values = Math.ceil(TALLY_BYTES / 16) * 16;
  const counts = values + cellCount * classCount * 8;
  const rows = counts + cellCount * (classCount || TABLES) * 4;
  const marked = rows + cellCount * classCount * 4;
  return { counts, end: marked + cellCount * 4, marked, rows, values };
}

/** Starts with the counts, whose places do not depend on the cells. */
function createTallyTable(cells: KernelCells, classCount: number): Uint8Array | null {
  const places = planTally(cells.starts.length, classCount);
  const bytes = createCellsTable(cells, places.end);
  if (bytes === null) return null;
  const view = new DataView(bytes.buffer);
  [places.counts, classCount, places.values, places.rows, places.marked].forEach((value, index) => { view.setUint32(56 + index * 4, value, true); });
  new Float64Array(bytes.buffer, places.values, cells.starts.length * classCount).fill(Infinity);
  return bytes;
}

/** Runs a kernel over parts of the rows. */
export interface RowRunner {
  /**
   * Marks the rows from `from` to `to` in `out`, which has a bit for every row
   * from zero on. `from` has to be a multiple of 32.
   */
  run(from: number, to: number, out?: Uint32Array): KernelResult;
}

/** Null when this browser or this kernel needs the slower way. */
export function createRowRunner(kernel: RowKernel): RowRunner | null {
  const run = prepare(kernel);
  return run && {
    run(from, to, out) {
      const { results, stride } = run(from, to, out && ((engine, start, end) => {
        out.set(new Uint32Array(engine.memory.buffer, engine.mask, Math.ceil((end - start) / 32)), start >>> 5);
      }));
      let count = 0;
      let markedCount = 0;
      const ranges = Array.from({ length: (stride - 2) / 3 }, () => ({ count: 0, max: -Infinity, min: Infinity }));
      for (let at = 0; at < results.length; at += stride) {
        markedCount += results[at]!;
        count += results[at + 1]!;
        ranges.forEach((range, index) => {
          range.min = Math.min(range.min, results[at + 2 + index * 3]!);
          range.max = Math.max(range.max, results[at + 3 + index * 3]!);
          range.count += results[at + 4 + index * 3]!;
        });
      }
      return { count, markedCount, ranges };
    },
  };
}

/** Later paints win over earlier ones, and over `base`. */
export interface RowPainting {
  /** For all rows, or the bits of each row. */
  readonly base: Uint32Array | number;
  /** Whether the first byte of the result is red, as in the arrays of an image. */
  readonly isRedFirst?: boolean;
  readonly paints: readonly (CellPaint | RowPaint)[];
}

export interface RowPainter {
  /** Writes the rows from `from`, a multiple of 32, to `to`. The first one goes to `at`, which is `from` unless given. */
  paint(from: number, to: number, out: Uint32Array, at?: number): void;
}

/** Null when this browser or this painting needs the slower way. */
export function createRowPainter(painting: RowPainting): RowPainter | null {
  const run = prepare(painting);
  return run && {
    paint(from, to, out, at = from) {
      run(from, to, (engine, start, end) => {
        out.set(new Uint32Array(engine.memory.buffer, engine.painted, end - start), at + start - from);
      });
    },
  };
}

/** Which rows to count, by the cell of their value. */
export interface RowCounting {
  readonly cells: KernelCells;
  /** Counts the classes of each cell on their own. A painting gives each row the number of its class. */
  readonly classes?: RowPainting & { readonly count: number };
  /** Some of the rows that are counted once more, without classes. */
  readonly marked?: RowKernel;
  readonly rows: RowKernel;
}

/** Cell zero stays empty. */
export interface RowCounts {
  /** All classes of a cell, one cell after the other. */
  readonly counts: Uint32Array;
  /** The first row with the smallest value of each class in each cell. Both are empty without classes. */
  readonly firstRows: Uint32Array;
  readonly firstValues: Float64Array;
  /** By cell, empty without marked rows. */
  readonly marked: Uint32Array;
}

export interface RowCounter {
  /** Counts the rows from `from`, a multiple of 32, to `to`. */
  count(from: number, to: number): RowCounts;
}

/** Null when this browser or this counting needs the slower way. */
export function createRowCounter(counting: RowCounting): RowCounter | null {
  const { cells: { starts }, classes, marked } = counting;
  const classCount = classes?.count ?? 0;
  const run = prepare(counting);
  return run && {
    count(from, to) {
      let result: RowCounts | undefined;
      run(from, to, undefined, ({ memory: { buffer } }, table) => {
        const places = planTally(starts.length, classCount);
        const cellCount = starts.length * classCount;
        const counts = new Uint32Array(buffer, table + places.counts, starts.length * (classCount || TABLES));
        result = {
          counts: classCount > 0 ? counts.slice()
            : Uint32Array.from(starts, (_, cell) => counts.subarray(cell * TABLES, (cell + 1) * TABLES).reduce((sum, count) => sum + count, 0)),
          firstRows: new Uint32Array(buffer, table + places.rows, cellCount).slice(),
          firstValues: new Float64Array(buffer, table + places.values, cellCount).slice(),
          marked: new Uint32Array(buffer, table + places.marked, marked === undefined ? 0 : starts.length).slice(),
        };
        result.counts.fill(0, 0, classCount || 1);
        result.marked.fill(0, 0, 1);
      });
      return result!;
    },
  };
}

/** The smallest and largest finite value of each block, so that ranges can skip or accept whole blocks. */
export function createKernelZones(values: KernelNumbers): KernelZones | null {
  const run = prepare({ arg: { op: 'all' }, op: 'measure', values });
  if (run === null) return null;
  const { results, stride } = run(0, values.length);
  const count = results.length / stride;
  const zones = { max: new Float64Array(count), min: new Float64Array(count), rows: KERNEL_ROWS, whole: new Uint8Array(count) };
  for (let block = 0; block < count; block += 1) {
    const at = block * stride;
    zones.min[block] = results[at + 2]!;
    zones.max[block] = results[at + 3]!;
    zones.whole[block] = Number(results[at + 4] === Math.min(KERNEL_ROWS, values.length - block * KERNEL_ROWS));
  }
  return zones;
}

/** What each block returned and found: marked rows, counted rows, and three numbers for each measured column. */
interface BlockResults {
  readonly results: Float64Array;
  readonly stride: number;
}

/** Takes what a block left in the memory. */
type BlockListener = (engine: Kernels, start: number, end: number) => void;
/** Takes the counts of all blocks. */
type TallyListener = (engine: Kernels, table: number) => void;

function prepare(
  kernel: RowCounting | RowKernel | RowPainting,
): ((from: number, to: number, onBlock?: BlockListener, onTally?: TallyListener) => BlockResults) | null {
  const engine = getKernels();
  const program = engine && compile(kernel, engine.base);
  return engine && program && reserve(engine, program)
    ? (from, to, onBlock, onTally) => {
      const results = runBlocks(engine, program, from, to, onBlock);
      if (program.tally !== undefined) {
        onTally?.(engine, program.tally);
        // The next run starts from zero again.
        engine.program = undefined;
      }
      return results;
    } : null;
}

function reserve({ base, memory }: Kernels, { bytes }: KernelProgram): boolean {
  const missing = base + bytes.byteLength - memory.buffer.byteLength;
  if (missing <= 0) return true;
  try {
    memory.grow(Math.ceil(missing / 0x1_0000));
    return true;
  } catch {
    return false;
  }
}

function runBlocks(engine: Kernels, program: KernelProgram, from: number, to: number, onBlock?: BlockListener): BlockResults {
  const { base, memory: { buffer } } = engine;
  const bytes = new Uint8Array(buffer);
  if (engine.program !== program) bytes.set(program.bytes, base);
  engine.program = program;
  const stride = 1 + program.foundCount;
  const found = new Float64Array(buffer, engine.found, program.foundCount);
  const slots = program.columns.map(({ values }, slot) =>
    new TYPES[typeOf(values)]!(buffer, engine.columns + slot * SLOT_BYTES, KERNEL_ROWS) as Float64Array);
  let start = from;
  let end = from;
  engine.load = (slot) => {
    const { shift, values } = program.columns[slot]!;
    slots[slot]!.set((values as Float64Array).subarray(start >>> shift, Math.ceil(end / 2 ** shift)));
  };
  const results = new Float64Array(Math.ceil((to - from) / KERNEL_ROWS) * stride);
  const view = new DataView(buffer);
  for (let block = 0; start < to; block += 1, start = end) {
    end = Math.min(to, start + KERNEL_ROWS);
    for (const { at, step } of program.zoned) bytes[at] = checkZones(step, start, end);
    if (program.tally !== undefined) view.setUint32(program.tally + 76, start, true);
    found.fill(0);
    results[block * stride] = engine.run(base, program.opCount, end - start);
    results.set(found, block * stride + 1);
    onBlock?.(engine, start, end);
  }
  return { results, stride };
}
