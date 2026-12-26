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
  buildHistogramBins, createBinSizeLookup, createCategoryBinPlan, type CachedSubplot, type HistogramBuildCounters,
} from '../core/aggregation.js';
import { isCategoryParameter, prepareHistogramRows } from '../core/aggregationPlanner.js';
import { SETTLED_MASK_MS } from '../core/binRows.js';
import { HistogramRows, histogramIndexKey, registerHistogramRows } from '../core/histogramRows.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { runInSlices } from '../../plot-engine/core/rowWork.js';
import type { HistogramAggregationProvider } from './types.js';
import {
  hasSourceIndexOutsideRowRange,
  type AggregationBackend,
  type ResolvedAggregationBackend,
} from '../../plot-engine/core/aggregationWasm.js';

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
  /** Why the Rust loops cannot be used for these columns. */
  readonly fallbackReason: string | undefined;
  readonly parameters: readonly HistogramParameterSpec[];
  readonly rows: HistogramRows;
  readonly schema: string;
  readonly state: HistogramAggregationPreparedState;
}

export class AutoHistogramAggregationProvider implements HistogramAggregationProvider {
  private buildCount = 0;
  private readonly cache = new Map<HistogramSubplotId, CachedSubplot>();
  private counters: HistogramBuildCounters = { countedRows: 0, reusedSubplots: 0 };
  private fallbackReason: string | undefined;
  private grownAt = -Infinity;
  /** The rows of a stream that are put in order in parts at the moment. */
  private growingRows: HistogramRows | null = null;
  private lastBuildMs = 0;
  /** The rows that are put in order at the moment. */
  private orderedRows: HistogramRows | null = null;
  private orderTimer: ReturnType<typeof setTimeout> | undefined;
  private preparation: Preparation | null = null;
  private resolvedBackend: ResolvedAggregationBackend;
  private selection: { readonly ids: HistogramAggregationRequest['selectedSourceIndices']; readonly isOutside: boolean } | null = null;
  private setupBytes = 0;
  private setupMs = 0;

  constructor(
    private readonly requestedBackend: AggregationBackend = 'auto',
    readonly binSizeScope: 'parameter' | 'subplot' = 'subplot',
  ) {
    this.resolvedBackend = requestedBackend === 'typescript' ? 'typescript' : 'rust-wasm';
  }

  prepare(
    columns: HistogramColumns,
    spec: Pick<HistogramPlotSpec, 'parameters'>,
  ): HistogramAggregationPreparedState {
    return this.getPreparation(columns, spec.parameters).state;
  }

  build(
    columns: HistogramColumns,
    request: HistogramAggregationRequest,
  ): HistogramAggregationSet {
    const startedAt = performance.now();
    const { rows, state } = this.getPreparation(columns, request.plotSpec.parameters);
    if (this.resolvedBackend === 'rust-wasm' && this.selectsOutside(columns, request.selectedSourceIndices)) {
      this.useTypescript('Selected source indices outside the row range require the exact TypeScript backend.');
    }
    this.counters = { countedRows: 0, reusedSubplots: 0 };
    const result = buildHistogramBins(columns, { ...request, preparedState: state }, {
      binSizes: createBinSizeLookup(request.binSizes, this.binSizeScope === 'parameter'),
      cache: this.cache,
      isWasm: this.resolvedBackend === 'rust-wasm',
      rows,
    }, this.counters);
    this.buildCount += 1;
    this.lastBuildMs = performance.now() - startedAt;
    this.putInOrder(rows);
    return {
      ...result,
      metrics: { ...result.metrics, aggregateBuildMs: this.lastBuildMs },
    };
  }

  dispose(): void {
    clearTimeout(this.orderTimer);
    this.cache.clear();
    this.preparation = null;
    this.selection = null;
  }

  getDiagnostics(): HistogramAggregationDiagnostics {
    return {
      backend: this.resolvedBackend,
      buildCount: this.buildCount,
      ...(this.fallbackReason === undefined ? {} : { fallbackReason: this.fallbackReason }),
      indexedRowCount: this.preparation?.rows.countOrderedRows() ?? 0,
      lastBuildMs: this.lastBuildMs,
      lastReusedSubplotCount: this.counters.reusedSubplots,
      lastVisitedRowCount: this.counters.countedRows,
      setupBytes: this.setupBytes,
      setupMs: this.setupMs,
    };
  }

  private getPreparation(columns: HistogramColumns, parameters: readonly HistogramParameterSpec[]): Preparation {
    const known = this.preparation;
    const preparation = known?.columns === columns && known.parameters === parameters
      ? known : this.createPreparation(columns, parameters, known);
    this.preparation = preparation;
    if (this.requestedBackend === 'typescript' || preparation.fallbackReason !== undefined) {
      this.useTypescript(preparation.fallbackReason);
    } else {
      this.fallbackReason = undefined;
      this.resolvedBackend = 'rust-wasm';
      preparation.rows.setBackend('rust-wasm');
    }
    return preparation;
  }

