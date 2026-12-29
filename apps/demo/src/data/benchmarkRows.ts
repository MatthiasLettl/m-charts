import { CHUNK_ROWS, type COLUMN_TYPES, cosine, RANDOM_STEP, randomAt, sine, splitRows, type ColumnType, type RowColumn, type RowMaker } from './rowMaker.ts';

const SEED = 1;
const ROW_STEP = Math.imul(3, RANDOM_STEP);
const FIRST_TIMESTAMP_NS = 1_717_200_000_000_000_000n;
/** Step of the encoded time. */
export const TIME_STEP_MS = 250;
/** Step of the encoded signal. */
export const SIGNAL_STEP = 0.0025;
/** The signal as a sensor counts it, for charts whose columns have no scale. */
export const SIGNAL_COUNTS = { max: 39_480, min: 10_920 } as const;
/** No signal lies outside, whatever the number of rows. */
export const SIGNAL_RANGE = { max: 98.7, min: 27.3 } as const;
export const MAX_POINT_SIZE = 24;

export type BenchmarkColumn = keyof typeof BENCHMARK_COLUMN_TYPES;
export const BENCHMARK_COLUMN_TYPES = {
  accepted: 'u8',
  /** One color per row as `rgba32`. */
  barColor: 'u32',
  /** In steps of `getCoarseTimeMs`, so that the time of any number of rows fits into two bytes. */
  coarseTime: 'u16',
  /** One color per row as `rgba8`, with the opacity of the row. */
  lineColor: 'u32',
  /** Twice the phase, and one more for accepted rows. It tells the color. */
  look: 'u8',
  phase: 'u8',
  /** Only rows of the second table have this value and the next. */
  secondaryDrift: 'f32',
  secondarySignal: 'f32',
  /** In steps of `SIGNAL_STEP`. */
  signalSteps: 'u16',
  signalValue: 'f32',
  /** What `packedStyles` of the scatter plot reads. */
  style: 'u32',
  /** 0 for the first table, 1 for the second. */
  table: 'u8',
  /** Since the first row. */
  timeMs: 'f64',
  /** Position between the first and the last row. */
  timeShare: 'f32',
  /** In steps of `TIME_STEP_MS`. */
  timeSteps: 'u32',
} as const satisfies Record<string, ColumnType>;

export interface BenchmarkRequest {
  readonly columns: readonly BenchmarkColumn[];
  readonly rows: number;
}
export type BenchmarkRows = { readonly [Key in BenchmarkColumn]?: InstanceType<(typeof COLUMN_TYPES)[(typeof BENCHMARK_COLUMN_TYPES)[Key]]> };

/** The time of the first row. */
export const TIME_ORIGIN_NS = FIRST_TIMESTAMP_NS + BigInt(Math.floor(randomAt(SEED, 2) * 40_000_000));

const BLOCK_ROWS = 24;
/** In each block a few rows lie on top of each other: rows 2 to 4, and rows 14 and 15. */
const ANCHORS = Uint8Array.from({ length: BLOCK_ROWS }, (_, row) => (row >= 2 && row < 5 ? 2 : row === 15 ? 14 : row));
const IS_STACKED = Uint8Array.from({ length: BLOCK_ROWS }, (_, row) => (row >= 2 && row < 5 || row === 14 || row === 15 ? 1 : 0));

/** Rows that lie on top of each other have the same time. */
export function getTimeSteps(row: number): number {
  const place = row % BLOCK_ROWS;
  return row - place + ANCHORS[place]!;
}

const getCoarseRows = (rows: number) => Math.max(1, Math.ceil(rows / 65_536));
/** One step of the coarse time. */
export const getCoarseTimeMs = (rows: number) => getCoarseRows(rows) * TIME_STEP_MS;

export const createRowId = (rows: number) => {
  const width = Math.max(6, String(Math.max(0, rows - 1)).length);
  return (row: number) => `sf-${String(row).padStart(width, '0')}`;
};

const IDLE = 0;
const RAMP = 1;
const STEADY = 2;
const COOLDOWN = 3;
const PHASE_COLORS = [0x64748b, 0x2563eb, 0x059669, 0x7c3aed];
const REJECTED_COLORS = [0xdc2626, 0xea580c];
/** By look, as `rgba32`. */
export const LOOK_COLORS = PHASE_COLORS.flatMap((color) => [REJECTED_COLORS[0]!, color]).map((color) => (color << 8 | 0xff) >>> 0);

