import { countMaskedRows, type RowMask } from '../../client-data-view/core/rowMask.js';
import {
  clipToDomain, getPreparedNumbers, isCategoryParameter, measureHistogramDomain, normalizeRange,
  type HistogramAggregationPreparedState, type HistogramCalculatedDomain,
} from './aggregationPlanner.js';
import { hasRow } from './binCounts.js';
import { estimateBins, estimateChange, type KnownBins } from './binEstimate.js';
import type { BinGrid } from './binGrid.js';
import { BinRows, createCategoryGrid, GESTURE_MS, type BinCounting, type BinRequest, type BinSample, type CountedBins, type ReadOptions } from './binRows.js';
import { resolveHistogramContinuousBinSize } from './binSizePolicy.js';
import { createStackedBin, getBinStack, type BinStack } from './binStack.js';
import { isMany } from './colorClasses.js';
import { HistogramRows } from './histogramRows.js';
import { copyFields, once } from './lazyFields.js';
import type { SelectedRows } from './selectedRows.js';
import type {
  HistogramAggregationBuildMetrics,
  HistogramAggregationSet,
  HistogramBin,
  HistogramBinDescriptor,
  HistogramBinSizeState,
  HistogramCategorySpec,
  HistogramColumns,
  HistogramParameterKey,
  HistogramParameterSpec,
  HistogramPlotSpec,
  HistogramRange,
  HistogramSourceIndexArray,
  HistogramSubplotBins,
  HistogramSubplotId,
  HistogramSubplotSpec,
  HistogramValueColumn,
  HistogramViewport,
} from './types.js';

export type { HistogramCalculatedDomain } from './aggregationPlanner.js';

const DEFAULT_CONTINUOUS_BIN_COUNT = 20;
/** Texts that a column of categories looks up once. */
const MAX_KNOWN_TEXTS = 1 << 16;

export interface HistogramAggregationRequest {
  readonly binSizes?: readonly HistogramBinSizeState[];
  readonly hoverSourceIndex?: number | null;
  readonly includeMembership?: boolean;
  readonly preparedState?: HistogramAggregationPreparedState;
  readonly plotSpec: Pick<HistogramPlotSpec, 'parameters' | 'subplots'>;
  readonly selectedSourceIndices?:
    | HistogramSourceIndexArray
    | ReadonlySet<number>
    | readonly number[];
  readonly viewport?: HistogramViewport;
}

/** @internal */
export interface HistogramBuildRequest extends HistogramAggregationRequest {
  /** Whether the chart can draw estimates until the counts of many rows are there. */
  readonly canWait?: boolean;
  /** For who only wants to know how many rows the bars have. Bars that the chart shows can have more. */
  readonly needsOnlyCounts?: boolean;
  /** The engine knows its selection without a list of rows. */
  readonly selectedRows?: SelectedRows;
}

interface ContinuousBinPlan {
  readonly domain: HistogramRange;
  readonly totalBinCount: number;
  readonly binCount: number;
  readonly binSize: number;
  readonly globalIndexStart: number;
  readonly max: number;
  readonly min: number;
}

interface CategoryBinPlan {
  readonly categories: readonly HistogramCategorySpec[];
  readonly encodedToBin: ReadonlyMap<number, number>;
  readonly valueToBin: ReadonlyMap<string, number>;
}

/** What a subplot shows, before any row is counted. */
interface SubplotPlan {
  readonly bins: BinRows;
  /** Changes with the bins, but not with their rows. */
  readonly key: string;
  readonly parameter: HistogramParameterSpec;
  /** Whether `getPopulated` and `measure` know their results without a look at all rows. */
  readonly isMeasured: boolean;
  readonly resolution?: HistogramSubplotBins['continuousBinResolution'];
  /** The part of the bars that counts. */
  readonly visible?: HistogramRange;
  describe(bin: number): HistogramBinDescriptor;
  /** Smallest and largest value inside of the domain. */
  getPopulated?(): HistogramRange | undefined;
  measure(counted: CountedBins, totalCount: number, mask: RowMask | null): SubplotExtent;
}

interface SubplotExtent {
  readonly invalid: number;
  readonly missing: number;
  readonly outside: number;
  /** Visible rows without a bin. */
  readonly rest: number;
}

/** Which rows count, and how. */
interface SubplotFilter extends BinRequest {
  readonly hovered: readonly number[];
  /** Whether the rows are their own source. Finding out can take a look at all of them. */
  readonly isPlain: () => boolean;
  readonly sourceIndex: Uint32Array | undefined;
}

interface SubplotResult {
  readonly metrics: HistogramAggregationBuildMetrics;
  readonly subplot: HistogramSubplotBins;
}

/** About two frames. */
const MAX_WAIT_MS = 32;
const WHOLE_RANGE: HistogramRange = { max: Infinity, min: -Infinity };

