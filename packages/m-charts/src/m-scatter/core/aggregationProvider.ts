import type { AggregationBackend, ResolvedAggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import { buildFastScatterAggregation } from './aggregation.js';
import { buildScatterBubbleLod } from './bubbleLod.js';
import { ScatterWasmAggregationSession } from './wasmAggregation.js';
import { isScatterXSorted, withProjectedXOrder } from './xOrder.js';
import type {
  FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterPlotSpec, FastScatterPointColumns,
} from './types.js';

/** One resident session per renderer. Call reset when coordinates, order or schema change. */
export class ScatterAggregationProvider {
  private session: ScatterWasmAggregationSession | null | undefined;
  private order?: Uint32Array;
  backend: ResolvedAggregationBackend = 'typescript';

  reset() {
    this.session = undefined;
    this.order = undefined;
    this.backend = 'typescript';
  }

  updateActiveMask(mask: Uint32Array | undefined) {
    try {
      this.session?.updateActiveMask(mask);
    } catch {
      this.session = null;
    }
  }

  getWasmDiagnostics() {
    return this.session?.getDiagnostics();
  }

  build(
    columns: FastScatterPointColumns, spec: FastScatterPlotSpec, request: FastScatterAggregationRequest,
    preference: AggregationBackend, sorted?: boolean,
  ): FastScatterAggregationSet {
    if (this.session === undefined) {
      // Both implementations binary-search X. Preserve original row indices
      // for unordered input, including a finite coordinate after a NaN.
      if (!columns.xOrder && !(sorted ?? isScatterXSorted(columns.x))) {
        this.order = withProjectedXOrder(columns).xOrder;
      }
      this.session = preference === 'typescript' ? null : ScatterWasmAggregationSession.create(
        this.order ? { ...columns, xOrder: this.order } : columns, spec, true,
      );
    }
    try {
      const result = this.session?.build(request);
      if (result) {
        this.backend = 'rust-wasm';
        return result;
      }
    } catch {
      this.session = null;
    }
    this.backend = 'typescript';
    const input = this.order ? { ...columns, xOrder: this.order } : columns;
    return request.mode === 'bubble'
      ? buildScatterBubbleLod(input, request)
      : buildFastScatterAggregation(input, request);
  }
}