/** Everything about the look of a row repeats after this many rows. */
const STYLE_ROWS = 360;
/** Style of each row of that cycle, for each phase and for rejected and accepted rows. */
const STYLES = Uint32Array.from({ length: STYLE_ROWS * 8 }, (_, index) => {
  const row = index >>> 3;
  const phase = index >>> 1 & 3;
  const isAccepted = (index & 1) === 1;
  const size = Math.min(6.5, 3.25 + row % 4 * 0.55 + (isAccepted ? 0 : 1.25));
  const opacity = Math.fround(Math.round(Math.min(0.94, 0.56 + row % 5 * 0.07 + (isAccepted ? 0 : 0.16)) * 100) / 100);
  return packStyle(getColor(row, phase, isAccepted), opacity, (row + phase + (isAccepted ? 0 : 2)) % 5, row * 13 % 360, size);
});
const BAR_COLORS = Uint32Array.from(STYLES, (_, index) => (getColor(index >>> 3, index >>> 1 & 3, (index & 1) === 1) << 8 | 0xff) >>> 0);
const LINE_COLORS = STYLES.map(toLineColor);

function getColor(row: number, phase: number, isAccepted: boolean): number {
  return isAccepted ? PHASE_COLORS[phase]! : REJECTED_COLORS[row % 2]!;
}

/** Four bytes: RGB565, 4 bits of opacity, 3 of shape, 6 of rotation and 3 of size. */
export function packStyle(color: number, opacity: number, shape: number, degrees: number, size: number): number {
  const channel = (shift: number, steps: number) => Math.round((color >>> shift & 255) / 255 * steps);
  const turn = (degrees / 360 + 0.5) % 1;
  return (channel(16, 31) | channel(8, 63) << 5 | channel(0, 31) << 11 | Math.round(opacity * 15) << 16 | shape << 20
    | Math.round(turn * 63) << 23 | Math.min(7, Math.max(0, Math.round(size - 1))) << 29) >>> 0;
}

/** The color of a packed style as `rgba8`. */
export function toLineColor(style: number): number {
  const channel = (shift: number, steps: number) => Math.round((style >>> shift & steps) / steps * 255);
  return (channel(0, 31) | channel(5, 63) << 8 | channel(11, 31) << 16 | (style >>> 16 & 15) * 17 << 24) >>> 0;
}

/**
 * Made-up measurements of a process, a row every quarter of a second. Each row takes three random numbers, so it does
 * not depend on the rows before it.
 */