  /** A view changes masks and colors, never the numbers and their order. */
  private createPreparation(
    columns: HistogramColumns, parameters: readonly HistogramParameterSpec[], known: Preparation | null,
  ): Preparation {
    const startedAt = performance.now();
    const isSameData = known !== null && histogramIndexKey(known.columns) === histogramIndexKey(columns);
    const isLonger = !isSameData && known !== null && continues(columns, known.columns);
    if (isLonger) this.grownAt = startedAt;
    const rows = isSameData ? known.rows : isLonger ? known.rows.extend(columns) : new HistogramRows(columns.valuesByParameter, columns.ids.length);
    const schema = JSON.stringify(parameters);
    const fallbackReason = this.requestedBackend === 'typescript' ? undefined : findFallbackReason(columns, parameters, rows);
    if (!isSameData) {
      if (!isLonger) this.cache.clear();
      registerHistogramRows(columns, rows);
    }
    const added = [
      known?.columns.color === columns.color ? undefined : columns.color,
      known?.columns.activeMask === columns.activeMask ? undefined : columns.activeMask,
      ...(isSameData ? [] : [columns.sourceIndex, ...parameters.map(({ key }) => columns.valuesByParameter[key])]),
    ];
    this.setupBytes = this.requestedBackend === 'typescript' || fallbackReason !== undefined ? 0
      : added.reduce((bytes, array) => bytes + (ArrayBuffer.isView(array) ? array.byteLength : 0), 0);
    this.setupMs = performance.now() - startedAt;
    return {
      columns, fallbackReason, parameters, rows, schema,
      state: isSameData && known.schema === schema ? known.state : prepareHistogramRows(rows, { parameters }),
    };
  }

  private useTypescript(reason: string | undefined): void {
    this.fallbackReason = reason;
    this.resolvedBackend = 'typescript';
    this.preparation?.rows.setBackend('typescript');
  }

  private selectsOutside(columns: HistogramColumns, ids: HistogramAggregationRequest['selectedSourceIndices']): boolean {
    if (columns.sourceIndex === undefined || ids === undefined) return false;
    // Only sets and lists can change in place.
    if (this.selection === null || this.selection.ids !== ids || !(ids instanceof Uint32Array)) {
      this.selection = { ids, isOutside: hasSourceIndexOutsideRowRange(ids, columns.ids.length) };
    }
    return this.selection.isOutside;
  }

  /** Later views need the order of the rows. The first image does not wait for it. */
  private putInOrder(rows: HistogramRows): void {
    if (this.orderedRows === rows || rows.isInOrder() || typeof requestAnimationFrame !== 'function') return;
    clearTimeout(this.orderTimer);
    // The order of a stream would not have the rows that follow.
    const isGrowing = performance.now() - this.grownAt < SETTLED_MASK_MS;
    if (isGrowing && this.growingRows !== rows) {
      this.growingRows = rows;
      void runInSlices(rows.workOnParts(), () => this.preparation?.rows === rows, true).then(() => {
        if (this.growingRows === rows) this.growingRows = null;
      }, () => undefined);
    }
    if (isGrowing || rows.isDone()) {
      this.orderTimer = setTimeout(() => { if (this.preparation?.rows === rows) this.putInOrder(rows); }, SETTLED_MASK_MS);
      return;
    }
    this.orderedRows = rows;
    const finish = () => { if (this.orderedRows === rows) this.orderedRows = null; };
    // Without the memory for it, a build that needs the order reports the error.
    void runInSlices(rows.work(), () => this.preparation?.rows === rows, true).then((result) => {
      finish();
      // The visible rows changed in the meantime.
      if (result !== null && this.preparation?.rows === rows) this.putInOrder(rows);
    }, finish);
  }
}

function findFallbackReason(
  columns: HistogramColumns, parameters: readonly HistogramParameterSpec[], rows: HistogramRows,
): string | undefined {
  if (typeof WebAssembly === 'undefined' || columns.ids.length > 0xffff_ffff) {
    return 'WebAssembly is unavailable or the row count exceeds uint32.';
  }
  if (columns.activeMask !== undefined && columns.activeMask.length !== Math.ceil(columns.ids.length / 32)) {
    return 'Rust/WASM requires a visibility mask matching the resident row count.';
  }
  if (!parameters.every((parameter) => isWasmParameter(parameter, columns))) {
    return 'Rust/WASM requires typed columns, explicit domains, and sequentially encoded unsigned-integer categories.';
  }
  if (columns.color !== undefined && (!(columns.color instanceof Uint32Array) || columns.color.length !== columns.ids.length)) {
    return 'Rust/WASM color stacks require one packed rgba32 value per record.';
  }
  try {
    rows.setBackend('rust-wasm');
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : 'Rust/WASM setup failed.';
  }
}

function isWasmParameter(parameter: HistogramParameterSpec, columns: HistogramColumns): boolean {
  const column = columns.valuesByParameter[parameter.key];
  if (parameter.domain === undefined || column?.length !== columns.ids.length) return false;
  const isIndex = column instanceof Uint8Array || column instanceof Uint16Array || column instanceof Uint32Array;
  if (!isCategoryParameter(parameter)) return isIndex || column instanceof Float32Array || column instanceof Float64Array;
  const categories = parameter.categories === undefined ? [] : createCategoryBinPlan(parameter).categories;
  return isIndex && categories.length > 0 && categories.every(({ encoded }, index) => encoded === index);
}