/** @internal The last counts of a subplot. Most changes only need some of them again. */
export interface CachedSubplot extends SubplotResult {
  /** The bars before, for estimates while the counts of these are missing. */
  before: CachedSubplot | null;
  readonly counting: BinCounting;
  readonly filter: SubplotFilter;
  /** What the bars probably look like while their counts are missing. Null if these are there, or if they do not take long. */
  readonly getEstimate: () => readonly HistogramBin[] | null;
  readonly getSample: () => BinSample;
  /** The rows of all bins. Bars with another selection or other colors share the list. */
  readonly listRows: () => Uint32Array;
  /** The bars of the widest view so far, for estimates next to the last ones and for the way back. */
  overview: CachedSubplot | null;
  readonly plan: SubplotPlan;
  readonly rows: HistogramRows;
}

/** Counts of an aggregation that are still missing. Its bars and metrics count when somebody reads them. */
export interface PendingCounts {
  /** What to draw until then. */
  readonly estimate: HistogramAggregationSet;
  readonly isDone: boolean;
  readonly durationMs: number;
  /** The aggregation with the height of each bar, but without its colors. Counts what is missing for it at once. */
  getHeights(): HistogramAggregationSet;
  /** False as soon as `isCurrent` says that nobody needs the counts any more. */
  wait(isCurrent: () => boolean): Promise<boolean>;
}

const pendingCounts = new WeakMap<HistogramAggregationSet, PendingCounts>();
const estimates = new WeakSet<HistogramAggregationSet>();

/** @internal Null when all counts are there. */
export function getPendingCounts(aggregation: HistogramAggregationSet): PendingCounts | null {
  const pending = pendingCounts.get(aggregation);
  return pending === undefined || pending.isDone ? null : pending;
}

/** @internal For who needs the bins and not their counts. While some are missing, these have the counts of an estimate. */
export function getReadyBins(aggregation: HistogramAggregationSet): HistogramAggregationSet {
  return getPendingCounts(aggregation)?.estimate ?? aggregation;
}

/** @internal Whether its counts only fill the frames until the real ones are there. */
export function isEstimate(aggregation: HistogramAggregationSet): boolean {
  return estimates.has(aggregation);
}

/** @internal A copy that says how long its build took. */
export function withBuildMs(aggregation: HistogramAggregationSet, buildMs: number): HistogramAggregationSet {
  const pending = getPendingCounts(aggregation);
  if (pending === null) return { ...aggregation, metrics: { ...aggregation.metrics, aggregateBuildMs: buildMs } };
  const getMetrics = once(() => ({ ...aggregation.metrics, aggregateBuildMs: buildMs + pending.durationMs }));
  const copy = copyFields(aggregation, { get metrics() { return getMetrics(); } });
  pendingCounts.set(copy, pending);
  return copy;
}

/** @internal The cache can have counts of the same rows, or of the first ones of them. */
export interface HistogramBuildContext {
  readonly binSizes: ReadonlyMap<string, number>;
  readonly cache: Map<HistogramSubplotId, CachedSubplot>;
  /** The same for requests that only need counts. */
  readonly countCache?: Map<HistogramSubplotId, CachedSubplot>;
  /** Whether other data replaces the last one, whose bars say nothing about it. Then there is no estimate. */
  readonly isNewData?: boolean;
  /** The Rust backend always had its own answers for views next to the data and for category rows. */
  readonly isWasm: boolean;
  readonly preparedState?: HistogramAggregationPreparedState;
  readonly rows: HistogramRows;
}

/** @internal How much of the last result a build could use. */
export interface HistogramBuildCounters {
  /** Rows in the bins that were counted. */
  countedRows: number;
  reusedSubplots: number;
}

export function buildHistogramAggregation(
  columns: HistogramColumns,
  request: HistogramAggregationRequest,
): HistogramAggregationSet {
  const { activeMask, color, colorFormat, ids, sourceIndex, valuesByParameter } = columns;
  const { binSizes, hoverSourceIndex, includeMembership, plotSpec, preparedState, selectedSourceIndices: selected, viewport } = request;
  // Callers may write to their arrays between two calls, so only the numbers of a prepared state are known already.
  const rows = new HistogramRows(valuesByParameter, ids.length, getPreparedNumbers(preparedState));
  // New arrays, as the rows of a mask or a selection are known by their array.
  const result = buildHistogramBins({ activeMask: activeMask?.slice(), color, colorFormat, ids, sourceIndex, valuesByParameter }, {
    hoverSourceIndex, includeMembership, plotSpec,
    selectedSourceIndices: selected instanceof Uint32Array ? selected.slice() : selected, viewport,
  }, {
    // Preserve the parameter-wide defaults of the original WebGL2 helper.
    binSizes: createBinSizeLookup(binSizes, true),
    cache: new Map(),
    isWasm: false,
    preparedState,
    rows,
  });
  // The spread lists the rows of all bins.
  return { ...result, subplots: result.subplots.map((subplot) => ({ ...subplot })) };
}

