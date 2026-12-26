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
  /** Also finds the smallest and largest finite value in the rows of `arg`. */
  | { readonly op: 'measure'; readonly arg: RowKernel; readonly values: KernelNumbers };

/** Calculates a 64-bit float for each row. Numbers that are not finite stand for a missing value. */
export type NumberKernel =
  | { readonly op: 'column'; readonly values: KernelNumbers }
  | { readonly op: 'number'; readonly value: number }
  /** A missing value stays missing. */
  | { readonly op: typeof UNARY_STEPS[number]; readonly number: NumberKernel }
  /** Missing unless both values are there. Only `coalesce` takes the second one for a missing first one. */
  | { readonly op: typeof BINARY_STEPS[number]; readonly numbers: readonly [NumberKernel, NumberKernel] }
  /** `number` in the rows, and `otherwise` in all others. */
  | { readonly op: 'pick'; readonly number: NumberKernel; readonly otherwise: NumberKernel; readonly rows: RowKernel };

/** Writes a number for each row. */
export interface RowWriting {
  readonly number: NumberKernel;
  /** All others get NaN. */
  readonly rows: RowKernel;
  /** The numbers become integers of this type, and `count` tells how many of them stay the same. */
  readonly codes?: typeof Uint8Array | typeof Uint16Array;
}

/** Gives each marked row 32 bits: a color as in 0xRRGGBBAA, or the bits of a 32-bit float. */
export type RowPaint =
  | { readonly op: 'constant'; readonly rows: RowKernel; readonly value: number }
  /** `palette` has the bits for each code. */
  | { readonly op: 'codes'; readonly palette: Uint32Array; readonly rows: RowKernel; readonly values: Uint8Array | Uint16Array }
  /** All rows without a finite value stay as they are. */
  | { readonly op: 'ramp'; readonly ramp: KernelRamp; readonly rows: RowKernel; readonly values: KernelNumbers };

/** Values from `start` to `start + span` go from the first to the last color, or from the first to the last number. */
export interface KernelRamp {
  readonly isClamped: boolean;
  readonly span: number;
  readonly start: number;
  readonly to:
    | { readonly colors: readonly [first: number, last: number] }
    | { readonly max: number; readonly min: number; readonly numbers: readonly [first: number, last: number] };
}

/** Later paints win over earlier ones, and over `base`. */
export interface RowPainting {
  /** For all rows, or the bits of each row. */
  readonly base: Uint32Array | number;
  /** Whether the first byte of the result is red, as in the arrays of an image. */
  readonly isRedFirst?: boolean;
  readonly paints: readonly RowPaint[];
}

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
/** In the order of `numbers.rs`. */
export const UNARY_STEPS = ['abs', 'ceil', 'floor', 'negate', 'round', 'sqrt'] as const;
export const BINARY_STEPS = ['add', 'subtract', 'multiply', 'divide', 'max', 'min', 'coalesce'] as const;
/** One for less, two for equal, four for greater. */
const COMPARISONS = { eq: 2, lt: 1, lte: 3, ne: 5 } as const;
const PACK = 40;
const COUNT_LINES = 41;
/** Where a table of lines is, counted from the start of its program. */
export const LINE_TABLE_AT = 2 ** 20;
const STEPS_BYTES = 48;
export const TYPES = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array, BigInt64Array] as const;
const POLYGON_BYTES = 88;

interface Step {
  readonly code: number;
  readonly a?: number;
  readonly b?: number;
  readonly c?: number;
  /** Data that `c` points to. */
  readonly table?: Uint8Array;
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
}

type ZonedStep = Pick<Extract<RowKernel, { readonly op: 'range' }>, 'max' | 'min'> & { readonly zones: KernelZones };

/** The number of a type, as in `values.rs`. */
export const typeOf = (values: KernelColumn): number =>
  values instanceof Uint8ClampedArray ? 0 : TYPES.findIndex((type) => values instanceof type);

const toBytes = (values: ArrayBufferView): Uint8Array => new Uint8Array(values.buffer, values.byteOffset, values.byteLength);

const isIn = <T extends string>(names: readonly T[], op: string): op is T => (names as readonly string[]).includes(op);

