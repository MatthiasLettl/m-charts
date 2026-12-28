import { SharedNumbers } from './sharedNumbers.js';

/**
 * What the kernels in `packages/m-charts-kernels` can do, and how a description
 * of it becomes a program for them.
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
  /** Rows with a number from `min` to `max`, both included. */
  | { readonly op: 'between'; readonly max: number; readonly min: number; readonly number: NumberKernel }
  /** Rows where both numbers are there and compare like this. */
  | { readonly op: 'eq' | 'lt' | 'lte' | 'ne'; readonly numbers: readonly [NumberKernel, NumberKernel] }
  /** Also counts the rows of `arg`, see `KernelResult.count`. */
  | { readonly op: 'count'; readonly arg: RowKernel }
  /** The rows of `arg` whose place has a bit in `marks`. Does not work for the rows of a painting. */
  | { readonly op: 'places'; readonly arg: RowKernel; readonly marks: Uint32Array; readonly places: RowPainting }
  /**
   * The rows of `arg` without those whose place has `limit` others already: in `counts`, or among the rows after them. Threads do not
   * know what the others have seen, so that some of these rows stay. Does not work for the rows of a painting.
   */
  | { readonly op: 'latest'; readonly arg: RowKernel; readonly counts: Uint8Array; readonly limit: number; readonly places: RowPainting }
  /** Also finds the smallest and largest finite value in the rows of `arg`. */
  | { readonly op: 'measure'; readonly arg: RowKernel; readonly values: KernelNumbers };

/** Calculates a 64-bit float for each row. Numbers that are not finite stand for a missing value. */
export type NumberKernel =
  | { readonly op: 'column'; readonly values: BigInt64Array | KernelNumbers }
  | { readonly op: 'number'; readonly value: number }
  /** A missing value stays missing. */
  | { readonly op: typeof UNARY_STEPS[number]; readonly number: NumberKernel }
  /** Missing unless both values are there. Only `coalesce` takes the second one for a missing first one. */
  | { readonly op: typeof BINARY_STEPS[number]; readonly numbers: readonly [NumberKernel, NumberKernel] }
  /** The number at this place of a table, and a missing value for everything that is no place of it. */
  | { readonly op: 'lookup'; readonly number: NumberKernel; readonly table: Float64Array }
  /** Nanoseconds since 1970, from a whole number of them since `origin`. */
  | { readonly op: 'epoch'; readonly number: NumberKernel; readonly origin: bigint }
  /** Nanoseconds from the first to the second time. */
  | { readonly op: 'elapsed'; readonly times: readonly [KernelTimes, KernelTimes] }
  /** `number` in the rows, and `otherwise` in all others. */
  | { readonly op: 'pick'; readonly number: NumberKernel; readonly otherwise: NumberKernel; readonly rows: RowKernel };

/** Exact times: nanoseconds since 1970, or whole numbers of them since `origin`. */
export type KernelTimes = { readonly epochs: BigInt64Array } | { readonly number: NumberKernel; readonly origin: bigint };

/** Writes a number for each row. */
export interface RowWriting {
  readonly number: NumberKernel;
  /** All others get NaN. */
  readonly rows: RowKernel;
  /** The numbers become integers of this type, and `count` tells how many of them stay the same. */
  readonly codes?: typeof Uint8Array | typeof Uint16Array;
}

/** Rows that share the numbers of a summary. */
export const SUMMARY_ROWS = 128;

/** How many numbers each group of `SUMMARY_ROWS` rows has, the largest one, their sum and the smallest one. */
export interface RowSummary {
  readonly summary: NumberKernel;
}

/** How many rows of each group of `SUMMARY_ROWS` have a code of each kind. */
export interface KindCounting {
  readonly codes: Uint8Array | Uint16Array;
  readonly kindCount: number;
  /** The kind of each code, below 16. Kinds from `kindCount` on are not counted. */
  readonly kinds: Uint8Array;
}

/** Gives each marked row 32 bits: a color as in 0xRRGGBBAA, or the bits of a 32-bit float. */
export type RowPaint =
  | { readonly op: 'constant'; readonly rows: RowKernel; readonly value: number }
  /** `palette` has the bits for each code. */
  | { readonly op: 'codes'; readonly palette: Uint32Array; readonly rows: RowKernel; readonly values: Uint8Array | Uint16Array }
  /** All rows without a finite value stay as they are. */
  | { readonly op: 'ramp'; readonly ramp: KernelRamp; readonly rows: RowKernel; readonly values: KernelNumbers }
  /** The same for a calculated value. */
  | { readonly op: 'formula'; readonly number: NumberKernel; readonly ramp: KernelRamp; readonly rows: RowKernel };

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
    | {
      /** Rounds to whole numbers. */
      readonly isWhole?: boolean;
      readonly max: number; readonly min: number; readonly numbers: readonly [first: number, last: number];
    };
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

/** Later paints win over earlier ones, and over `base`. */
export interface PaintSteps {
  /** For all rows, or the bits of each row. */
  readonly base: Uint32Array | number;
  readonly paints: readonly (CellPaint | RowPaint)[];
}

