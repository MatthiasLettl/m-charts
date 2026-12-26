import { countMaskedRows, type RowMask } from '../../client-data-view/core/rowMask.js';
import {
  clipToDomain, getPreparedNumbers, isCategoryParameter, measureHistogramDomain, normalizeRange,
  type HistogramAggregationPreparedState, type HistogramCalculatedDomain,
} from './aggregationPlanner.js';
import { CategoryBinRows, NumberBinRows, hasRow, type BinRows, type CountedBins, type ReadColor, type ReadOptions } from './binRows.js';
import { resolveHistogramContinuousBinSize } from './binSizePolicy.js';
import { HistogramRows } from './histogramRows.js';
import type { BinGrid, RowColors } from './rowPasses.js';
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
  HistogramViewport,
} from './types.js';

export type { HistogramCalculatedDomain } from './aggregationPlanner.js';

const DEFAULT_CONTINUOUS_BIN_COUNT = 20;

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
  readonly resolution?: HistogramSubplotBins['continuousBinResolution'];
  describe(bin: number): HistogramBinDescriptor;
  measure(counted: CountedBins, totalCount: number, mask: RowMask | null): SubplotExtent;
}

interface SubplotExtent {
  readonly invalid: number;
  readonly missing: number;
  readonly outside: number;
  /** Smallest and largest value inside of the domain. */
  readonly populated?: HistogramRange;
  /** Visible rows without a bin. */
  readonly rest: number;
}

/** Which rows count, and how. */
interface SubplotFilter {
  readonly colors: ReadColor | RowColors | null;
  readonly hovered: readonly number[];
  readonly mask: RowMask | null;
  readonly selected: RowMask | null;
  readonly sourceIndex: Uint32Array | undefined;
}

interface SubplotResult {
  readonly metrics: HistogramAggregationBuildMetrics;
  readonly subplot: HistogramSubplotBins;
}

/** @internal The last counts of a subplot. Most changes only need some of them again. */
export interface CachedSubplot extends SubplotResult {
  readonly counted: CountedBins;
  readonly filter: SubplotFilter;
  readonly plan: SubplotPlan;
  readonly rows: HistogramRows;
  readonly selectedCounts: Uint32Array | null;
}

/** @internal The cache can have counts of the same rows, or of the first ones of them. */
export interface HistogramBuildContext {
  readonly binSizes: ReadonlyMap<string, number>;
  readonly cache: Map<HistogramSubplotId, CachedSubplot>;
  /** The Rust backend always had its own answers for views next to the data and for category rows. */
  readonly isWasm: boolean;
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
    hoverSourceIndex, includeMembership, plotSpec, preparedState,
    selectedSourceIndices: selected instanceof Uint32Array ? selected.slice() : selected, viewport,
  }, {
    // Preserve the parameter-wide defaults of the original WebGL2 helper.
    binSizes: createBinSizeLookup(binSizes, true),
    cache: new Map(),
    isWasm: false,
    rows,
  });
  // The spread lists the rows of all bins.
  return { ...result, subplots: result.subplots.map((subplot) => ({ ...subplot })) };
}

/** @internal Engines with a backend choice scope named settings per subplot. */
export function buildHistogramBins(
  columns: HistogramColumns,
  request: HistogramAggregationRequest,
  context: HistogramBuildContext,
  counters: HistogramBuildCounters = { countedRows: 0, reusedSubplots: 0 },
): HistogramAggregationSet {
  const { cache, rows } = context;
  const parameterByKey = new Map(request.plotSpec.parameters.map((parameter) => [parameter.key, parameter]));
  const filter: SubplotFilter = {
    colors: rows.getColors(columns),
    hovered: rows.getHoveredRows(normalizeOptionalSourceIndex(request.hoverSourceIndex), columns.sourceIndex),
    mask: columns.activeMask ?? null,
    selected: rows.getSelectedRows(request.selectedSourceIndices, columns),
    sourceIndex: columns.sourceIndex,
  };
  const results = request.plotSpec.subplots.map((subplot): SubplotResult => {
    const parameter = parameterByKey.get(subplot.parameterKey);
    if (parameter === undefined || columns.valuesByParameter[parameter.key] === undefined) {
      return { metrics: EMPTY_METRICS, subplot: createEmptySubplot(subplot, 0) };
    }
    const known = cache.get(subplot.id);
    const plan = !isCategoryParameter(parameter) ? planNumbers(parameter, subplot, request, context)
      : known?.rows === rows && known.plan.parameter === parameter ? known.plan : planCategories(parameter, subplot, rows);
    const isAvailable = request.includeMembership !== false || (isCategoryParameter(parameter) && !context.isWasm);
    const result = updateSubplot(known, plan, subplot, filter, isAvailable, rows, counters);
    cache.set(subplot.id, result);
    // Different requests can clamp to the same grid. Reuse its bins while
    // reporting the current request without changing old snapshots.
    return result.plan.resolution?.requestedBinSize === plan.resolution?.requestedBinSize ? result
      : { ...result, subplot: copyHistogramSubplot(result.subplot, { continuousBinResolution: plan.resolution }) };
  });
  const metrics = { ...EMPTY_METRICS };
  for (const result of results) {
    for (const key of METRIC_KEYS) metrics[key] += result.metrics[key];
  }
  return { metrics, mode: 'histogram', pointCount: columns.ids.length, subplots: results.map(({ subplot }) => subplot) };
}