/** Null for more columns or levels than a program can have. */
export function compile(kernel: LineCounting | RowKernel | RowPacking | RowPainting | RowWriting, base: number): KernelProgram | null {
  const columns: ProgramColumn[] = [];
  let measureCount = 0;
  let depth = 0;
  let deepest = 0;
  let numberDepth = 0;
  let deepestNumber = 0;
  const slot = (values: KernelColumn, shift = 0): number => {
    const known = columns.findIndex((column) => column.values === values && column.shift === shift);
    return known >= 0 ? known : columns.push({ shift, values }) - 1;
  };
  const push = (step: Step): Step[] => {
    depth += 1;
    deepest = Math.max(deepest, depth);
    return [step];
  };
  const calculate = (node: NumberKernel): Step[] => {
    if (node.op === 'column' || node.op === 'number') {
      numberDepth += 1;
      deepestNumber = Math.max(deepestNumber, numberDepth);
      return [node.op === 'number' ? { code: NUMBER, min: node.value } : { a: slot(node.values), b: typeOf(node.values), code: NUMBERS_OF }];
    }
    if (node.op === 'pick') {
      const steps = [...calculate(node.otherwise), ...write(node.rows), ...calculate(node.number), { code: PICK }];
      depth -= 1;
      numberDepth -= 1;
      return steps;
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
      case 'polygon': return [
        ...write(node.arg),
        { a: slot(node.x), b: slot(node.y), code: POLYGON, table: createPolygonTable(node.polygon, typeOf(node.x), typeOf(node.y)) },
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
  const paint = (node: RowPaint): Step[] => {
    const rows = node.op === 'ramp'
      ? write({ args: [node.rows, { max: Number.MAX_VALUE, min: -Number.MAX_VALUE, op: 'range', values: node.values }], op: 'and' })
      : write(node.rows);
    depth -= 1;
    if (node.op === 'constant') return [...rows, { a: node.value, code: PAINT }];
    const values = { a: slot(node.values), b: typeOf(node.values) };
    return [...rows, node.op === 'codes'
      ? { ...values, code: PAINT_CODES, table: toBytes(node.palette) } : { ...values, code: PAINT_RAMP, table: createRampTable(node.ramp) }];
  };
  const paintAll = ({ base: first, isRedFirst, paints }: RowPainting): Step[] => [
    typeof first === 'number' ? { a: first, code: FILL_PAINT } : { a: slot(first), code: COPY_PAINT },
    ...paints.flatMap(paint),
    ...(isRedFirst ? [{ code: SWAP_PAINT }] : []),
  ];
  const writeNumbers = ({ codes, number, rows }: RowWriting): Step[] => [
    ...calculate(number), ...write(rows), { code: KEEP },
    ...(codes ? [{ a: typeOf(new codes()), code: TO_CODES }] : []),
  ];
  const countLines = ({ a, b, colors, rows, width }: LineCounting): Step[] => {
    const table = new Uint8Array(STEPS_BYTES * 2 + 24);
    writeSteps(table, 0, a);
    writeSteps(table, STEPS_BYTES, b);
    const marks = write(rows);
    const { shift = 0, values = null } = colors ?? {};
    const paints = values === null || values instanceof Uint32Array ? [] : paintAll(values);
    new Uint32Array(table.buffer, STEPS_BYTES * 2).set([
      width, base + LINE_TABLE_AT, ...(values === null ? [0, 0] : values instanceof Uint32Array ? [1, slot(values)] : [2, 0]), shift,
    ]);
    return [...marks, { a: paints.length, code: SKIP_NONE }, ...paints, { a: slot(a.values), b: slot(b.values), code: COUNT_LINES, table }];
  };
  const pack = ({ steps }: RowPacking): Step[] => {
    const table = new Uint8Array(STEPS_BYTES);
    writeSteps(table, 0, { ...steps, above: 0, high: 0, low: 0 });
    return [{ a: slot(steps.values), code: PACK, table }];
  };
  const steps = 'op' in kernel ? write(kernel) : 'number' in kernel ? writeNumbers(kernel) : 'paints' in kernel ? paintAll(kernel) :
    'steps' in kernel ? pack(kernel) : countLines(kernel);
  if (columns.length > SLOT_COUNT || deepest > MAX_DEPTH || deepestNumber > MAX_NUMBERS || measureCount > MAX_MEASURED) return null;

  // Tables follow the steps, each at a multiple of 16 bytes.
  let size = steps.length * OP_BYTES;
  const tables = steps.map(({ table }) => {
    const at = size;
    size += Math.ceil((table?.byteLength ?? 0) / 16) * 16;
    return at;
  });
  if ('width' in kernel && size > LINE_TABLE_AT) return null;
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  const zoned: KernelProgram['zoned'][number][] = [];
  steps.forEach(({ a = 0, b = 0, c = 0, code, max = 0, min = 0, table, zones }, index) => {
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
      bytes.set(table, tables[index]);
      if (code === POLYGON) movePolygonTable(view, tables[index]!, base);
    }
    if (zones !== undefined) zoned.push({ at: base + at + 12, step: { max: max as number, min: min as number, zones } });
  });
  return { bytes, columns, foundCount: 1 + measureCount * 3, opCount: steps.length, zoned };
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

function writeSteps(table: Uint8Array, at: number, { above, high, low, offset, origin, scale, values }: KernelEntries): void {
  new Float64Array(table.buffer, at, 5).set([origin, scale, offset, low, high]);
  new Uint32Array(table.buffer, at + 40, 2).set([above, typeOf(values)]);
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
  const isPrecise = isTooFine(minX, cellWidth) || isTooFine(minY, cellHeight);
  [cellsAt, Math.log2(size), startsAt, sidesAt, xType, yType, Number(isPrecise), Number(outline.startsAtLast)]
    .forEach((value, index) => { view.setUint32(48 + index * 4, value, true); });
  bytes.set(toBytes(outline.sides), sidesAt);
  bytes.set(toBytes(outline.starts), startsAt);
  bytes.set(cells, cellsAt);
  return bytes;
}

function movePolygonTable(view: DataView, table: number, base: number): void {
  for (const at of [48, 56, 60]) view.setUint32(table + at, view.getUint32(table + at, true) + base + table, true);
}