export interface RowPainting extends PaintSteps {
  /** Whether red comes first in the bytes of `base`, as in the arrays of an image. */
  readonly isBaseRedFirst?: boolean;
  /** The same for the result. */
  readonly isRedFirst?: boolean;
  /** Paints an opacity from 0 to 1 that alpha is multiplied by. */
  readonly fade?: PaintSteps & {
    /** Paints the opacity that each color has already and loses first. One without any. */
    readonly known?: PaintSteps;
  };
  /** Blocks without one of these rows can be left out. */
  readonly rows?: RowKernel;
}

/** Paints the parts of a mark as 32-bit floats and packs them, see `packForm`. */
export interface FormPainting {
  readonly rotation: PaintSteps;
  readonly shape: PaintSteps;
  readonly size: PaintSteps;
}

/** Which rows to count, by the cell of their value. */
export interface RowCounting {
  readonly cells: KernelCells;
  /** Counts the classes of each cell on their own. A painting gives each row the number of its class, unless a column has it. */
  readonly classes?: RowPainting & { readonly codes?: Uint8Array; readonly count: number };
  /** Some of the rows that are counted once more, without classes. */
  readonly marked?: RowKernel;
  readonly rows: RowKernel;
}

/** Counts rows by the cell of their value and by their color, however many colors there are. See `rowGroups.ts`. */
export interface RowGrouping {
  /** For each column that is counted in this pass. The cells of the second one follow those of the first one. */
  readonly cells: readonly KernelCells[];
  readonly colors: RowPainting;
  /** The numbers of rows that do not follow each other, see `RowSplitting`. A small table is enough for them. */
  readonly numbers?: Uint32Array;
  /** With only a few rows in all, a small table is enough. */
  readonly rowCount?: number;
  readonly rows: RowKernel;
}

/** Splits rows by their color into `PART_COUNT` parts, so that each part has all rows of its colors. */
export interface RowSplitting {
  readonly colors: RowPainting;
  /** Their values move along. */
  readonly moved: readonly KernelNumbers[];
  readonly rows: RowKernel;
}

/** Gives each row the place of its color in `palette`, in 8 bits, and counts the rows whose color is not there. */
export interface RowEncoding {
  readonly encoded: RowPainting;
  /** At most 256 different colors. */
  readonly palette: Uint32Array;
}

/** Counts how often each number of a column of 8 or 16 bits occurs, from the smallest number of its type on. */
export interface NumberCounting {
  readonly counted: Int8Array | Int16Array | Uint8Array | Uint16Array;
  readonly rows: RowKernel;
}

/** Counts rows by a number that a painting gives them, and finds the first and the last ones. */
export interface PlaceCounting {
  /** Their numbers have to be below `count`. */
  readonly places: RowPainting & { readonly count: number };
  readonly rows: RowKernel;
}

/** The first rows of a place that a count finds. */
export const PLACE_ROWS = 5;

/** Positions along a column: `(value - origin) * scale + offset`. */
export interface KernelSteps {
  readonly offset: number;
  readonly origin: number;
  readonly scale: number;
  readonly values: KernelNumbers;
}

/** The whole part of each position in 16 bits, from 0 to 65534, and 65535 for values that are not finite. */
export interface RowPacking {
  readonly steps: KernelSteps;
}

/** Finds the smallest and the largest value of each group of rows, see `PEAK_GROUPS`. */
export interface PeakSearch {
  readonly peaks: KernelNumbers;
  /** They need finite values. */
  readonly rows: RowKernel;
}

/** Whether no value of a block is smaller than the one before. */
export interface OrderCheck {
  readonly ascending: KernelNumbers;
}

/** Rows of the smallest groups with peaks of their own. */
export const PEAK_ROWS = 128;
/** What a block writes: the rows of the smallest and the largest value of each group, first of `PEAK_ROWS` rows, then of four times as many. */
export const PEAK_WORDS = 1024;

/** The entry of a line of a table is the whole part of a position from `low` to `high`, otherwise two below, `above`, or one for no value. */
export interface KernelEntries extends KernelSteps {
  readonly above: number;
  readonly high: number;
  readonly low: number;
}

/** Counts rows by their entries from two columns, see `countLines` in `lineTables.ts`. */
export interface LineCounting {
  readonly a: KernelEntries;
  readonly b: KernelEntries;
  /** Adds the parts of a color instead of one. Each part loses `shift` bits beyond the 16 of its weight. */
  readonly colors?: { readonly shift: number; readonly values: RowPainting | Uint32Array };
  readonly rows: RowKernel;
  /** Length of one line of the table. */
  readonly width: number;
}

/** The parts that rows belong to. Each code is below `count`. */
export interface KernelParts {
  readonly codes?: Uint8Array | Uint16Array | Uint32Array;
  readonly count: number;
  /** The rows of each part follow each other, which allows any number of parts. */
  readonly isGrouped?: boolean;
}

/** Values that a block has to know about others, see `RowSubtraction`. */
export const getKnownParts = ({ count, isGrouped }: KernelParts): number => isGrouped ? 1 : count;

/**
 * Subtracts the value of the marked row before each one, or with `isForward` its own from the one after it. Both belong to the same part.
 * Without `known`, it only finds the last or first value of each part in a block: these values, and then the number of each part from one on, or zero without a value.
 */