/** @internal Engines with a backend choice scope named settings per subplot. */
export function buildHistogramBins(
  columns: HistogramColumns,
  request: HistogramBuildRequest,
  context: HistogramBuildContext,
  counters: HistogramBuildCounters = { countedRows: 0, reusedSubplots: 0 },
): HistogramAggregationSet {
  const { needsOnlyCounts = false } = request;
  const { rows } = context;
  const cache = needsOnlyCounts && context.countCache || context.cache;
  const parameterByKey = new Map(request.plotSpec.parameters.map((parameter) => [parameter.key, parameter]));
  const filter: SubplotFilter = {
    colors: needsOnlyCounts ? null : rows.getColors(columns),
    hovered: needsOnlyCounts ? [] : rows.getHoveredRows(normalizeOptionalSourceIndex(request.hoverSourceIndex), columns.sourceIndex),
    isPlain: () => rows.isPlain(columns.sourceIndex),
    mask: rows.getActiveMask(columns),
    marks: needsOnlyCounts ? null : rows.getSelectedRows(request.selectedRows ?? request.selectedSourceIndices, columns),
    sourceIndex: columns.sourceIndex,
  };
  const cached: CachedSubplot[] = [];
  const results = request.plotSpec.subplots.map((subplot): SubplotResult => {
    const parameter = parameterByKey.get(subplot.parameterKey);
    if (parameter === undefined || columns.valuesByParameter[parameter.key] === undefined) {
      return { metrics: EMPTY_METRICS, subplot: createEmptySubplot(subplot, 0) };
    }
    const known = cache.get(subplot.id);
    const plan = !isCategoryParameter(parameter) ? planNumbers(parameter, subplot, request, context)
      : known?.rows === rows && known.plan.parameter === parameter ? known.plan : planCategories(parameter, subplot, rows);
    const isAvailable = request.includeMembership !== false || (isCategoryParameter(parameter) && !context.isWasm);
    const canWait = request.canWait === true && context.isNewData !== true;
    const shown = needsOnlyCounts ? context.cache.get(subplot.id) : undefined;
    const isShown = shown?.rows === rows && shown.plan.key === plan.key && shown.filter.mask === filter.mask && isSameParameter(shown.plan.parameter, plan.parameter);
    const result = isShown ? shown : updateSubplot(known, plan, rows, subplot, filter, isAvailable, canWait, counters);
    cache.set(subplot.id, result);
    cached.push(result);
    // Different requests can clamp to the same grid. Reuse its bins while
    // reporting the current request without changing old snapshots.
    return result.plan.resolution?.requestedBinSize === plan.resolution?.requestedBinSize ? result : {
      get metrics() { return result.metrics; },
      subplot: copyHistogramSubplot(result.subplot, { continuousBinResolution: plan.resolution }),
    };
  });
  const aggregation: HistogramAggregationSet = {
    get metrics() { return sumMetrics(results.map((result) => result.metrics)); },
    mode: 'histogram', pointCount: columns.ids.length, subplots: results.map(({ subplot }) => subplot),
  };
  // One look at the rows is enough for the colors of all subplots.
  rows.means.shown = isMany(filter.colors) ? [...new Set(cached.map(({ plan }) => plan.bins))] : undefined;
  for (const result of cached) {
    result.getEstimate();
    if (!result.counting.isDone) continue;
    result.before = null;
    void result.subplot.bins;
  }
  rows.means.elsewhere?.prepare(cached.map(({ plan }) => plan.bins.values));
  const missing = cached.filter(({ counting }) => !counting.isDone);
  if (missing.length === 0) return { ...aggregation };
  pendingCounts.set(aggregation, createPendingCounts(aggregation, cached, missing));
  return aggregation;
}

function createPendingCounts(
  aggregation: HistogramAggregationSet, cached: readonly CachedSubplot[], missing: readonly CachedSubplot[],
): PendingCounts {
  const subplots = aggregation.subplots.map((subplot) => {
    const { getEstimate, plan } = cached.find((result) => result.subplot.subplotId === subplot.subplotId) ?? {};
    const bins = getEstimate?.();
    return bins ? copyHistogramSubplot(subplot, plan!.isMeasured ? { bins } : { bins, domain: undefined }) : subplot;
  });
  const estimate: HistogramAggregationSet = {
    metrics: sumMetrics(subplots.map(({ bins }) => ({
      ...EMPTY_METRICS, binCount: bins.length, colorSegmentCount: bins.reduce((sum, bin) => sum + (getBinStack(bin) ?? bin.stack).length, 0),
    }))),
    mode: 'histogram', pointCount: aggregation.pointCount, subplots,
  };
  estimates.add(estimate);
  const getHeights = once((): HistogramAggregationSet => ({
    metrics: estimate.metrics, mode: 'histogram', pointCount: aggregation.pointCount,
    subplots: aggregation.subplots.map((subplot) => {
      const { counting, filter, plan } = missing.find((result) => result.subplot.subplotId === subplot.subplotId) ?? {};
      if (!counting || counting.isDone) return subplot;
      const counts = Array.from(plan!.bins.countHeights(filter!));
      return copyHistogramSubplot(subplot, {
        bins: counts.map((totalCount, bin) => createStackedBin({ descriptor: plan!.describe(bin), selectedCount: 0, totalCount }, undefined)),
      });
    }),
  }));
  return {
    get durationMs() { return Math.max(...missing.map(({ counting }) => counting.durationMs)); },
    estimate,
    getHeights,
    get isDone() { return missing.every(({ counting }) => counting.isDone); },
    wait: async (isCurrent) => (await Promise.all(missing.map(({ counting }) => counting.wait(isCurrent)))).every(Boolean),
  };
}

