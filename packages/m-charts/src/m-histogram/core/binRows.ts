import { getCombinedRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { getNext, roundUp } from '../../plot-engine/core/numberSteps.js';
import { createRowGrouper, type GroupedColumn, type GroupedRows, type KnownGroups, type RowGrouper } from '../../plot-engine/core/rowGroups.js';
import { createRowCounter, createRowRunner, MIN_KERNEL_ROWS, type RowKernel } from '../../plot-engine/core/rowKernels.js';
import { runInSlices, runNow, type RowWork } from '../../plot-engine/core/rowWork.js';
import { sortRows } from '../../plot-engine/core/sortRows.js';
import {
  addRows, assignBins, countBins, countBinsLater, followCounts, followMarks, hasRow, sumNumbers, toKernel,
  type BinCounts, type CountedRows, type NumberColumn, type RowPart,
} from './binCounts.js';
import { classifyValue, createBinCells, createNumberGrid, type BinCells, type BinGrid } from './binGrid.js';
import { BinStack, type ColorCount } from './binStack.js';
import { isMany, type ManyColors, type RowColors } from './colorClasses.js';
import { SelectedRows } from './selectedRows.js';
import type { HistogramRange } from './types.js';

/** Rows of one step, a multiple of those of a kernel. */
const ROWS_PER_MARK = 1 << 20;
/** Who needs a few rows of a bin often finds them among the first ones. */
const MIN_ROWS_PER_READ = 1 << 16;
/** A sample takes about a millisecond. Many parts find values that are only in some places. */
const SAMPLE_PARTS = 64;
const ROWS_PER_SAMPLE_PART = 1 << 13;
/** Known colors that take as long as a new row. */
const COLORS_PER_ROW = 4;
/** The same with many colors, which take longer. */
const COLORED_ROWS_PER_SAMPLE_PART = 1 << 8;

/** With fewer rows, a count of them takes no longer than a sum over all numbers of a compact column. */
const MIN_ROWS_BY_NUMBER = 1 << 20;
/** Rows between two looks at the clock in a loop without a kernel. */
const ROWS_PER_LOOP = 1 << 16;
/** More classes for each number than this take too much memory. */
const MAX_PLACES_BY_NUMBER = 1 << 18;

/** Which rows of the bins to count, see `CountedRows`. */
export interface BinRequest {
  readonly colors: ManyColors | RowColors | null;
  readonly marks: RowMask | SelectedRows | null;
  readonly mask: RowMask | null;
}

/** How to count. All bins of a chart share it, and it can change later. */
export interface CountMeans {
  /** WebAssembly gives the same counts. Without it, plain loops count. */
  readonly usesKernels: boolean;
  readonly elsewhere?: CountElsewhere;
  /** Finishes with the last count that somebody waits for. */
  last?: Promise<unknown>;
  /** How long a chart had to wait for the last count that took a while. */
  waitedMs?: number;
  /** When another part of the same rows came into view. */
  changedAt?: number;
  /** The same, but only if that came soon after another one. */
  movedAt?: number;
  /** When other rows or colors came before the last ones were counted. */
  overtakenAt?: number;
  /** The bins of all subplots, if they have many colors. */
  shown?: readonly BinRows[];
  isDisposed?: boolean;
}

/** A view that has not moved for so long probably stays. */
const REST_MS = 40;
/** Steps of a gesture follow each other faster than this. */
export const GESTURE_MS = 120;
/** When steps come faster than their counts, the next one comes sooner than this. Counts that nobody waits for would only slow down the estimates. */
const STEP_MS = 32;

/** With so many rows, counting them takes a good part of a frame. */
export const MIN_ROWS_TO_WAIT = 1 << 22;
/** The same for rows with many colors. */
const MIN_COLORED_ROWS_TO_WAIT = 1 << 17;

/** Counts on the graphics card. */
export interface CountElsewhere {
  /** The columns that a chart shows from now on. */
  prepare(columns: readonly NumberColumn[]): void;
  /** The same arrays can have other values from now on. */
  forget(): void;
  /** Null when it cannot, or not yet. */
  count(values: NumberColumn, grid: BinGrid, rows: CountedRows): Promise<BinCounts | null>;
}

export interface CountedBins {
  readonly counts: Uint32Array;
  /** Visible rows without a bin. */
  readonly dropped: number;
  /** Null without marks. */
  readonly marked: Uint32Array | null;
  /** Null without colors. */
  readonly stacks: readonly BinStack[] | null;
}

interface KnownStacks {
  readonly colors: ManyColors;
  /** The bins that `parts` has. Null for all. */
  readonly edges: ReadonlySet<number> | null;
  readonly mask: RowMask | null;
  /** For more rows. Only a kernel has them. */
  readonly parts?: readonly KnownGroups[];
  readonly rowCount: number;
  readonly stacks: readonly BinStack[];
}

/** The rows to count for the stacks of some bins. */
interface StackPlan {
  readonly bins: BinRows;
  readonly column: GroupedColumn;
  readonly known: readonly KnownGroups[];
  /** The values that belong to its bins. */
  readonly ranges: readonly RowKernel[];
  readonly shared: SharedBins | null;
  readonly start: number;
}

/** With more columns at once, their tables take too much of the caches. */
const MAX_BINS_AT_ONCE = 4;

/** Counts of a few rows. Each of them stands for `rowsPerSample` rows. */
export interface BinSample extends CountedBins {
  readonly rowsPerSample: number;
}

export interface ReadOptions {
  /** By value, and by row for the same value. Otherwise by row. */
  readonly isOrdered: boolean;
  readonly limit: number;
}

/** Counts that can still be missing. Who needs them at once reads them, a chart can let them arrive. */
export class BinCounting {
  private counted: CountedBins | null = null;
  private finishedAt = 0;
  private startedAt = 0;
  private hasTurn = false;
  private readonly stop = new AbortController();

  constructor(
    private readonly work: RowWork<CountedBins>, private readonly means: CountMeans,
    private readonly countElsewhere: (signal: AbortSignal) => Promise<CountedBins | null>,
    /** Counts that the next views need as well. The rest is only for this one. */
    private readonly countShared: (() => RowWork<unknown>) | null = null,
  ) {}

  get isDone(): boolean {
    return this.counted !== null;
  }

  /** Whether the counts are there or on their way. */
  get isStarted(): boolean {
    return this.isDone || (this.hasTurn && !this.isCancelled);
  }

  get isCancelled(): boolean {
    return this.stop.signal.aborted;
  }

  /** Who waits gets no counts any more. Whoever reads them still does. */
  cancel(): void {
    this.stop.abort();
  }

  /** Time from the first need of the counts until they were there. */
  get durationMs(): number {
    return this.finishedAt - this.startedAt;
  }

  read(): CountedBins {
    return runNow(this.count());
  }

  /**
   * One count after the other, without those that nobody needs any more by
   * then. During a long gesture, the next estimates come from what has started,
   * so that is finished unless it is cancelled. False when `isCurrent` is false in the end.
   */
  async wait(isCurrent: () => boolean): Promise<boolean> {
    const wasDone = this.isDone;
    this.startedAt ||= performance.now();
    const turn = (async () => {
      await this.means.last;
      if (this.isDone || this.isCancelled || !isCurrent()) return;
      const { countShared, means } = this;
      const pauseMs = (means.overtakenAt ?? -Infinity) + STEP_MS - performance.now();
      if (pauseMs > 0) {
        await new Promise((resolve) => { setTimeout(resolve, pauseMs); });
        if (means.isDisposed || this.isCancelled || !isCurrent()) return;
      }
      this.hasTurn = countShared === null;
      const counted = await this.countElsewhere(this.stop.signal).catch(() => null);
      if (counted) return this.finish(counted);
      const isNeeded = () => !means.isDisposed && !this.isCancelled;
      if (!isNeeded()) return;
      const getRestMs = () => (means.movedAt ?? -Infinity) + REST_MS - performance.now();
      const isMoving = () => getRestMs() > 0;
      if (countShared === null) return void await runInSlices(this.count(), isNeeded, isMoving);
      await runInSlices(countShared(), isNeeded, isMoving);
      const restMs = getRestMs();
      if (restMs > 0 && isCurrent()) await new Promise((resolve) => { setTimeout(resolve, restMs); });
      if (isCurrent()) await runInSlices(this.count(), () => isCurrent() && isNeeded(), isMoving);
    })();
    this.means.last = turn.catch(() => undefined);
    await turn;
    if (this.isDone && !wasDone) this.means.waitedMs = this.durationMs;
    return this.isDone && isCurrent();
  }

  private *count(): RowWork<CountedBins> {
    this.startedAt ||= performance.now();
    while (this.counted === null) {
      const step = this.work.next();
      if (step.done) this.finish(step.value);
      else yield;
    }
    return this.counted;
  }

  private finish(counted: CountedBins): void {
    if (this.counted !== null) return;
    this.counted = counted;
    this.finishedAt = performance.now();
  }
}

interface KnownCounts {
  readonly counted: BinCounts;
  /** Those of the request. */
  readonly marks: BinRequest['marks'];
  readonly rowCount: number;
  readonly rows: CountedRows;
}

/** Bins with one number of a compact column each, or null for other columns. They count every row once for all views and widths of bins. */
export function createNumberBins(values: NumberColumn, means: CountMeans): BinRows | null {
  const grid = values.length < MIN_ROWS_BY_NUMBER ? null : createNumberGrid(values);
  return grid && new BinRows(values, grid, means);
}

/** The rows in the bins of one subplot, whichever rows are hidden or marked. */
export class BinRows {
  /** The same bins with only the first rows, until these are counted. */
  private earlier: BinRows | null = null;
  /** Whether somebody has asked for counts. */
  private isUsed = false;
  /** The last counts, and those of all rows with and without colors. */
  private readonly last: Record<'all' | 'colored' | 'counts', KnownCounts | null> = { all: null, colored: null, counts: null };
  /** The same bins with only the first rows and many colors, until these are stacked. */
  private earlierStacks: BinRows | null = null;
  private hasGaps: boolean | undefined;
  private hasStacks = false;
  /** As a list, so that null is an answer as well. */
  private shared: [SharedBins | null] | undefined;
  /** The last ones of many colors, and those of all rows. They need no new count when only other rows are marked. */
  private readonly lastStacks: Record<'all' | 'shown', KnownStacks | null> = { all: null, shown: null };
  /** Stacks of a few rows, with the last ones first. */
  private samples: readonly Pick<KnownStacks, 'colors' | 'mask' | 'stacks'>[] = [];

  /** A chart that shows the counts also needs what `measure` finds out. */
  constructor(
    readonly values: NumberColumn, readonly grid: BinGrid, private readonly means: CountMeans,
    private readonly measure: () => RowWork<unknown> = function* () {}, private readonly byNumber: BinRows | null = null,
    private readonly findShared: (grid: BinGrid) => SharedBins | null = () => null,
  ) {}

  /** Goes on from the counts of the same bins with the first rows of the same column. */
  extend(earlier: BinRows): void {
    this.earlier = earlier.isUsed ? earlier : earlier.earlier;
    this.earlierStacks = earlier.hasStacks ? earlier : earlier.earlierStacks;
  }

  /** The counts of all rows, when they are known. */
  get counts(): Uint32Array | null {
    return this.last.all?.counted.counts ?? null;
  }

  /** Takes over counts of all rows. */
  setCounts(counted: BinCounts): void {
    const rows = { colors: null, marks: null, mask: null };
    this.keep(rows, rows, counted);
  }

  /** Rows that a count has to look at. */
  countOpenRows(request: BinRequest): number {
    if (this.followsStacks(request)) return 0;
    const rows = findKnownRows(request);
    return rows !== null && this.isCounted(rows) ? 0
      : this.values.length - ((this.getSource(request) ?? this).findEarlier(request)?.rowCount ?? 0);
  }

  /** The same for the stacks of many colors. */
  countOpenColors({ colors, mask }: Pick<BinRequest, 'colors' | 'mask'>): number {
    if (!isMany(colors) || this.findStacks(colors, mask) !== null) return 0;
    const count = this.values.length - (this.findEarlierStacks(colors, mask)?.rowCount ?? 0);
    const shared = this.getShared(colors, mask);
    return shared === null ? count : shared.all.countOpenColors({ colors, mask }) + Math.ceil(count / ROWS_PER_EDGE_ROW);
  }

  /** Whether a count takes so long that the page should not wait for it. */
  isLongCount(request: BinRequest): boolean {
    const { colors, mask } = request;
    const openCount = this.countOpenColors(request);
    // New rows also move the colors that are there.
    const known = openCount > 0 && isMany(colors) ? this.findEarlierStacks(colors, mask)?.stacks ?? [] : [];
    return openCount + known.reduce((sum, { length }) => sum + length, 0) / COLORS_PER_ROW >= MIN_COLORED_ROWS_TO_WAIT ||
      this.countOpenRows(request) >= MIN_ROWS_TO_WAIT;
  }

  count(request: BinRequest): BinCounting {
    this.isUsed = true;
    const source = this.getSource(request);
    if (source !== null) source.isUsed = true;
    const { colors, mask } = request;
    this.hasStacks ||= isMany(colors);
    const counting = new BinCounting(this.findCounts(request), this.means, async (signal) => {
      if (!this.isLongCount(request)) return null;
      const rows = (await runInSlices(this.prepare(request), () => true))!;
      if (!this.isCounted(rows) && !this.followsStacks(request) && !(await this.countLater(request, rows))) return null;
      if (isMany(colors) && this.findStacks(colors, mask) === null && !(await this.stackLater(colors, mask, signal))) return null;
      return runNow(this.sumRows(request, rows, runNow(this.findBins(request, rows))));
    }, this.planShared(request));
    if (isMany(colors) && this.findStacks(colors, mask) === null) return counting;
    // Then there is nothing to count.
    const rows = this.isWholeAndCounted(request) ? null : findKnownRows(request);
    if (rows === null ? this.isWholeAndCounted(request) : this.isCounted(rows)) counting.read();
    return counting;
  }

  /** The same counts as from `count`, but at once and without colors, as many of these take much longer. */
  countHeights(request: BinRequest): Uint32Array {
    const { colors } = request;
    const plain = isMany(colors) ? { ...request, colors: null } : request;
    const rows = runNow(this.prepare(plain));
    return sumClasses(runNow(this.findBins(plain, rows)), rows.colors, this.grid.binCount);
  }

  /** The whole bars of a view with many colors. Null when the bars at its edges take no longer. */
  private planShared({ colors, mask }: BinRequest): (() => RowWork<unknown>) | null {
    if (!isMany(colors) || this.findStacks(colors, mask) !== null) return null;
    const shared = this.getShared(colors, mask);
    const openCount = this.values.length - (this.findEarlierStacks(colors, mask)?.rowCount ?? 0);
    if (shared === null || openCount < MIN_COLORED_ROWS_TO_WAIT) return null;
    const { all } = shared;
    return function* () { if (all.findStacks(colors, mask) === null) yield* all.stackAllRows(colors, mask); };
  }

  /** All rows of the bars that a view shows or cuts off, from the counts of other views. The newest rows can be missing. */
  findWholeBars({ colors, marks, mask }: BinRequest): readonly BinStack[] | null {
    if (!isMany(colors) || marks !== null) return null;
    const all = this.getShared(colors, mask)?.all;
    const stacks = all && (all.findStacks(colors, mask) ?? all.findEarlierStacks(colors, mask)?.stacks);
    const { binCount, firstBin } = this.grid;
    return stacks && stacks.length >= firstBin + binCount ? stacks.slice(firstBin, firstBin + binCount) : null;
  }

  /** Returns whether something else than the page has counted these rows. */
  private async countLater(request: BinRequest, rows: CountedRows): Promise<boolean> {
    const source = this.getSource(request);
    if (source !== null) return source.countLater(request, rows);
    const { grid, means: { elsewhere, usesKernels }, values } = this;
    const countOnThreads = async () => usesKernels ? countBinsLater(values, grid, rows) : null;
    const countElsewhere = async () => elsewhere?.count(values, grid, rows) ?? null;
    // The graphics card would first need the class of every row.
    const [first, second] = rows.colors?.classes ? [countOnThreads, countElsewhere] : [countElsewhere, countOnThreads];
    const counted = await first() ?? await second();
    if (counted !== null) this.keep(request, rows, counted);
    return counted !== null;
  }

  private *prepare(request: BinRequest): RowWork<CountedRows> {
    yield* this.measure();
    return yield* findRows(request);
  }

  /** Bins that have the counts of these ones as well. */
  private getSource({ colors }: BinRequest): BinRows | null {
    const { byNumber } = this;
    const classes = getClasses(colors);
    const classCount = classes?.classes ? classes.palette.length : 1;
    return byNumber !== null && classCount * byNumber.grid.binCount <= MAX_PLACES_BY_NUMBER ? byNumber : null;
  }

  private listKnown(): KnownCounts[] {
    const { all, colored, counts } = this.last;
    return [counts, all, colored].filter((known) => known !== null);
  }

  /** The counts of these rows, or else the last ones. */
  private getKnown(rows: Pick<CountedRows, 'colors' | 'mask'>): KnownCounts | null {
    return this.listKnown().find((known) => isSame(known, rows)) ?? this.last.counts;
  }

  /** The first rows, if they are counted for the same request. */
  private findEarlier({ colors, marks, mask }: BinRequest): KnownCounts | null {
    let { earlier } = this;
    // The rows of a stream can arrive faster than those before them are counted.
    while (earlier !== null && earlier.last.counts === null) earlier = earlier.earlier;
    if (earlier === null || this.last.counts !== null) return null;
    return earlier.listKnown().find((known) => continues(mask, known.rows.mask) && continues(marks, known.marks) &&
      continues(getClasses(colors)?.classes ?? null, known.rows.colors?.classes ?? null)) ?? null;
  }

  private hasCounts(rows: Pick<CountedRows, 'colors' | 'mask'>, marks: RowMask | null = null): boolean {
    const known = this.getKnown(rows);
    return known !== null && isSame(known, rows) && (marks === null || marks === known.rows.marks);
  }

  private isCounted(rows: CountedRows): boolean {
    return this.hasCounts(rows, rows.marks) || this.getSource(rows)?.isCounted(rows) === true;
  }

  /** Whether the marks are all visible rows of some bins with known counts. */
  private isWholeAndCounted({ colors, marks, mask }: BinRequest): boolean {
    return marks instanceof SelectedRows && marks.source?.owner === this && marks.source.mask === mask &&
      this.hasCounts({ colors: getClasses(colors), mask });
  }

  private *findCounts(request: BinRequest): RowWork<CountedBins> {
    if (this.isWholeAndCounted(request)) {
      const { counted, rows } = this.getKnown({ colors: getClasses(request.colors), mask: request.mask })!;
      const { bins } = (request.marks as SelectedRows).source!;
      const marked = sumClasses(counted, rows.colors, this.grid.binCount).map((count, bin) => bins.has(bin) ? count : 0);
      return yield* this.sumRows(request, rows, { ...counted, marked });
    }
    const rows = yield* this.prepare(request);
    return yield* this.sumRows(request, rows, yield* this.findBins(request, rows));
  }

  /** Counts only what has changed since the last time. */
  private *findBins(request: BinRequest, rows: CountedRows): RowWork<BinCounts> {
    const { colors, mask } = request;
    if (isMany(colors) && this.followsStacks(request) && !this.isCounted(rows)) {
      const stacks = this.findStacks(colors, mask) ?? (yield* this.stackAllRows(colors, mask));
      return this.keep(request, rows, {
        counts: Uint32Array.from(stacks, ({ rowCount }) => rowCount),
        dropped: 0, firstRows: new Uint32Array(0), firstValues: new Float64Array(0), marked: null,
      });
    }
    const source = this.getSource(request);
    const classCount = rows.colors?.classes ? rows.colors.palette.length : 0;
    return this.keep(request, rows, source !== null && !this.hasCounts(rows, rows.marks)
      ? sumNumbers(yield* source.findBins(request, rows), source.grid, this.grid, classCount) : yield* this.follow(request, rows));
  }

  /** Whether the stacks of many colors tell the counts as well. They miss values between two bins, which only rounding can leave there. */
  private followsStacks({ colors, marks }: BinRequest): boolean {
    if (!isMany(colors) || marks !== null) return false;
    return !(this.hasGaps ??= createBinCells(this.grid, this.values)?.bins.includes(-1) ?? true);
  }

  private *follow(request: BinRequest, rows: CountedRows): RowWork<BinCounts> {
    const { grid, means: { usesKernels }, values } = this;
    const earlier = this.findEarlier(request);
    if (earlier !== null) return yield* addRows(values, grid, earlier.counted, earlier.rowCount, rows, usesKernels);
    const known = this.getKnown(rows);
    const isKnown = this.hasCounts(rows);
    const counted = known === null ? null : isKnown ? known.counted : yield* followCounts(values, grid, known.counted, known.rows, rows);
    if (counted === null) return yield* countBins(values, grid, rows, usesKernels);
    if (rows.marks === null) return { ...counted, marked: null };
    if (isKnown && known!.rows.marks === rows.marks) return counted;
    const marked = known!.rows.marks && (yield* followMarks(values, grid, known!.counted.marked!, known!.rows.marks, rows.marks));
    return {
      ...counted, marked: marked ?? (yield* countBins(values, grid, { colors: null, marks: null, mask: rows.marks }, usesKernels)).counts,
    };
  }

  private keep({ marks }: BinRequest, rows: CountedRows, counted: BinCounts): BinCounts {
    this.earlier = null;
    this.last.counts = { counted, marks, rowCount: this.values.length, rows };
    if (rows.mask === null) this.last[rows.colors?.classes ? 'colored' : 'all'] = this.last.counts;
    return counted;
  }

  /** Whether the first rows are already counted for the same request. */
  hasEarlier(request: BinRequest): boolean {
    const { colors, mask } = request;
    return this.findEarlier(request) !== null || (isMany(colors) && this.findEarlierStacks(colors, mask) !== null);
  }

  /** Counts a few rows from all over a long column. */
  sample({ colors, marks, mask }: BinRequest): BinSample {
    const { grid, means: { usesKernels }, values } = this;
    const step = Math.floor(values.length / SAMPLE_PARTS / 32) * 32;
    const getParts = (size: number): RowPart[] => step < size ? [[0, values.length]]
      : Array.from({ length: SAMPLE_PARTS }, (_, part) => [part * step, part * step + size]);
    const rows = { colors: getClasses(colors), marks: marks instanceof SelectedRows ? null : marks, mask };
    // Each of many colors takes longer, and a few hundred for each bar are enough.
    const stacks = isMany(colors) ? this.stackSample(colors, mask, getParts(COLORED_ROWS_PER_SAMPLE_PART)) : undefined;
    const counted = runNow(this.sumRows({ ...rows, colors }, rows, runNow(countBins(values, grid, rows, usesKernels, getParts(ROWS_PER_SAMPLE_PART))), stacks));
    return {
      ...counted,
      rowsPerSample: step < ROWS_PER_SAMPLE_PART ? 1 : values.length / (SAMPLE_PARTS * ROWS_PER_SAMPLE_PART),
      stacks: stacks ? stacks.map((stack, bin) => stack.resize(counted.counts[bin]!)) : counted.stacks,
    };
  }

  private *sumRows({ colors, mask }: BinRequest, rows: CountedRows, counted: BinCounts, known?: readonly BinStack[]): RowWork<CountedBins> {
    const stacks = known ?? (isMany(colors) ? this.findStacks(colors, mask) ?? (yield* this.stackAllRows(colors, mask))
      : colors && stackColors(counted, colors, this.grid.binCount));
    return { counts: sumClasses(counted, rows.colors, this.grid.binCount), dropped: counted.dropped, marked: counted.marked, stacks };
  }

  private findStacks(colors: ManyColors, mask: RowMask | null): readonly BinStack[] | null {
    const { all, shown } = this.lastStacks;
    return [shown, all].find((known) => known?.colors === colors && known.mask === mask)?.stacks ?? null;
  }

  /** The first rows, if they are stacked for the same colors and mask. */
  private findEarlierStacks(colors: ManyColors, mask: RowMask | null): KnownStacks | null {
    let earlier = this.earlierStacks;
    while (earlier !== null && earlier.lastStacks.shown === null) earlier = earlier.earlierStacks;
    if (earlier === null || this.lastStacks.shown !== null) return null;
    const { all, shown } = earlier.lastStacks;
    return [shown, all].find((known) => known && continues(mask, known.mask) && continues(colors, known.colors)) ?? null;
  }

  /** Bins that already have most of the stacks, or will have them for the next views as well. */
  private getShared(colors: ManyColors, mask: RowMask | null): SharedBins | null {
    if (!this.means.usesKernels || colors.painting === null || this.values.length < MIN_KERNEL_ROWS) return null;
    const [shared] = this.shared ??= [this.findShared(this.grid)];
    // With other colors or rows in the same view, only the bins in view count.
    const isNewView = this.lastStacks.shown === null && this.earlierStacks === null;
    return shared && (isNewView || shared.all.findStacks(colors, mask) || shared.all.findEarlierStacks(colors, mask)) ? shared : null;
  }

  private keepStacks(known: Omit<KnownStacks, 'rowCount'>): readonly BinStack[] {
    this.earlierStacks = null;
    this.lastStacks.shown = { ...known, rowCount: this.values.length };
    if (known.mask === null) this.lastStacks.all = this.lastStacks.shown;
    return known.stacks;
  }

  private *stackAllRows(colors: ManyColors, mask: RowMask | null): RowWork<readonly BinStack[]> {
    this.hasStacks = true;
    const work = this.planStacks(colors, mask);
    if (work === null) {
      const earlier = this.findEarlierStacks(colors, mask);
      const stacks = yield* this.stackInLoop(colors, mask, [[earlier?.rowCount ?? 0, this.values.length]], earlier?.stacks);
      return this.keepStacks({ colors, edges: null, mask, stacks });
    }
    const { grouper, plans } = work;
    const [{ shared, start }] = plans;
    if (shared !== null && shared.all.findStacks(colors, mask) === null) yield* shared.all.stackAllRows(colors, mask);
    return joinStacks(colors, mask, plans, shared?.edges.size === 0 ? [NO_GROUPS] : yield* grouper.group([[start, this.values.length]], plans.map(({ known }) => known)));
  }

  /** Returns whether other threads have stacked all rows. */
  private async stackLater(colors: ManyColors, mask: RowMask | null, signal: AbortSignal): Promise<boolean> {
    this.hasStacks = true;
    const work = this.planStacks(colors, mask);
    if (work === null) return false;
    const { grouper, plans } = work;
    const [{ shared, start }] = plans;
    if (shared !== null && shared.all.findStacks(colors, mask) === null && !(await shared.all.stackLater(colors, mask, signal))) return false;
    const grouped = shared?.edges.size === 0 ? [NO_GROUPS] : await grouper.groupLater(start, this.values.length, plans.map(({ known }) => known), signal);
    if (grouped !== null) joinStacks(colors, mask, plans, grouped);
    return grouped !== null;
  }

  joinStacks(colors: ManyColors, mask: RowMask | null, shared: SharedBins | null, { lists, parts }: GroupedRows): readonly BinStack[] {
    const all = shared?.all.findStacks(colors, mask);
    const stacks = Array.from({ length: this.grid.binCount }, (_, bin) => all?.[shared!.places[bin]!] ?? new BinStack(lists[bin]!));
    return this.keepStacks({ colors, edges: shared?.edges ?? null, mask, parts, stacks });
  }

  /** How to stack all rows, together with other bins that the chart shows. Null when only the loop can do it. */
  private planStacks(colors: ManyColors, mask: RowMask | null): { readonly grouper: RowGrouper; readonly plans: readonly [StackPlan, ...StackPlan[]] } | null {
    const plan = this.planOwnStacks(colors, mask);
    if (plan === null) return null;
    const others = plan.shared !== null ? [] : this.findOthers().flatMap((other) => {
      const known = other.findStacks(colors, mask) === null ? other.planOwnStacks(colors, mask) : null;
      return known?.shared === null && known.start === plan.start ? [known] : [];
    });
    for (const plans of [[plan, ...others], [plan]] as const) {
      const grouper = createRowGrouper({ colors: colors.painting!, rows: this.findShown(mask, plans) }, plans.map(({ column }) => column), plan.shared !== null);
      if (grouper !== null) return { grouper, plans };
    }
    return null;
  }

  /** The bins that the chart shows next to these ones, as many as one pass over the rows can count as well. */
  private findOthers(): readonly BinRows[] {
    const shown = this.means.shown ?? [];
    return shown.includes(this) ? shown.filter((other) => other !== this).slice(0, MAX_BINS_AT_ONCE - 1) : [];
  }

  /** Kernels start at a multiple of 32, so a loop stacks the rows between those that are known and the next one. */
  private planOwnStacks(colors: ManyColors, mask: RowMask | null): StackPlan | null {
    const shared = this.getShared(colors, mask);
    const cells = this.planCells(colors, shared?.edges);
    if (cells === null) return null;
    const earlier = this.findEarlierStacks(colors, mask);
    if (earlier === null) return { ...cells, bins: this, known: [], shared, start: 0 };
    const start = Math.min(this.values.length, Math.ceil(earlier.rowCount / 32) * 32);
    const between = runNow(this.stackInLoop(colors, mask, [[earlier.rowCount, start]]));
    const hasParts = earlier.edges === null || (shared !== null && [...shared.edges].every((bin) => earlier.edges!.has(bin)));
    const parts = hasParts && earlier.parts ? earlier.parts : [earlier.stacks.map(({ groups }) => groups)];
    return { ...cells, bins: this, known: [...parts, between.map(({ groups }) => groups)], shared, start };
  }

  /** The rows in all bins, or only in some of them. */
  private planCells(
    { painting }: ManyColors, bins: ReadonlySet<number> = new Set(Array.from({ length: this.grid.binCount }, (_, bin) => bin)),
  ): Pick<StackPlan, 'column' | 'ranges'> | null {
    const { grid, means: { usesKernels }, values } = this;
    const cells = usesKernels && painting !== null && values.length >= MIN_KERNEL_ROWS ? createBinCells(grid, values) : null;
    if (cells === null) return null;
    const lists = Array.from({ length: grid.binCount }, (): number[] => []);
    cells.bins.forEach((bin, cell) => { if (bin >= 0 && bins.has(bin)) lists[bin]!.push(cell); });
    return { column: { cells, lists }, ranges: findRanges(cells, bins, values) };
  }

  /** The rows that the mask shows in a bin of these columns. */
  private findShown(mask: RowMask | null, plans: readonly Pick<StackPlan, 'ranges'>[]): RowKernel {
    return { args: [toKernel(mask, this.values.length), { args: plans.flatMap(({ ranges }) => ranges), op: 'or' }], op: 'and' };
  }

  /** Stacks a few rows, and the same ones for the other bins of the chart, which need them next. */
  private stackSample(colors: ManyColors, mask: RowMask | null, parts: readonly RowPart[]): readonly BinStack[] {
    const known = this.samples.find((sample) => sample.colors === colors && sample.mask === mask);
    if (known !== undefined) return known.stacks;
    const plans = [this, ...this.findOthers()].flatMap((bins) => {
      const plan = bins.planCells(colors);
      return plan === null ? [] : [{ bins, ...plan }];
    });
    const rowCount = parts.reduce((sum, [first, end]) => sum + end - first, 0);
    const grouper = plans.length === 0 ? null : createRowGrouper({ colors: colors.painting!, rowCount, rows: this.findShown(mask, plans) }, plans.map(({ column }) => column));
    if (grouper === null) return runNow(this.stackInLoop(colors, mask, parts));
    const [own] = runNow(grouper.group(parts)).map(({ lists }, index) => {
      const { bins } = plans[index]!;
      const stacks = lists.map((list) => new BinStack(list));
      // An estimate needs the sample of the last colors as well.
      bins.samples = [{ colors, mask, stacks }, ...bins.samples.slice(0, 1)];
      return stacks;
    });
    return own!;
  }

  private *stackInLoop(
    colors: ManyColors, mask: RowMask | null, parts: readonly RowPart[], known: readonly BinStack[] = [],
  ): RowWork<readonly BinStack[]> {
    const { grid, values } = this;
    const stacks = Array.from({ length: grid.binCount }, (_, bin) => {
      const stack = known[bin];
      return new Map(Array.from({ length: stack?.length ?? 0 }, (_, index): [number, ColorCount] => {
        const row = stack!.getRow(index);
        return [stack!.getColor(index), { count: stack!.getCount(index), row, value: values[row]! }];
      }));
    });
    for (const [first, end] of parts) {
      for (let row = first; row < end; row += 1) {
        if (row % ROWS_PER_LOOP === 0) yield;
        const bin = hasRow(mask, row) ? classifyValue(grid, values[row]!) : -1;
        if (bin >= 0) addColor(stacks[bin]!, colors.read(row), { count: 1, row, value: values[row]! });
      }
    }
    return stacks.map(BinStack.fromCounts);
  }

  /** The bin of a row, or -1. */
  findBin(row: number): number {
    return Math.max(-1, classifyValue(this.grid, this.values[row]!));
  }

  /** All rows of some bins that the mask shows. They are only looked up when something needs them. */
  select(bins: ReadonlySet<number>, mask: RowMask | null, count: number): SelectedRows {
    return SelectedRows.fromBins(count, this.mark(bins, mask), { bins, mask, owner: this });
  }

  private *mark(bins: ReadonlySet<number>, mask: RowMask | null): RowWork<RowMask> {
    const { values } = this;
    const search = this.search(bins, mask);
    const rows = search?.runner?.createMask(values.length) ?? new Uint32Array(Math.ceil(values.length / 32));
    if (search === null) return rows;
    for (let start = 0; start < values.length; start += ROWS_PER_MARK) {
      search.mark(start, Math.min(values.length, start + ROWS_PER_MARK), rows, start / 32);
      yield;
    }
    return rows;
  }

  /** Looks for the rows of some bins up to a value. Null without any. */
  private search(bins: ReadonlySet<number>, mask: RowMask | null, max = this.grid.max) {
    const { values } = this;
    const grid = { ...this.grid, max };
    const cells = createBinCells(grid, values);
    if (!cells?.bins.some((bin) => bins.has(bin))) return null;
    const all: RowKernel = { args: [...(mask === null ? [] : [{ mask, op: 'mask' } as const]), { args: findRanges(cells, bins, values), op: 'or' }], op: 'and' };
    const isWhole = mask === null || mask.length >= Math.ceil(values.length / 32);
    const runner = this.means.usesKernels && isWhole ? createRowRunner(all) : null;
    /** Marks rows from `start` on, a multiple of 32, whose marks are zero and begin at the word `at`. */
    const mark = (start: number, end: number, rows: Uint32Array, at: number) => {
      if (runner !== null) runner.run(start, end, rows, at);
      else for (let row = start; row < end; row += 1) if (hasRow(mask, row) && bins.has(classifyValue(grid, values[row]!))) rows[at + ((row - start) >>> 5)]! |= 1 << (row & 31);
    };
    return { mark, runner };
  }

  /** Rows of a bin that the mask shows. */
  read(bin: number, mask: RowMask | null, { isOrdered, limit }: ReadOptions): Uint32Array {
    const { values } = this;
    const bins = new Set([bin]);
    let first: Uint32Array = new Uint32Array(0);
    let size = limit === Infinity ? values.length : MIN_ROWS_PER_READ;
    let search = this.search(bins, mask);
    for (let start = 0; start < values.length && search !== null; start += size, size = Math.min(ROWS_PER_MARK, size * 2)) {
      const end = Math.min(values.length, start + size);
      const marks = new Uint32Array(Math.ceil((end - start) / 32));
      search.mark(start, end, marks, 0);
      const found = rowMaskToIndices(marks, start / 32);
      if (found.length === 0) continue;
      const rows = first.length === 0 ? found : joinRows(first, found);
      first = isOrdered ? sortRows(rows, values) : rows;
      if (first.length > limit) first = first.slice(0, limit);
      if (first.length < limit) continue;
      if (!isOrdered) break;
      // Only smaller values than the largest one so far can still be among the first.
      search = this.search(bins, mask, getPrevious(values[first.at(-1)!]!));
    }
    return first;
  }

  /** Rows of all bins, one bin after the other. */
  readAll(mask: RowMask | null, counts: ArrayLike<number>): Uint32Array {
    const next = new Uint32Array(counts.length + 1);
    for (let bin = 0; bin < counts.length; bin += 1) next[bin + 1] = next[bin]! + counts[bin]!;
    const starts = next.slice();
    const result = new Uint32Array(starts[counts.length]!);
    assignBins(this.values, this.grid, this.means.usesKernels, (bins, firstRow) => {
      for (let index = 0; index < bins.length; index += 1) {
        const bin = bins[index]!;
        if (bin >= 0 && hasRow(mask, firstRow + index)) result[next[bin]!++] = firstRow + index;
      }
    });
    for (let bin = 0; bin < counts.length; bin += 1) sortRows(result.subarray(starts[bin], starts[bin + 1]), this.values);
    return result;
  }

  /** Visible rows with this value. */
  countValue(value: number, mask: RowMask | null): number {
    const grid = { ...this.grid, binCount: 1, last: value, max: value, min: value };
    return runNow(countBins(this.values, grid, { colors: null, marks: null, mask }, this.means.usesKernels)).counts[0]!;
  }
}

/** Returns the stacks of the first plan. */
function joinStacks(colors: ManyColors, mask: RowMask | null, plans: readonly StackPlan[], grouped: readonly GroupedRows[]): readonly BinStack[] {
  return plans.map(({ bins, shared }, index) => bins.joinStacks(colors, mask, shared, grouped[index]!))[0]!;
}

/** The values of some bins. */
function findRanges(cells: BinCells, bins: ReadonlySet<number>, values: NumberColumn): RowKernel[] {
  const ranges: RowKernel[] = [];
  for (let cell = 1; cell < cells.bins.length; cell += 1) {
    if (!bins.has(cells.bins[cell]!)) continue;
    const min = cells.starts[cell - 1]!;
    while (bins.has(cells.bins[cell + 1] ?? -1)) cell += 1;
    ranges.push({ max: getPrevious(cells.starts[cell]!), min, op: 'range', values });
  }
  return ranges;
}

/** All bins of one width, for a view that shows only some of them. */
interface SharedBins {
  readonly all: BinRows;
  /** The bin of `all` with the same values, or -1. */
  readonly places: Int32Array;
  /** The other ones, which the view cuts off. */
  readonly edges: ReadonlySet<number>;
}

/**
 * The bins of views that move. All views with bins of the same width share the stacks of whole bins. Rounding gives each
 * step of a gesture another width, which moves the borders of its bins a little. There are only a few such widths, and
 * those with the same rows between their borders share one set of bins.
 */
export class WideBins {
  /** Of one width, apart from rounding. */
  private sets: readonly WideSet[] = [];
  /** The last views, with the newest one at the end. */
  private views: readonly BinGrid[] = [];

  constructor(private readonly values: NumberColumn, private readonly means: CountMeans) {}

  /** Goes on from the first rows of the same column. */
  extend({ sets, views }: WideBins): void {
    this.views = views;
    this.sets = sets.map((set) => set.extend(this.values));
  }

  /** Null for the first view with bins of this width, as the next one can have others. */
  find(grid: BinGrid, { max, min }: HistogramRange): SharedBins | null {
    const mostRounding = Math.max(Math.abs(min), Math.abs(max)) * MAX_ROUNDING / grid.binCount;
    const isSameSize = ({ size }: BinGrid) => Math.abs(size - grid.size) <= mostRounding;
    const hasMoved = this.views.some((view) => isSameSize(view) && (view.min !== grid.min || view.max !== grid.max));
    this.views = [...this.views.filter((view) => !isSameSize(view)), grid].slice(-MAX_VIEWS);
    for (const set of this.sets) {
      const shared = set.match(grid);
      if (shared !== null) return shared;
    }
    const binCount = Math.max(1, Math.ceil((max - min) / grid.size));
    if (!hasMoved || binCount > MAX_WIDE_BINS) return null;
    const all = new BinRows(this.values, { ...grid, binCount, firstBin: 0, last: max, max, min }, this.means);
    // The last border moves most, by the rounding of each bin.
    const set = new WideSet(this.values, this.means, all, Math.min(grid.size / 4, mostRounding * (binCount + grid.binCount)));
    const shared = set.match(grid);
    if (shared !== null) this.sets = [set, ...this.sets.filter((other) => isSameSize(other.all.grid))].slice(0, MAX_WIDE_SETS);
    return shared;
  }
}

/** All bins of one width. */
class WideSet {
  /** The numbers where a bin starts or ends. */
  private readonly borders: Float64Array;
  /** For each border, how many of the first rows are within reach. */
  private near: { readonly counts: Uint32Array; readonly rowCount: number } | null = null;

  /** `reach` is how far from its border the one of another view can be. */
  constructor(private readonly values: NumberColumn, private readonly means: CountMeans, readonly all: BinRows, private readonly reach: number) {
    this.borders = createBinCells(all.grid, values)?.starts ?? new Float64Array(0);
  }

  /** The same bins with more rows at the end of the column. */
  extend(values: NumberColumn): WideSet {
    const all = new BinRows(values, this.all.grid, this.means);
    all.extend(this.all);
    const set = new WideSet(values, this.means, all, this.reach);
    set.near = this.near;
    return set;
  }

  /** Null when too few bins of `all` have the same rows. */
  match(grid: BinGrid): SharedBins | null {
    const { all, values } = this;
    const others = describeBins(createBinCells(all.grid, values), all.grid);
    const cells = createBinCells(grid, values);
    const bins = describeBins(cells && { ...cells, starts: this.alignStarts(cells.starts) }, grid);
    const places = Int32Array.from(bins, (bin, index) => bin === others[grid.firstBin + index] ? grid.firstBin + index : -1);
    const edges = new Set(Array.from(places.keys()).filter((bin) => places[bin] === -1));
    return edges.size > Math.max(2, grid.binCount / 8) ? null : { all, edges, places };
  }

  /** Replaces each start by the border next to it, unless a row has a value in between. */
  private alignStarts(starts: Float64Array): Float64Array {
    const { borders, reach } = this;
    const nearest = Array.from(starts, (start) => {
      const after = findIndex(borders, start);
      return after > 0 && !(borders[after]! - start < start - borders[after - 1]!) ? after - 1 : after;
    });
    const moved = nearest.flatMap((border, index) => {
      const distance = Math.abs(borders[border]! - starts[index]!);
      return distance > 0 && distance < reach ? [index] : [];
    });
    if (moved.length === 0) return starts;
    const near = this.countNear();
    if (near === null) return starts;
    // Only borders with rows within reach need another look.
    const open = moved.filter((index) => near[nearest[index]!]! > 0);
    const counts = countBetween(this.values, open.map((index) => [starts[index]!, borders[nearest[index]!]!]));
    const used = new Set(open.filter((_, at) => counts?.[at] !== 0));
    const isAligned = new Set(moved.filter((index) => !used.has(index)));
    return starts.map((start, index) => isAligned.has(index) ? borders[nearest[index]!]! : start);
  }

  private countNear(): Uint32Array | null {
    const { borders, near, reach, values } = this;
    if (near?.rowCount === values.length) return near.counts;
    // Kernels start at a multiple of 32. Rows that are counted twice do not matter.
    const from = Math.floor((near?.rowCount ?? 0) / 32) * 32;
    const counts = countBetween(values, Array.from(borders, (border) => [border - reach, border + reach] as const), from);
    if (counts === null) return null;
    near?.counts.forEach((count, border) => { counts[border]! += count; });
    this.near = { counts, rowCount: values.length };
    return counts;
  }
}

/** Relative to the ends of a view. */
const MAX_ROUNDING = 8 * Number.EPSILON;
const MAX_VIEWS = 4;
/** All of them together have many more colors than those in view. */
const MAX_WIDE_BINS = 1 << 10;
/** Subtracting the ends of a view rounds down, up or not at all. */
const MAX_WIDE_SETS = 3;
/** A row that belongs to no bin at the edge takes less time by this factor. */
const ROWS_PER_EDGE_ROW = 8;
const NO_GROUPS: GroupedRows = { lists: [], parts: [] };

/** The first place in ascending numbers with one that is not below `value`, or the last one. */
function findIndex(numbers: Float64Array, value: number): number {
  let [low, high] = [0, numbers.length - 1];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (numbers[middle]! < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Counts the rows from the smaller number of each pair up to the other one. Null without a kernel for it. */
function countBetween(values: NumberColumn, pairs: readonly (readonly [number, number])[], from = 0): Uint32Array | null {
  const ends = pairs.map((pair) => pair.map((value) => roundUp(values, value)));
  const starts = Float64Array.from(new Set(ends.filter(([first, end]) => first !== end).flat())).sort();
  if (starts.length === 0) return new Uint32Array(pairs.length);
  const counter = createRowCounter({ cells: { starts, values }, rows: { op: 'all' } });
  if (counter === null) return null;
  const { counts } = counter.count(from, values.length);
  return Uint32Array.from(ends, (pair) => {
    const [first, end] = pair.map((value) => starts.indexOf(value)).sort((left, right) => left - right) as [number, number];
    return counts.subarray(first + 1, end + 1).reduce((sum, count) => sum + count, 0);
  });
}

/** The first value of each bin and the one after it. */
function describeBins(cells: BinCells | null, { binCount }: BinGrid): string[] {
  const bins = new Array<string>(binCount).fill('');
  cells?.bins.forEach((bin, cell) => {
    const [from, to] = [cells.starts[cell - 1]!, cells.starts[cell]!];
    if (bin >= 0 && from !== to) bins[bin] += `${from} ${to},`;
  });
  return bins;
}

const getClasses = (colors: BinRequest['colors']): RowColors | null => isMany(colors) ? null : colors;

const isSame = ({ rows }: KnownCounts, { colors, mask }: Pick<CountedRows, 'colors' | 'mask'>): boolean =>
  rows.mask === mask && (rows.colors?.classes ?? null) === (colors?.classes ?? null);

/** Null when finding them takes a look at all rows. */
function findKnownRows(request: BinRequest): CountedRows | null {
  return request.marks instanceof SelectedRows && !request.marks.isFound ? null : runNow(findRows(request));
}

/** The rows of a request as masks. */
function* findRows({ colors, marks, mask }: BinRequest): RowWork<CountedRows> {
  let marked = marks as RowMask | null;
  if (marks instanceof SelectedRows) {
    marked = yield* marks.findMask();
    if (marked !== null && mask !== null) marked = getCombinedRowMask(marked, mask, 'intersect');
  }
  return { colors: getClasses(colors), marks: marked, mask };
}

/** The rows of each bin, whatever their color. */
function sumClasses({ counts }: BinCounts, colors: RowColors | null, binCount: number): Uint32Array {
  if (!colors?.classes) return counts;
  const size = colors.palette.length;
  return Uint32Array.from({ length: binCount }, (_, bin) => {
    let count = 0;
    for (let place = bin * size; place < (bin + 1) * size; place += 1) count += counts[place]!;
    return count;
  });
}

/** A column with the numbers of categories. Numbers from `binCount` on belong to none. */
export function createCategoryGrid(binCount: number): BinGrid {
  return { binCount, firstBin: 0, last: Number.NaN, max: binCount - 0.5, min: -0.5, origin: 0, size: 1 };
}

/** The largest number below this one. */
function getPrevious(value: number): number {
  return -getNext(-value);
}

function joinRows(left: Uint32Array, right: Uint32Array): Uint32Array {
  const rows = new Uint32Array(left.length + right.length);
  rows.set(left);
  rows.set(right, left.length);
  return rows;
}

function stackColors({ counts, firstRows, firstValues }: BinCounts, { classes, palette }: RowColors, binCount: number): readonly BinStack[] {
  const size = palette.length;
  return Array.from({ length: binCount }, (_, bin) => {
    if (classes === null) return BinStack.fromCounts(new Map(counts[bin] === 0 ? [] : [[palette[0]!, { count: counts[bin]!, row: 0, value: 0 }]]));
    const colors = new Map<number, ColorCount>();
    for (let index = 0; index < size; index += 1) {
      const place = bin * size + index;
      const count = counts[place]!;
      if (count === 0) continue;
      addColor(colors, palette[index]!, { count, row: firstRows[place]!, value: firstValues[place]! });
    }
    return BinStack.fromCounts(colors);
  });
}

function addColor(colors: Map<number, ColorCount>, color: number, { count, row, value }: ColorCount): void {
  const known = colors.get(color);
  if (known === undefined) {
    colors.set(color, { count, row, value });
    return;
  }
  known.count += count;
  if (value < known.value || (value === known.value && row < known.row)) Object.assign(known, { row, value });
}