export interface RowSubtraction {
  readonly difference: BigInt64Array | NumberKernel;
  readonly isForward: boolean;
  /** For a row without another one, or without a value. */
  readonly missing: number;
  readonly parts: KernelParts;
  readonly rows: RowKernel;
  /** The same numbers for what is before each block, or after it. */
  readonly known?: Float64Array;
}

/** Finds rows with a line that passes within `radius` of a point. All lengths are pixels, and heights start at the lower edge of the canvas. */
export interface LineSearch {
  /** Two or three axes that lie next to each other, with their visible values. */
  readonly axes: readonly {
    /** Whether all values outside of the axis lie on the two lines for them. */
    readonly isZoomed: boolean;
    readonly max: number;
    readonly min: number;
    readonly values: KernelNumbers;
  }[];
  readonly height: number;
  readonly radius: number;
  readonly rows: RowKernel;
  /** Between two axes. */
  readonly width: number;
  /** How far the point is right of each axis but the last one. */
  readonly x: readonly number[];
  /** The height of the point as a share of the canvas. */
  readonly y: number;
}

export type BlockKernel =
  | FormPainting | KindCounting | LineCounting | LineSearch | NumberCounting | OrderCheck | PeakSearch | PlaceCounting | RowCounting | RowGrouping | RowKernel
  | RowEncoding | RowPacking | RowPainting | RowSplitting | RowSubtraction | RowSummary | RowWriting;

const OP_BYTES = 32;
const SLOT_COUNT = 16;
const MAX_DEPTH = 16;
const MAX_MEASURED = 20;
const MAX_NUMBERS = 8;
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
const NUMBERS_OF = 19;
const NUMBER = 20;
const STEP = 21;
const PICK = 22;
const COMPARE = 23;
const BETWEEN = 24;
const KEEP = 25;
const TO_CODES = 26;
const PAINT_CELLS = 27;
const TALLY = 28;
const ADD_CELLS = 29;
const COUNT_PLACES = 30;
const KEEP_PLACES = 31;
/** In the order of `numbers.rs`. */
export const UNARY_STEPS = ['abs', 'ceil', 'floor', 'negate', 'round', 'sqrt', 'log', 'log10', 'exp'] as const;
export const BINARY_STEPS = ['add', 'subtract', 'multiply', 'divide', 'max', 'min', 'power', 'modulo', 'coalesce'] as const;
/** One for less, two for equal, four for greater. */
const COMPARISONS = { eq: 2, lt: 1, lte: 3, ne: 5 } as const;
const FIND_PEAKS = 32;
const CHECK_ORDER = 33;
const HOLD = 34;
const FADE = 35;
const PACK_FORMS = 36;
const PAINT_NUMBERS = 37;
const LOOK_UP = 38;
const FIND_ENDS = 39;
const BITS_OF = 42;
const TO_EPOCHS = 43;
const ELAPSE = 44;
const SUBTRACT_ROWS = 45;
const SUMMARIZE = 48;
const COUNT_KINDS = 49;
const COUNT_NUMBERS = 46;
const GROUP = 47;
const PACK = 40;
const COUNT_LINES = 41;
const KEEP_NEAR = 50;
const SAVE = 51;
const RECALL = 52;
const ENCODE = 53;
const KEEP_LATEST = 54;
const KEEP_ROWS = 55;
const SPLIT_ROWS = 90;
const MOVE_VALUES = 91;
/** Where a table of counts is, from the start of its program. */
export const TABLE_AT = 2 ** 20;
/** Behind the sums of colored lines is room for smaller ones, as in `lines.rs`. */
export const getTableBytes = (length: number, isColored: boolean): number => length * (isColored ? 6 : 4);

const STEPS_BYTES = 48;
export const TYPES = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array] as const;
const U32 = 4;
const F32 = 6;
const POLYGON_BYTES = 88;
const CELLS_BYTES = 56;
/** Where a tally and a count of places have their counts. */
const TALLY_BYTES = 80;
const PLACES_BYTES = 16;
const GROUPS_BYTES = 80;
/** A group of rows with the same color in a cell: the first value in 64 bits, the color, the cell, the count and the first row. */
export const GROUP_BYTES = 24;
/** A table for one column, with two to the power of this many places, stays in the caches of most processors. */
const GROUP_BITS = 17;
/** The same for the rows of a part, which have few colors. */
const PART_GROUP_BITS = 14;
/** So many of them are grouped at once, for which there has to be room in the table. */
export const PART_ROWS = 8192;
/** As in `groups.rs`. */
export const PART_COUNT = 128;
/** Starts that one place of a guide can have. Each of them costs a step for every row. */
const MAX_CELL_STEPS = 32;
const MAX_GUIDE = 4096;
/** How far from a whole number the position of a start can be. */
const MAX_MARGIN = 0.25;
/** Tables that rows without classes are counted in, in turns. */
export const TALLY_TABLES = 4;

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
  /** How many values each block has instead, whatever its number of rows is. */
  readonly blockLength?: number;
  readonly values: KernelColumn;
}