function sumMetrics(parts: readonly HistogramAggregationBuildMetrics[]): HistogramAggregationBuildMetrics {
  const metrics = { ...EMPTY_METRICS };
  for (const part of parts) for (const key of METRIC_KEYS) metrics[key] += part[key];
  return metrics;
}

function updateSubplot(
  known: CachedSubplot | undefined,
  plan: SubplotPlan,
  rows: HistogramRows,
  subplot: HistogramSubplotSpec,
  filter: SubplotFilter,
  isAvailable: boolean,
  canWait: boolean,
  counters: HistogramBuildCounters,
): CachedSubplot {
  // Gestures often return to the widest view, whose bars are still there.
  const alike = [known, known?.overview].find((other) => other?.plan.key === plan.key && isSameParameter(other.plan.parameter, plan.parameter));
  const same = alike?.rows === rows ? alike : undefined;
  if (alike && !same) plan.bins.extend(alike.plan.bins);
  const isSameCount = same?.filter.mask === filter.mask && same.filter.colors === filter.colors && same.filter.marks === filter.marks &&
    !same.counting.isCancelled;
  if (isSameCount && same.filter.sourceIndex === filter.sourceIndex && equalLists(same.filter.hovered, filter.hovered) &&
    (!isAvailable || same.subplot.sourceIndicesAvailable)) {
    counters.reusedSubplots += 1;
    return same;
  }
  // Bins of before may already know their rows.
  const current = same?.plan ?? plan;
  const counting = isSameCount ? same.counting : current.bins.count(filter);
  const isLongWait = (rows.means.waitedMs ?? 0) > MAX_WAIT_MS;
  if (known?.rows === rows) {
    if (known.plan.key !== plan.key) {
      const now = performance.now();
      if (now - (rows.means.changedAt ?? -Infinity) < GESTURE_MS) rows.means.movedAt = now;
      rows.means.changedAt = now;
    }
    // Quick counts are the next pictures of a gesture. For long ones there is an estimate, and only the last one matters.
    else if (isLongWait && (known.filter.colors !== filter.colors || known.filter.mask !== filter.mask)) {
      if (!known.counting.isDone) rows.means.overtakenAt = performance.now();
      known.counting.cancel();
    }
  }
  // Only bars of the same column tell something about the new ones.
  const isSameColumn = known?.plan.parameter.key === plan.parameter.key && (known.plan.key === plan.key || (known.plan.visible && plan.visible));
  // During a long gesture, some of the bars before never got their counts.
  const last = isSameColumn ? findCounted(known) : null;
  if (last !== null) last.before = null;
  const overview = last?.overview && isWider(last.overview, last) ? last.overview : last;
  // Older bars are no longer needed.
  if (overview !== null) overview.overview = null;
  const getSample = same && isSameCount ? same.getSample : createSampler(current.bins, filter);
  const hasSameRows = same?.filter.mask === filter.mask && same.filter.sourceIndex === filter.sourceIndex;
  const listRows = hasSameRows ? same.listRows : createRowLister(current.bins, filter);
  const getEstimate = once(() => {
    if (!canWait || !current.bins.isLongCount(filter)) counting.read();
    if (counting.isDone) return null;
    if (last?.plan.key !== current.key) return estimateSubplot(current, filter, getSample, [last, overview]);
    // New rows of a stream and quick counts are there before anyone misses them.
    if (!isLongWait || current.bins.hasEarlier(filter)) return last.subplot.bins;
    return estimateChange(last.subplot.bins, last.getSample(), getSample(), last.filter.colors === filter.colors);
  });
  // A count that has not started yet has lost its turn.
  const before = counting.isDone || !isSameColumn ? null : known.counting.isStarted ? known : known.before;
  const draft = { before, counting, filter, getEstimate, getSample, listRows, overview, plan: current, rows };
  return Object.assign(createSubplotResult(draft, subplot, isAvailable, isSameCount ? undefined : counters), draft);
}

/** Not in the function above, where the sample would keep all results before this one. */
const createSampler = (bins: BinRows, filter: SubplotFilter) => once(() => bins.sample(filter));

/** Listing the rows of a large dataset takes time and memory, so it waits until somebody asks. */
const createRowLister = (bins: BinRows, { mask, sourceIndex }: SubplotFilter) => once(() => toSourceIndices(bins.readAll(mask), sourceIndex));

/** Replaces the rows with the numbers that the application has for them. */
function toSourceIndices(rows: Uint32Array, sourceIndex: Uint32Array | undefined): Uint32Array {
  if (sourceIndex !== undefined) for (let index = 0; index < rows.length; index += 1) rows[index] = sourceIndex[rows[index]!] ?? rows[index]!;
  return rows;
}

/** A client view describes its parameters anew when rows are added. The key of a plan has the domain, and the texts of times follow from their numbers. */
function isSameParameter(left: HistogramParameterSpec, right: HistogramParameterSpec): boolean {
  return left === right || [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) =>
    key === 'domain' || key === 'epochNsValues' || left[key as keyof HistogramParameterSpec] === right[key as keyof HistogramParameterSpec]);
}