export const benchmarkRowMaker: RowMaker<BenchmarkRequest, BenchmarkRows> = {
  countRows: ({ rows }) => rows,
  getColumns: ({ columns }) => Object.fromEntries(columns.map((key) => [key, BENCHMARK_COLUMN_TYPES[key]])),
  kind: 'benchmark',
  start({ rows }) {
    const starts = splitRows(rows);
    const steps = Math.max(1, rows - 1);
    const getPhase = (progress: number) => (progress < 0.18 ? IDLE : progress < 0.42 ? RAMP : progress < 0.82 ? STEADY : COOLDOWN);
    /** Up to five rows of a block share the values of one. */
    const isAcceptedAnchor = (row: number, phase: number) => {
      const code = (row * 17 + rows * 11) % (phase === STEADY ? 13 : 9);
      return phase === STEADY ? code !== 0 : code > 1;
    };
    // The first, the middle and the last row show the ends and the middle of every style.
    const special = rows < 3 ? [] : [[0, 0], [Math.floor((rows - 1) / 2), 0.5], [rows - 1, 1]] as const;
    const coarseRows = getCoarseRows(rows);
    const phases = new Uint8Array(CHUNK_ROWS);
    const accepted = new Uint8Array(CHUNK_ROWS);
    const paint = (column: RowColumn, table: Uint32Array, first: number, count: number) => {
      for (let index = 0, row = first % STYLE_ROWS; index < count; index += 1) {
        column[index] = table[row << 3 | phases[index]! << 1 | accepted[index]!]!;
        row = row === STYLE_ROWS - 1 ? 0 : row + 1;
      }
    };

    return {
      starts,
      fill(chunk, columns) {
        const first = starts[chunk]!;
        const count = starts[chunk + 1]! - first;
        const { coarseTime, look, signalSteps, signalValue, timeMs, timeShare, timeSteps } = columns;
        let random = SEED + Math.imul(first * 3, RANDOM_STEP) | 0;
        // The wave turns by the same angle from row to row.
        const angle = Math.PI * 18 / steps;
        const [turnSine, turnCosine] = [sine(angle), cosine(angle)];
        let [waveSine, waveCosine] = [sine(first * angle), cosine(first * angle)];
        for (let index = 0, place = first % BLOCK_ROWS; index < count; index += 1) {
          const row = first + index;
          const anchor = row - place + ANCHORS[place]!;
          const progress = row / steps;
          let phase = getPhase(progress);
          let isAccepted: boolean;
          let value: number;
          if (IS_STACKED[place] === 1 && anchor < rows && rows > 2) {
            const anchorProgress = anchor / steps;
            phase = getPhase(anchorProgress);
            isAccepted = isAcceptedAnchor(anchor, phase);
            value = 42 + anchorProgress * 28 + sine(anchorProgress * Math.PI * 18) * 9 + cosine(anchor * 0.41) * 2.75 + (anchor % 5 - 2) * 0.35;
          } else {
            let state = random + RANDOM_STEP | 0;
            let bits = Math.imul(state ^ state >>> 15, state | 1);
            bits ^= bits + Math.imul(bits ^ bits >>> 7, bits | 61);
            isAccepted = ((bits ^ bits >>> 14) >>> 0) / 4_294_967_296 > (phase === STEADY ? 0.08 : 0.22);
            state = state + RANDOM_STEP | 0;
            bits = Math.imul(state ^ state >>> 15, state | 1);
            bits ^= bits + Math.imul(bits ^ bits >>> 7, bits | 61);
            value = 42 + progress * 28 + waveSine * 9 + (((bits ^ bits >>> 14) >>> 0) / 4_294_967_296 - 0.5) * 8;
          }
          value += isAccepted ? -4 : 18;
          random = random + ROW_STEP | 0;
          const nextSine = waveSine * turnCosine + waveCosine * turnSine;
          waveCosine = waveCosine * turnCosine - waveSine * turnSine;
          waveSine = nextSine;
          phases[index] = phase;
          accepted[index] = isAccepted ? 1 : 0;
          // Three digits first, and then the nearest step.
          const step = Math.floor(Math.floor(value * 1000 + 0.5) * 0.4 + 0.5);
          if (signalSteps !== undefined) signalSteps[index] = step;
          if (signalValue !== undefined) signalValue[index] = step * SIGNAL_STEP;
          if (timeSteps !== undefined) timeSteps[index] = anchor;
          if (coarseTime !== undefined) coarseTime[index] = anchor / coarseRows;
          if (timeMs !== undefined) timeMs[index] = anchor * TIME_STEP_MS;
          place = place === BLOCK_ROWS - 1 ? 0 : place + 1;
        }
        columns.phase?.set(count === CHUNK_ROWS ? phases : phases.subarray(0, count));
        columns.accepted?.set(count === CHUNK_ROWS ? accepted : accepted.subarray(0, count));
        if (look !== undefined) for (let index = 0; index < count; index += 1) look[index] = phases[index]! << 1 | accepted[index]!;
        if (timeShare !== undefined) for (let index = 0; index < count; index += 1) timeShare[index] = (first + index) / steps;
        columns.secondarySignal?.fill(Number.NaN);
        columns.secondaryDrift?.fill(Number.NaN);
        if (columns.style !== undefined) paint(columns.style, STYLES, first, count);
        if (columns.barColor !== undefined) paint(columns.barColor, BAR_COLORS, first, count);
        if (columns.lineColor !== undefined) paint(columns.lineColor, LINE_COLORS, first, count);
        for (const [row, share] of special) {
          const index = row - first;
          if (index < 0 || index >= count) continue;
          const isAccepted = accepted[index] === 1;
          const style = packStyle(
            getColor(row, phases[index]!, isAccepted), share, (row + phases[index]! + (isAccepted ? 0 : 2)) % 5, share * 360, share * MAX_POINT_SIZE,
          );
          if (columns.style !== undefined) columns.style[index] = style;
          if (columns.lineColor !== undefined) columns.lineColor[index] = toLineColor(style);
        }
      },
    };
  },
};