export interface KernelProgram {
  /** The steps and their tables. */
  readonly bytes: Uint8Array;
  readonly columns: readonly ProgramColumn[];
  /** Whether blocks go from the last to the first, and change the tables on their way. */
  readonly isBackward: boolean;
  readonly opCount: number;
  /** Numbers next to the marked rows of each block: the counted rows, and three for each measured column. */
  readonly foundCount: number;
  /** Steps that the zones of a column can decide. `at` is the byte that says so. */
  readonly zoned: readonly { readonly at: number; readonly step: ZonedStep }[];
  /** The counts of a `RowCounting` or `PlaceCounting`, in bytes from its first step. */
  readonly tally?: { readonly end: number; readonly start: number };
  /** Counts colored lines, which need room for a second table and `finish_lines` in the end. */
  readonly isColored: boolean;
  /** The same for a `RowGrouping`. */
  readonly groups?: GroupTable;
  /** The same for a `RowSplitting`. */
  readonly parts?: PartTable;
}

/** Where a table of groups is, and where they go when it is full. */
export interface GroupTable {
  /** What the kernel knows about the table. */
  readonly at: number;
  readonly cellCount: number;
  readonly end: number;
  /** With more groups, the table has no room for those of another block. */
  readonly limit: number;
  /** The slots before it are empty in the beginning. */
  readonly list: number;
  readonly out: number;
  /** Where the groups of each cell start. */
  readonly starts: number;
}

function planGroups(at: number, grouping: RowGrouping): GroupTable {
  const { cells, numbers, rowCount = Infinity } = grouping;
  const size = 2 ** getGroupBits(grouping);
  const cellCount = cells.reduce((sum, { starts }) => sum + starts.length, 0);
  const groupsPerBlock = Math.min(rowCount, numbers ? PART_ROWS : KERNEL_ROWS) * cells.length;
  const listLength = size / 4 * 3;
  // Behind the slots is the number of groups, and then their list, whose first place stays free.
  const out = TABLE_AT + size * 4 + 16 + (listLength + 1) * GROUP_BYTES;
  const starts = out + listLength * GROUP_BYTES;
  return { at, cellCount, end: starts + (cellCount + 2) * 4, limit: listLength - groupsPerBlock, list: TABLE_AT + size * 4 + 16, out, starts };
}

/** Where the rows of a block are, one part after the other: their colors, their numbers and the values of each column. */
export interface PartTable {
  readonly end: number;
  readonly streams: readonly { readonly at: number; readonly type: number }[];
}

function planParts({ moved }: RowSplitting): PartTable {
  // Before them is where each part starts.
  let end = TABLE_AT + (PART_COUNT + 2) * 4;
  const streams = [U32, U32, ...moved.map(typeOf)].map((type) => {
    const at = end;
    end += KERNEL_ROWS * TYPES[type]!.BYTES_PER_ELEMENT;
    return { at, type };
  });
  return { end, streams };
}

const getGroupBits = ({ cells: { length }, numbers, rowCount = Infinity }: RowGrouping): number =>
  Math.min((numbers ? PART_GROUP_BITS : GROUP_BITS) + Math.ceil(Math.log2(length)), Math.ceil(Math.log2(rowCount * length / 3 * 4 + 1)));

type ZonedStep = Pick<Extract<RowKernel, { readonly op: 'range' }>, 'max' | 'min'> & { readonly zones: KernelZones };

/** The number of a type, as in `values.rs`. Negative for one that no kernel reads, such as a `Float16Array`, an array of another window or a proxy. */
export const typeOf = (values: unknown): number =>
  !ArrayBuffer.isView(values) ? -1 : values instanceof Uint8ClampedArray ? 0 : TYPES.findIndex((type) => values instanceof type);

const toBytes = (values: ArrayBufferView): Uint8Array => new Uint8Array(values.buffer, values.byteOffset, values.byteLength);

const isIn = <T extends string>(names: readonly T[], op: string): op is T => (names as readonly string[]).includes(op);

/** Null for more columns or levels than a program can have, for cells that are too close to each other, or for an array that no kernel reads. */
export function compile(kernel: BlockKernel, base: number): KernelProgram | null {
  if ('moved' in kernel && kernel.moved.some((values) => typeOf(values) < 0)) return null;
  const shared = new SharedNumbers();
  const program = translate(kernel, base, shared);
  // Only the whole program tells what it calculates several times, and how many places its stack leaves for that.
  return program !== null && shared.plan(MAX_NUMBERS) ? translate(kernel, base, shared) : program;
}