/** A sample of the rows fills the parts of the view that no bars have shown yet. */
function estimateSubplot(
  { bins, describe, visible = WHOLE_RANGE }: SubplotPlan, filter: SubplotFilter, getSample: () => BinSample, known: readonly (CachedSubplot | null)[],
): readonly HistogramBin[] {
  const whole = bins.findWholeBars(filter);
  if (whole !== null) return whole.map((stack, bin) => createWholeBin(describe(bin), stack, visible));
  const bars = known.filter((other) => other !== null).map(getKnownBins);
  if (!bars.some(({ visible: { max, min } }) => min <= visible.min && max >= visible.max)) {
    const { counts, marked, rowsPerSample, stacks } = getSample();
    bars.push({
      bins: Array.from(counts, (totalCount, bin) => createStackedBin({ descriptor: describe(bin), selectedCount: marked?.[bin] ?? 0, totalCount }, stacks?.[bin])),
      rowsPerSample, visible,
    });
  }
  return estimateBins({ binCount: bins.grid.binCount, describe, visible }, bars);
}

/** The rows of a bar that the view cuts off are taken as spread evenly. */
function createWholeBin(descriptor: HistogramBinDescriptor, stack: BinStack, visible: HistogramRange): HistogramBin {
  const { max, min } = descriptor;
  const share = (Math.min(max, visible.max) - Math.max(min, visible.min)) / (max - min);
  const shown = share < 1 ? stack.resize(Math.max(0, share) * stack.rowCount) : stack;
  return createStackedBin({ descriptor, selectedCount: 0, totalCount: shown.rowCount }, shown);
}

function findCounted(subplot: CachedSubplot | null): CachedSubplot | null {
  while (subplot !== null && !subplot.counting.isDone) subplot = subplot.before;
  return subplot;
}

function getKnownBins({ plan, subplot }: CachedSubplot): KnownBins {
  return { bins: subplot.bins, visible: plan.visible ?? WHOLE_RANGE };
}

function isWider({ plan: { visible: left } }: CachedSubplot, { plan: { visible: right } }: CachedSubplot): boolean {
  return left !== undefined && right !== undefined && left.max - left.min > right.max - right.min;
}

function createSubplotResult(
  { counting, filter, listRows, plan }: Pick<CachedSubplot, 'counting' | 'filter' | 'listRows' | 'plan'>,
  { id: subplotId, parameterKey }: HistogramSubplotSpec,
  isAvailable: boolean,
  counters: HistogramBuildCounters | undefined,
): SubplotResult {
  const readResult = once(() => {
    const counted = counting.read();
    const { counts, marked, stacks } = counted;
    const totalCount = counts.reduce((sum, count) => sum + count, 0);
    const { invalid, missing, outside, rest } = plan.measure(counted, totalCount, filter.mask);
    if (counters !== undefined) counters.countedRows += totalCount + rest;
    const hovered = new Set(filter.hovered.filter((row) => hasRow(filter.mask, row)).map((row) => plan.bins.findBin(row)));
    let offset = 0;
    let colorSegmentCount = 0;
    const bins = Array.from(counts, (count, bin): HistogramBin => {
      // Without a color column, leave the stack empty so the theme's bar color applies.
      const stack = stacks?.[bin];
      colorSegmentCount += stack?.length ?? 0;
      offset += count;
      return createStackedBin({
        descriptor: plan.describe(bin),
        hovered: hovered.has(bin),
        membership: { count, offset: offset - count, sourceIndicesAvailable: isAvailable },
        selectedCount: marked?.[bin] ?? 0,
        totalCount: count,
      }, stack);
    });
    return {
      bins,
      metrics: {
        binCount: bins.length,
        colorSegmentCount,
        excludedValueCount: invalid + missing + outside,
        invalidValueCount: invalid,
        missingValueCount: missing,
        outOfDomainValueCount: outside,
        sourceIndexCount: totalCount,
        totalCount,
      },
    };
  });
  const getDomain = once(() => plan.getPopulated?.());
  const subplot: HistogramSubplotBins = {
    binCount: plan.bins.grid.binCount,
    get bins() { return readResult().bins; },
    continuousBinResolution: plan.resolution,
    dataMode: 'histogram',
    get domain() { return getDomain(); },
    parameterKey,
    get sourceIndices() { return isAvailable ? listRows() : undefined; },
    sourceIndicesAvailable: isAvailable,
    sourceIndicesState: isAvailable ? 'available' : 'pending',
    subplotId,
  };
  if (isAvailable) {
    binReaders.set(subplot, {
      read: (bins, options) => toSourceIndices(plan.bins.read(bins, filter.mask, options), filter.sourceIndex),
      select: (bins, count) => filter.isPlain() ? plan.bins.select(bins, filter.mask, count) : null,
    });
  }
  return { get metrics() { return readResult().metrics; }, subplot };
}