function updateSubplot(
  known: CachedSubplot | undefined,
  plan: SubplotPlan,
  subplot: HistogramSubplotSpec,
  filter: SubplotFilter,
  isAvailable: boolean,
  rows: HistogramRows,
  counters: HistogramBuildCounters,
): CachedSubplot {
  const hasSameBins = known !== undefined && known.plan.key === plan.key && known.plan.parameter === plan.parameter;
  const isSamePlan = hasSameBins && known.rows === rows;
  if (hasSameBins && !isSamePlan) plan.bins.extend(known.plan.bins);
  const isSameCount = isSamePlan && known.filter.mask === filter.mask && known.filter.colors === filter.colors;
  const isSameSelection = isSameCount && known.filter.selected === filter.selected;
  if (isSameSelection && known.filter.sourceIndex === filter.sourceIndex && equalLists(known.filter.hovered, filter.hovered) &&
    (!isAvailable || known.subplot.sourceIndicesAvailable)) {
    counters.reusedSubplots += 1;
    return known;
  }
  // Bins of before may already know their rows.
  const current = isSamePlan ? known.plan : plan;
  const counted = isSameCount ? known.counted : current.bins.count(filter.mask, filter.colors);
  const selectedCounts = isSameSelection ? known.selectedCounts
    : filter.selected === null ? null : current.bins.countMarked(filter.selected);
  const totalCount = counted.counts.reduce((sum, count) => sum + count, 0);
  const extent = current.measure(counted, totalCount, filter.mask);
  if (!isSameSelection) counters.countedRows += totalCount + extent.rest;
  const draft = { counted, filter, plan: current, rows, selectedCounts };
  return { ...draft, ...createSubplotResult(draft, subplot, totalCount, extent, isAvailable) };
}

function createSubplotResult(
  { counted, filter, plan, selectedCounts }: Pick<CachedSubplot, 'counted' | 'filter' | 'plan' | 'selectedCounts'>,
  { id: subplotId, parameterKey }: HistogramSubplotSpec,
  totalCount: number,
  { invalid, missing, outside, populated }: SubplotExtent,
  isAvailable: boolean,
): SubplotResult {
  const { counts, stacks } = counted;
  const hovered = new Set(filter.hovered.filter((row) => hasRow(filter.mask, row)).map((row) => plan.bins.findBin(row)));
  let offset = 0;
  let colorSegmentCount = 0;
  const bins = Array.from(counts, (count, bin): HistogramBin => {
    // Without a color column, leave the stack empty so the theme's bar color applies.
    const stack = stacks?.[bin] ?? [];
    colorSegmentCount += stack.length;
    offset += count;
    return {
      descriptor: plan.describe(bin),
      hovered: hovered.has(bin),
      membership: { count, offset: offset - count, sourceIndicesAvailable: isAvailable },
      selectedCount: selectedCounts?.[bin] ?? 0,
      stack,
      totalCount: count,
    };
  });
  const toSourceIndices = (rows: Uint32Array) => {
    const { sourceIndex } = filter;
    if (sourceIndex !== undefined) for (let index = 0; index < rows.length; index += 1) rows[index] = sourceIndex[rows[index]!] ?? rows[index]!;
    return rows;
  };
  let sourceIndices: Uint32Array | undefined;
  const subplot: HistogramSubplotBins = {
    binCount: bins.length,
    bins,
    continuousBinResolution: plan.resolution,
    dataMode: 'histogram',
    ...(populated && { domain: populated }),
    parameterKey,
    // Listing the rows of a large dataset takes time and memory, so wait until somebody asks.
    get sourceIndices() {
      return isAvailable ? sourceIndices ??= toSourceIndices(plan.bins.readAll(filter.mask, counts)) : undefined;
    },
    sourceIndicesAvailable: isAvailable,
    sourceIndicesState: isAvailable ? 'available' : 'pending',
    subplotId,
  };
  if (isAvailable) binReaders.set(subplot, (bin, options) => toSourceIndices(plan.bins.read(bin, filter.mask, options)));
  return {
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
    subplot,
  };
}

