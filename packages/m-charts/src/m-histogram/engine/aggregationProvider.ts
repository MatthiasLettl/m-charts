import type {
  HistogramAggregationPreparedState,
  HistogramAggregationRequest,
  HistogramAggregationSet,
  HistogramColumns,
  HistogramParameterSpec,
  HistogramPlotSpec,
  HistogramSubplotId,
} from '../core/index.js';
import {
  buildHistogramBins, createBinSizeLookup, getPendingCounts, withBuildMs,
  type CachedSubplot, type HistogramBuildCounters, type HistogramBuildRequest, type PendingCounts,
} from '../core/aggregation.js';
import type { CountMeans } from '../core/binRows.js';
import { prepareHistogramRows } from '../core/aggregationPlanner.js';
import { histogramColorKey, HistogramRows, histogramIndexKey, registerHistogramRows } from '../core/histogramRows.js';
import type { HistogramAggregationProvider } from './types.js';
import type { AggregationBackend, ResolvedAggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { hasRowKernels } from '../../plot-engine/core/rowKernels.js';

export interface HistogramAggregationDiagnostics {
  backend: ResolvedAggregationBackend;
  buildCount: number;
  fallbackReason?: string;
  indexedRowCount: number;
  lastBuildMs: number;
  lastReusedSubplotCount: number;
  lastVisitedRowCount: number;
  setupBytes: number;
  setupMs: number;
}

interface Preparation {
  readonly columns: HistogramColumns;
  readonly parameters: readonly HistogramParameterSpec[];
  readonly rows: HistogramRows;
  readonly schema: string;
  readonly state: HistogramAggregationPreparedState;
}

export class AutoHistogramAggregationProvider implements HistogramAggregationProvider {
  private buildCount = 0;
  private readonly cache = new Map<HistogramSubplotId, CachedSubplot>();
  private readonly countCache = new Map<HistogramSubplotId, CachedSubplot>();
  private counters: HistogramBuildCounters = { countedRows: 0, reusedSubplots: 0 };
  private lastBuildMs = 0;
  private lastPending: PendingCounts | null = null;
  private lastRows: HistogramRows | null = null;
  private readonly means: { -readonly [Key in keyof CountMeans]: CountMeans[Key] };
  private preparation: Preparation | null = null;
  private setupBytes = 0;
  private setupMs = 0;

  constructor(
    private readonly requestedBackend: AggregationBackend = 'auto',
    readonly binSizeScope: 'parameter' | 'subplot' = 'subplot',
    /** WebAssembly gives the same counts. A page whose rules forbid it can ask for plain loops. */
    usesKernels = requestedBackend !== 'typescript',
  ) {
    this.means = { usesKernels };
  }

  /** @internal Counts somewhere else from now on, or here again. */
  countElsewhere(elsewhere: CountMeans['elsewhere']): void {
    if (this.requestedBackend !== 'auto') return;
    this.means.elsewhere = elsewhere;
    elsewhere?.prepare(Array.from(this.cache.values(), ({ plan }) => plan.bins.values));
  }

  prepare(
    columns: HistogramColumns,
    spec: Pick<HistogramPlotSpec, 'parameters'>,
  ): HistogramAggregationPreparedState {
    return this.getPreparation(columns, spec.parameters).state;
  }

  build(
    columns: HistogramColumns,
    request: HistogramAggregationRequest & HistogramBuildRequest,
  ): HistogramAggregationSet {
    const startedAt = performance.now();
    const { rows, state } = this.getPreparation(columns, request.plotSpec.parameters);
    this.counters = { countedRows: 0, reusedSubplots: 0 };
    const result = buildHistogramBins(columns, request, {
      binSizes: createBinSizeLookup(request.binSizes, this.binSizeScope === 'parameter'),
      cache: this.cache,
      countCache: this.countCache,
      isNewData: this.lastRows !== null && this.lastRows !== rows,
      isWasm: this.requestedBackend !== 'typescript',
      preparedState: state,
      rows,
    }, this.counters);
    this.lastRows = rows;
    this.buildCount += 1;
    this.lastBuildMs = performance.now() - startedAt;
    this.lastPending = getPendingCounts(result);
    return withBuildMs(result, this.lastBuildMs);
  }

  dispose(): void {
    this.means.isDisposed = true;
    this.clearCaches();
    this.preparation = null;
  }

  getDiagnostics(): HistogramAggregationDiagnostics {
    return {
      backend: this.means.usesKernels && hasRowKernels() ? 'rust-wasm' : 'typescript',
      buildCount: this.buildCount,
      ...(this.means.usesKernels && !hasRowKernels() ? { fallbackReason: 'WebAssembly with SIMD is unavailable.' } : {}),
      indexedRowCount: this.preparation?.rows.countPreparedRows() ?? 0,
      lastBuildMs: this.lastBuildMs + (this.lastPending?.durationMs ?? 0),
      lastReusedSubplotCount: this.counters.reusedSubplots,
      lastVisitedRowCount: this.counters.countedRows,
      setupBytes: this.setupBytes,
      setupMs: this.setupMs,
    };
  }

  private clearCaches(): void {
    this.cache.clear();
    this.countCache.clear();
  }

  private getPreparation(columns: HistogramColumns, parameters: readonly HistogramParameterSpec[]): Preparation {
    const known = this.preparation;
    if (known?.columns === columns && known.parameters === parameters) return known;
    return this.preparation = this.createPreparation(columns, parameters, known);
  }

  /** A view changes masks and colors, never the numbers. */
  private createPreparation(
    columns: HistogramColumns, parameters: readonly HistogramParameterSpec[], known: Preparation | null,
  ): Preparation {
    const startedAt = performance.now();
    const isSameData = known !== null && histogramIndexKey(known.columns) === histogramIndexKey(columns);
    const isLonger = !isSameData && known !== null && continues(columns, known.columns);
    const rows = isSameData ? known.rows : isLonger ? known.rows.extend(columns)
      : new HistogramRows(columns.valuesByParameter, columns.ids.length, undefined, this.means);
    // Times can have a text for each row. Another list of them only needs another state.
    const schema = known?.parameters === parameters ? known.schema : JSON.stringify(parameters.map((parameter) => ({ ...parameter, epochNsValues: undefined })));
    const hasSameTimes = known?.parameters.every(({ epochNsValues }, index) => epochNsValues === parameters[index]?.epochNsValues);
    if (!isSameData) {
      if (!isLonger) {
        this.clearCaches();
        if (known !== null && histogramIndexKey(columns) === columns) this.means.elsewhere?.forget();
      } else if (this.lastRows === known.rows) this.lastRows = rows;
      registerHistogramRows(columns, rows);
    }
    const added = [
      known && histogramColorKey(known.columns) === histogramColorKey(columns) ? undefined : histogramColorKey(columns),
      known?.columns.activeMask === columns.activeMask ? undefined : columns.activeMask,
      ...(isSameData ? [] : [columns.sourceIndex, ...parameters.map(({ key }) => columns.valuesByParameter[key])]),
    ];
    this.setupBytes = this.requestedBackend === 'typescript' ? 0
      : added.reduce((bytes, array) => bytes + (ArrayBuffer.isView(array) ? array.byteLength : 0), 0);
    this.setupMs = performance.now() - startedAt;
    return {
      columns, parameters, rows, schema,
      state: isSameData && hasSameTimes && known.schema === schema ? known.state : prepareHistogramRows(rows, { parameters }),
    };
  }
}