function planNumbers(
  parameter: HistogramParameterSpec, subplot: HistogramSubplotSpec,
  { viewport }: HistogramAggregationRequest, { binSizes, isWasm, preparedState, rows }: HistogramBuildContext,
): SubplotPlan {
  const numbers = rows.getNumbers(parameter.key)!.rows;
  const prepared = preparedState?.parameterPlanByKey.get(parameter.key);
  const getDomain = () => prepared?.kind === 'continuous' ? prepared.domain : measureHistogramDomain(rows, parameter);
  const { domain: given } = prepared?.kind === 'continuous' ? prepared.parameter : parameter;
  // With a given domain, the first bars do not have to wait for a look at all values.
  const range = given ? normalizeRange(given) : getDomain().range;
  const view = viewport?.subplotById[subplot.id]?.x;
  // The Rust backend, which needed a domain, always gave an empty view one unit of width, TypeScript nothing to count.
  const visible = clipToDomain(range, view) ?? (isWasm && given && view !== undefined ? normalizeRange({
    max: Math.min(range.max, view.max), min: Math.max(range.min, view.min),
  }) : null);
  const resolution = resolveHistogramContinuousBinSize({
    parameter: prepared?.kind === 'continuous' ? prepared.parameter : parameter,
    requestedBinSize: getRequestedBinSize(binSizes, subplot.id, parameter.key),
    visibleRange: visible ?? range,
  });
  const plan = createContinuousBinPlan(range, resolution);
  const grid = createBinGrid(plan, visible && {
    max: Math.min(range.max, resolution.visibleRange.max),
    min: Math.max(range.min, resolution.visibleRange.min),
  });
  return {
    bins: new BinRows(numbers.values, grid, rows.means, () => numbers.measureInSteps(range), numbers.byNumber, (own) => numbers.wide.find(own, range), numbers.order),
    describe: (bin) => createContinuousBinDescriptor(subplot.id, parameter.key, bin, plan),
    getPopulated() {
      const { max, min } = numbers.measure(range);
      return min <= max ? normalizeRange({ max, min }) : undefined;
    },
    get isMeasured() { return numbers.isMeasured(range); },
    key: [...Object.values(grid), ...Object.values(resolution.visibleRange), plan.min, plan.domain.max].join(),
    measure({ dropped }) {
      const { invalidValueCount, missingValueCount, outOfDomainValueCount } = getDomain();
      return { invalid: invalidValueCount, missing: missingValueCount, outside: outOfDomainValueCount + dropped, rest: dropped };
    },
    parameter,
    resolution,
    visible: { max: grid.max, min: grid.min },
  };
}

/** @internal Which rows are in the bins of a plan. Bins at the edge of the view only count their visible rows. */
export function createBinGrid(plan: ContinuousBinPlan, visible: HistogramRange | null): BinGrid {
  return {
    binCount: plan.binCount, firstBin: plan.globalIndexStart, last: plan.max,
    max: visible?.max ?? -Infinity, min: visible?.min ?? Infinity, origin: plan.domain.min, size: plan.binSize,
  };
}

function planCategories(parameter: HistogramParameterSpec, subplot: HistogramSubplotSpec, rows: HistogramRows): SubplotPlan {
  const plan = createCategoryBinPlan(parameter);
  const column = rows.valuesByParameter[parameter.key]!;
  const bins = createCategoryBinRows(rows, parameter, plan);
  return {
    bins,
    describe: (bin) => createCategoryBinDescriptor(subplot.id, parameter.key, bin, plan),
    isMeasured: true,
    key: 'categories',
    measure(_, totalCount, mask) {
      const rest = (mask === null ? column.length : countMaskedRows(mask, column.length)) - totalCount;
      const missing = ArrayBuffer.isView(column) || rest === 0 ? 0 : bins.countValue(plan.categories.length + 1, mask);
      return { invalid: rest - missing, missing, outside: 0, rest };
    },
    parameter,
  };
}

/** @internal */
export function createCategoryBinRows(
  rows: HistogramRows, parameter: HistogramParameterSpec, plan = createCategoryBinPlan(parameter),
): BinRows {
  const column = rows.valuesByParameter[parameter.key]!;
  const { categories } = plan;
  const isIndex = (column instanceof Uint8Array || column instanceof Uint16Array || column instanceof Uint32Array) &&
    categories.every(({ encoded }, index) => encoded === index);
  if (isIndex) return new BinRows(column, createCategoryGrid(categories.length), rows.means);
  return rows.getCategories(parameter.key, JSON.stringify(categories.map(({ encoded, value }) => [encoded, value])), createBinFinder(plan), categories.length);
}

export function calculateHistogramDomain(
  columns: Pick<HistogramColumns, 'valuesByParameter'>,
  parameter: HistogramParameterSpec,
): HistogramCalculatedDomain {
  return measureHistogramDomain(new HistogramRows(columns.valuesByParameter, 0), parameter);
}

interface BinReader {
  read(bins: ReadonlySet<number>, options: ReadOptions): Uint32Array;
  /** Null when the rows of the chart are not the source rows. */
  readonly select: (bins: ReadonlySet<number>, count: number) => SelectedRows | null;
}

const binReaders = new WeakMap<HistogramSubplotBins, BinReader>();

/** @internal A copy with other fields. A spread would list all rows of the subplot. */
export function copyHistogramSubplot(
  subplot: HistogramSubplotBins, changes: Partial<HistogramSubplotBins>,
): HistogramSubplotBins {
  const copy = copyFields(subplot, changes) as HistogramSubplotBins;
  const reader = binReaders.get(subplot);
  if (reader !== undefined && copy.sourceIndicesAvailable) binReaders.set(copy, reader);
  return copy;
}