function planNumbers(
  parameter: HistogramParameterSpec, subplot: HistogramSubplotSpec,
  { preparedState, viewport }: HistogramAggregationRequest, { binSizes, isWasm, rows }: HistogramBuildContext,
): SubplotPlan {
  const numbers = rows.getNumbers(parameter.key)!.rows;
  const prepared = preparedState?.parameterPlanByKey.get(parameter.key);
  const domain = prepared?.kind === 'continuous' ? prepared.domain : measureHistogramDomain(rows, parameter);
  const view = viewport?.subplotById[subplot.id]?.x;
  // The Rust backend always gave an empty view one unit of width, TypeScript nothing to count.
  const visible = clipToDomain(domain.range, view) ?? (isWasm && view !== undefined ? normalizeRange({
    max: Math.min(domain.range.max, view.max), min: Math.max(domain.range.min, view.min),
  }) : null);
  const resolution = resolveHistogramContinuousBinSize({
    parameter: prepared?.kind === 'continuous' ? prepared.parameter : parameter,
    requestedBinSize: getRequestedBinSize(binSizes, subplot.id, parameter.key),
    visibleRange: visible ?? domain.range,
  });
  const plan = createContinuousBinPlan(domain.range, resolution);
  const grid = createBinGrid(plan, visible && {
    max: Math.min(domain.range.max, resolution.visibleRange.max),
    min: Math.max(domain.range.min, resolution.visibleRange.min),
  });
  return {
    bins: new NumberBinRows(numbers, grid),
    describe: (bin) => createContinuousBinDescriptor(subplot.id, parameter.key, bin, plan),
    key: [...Object.values(grid), ...Object.values(resolution.visibleRange), plan.min, plan.domain.max].join(),
    measure({ dropped }) {
      const { max, min } = numbers.measure(domain.range);
      return {
        invalid: domain.invalidValueCount,
        missing: domain.missingValueCount,
        outside: domain.outOfDomainValueCount + dropped,
        populated: min <= max ? normalizeRange({ max, min }) : undefined,
        rest: dropped,
      };
    },
    parameter,
    resolution,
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
    key: 'categories',
    measure(_, totalCount, mask) {
      const rest = (mask === null ? column.length : countMaskedRows(mask, column.length)) - totalCount;
      const missing = ArrayBuffer.isView(column) || rest === 0 ? 0 : bins.countMissing(mask);
      return { invalid: rest - missing, missing, outside: 0, rest };
    },
    parameter,
  };
}

/** @internal */
export function createCategoryBinRows(
  rows: HistogramRows, parameter: HistogramParameterSpec, plan = createCategoryBinPlan(parameter),
): CategoryBinRows {
  const column = rows.valuesByParameter[parameter.key]!;
  const { categories } = plan;
  const isIndex = (column instanceof Uint8Array || column instanceof Uint16Array || column instanceof Uint32Array) &&
    categories.every(({ encoded }, index) => encoded === index);
  if (isIndex) return new CategoryBinRows(column, categories.length, rows.getPasses);
  return rows.getCategories(
    parameter.key, JSON.stringify(categories.map(({ encoded, value }) => [encoded, value])),
    (value) => getCategoryBinIndex(value, plan), categories.length,
  );
}

export function calculateHistogramDomain(
  columns: Pick<HistogramColumns, 'valuesByParameter'>,
  parameter: HistogramParameterSpec,
): HistogramCalculatedDomain {
  return measureHistogramDomain(new HistogramRows(columns.valuesByParameter, 0), parameter);
}

type BinReader = (bin: number, options: ReadOptions) => Uint32Array;

const binReaders = new WeakMap<HistogramSubplotBins, BinReader>();

/** @internal A copy with other fields. A spread would list all rows of the subplot. */
export function copyHistogramSubplot(
  subplot: HistogramSubplotBins, changes: Partial<HistogramSubplotBins>,
): HistogramSubplotBins {
  const copy: HistogramSubplotBins = Object.defineProperties({} as HistogramSubplotBins, {
    ...Object.getOwnPropertyDescriptors(subplot),
    ...Object.getOwnPropertyDescriptors(changes),
  });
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
  if (reader !== undefined) return reader(binIndex, options);
  return subplot.sourceIndices?.subarray(
    membership.offset,
    membership.offset + Math.min(options.limit, membership.count),
  ) ?? new Uint32Array(0);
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