function translate(kernel: BlockKernel, base: number, shared: SharedNumbers): KernelProgram | null {
  const columns: ProgramColumn[] = [];
  let measureCount = 0;
  let depth = 0;
  let deepest = 0;
  let numberDepth = 0;
  let isPossible = true;
  const slot = (values: KernelColumn, shift = 0): number => {
    isPossible &&= typeOf(values) >= 0;
    const known = columns.findIndex((column) => column.values === values && column.shift === shift);
    return known >= 0 ? known : columns.push({ shift, values }) - 1;
  };
  const push = (step: Step): Step[] => {
    depth += 1;
    deepest = Math.max(deepest, depth);
    return [step];
  };
  const pushNumber = () => {
    numberDepth += 1;
    shared.reach(numberDepth);
  };
  const calculate = (node: NumberKernel): Step[] => {
    const place = shared.recall(node);
    if (place !== null) {
      pushNumber();
      return [{ a: place, code: RECALL }];
    }
    const steps = calculateNew(node);
    const kept = shared.keep(node);
    return kept === null ? steps : [...steps, { a: kept, code: SAVE }];
  };
  const calculateNew = (node: NumberKernel): Step[] => {
    if (node.op === 'column' || node.op === 'number') {
      pushNumber();
      return [node.op === 'number' ? { code: NUMBER, min: node.value } : { a: slot(node.values), b: typeOf(node.values), code: NUMBERS_OF }];
    }
    if (node.op === 'pick') {
      const steps = [...calculate(node.otherwise), ...write(node.rows), ...calculate(node.number), { code: PICK }];
      depth -= 1;
      numberDepth -= 1;
      return steps;
    }
    if (node.op === 'lookup') return [...calculate(node.number), { a: node.table.length, code: LOOK_UP, table: toBytes(node.table) }];
    if (node.op === 'epoch') return [...calculate(node.number), { code: TO_EPOCHS, min: node.origin }];
    if (node.op === 'elapsed') {
      const isWhole = node.times.map((time) => 'epochs' in time);
      const [from, to] = node.times.map((time) => 'epochs' in time ? 0n : time.origin) as [bigint, bigint];
      const steps = [node.times[1], node.times[0]].flatMap((time) => {
        if ('number' in time) return calculate(time.number);
        pushNumber();
        return [{ a: slot(time.epochs), code: BITS_OF }];
      });
      numberDepth -= 1;
      return [...steps, { a: Number(isWhole[1]), b: Number(isWhole[0]), code: ELAPSE, min: to - from }];
    }
    if (isIn(UNARY_STEPS, node.op)) {
      return [...calculate((node as { readonly number: NumberKernel }).number), { a: UNARY_STEPS.indexOf(node.op), code: STEP }];
    }
    const { numbers: [first, second], op } = node as Extract<NumberKernel, { readonly numbers: unknown }>;
    const a = UNARY_STEPS.length + BINARY_STEPS.indexOf(op);
    if (second.op === 'number') return [...calculate(first), { a, code: STEP, min: second.value }];
    const steps = [...calculate(first), ...calculate(second), { a, b: 1, code: STEP }];
    numberDepth -= 1;
    return steps;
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
      case 'between': {
        const steps = [...calculate(node.number), ...push({ code: BETWEEN, max: node.max, min: node.min })];
        numberDepth -= 1;
        return steps;
      }
      case 'eq':
      case 'lt':
      case 'lte':
      case 'ne': {
        const steps = [...node.numbers.flatMap(calculate), ...push({ a: COMPARISONS[node.op], code: COMPARE })];
        numberDepth -= 2;
        return steps;
      }
      case 'measure': {
        const steps = write(node.arg);
        steps.push({ a: slot(node.values), b: typeOf(node.values), c: 1 + measureCount * 3, code: MEASURE });
        measureCount += 1;
        return steps;
      }
      case 'latest':
      case 'places': {
        const steps = write(node.arg);
        const last = shared.skip(() => [...paintAll(node.places), node.op === 'latest'
          ? { a: node.limit, code: KEEP_LATEST, table: node.counts } : { code: KEEP_PLACES, table: toBytes(node.marks) }]);
        return [...steps, { a: last.length, code: SKIP_NONE }, ...last];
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
        const first = write(node.args[0]!);
        const rest = shared.skip(() => node.args.slice(1).map((arg) => {
          const steps = write(arg);
          depth -= 1;
          return steps;
        }));
        // The rows of the first tests can already decide a whole block.
        return first.concat(rest.reduceRight<Step[]>((later, steps) => {
          const last = [...steps, { code: node.op === 'and' ? AND : OR }, ...later];
          return [{ a: last.length, code: node.op === 'and' ? SKIP_NONE : SKIP_ALL }, ...last];
        }, []));
      }
    }
  };
  const paint = (node: CellPaint | RowPaint): Step[] => {
    if (node.op === 'formula') {
      const rows = write(node.rows);
      const paintNumbers = () => [...calculate(node.number), { code: PAINT_NUMBERS, table: createRampTable(node.ramp) }];
      const isWhole = node.rows.op === 'all';
      const last = isWhole ? paintNumbers() : shared.skip(paintNumbers);
      depth -= 1;
      numberDepth -= 1;
      return [...rows, ...(isWhole ? [] : [{ a: last.length, b: 1, code: SKIP_NONE }]), ...last];
    }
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
      ? { ...values, code: PAINT_CODES, table: createPaletteTable(node.palette) } : { ...values, code: PAINT_RAMP, table: createRampTable(node.ramp) }];
  };
  const paintSteps = ({ base: first, paints }: PaintSteps, isRedFirst = false): Step[] => [
    typeof first === 'number' ? { a: first, code: FILL_PAINT } : { a: slot(first), code: COPY_PAINT },
    ...(isRedFirst ? [{ code: SWAP_PAINT }] : []),
    ...paints.flatMap(paint),
  ];
  const paintAll = ({ fade, isBaseRedFirst, isRedFirst, ...colors }: RowPainting): Step[] => [
    ...(fade?.known ? [...paintSteps(fade.known), { a: 1, code: HOLD }] : []),
    ...(fade ? [...paintSteps(fade), { a: 0, code: HOLD }] : []),
    ...paintSteps(colors, isBaseRedFirst),
    ...(fade ? [{ a: Number(fade.known !== undefined), code: FADE }] : []),
    ...(isRedFirst ? [{ code: SWAP_PAINT }] : []),
  ];
  const paintRows = ({ rows, ...painting }: RowPainting): Step[] => {
    const steps = rows === undefined ? [] : write(rows);
    const last = paintAll(painting);
    return rows === undefined ? last : [...steps, { a: last.length, code: SKIP_NONE }, ...last];
  };
  const packForms = ({ rotation, shape, size }: FormPainting): Step[] =>
    [...paintSteps(shape), { a: 0, code: HOLD }, ...paintSteps(rotation), { a: 1, code: HOLD }, ...paintSteps(size), { code: PACK_FORMS }];
  /** Rows for `forRows`. The steps after them can see a shorter block. */
  const writeRows = (rows: RowKernel): Step[] => {
    const steps = write(rows);
    shared.forget();
    return steps;
  };
  /** Steps that need nothing but the rows of the last mask. When a block has only a few of these, no other row gets a color. */
  const forRows = (rows: Step[], steps: Step[], keepsRows = true): Step[] => {
    const last = [...(keepsRows ? [{ code: KEEP_ROWS }] : []), ...steps];
    return [...rows, { a: last.length, code: SKIP_NONE }, ...last];
  };
  const tally = (counting: RowCounting): Step[] => {
    const { cells, classes, marked, rows } = counting;
    const table = createTallyTable(counting);
    isPossible &&= table !== null;
    const steps = [...(marked === undefined ? [] : write(marked)), ...writeRows(rows)];
    const codes = classes?.codes;
    if (table !== null) new Uint32Array(table.buffer, 68, 2).set(codes ? [typeOf(codes), slot(codes) + 1] : [U32, 0]);
    const paints = classes === undefined || codes ? [] : paintAll(classes);
    return forRows(steps, [...paints, {
      a: slot(cells.values), b: typeOf(cells.values), code: TALLY, max: Number(marked !== undefined), pointers: TALLY_POINTERS, table: table ?? undefined,
    }], paints.length > 1);
  };
  const group = (grouping: RowGrouping): Step[] => {
    const { cells, colors, numbers, rows } = grouping;
    const bits = getGroupBits(grouping);
    const listAt = base + TABLE_AT + 2 ** bits * 4 + 16;
    const steps = writeRows(rows);
    const last = paintAll(colors);
    let firstCell = 0;
    for (const column of cells) {
      const table = createCellsTable(column, GROUPS_BYTES);
      isPossible &&= table !== null;
      if (table !== null) new Uint32Array(table.buffer, CELLS_BYTES, 5).set([base + TABLE_AT, listAt, listAt - 16, bits, firstCell]);
      last.push({
        a: slot(column.values), b: typeOf(column.values), code: GROUP, max: numbers === undefined ? 0 : slot(numbers) + 1, pointers: CELLS_POINTERS, table: table ?? undefined,
      });
      firstCell += column.starts.length;
    }
    return forRows(steps, last);
  };
  const splitRows = (splitting: RowSplitting): Step[] => {
    const { colors, moved, rows } = splitting;
    const steps = writeRows(rows);
    const { streams } = planParts(splitting);
    return forRows(steps, [...paintAll(colors), { c: base + TABLE_AT, code: SPLIT_ROWS }, ...moved.map((values, index) =>
      ({ a: slot(values), b: values.BYTES_PER_ELEMENT, c: base + streams[index + 2]!.at, code: MOVE_VALUES }))]);
  };
  const countPlaces = ({ places, rows }: PlaceCounting): Step[] => {
    const table = new Uint8Array(PLACES_BYTES + planPlaces(places.count).end);
    const { firstRows, lastRows } = planPlaces(places.count);
    new Uint32Array(table.buffer).set([0, firstRows, lastRows].map((at) => PLACES_BYTES + at));
    return forRows(writeRows(rows), [...paintAll(places), { code: COUNT_PLACES, pointers: [0, 4, 8], table }]);
  };
  const writeNumbers = ({ codes, number, rows }: RowWriting): Step[] => [
    ...calculate(number), ...write(rows), { code: KEEP },
    ...(codes ? [{ a: typeOf(new codes()), code: TO_CODES }] : []),
  ];
  const countLines = ({ a, b, colors, rows, width }: LineCounting): Step[] => {
    const table = new Uint8Array(STEPS_BYTES * 2 + 24);
    writeSteps(table, 0, a);
    writeSteps(table, STEPS_BYTES, b);
    const marks = writeRows(rows);
    const { shift = 0, values = null } = colors ?? {};
    const paints = values === null || values instanceof Uint32Array ? [] : paintAll(values);
    new Uint32Array(table.buffer, STEPS_BYTES * 2).set([
      width, base + TABLE_AT, ...(values === null ? [0, 0] : values instanceof Uint32Array ? [1, slot(values)] : [2, 0]), shift,
    ]);
    return [...forRows(marks, paints, paints.length > 1), { a: slot(a.values), b: slot(b.values), code: COUNT_LINES, table }];
  };
  const countNumbers = ({ counted, rows }: NumberCounting): Step[] =>
    [...write(rows), { a: slot(counted), b: typeOf(counted), c: base + TABLE_AT, code: COUNT_NUMBERS }];
  const pack = ({ steps }: RowPacking): Step[] => {
    const table = new Uint8Array(STEPS_BYTES);
    writeSteps(table, 0, { ...steps, above: 0, high: 0, low: 0 });
    return [{ a: slot(steps.values), code: PACK, table }];
  };
  const subtractRows = ({ difference, isForward, known, missing, parts, rows }: RowSubtraction): Step[] => {
    const { codes, count, isGrouped = false } = parts;
    const table = new Uint8Array(32);
    const isWhole = difference instanceof BigInt64Array;
    new Float64Array(table.buffer).set([missing]);
    new Uint32Array(table.buffer, 8).set([count, codes?.BYTES_PER_ELEMENT ?? 0, Number(isForward), Number(isWhole), Number(isGrouped)]);
    const values = isWhole ? [{ a: slot(difference), code: BITS_OF }] : calculate(difference);
    const steps = [...write(rows), ...values];
    const a = codes === undefined ? 0 : slot(codes);
    if (known === undefined) return [...steps, { a, code: FIND_ENDS, table }];
    return [...steps, { a, b: columns.push({ blockLength: getKnownParts(parts) * 2, shift: 0, values: known }) - 1, code: SUBTRACT_ROWS, table }];
  };
  const encode = ({ encoded, palette }: RowEncoding): Step[] => [...paintAll(encoded), { code: ENCODE, table: createCodesTable(palette) }];
  const countKinds = ({ codes, kindCount, kinds }: KindCounting): Step[] => {
    const table = new Uint8Array(codes instanceof Uint8Array ? 1 << 8 : 1 << 16).fill(kindCount);
    table.set(kinds);
    return [{ a: slot(codes), b: codes.BYTES_PER_ELEMENT, code: COUNT_KINDS, max: kindCount, table }];
  };
  const findLines = ({ axes, height, radius, rows, width, x, y }: LineSearch): Step[] => {
    const table = new Uint8Array(3 * 32 + 56);
    axes.forEach(({ isZoomed, max, min, values }, index) => {
      new Float64Array(table.buffer, index * 32).set([min, max]);
      new Uint32Array(table.buffer, index * 32 + 16).set([slot(values), typeOf(values), Number(isZoomed)]);
    });
    new Float64Array(table.buffer, 3 * 32).set([x[0]!, x[1] ?? 0, y, width, height, radius]);
    new Uint32Array(table.buffer, 3 * 32 + 48).set([axes.length]);
    measureCount = 1;
    return [...write(rows), { code: KEEP_NEAR, table }];
  };
  const findPeaks = ({ peaks, rows }: PeakSearch): Step[] => [...write(rows), { a: slot(peaks), b: typeOf(peaks), code: FIND_PEAKS }];
  const steps = 'op' in kernel ? write(kernel) : 'difference' in kernel ? subtractRows(kernel) : 'peaks' in kernel ? findPeaks(kernel) :
    'summary' in kernel ? [...calculate(kernel.summary), { code: SUMMARIZE }] : 'kinds' in kernel ? countKinds(kernel) : 'encoded' in kernel ? encode(kernel) :
    'ascending' in kernel ? [{ a: slot(kernel.ascending), b: typeOf(kernel.ascending), code: CHECK_ORDER }] :
    'cells' in kernel ? 'colors' in kernel ? group(kernel) : tally(kernel) : 'moved' in kernel ? splitRows(kernel) :
    'places' in kernel ? countPlaces(kernel) : 'number' in kernel ? writeNumbers(kernel) :
    'paints' in kernel ? paintRows(kernel) : 'axes' in kernel ? findLines(kernel) : 'rotation' in kernel ? packForms(kernel) : 'steps' in kernel ? pack(kernel) :
    'counted' in kernel ? countNumbers(kernel) : countLines(kernel);
  if (!isPossible || columns.length > SLOT_COUNT || deepest > MAX_DEPTH || shared.deepest > MAX_NUMBERS || measureCount > MAX_MEASURED) return null;

  // Tables follow the steps, each at a multiple of 16 bytes.
  let size = steps.length * OP_BYTES;
  const tables = steps.map(({ table }) => {
    const at = size;
    size += Math.ceil((table?.byteLength ?? 0) / 16) * 16;
    return at;
  });
  const isGrouping = 'cells' in kernel && 'colors' in kernel;
  if (('width' in kernel || 'counted' in kernel || 'moved' in kernel || isGrouping) && size > TABLE_AT) return null;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  const zoned: KernelProgram['zoned'][number][] = [];
  steps.forEach(({ a = 0, b = 0, c = 0, code, max = 0, min = 0, pointers = [], table, zones }, index) => {
    const at = index * OP_BYTES;
    view.setUint32(at, code, true);
    view.setUint32(at + 4, a, true);
    view.setUint32(at + 8, b, true);
    view.setUint32(at + 12, table === undefined ? c : base + tables[index]!, true);
    isPossible &&= [min, max].every((bound) => typeof bound !== 'bigint' || BigInt.asIntN(64, bound) === bound);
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
  if (!isPossible) return null;
  const tallyAt = tables.at(-1)!;
  return {
    bytes, columns, foundCount: 1 + measureCount * 3,
    groups: isGrouping ? planGroups(tables.at(-1)!, kernel) : undefined, isBackward: steps.some(({ code }) => code === KEEP_LATEST),
    isColored: 'width' in kernel && 'colors' in kernel && kernel.colors !== undefined, opCount: steps.length,
    parts: 'moved' in kernel ? planParts(kernel) : undefined,
    tally: 'cells' in kernel && !isGrouping
      ? { end: tallyAt + TALLY_BYTES + planTally(kernel).end, start: tallyAt + TALLY_BYTES }
      : 'rows' in kernel && 'places' in kernel
        ? { end: tallyAt + PLACES_BYTES + planPlaces(kernel.places.count).end, start: tallyAt + PLACES_BYTES }
        : undefined,
    zoned,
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

/** Open addressing, as in `paint.rs`: the colors of all places, and then one more than the code of each of them. */
function createCodesTable(palette: Uint32Array): Uint8Array {
  const slots = 1024;
  const table = new Uint32Array(slots * 2);
  palette.forEach((color, code) => {
    let slot = Math.imul(color, 0x9e37_79b1) >>> 15 & slots - 1;
    while (table[slots + slot] !== 0) slot = slot + 1 & slots - 1;
    table[slot] = color;
    table[slots + slot] = code + 1;
  });
  return toBytes(table);
}

function writeSteps(table: Uint8Array, at: number, { above, high, low, offset, origin, scale, values }: KernelEntries): void {
  new Float64Array(table.buffer, at, 5).set([origin, scale, offset, low, high]);
  new Uint32Array(table.buffer, at + 40, 2).set([above, typeOf(values)]);
}

/** The kernel reads the first 16 results at once. */
function createPaletteTable(palette: Uint32Array): Uint8Array {
  if (palette.length >= 16) return toBytes(palette);
  const table = new Uint32Array(16);
  table.set(palette);
  return toBytes(table);
}

function createRampTable({ isClamped, span, start, to }: KernelRamp): Uint8Array {
  const isColor = 'colors' in to;
  const [first, last] = isColor
    ? to.colors.map((color) => [24, 16, 8, 0].map((shift) => color >>> shift & 255)) as [number[], number[]]
    : to.numbers.map((value) => [value, 0, 0, 0]) as [number[], number[]];
  return toBytes(Float64Array.of(
    start, span, Number(isClamped), ...first, ...last.map((value, part) => value - first[part]!),
    isColor ? 0 : to.min, isColor ? 0 : to.max, isColor ? 0 : to.isWhole ? 2 : 1,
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
  const isPrecise = isTooFine(minX, cellWidth) || isTooFine(minY, cellHeight);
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
  if (type < 0) return null;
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
    // Starts can be too close for a finite 32-bit float.
    const [low, scale] = [round((inner[0] ?? 0) - step * 2), round(type === F32 ? Math.min(1 / step, 2 ** 127) : 1 / step)];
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

const TALLY_POINTERS = [...CELLS_POINTERS, 56, 64];
/** Each class of a cell has its smallest value in 64 bits, its count and its first row. */
export const PLACE_BYTES = 16;

/** Where the marked rows of each cell are, in bytes from the first count. */
export function planTally({ cells, classes }: RowCounting): Record<'end' | 'marked', number> {
  const cellCount = cells.starts.length;
  const marked = cellCount * (classes ? classes.count * PLACE_BYTES : TALLY_TABLES * 4);
  return { end: marked + cellCount * 4, marked };
}

/** The same for a `PlaceCounting`, whose counts come first. */
export const planPlaces = (count: number): Record<'end' | 'firstRows' | 'lastRows', number> =>
  ({ end: count * (2 + PLACE_ROWS) * 4, firstRows: count * 8, lastRows: count * 4 });

/** Starts with the counts, whose places do not depend on the cells. */
function createTallyTable(counting: RowCounting): Uint8Array | null {
  const { end, marked } = planTally(counting);
  const bytes = createCellsTable(counting.cells, TALLY_BYTES + end);
  if (bytes === null) return null;
  new Uint32Array(bytes.buffer, 56, 3).set([TALLY_BYTES, counting.classes?.count ?? 0, TALLY_BYTES + marked]);
  return bytes;
}

/** Where the results go. The first block starts at `at`. */
export interface BlockOutput {
  readonly at: number;
  readonly out: Float64Array | Uint8Array | Uint16Array | Uint32Array;
  /** What to copy. Marks have one word for 32 rows. */
  readonly place: 'mask' | 'numbers' | 'painted';
  /** How many numbers each block writes, whatever its number of rows is. */
  readonly blockLength?: number;
  /** Each number goes to its own row then, counted from `at`. */
  readonly isScattered?: boolean;
}

/** Numbers that some rows write. */
export const getOutputLength = ({ blockLength, place }: BlockOutput, rows: number): number =>
  blockLength === undefined ? Math.ceil(rows / (place === 'mask' ? 32 : 1)) : Math.ceil(rows / KERNEL_ROWS) * blockLength;