export function materializeHistogramBinSourceIndices(
  subplot: HistogramSubplotBins,
  binIndex: number,
): HistogramSourceIndexArray {
  return readHistogramBinRows(subplot, binIndex, { isOrdered: true, limit: Infinity });
}

/** @internal Source rows of a bin. Without an order they are only good as a set. */
export function readHistogramBinRows(
  subplot: HistogramSubplotBins, binIndex: number, options: ReadOptions,
): HistogramSourceIndexArray {
  const membership = subplot.bins[binIndex]?.membership;
  if (membership === undefined || !membership.sourceIndicesAvailable) return new Uint32Array(0);
  const reader = binReaders.get(subplot);
  if (reader !== undefined) return reader.read(new Set([binIndex]), options);
  return subplot.sourceIndices?.subarray(
    membership.offset,
    membership.offset + Math.min(options.limit, membership.count),
  ) ?? new Uint32Array(0);
}

/** @internal All source rows of some bins, only good as a set. Null when some are missing. */
export function listHistogramBins(subplot: HistogramSubplotBins, bins: ReadonlySet<number>): readonly Uint32Array[] | null {
  const options: ReadOptions = { isOrdered: false, limit: Infinity };
  const reader = binReaders.get(subplot);
  // One look at the rows finds those of all bins.
  const lists = reader ? [reader.read(bins, options)] : Array.from(bins, (bin) => readHistogramBinRows(subplot, bin, options));
  const count = [...bins].reduce((sum, bin) => sum + (subplot.bins[bin]?.membership?.count ?? 0), 0);
  return lists.reduce((sum, { length }) => sum + length, 0) < count ? null : lists;
}

/** @internal The rows of some bins, without looking for them. Null when only lists of them are known. */
export function selectHistogramBins(subplot: HistogramSubplotBins, bins: ReadonlySet<number>): SelectedRows | null {
  const count = [...bins].reduce((sum, bin) => sum + (subplot.bins[bin]?.totalCount ?? 0), 0);
  return binReaders.get(subplot)?.select(bins, count) ?? null;
}

export function createContinuousBinPlan(
  domainRange: HistogramRange,
  resolution: HistogramSubplotBins['continuousBinResolution'],
): ContinuousBinPlan {
  const normalizedDomain = normalizeRange(domainRange);
  const visibleRange = resolution?.visibleRange ?? normalizedDomain;
  const normalizedVisible = normalizeRange({
    max: Math.min(normalizedDomain.max, visibleRange.max),
    min: Math.max(normalizedDomain.min, visibleRange.min),
  });
  const span = normalizedDomain.max - normalizedDomain.min;
  const binSize = resolution?.effectiveBinSize ?? (span > 0 ? span / DEFAULT_CONTINUOUS_BIN_COUNT : 1);
  const totalBinCount = Math.max(1, Math.ceil(span / binSize));
  const globalIndexStart = Math.max(
    0,
    Math.min(
      totalBinCount - 1,
      Math.floor((normalizedVisible.min - normalizedDomain.min) / binSize),
    ),
  );
  const globalIndexEnd = Math.max(
    globalIndexStart,
    Math.min(
      totalBinCount - 1,
      Math.ceil((normalizedVisible.max - normalizedDomain.min) / binSize) - 1,
    ),
  );
  const min = normalizedDomain.min + globalIndexStart * binSize;
  const max =
    globalIndexEnd === totalBinCount - 1
      ? normalizedDomain.max
      : Math.min(
          normalizedDomain.max,
          normalizedDomain.min + (globalIndexEnd + 1) * binSize,
        );

  return {
    domain: normalizedDomain,
    totalBinCount,
    binCount: globalIndexEnd - globalIndexStart + 1,
    binSize,
    globalIndexStart,
    max,
    min,
  };
}

export function createCategoryBinPlan(parameter: HistogramParameterSpec): CategoryBinPlan {
  const categories =
    parameter.categories !== undefined
      ? [...parameter.categories].sort(compareCategories)
      : createDefaultCategories(parameter);
  const encodedToBin = new Map<number, number>();
  const valueToBin = new Map<string, number>();

  for (let index = 0; index < categories.length; index += 1) {
    const category = categories[index];
    if (category === undefined) {
      continue;
    }

    encodedToBin.set(category.encoded, index);
    valueToBin.set(createCategoryValueKey(category.value), index);
  }

  return {
    categories,
    encodedToBin,
    valueToBin,
  };
}

function createDefaultCategories(
  parameter: HistogramParameterSpec,
): HistogramCategorySpec[] {
  if (parameter.kind === 'boolean') {
    return [
      { encoded: 0, label: 'False', value: false },
      { encoded: 1, label: 'True', value: true },
    ];
  }

  return [];
}

function createContinuousBinDescriptor(
  subplotId: HistogramSubplotId,
  parameterKey: HistogramParameterKey,
  binIndex: number,
  plan: ContinuousBinPlan,
): HistogramBinDescriptor {
  const min = plan.min + binIndex * plan.binSize;
  const max = binIndex === plan.binCount - 1 ? plan.max : Math.min(plan.domain.max, min + plan.binSize);

  return {
    center: (min + max) / 2,
    index: plan.globalIndexStart + binIndex,
    max,
    min,
    parameterKey,
    subplotId,
  };
}

function createCategoryBinDescriptor(
  subplotId: HistogramSubplotId,
  parameterKey: HistogramParameterKey,
  binIndex: number,
  plan: CategoryBinPlan,
): HistogramBinDescriptor {
  const category = plan.categories[binIndex];
  const encoded = category?.encoded ?? binIndex;

  return {
    category,
    center: encoded,
    index: binIndex,
    max: encoded + 0.5,
    min: encoded - 0.5,
    parameterKey,
    subplotId,
  };
}

/** The same as `getCategoryBinIndex`, with a memory for truth values, small whole numbers and texts, which most columns repeat. */
function createBinFinder(plan: CategoryBinPlan): (value: HistogramValueColumn[number]) => number {
  const byNumber = Int32Array.from({ length: 256 }, (_, value) => getCategoryBinIndex(value, plan));
  const [no, yes] = [getCategoryBinIndex(false, plan), getCategoryBinIndex(true, plan)];
  const byText = new Map<string, number>();
  return (value) => {
    if (typeof value === 'number') return byNumber[value] ?? getCategoryBinIndex(value, plan);
    if (typeof value === 'boolean') return value ? yes : no;
    if (typeof value !== 'string') return getCategoryBinIndex(value, plan);
    let bin = byText.get(value);
    if (bin === undefined) {
      bin = getCategoryBinIndex(value, plan);
      if (byText.size < MAX_KNOWN_TEXTS) byText.set(value, bin);
    }
    return bin;
  };
}

function getCategoryBinIndex(
  value: bigint | boolean | number | string | null | undefined,
  plan: CategoryBinPlan,
): number {
  if (isMissingValue(value)) {
    return -1;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? plan.encodedToBin.get(value) ?? -1 : -1;
  }

  if (typeof value === 'bigint') {
    const encoded = Number(value);
    return Number.isSafeInteger(encoded) ? plan.encodedToBin.get(encoded) ?? -1 : -1;
  }

  return plan.valueToBin.get(createCategoryValueKey(value)) ?? -1;
}

function compareCategories(
  left: HistogramCategorySpec,
  right: HistogramCategorySpec,
): number {
  return (left.order ?? left.encoded) - (right.order ?? right.encoded);
}

function createCategoryValueKey(value: boolean | number | string): string {
  return `${typeof value}:${String(value)}`;
}

function isMissingValue(
  value: bigint | boolean | number | string | null | undefined,
): value is null | undefined {
  return value === null || value === undefined;
}

export function createBinSizeLookup(
  binSizes: readonly HistogramBinSizeState[] | undefined,
  inheritByParameter = false,
): ReadonlyMap<string, number> {
  const lookup = new Map<string, number>();
  if (binSizes === undefined) {
    return lookup;
  }

  for (const binSize of binSizes) {
    if (binSize.mode !== 'continuous') {
      continue;
    }

    lookup.set(
      createBinSizeLookupKey(binSize.subplotId, binSize.parameterKey),
      binSize.binSize,
    );
    if (inheritByParameter) {
      lookup.set(createBinSizeLookupKey('', binSize.parameterKey), binSize.binSize);
    }
  }

  return lookup;
}

export function getRequestedBinSize(
  lookup: ReadonlyMap<string, number>,
  subplotId: HistogramSubplotId,
  parameterKey: HistogramParameterKey,
): number | null {
  // A named setting applies to that subplot only. An explicit empty ID
  // is the parameter-wide default for other subplots.
  return (
    lookup.get(createBinSizeLookupKey(subplotId, parameterKey)) ??
    lookup.get(createBinSizeLookupKey('', parameterKey)) ??
    null
  );
}

function createBinSizeLookupKey(
  subplotId: HistogramSubplotId,
  parameterKey: HistogramParameterKey,
): string {
  return `${subplotId}\u0000${parameterKey}`;
}

function normalizeOptionalSourceIndex(sourceIndex: number | null | undefined): number | null {
  return typeof sourceIndex === 'number' && Number.isFinite(sourceIndex)
    ? sourceIndex
    : null;
}

function createEmptySubplot(
  subplot: HistogramSubplotSpec,
  binCount: number,
): HistogramSubplotBins {
  return {
    binCount,
    bins: [],
    dataMode: 'histogram',
    parameterKey: subplot.parameterKey,
    sourceIndices: new Uint32Array(0),
    sourceIndicesAvailable: true,
    sourceIndicesState: 'available',
    subplotId: subplot.id,
  };
}

function equalLists(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

const EMPTY_METRICS = {
  binCount: 0,
  colorSegmentCount: 0,
  excludedValueCount: 0,
  invalidValueCount: 0,
  missingValueCount: 0,
  outOfDomainValueCount: 0,
  sourceIndexCount: 0,
  totalCount: 0,
};
const METRIC_KEYS = Object.keys(EMPTY_METRICS) as (keyof typeof EMPTY_METRICS)[];
