import type { AggregationBackend, ResolvedAggregationBackend } from '../../plot-engine/core/aggregationWasm.js';
import { buildFastScatterAggregation } from './aggregation.js';
import { buildScatterBubbleLod } from './bubbleLod.js';
import { ScatterWasmAggregationSession } from './wasmAggregation.js';
import { withScatterXOrder } from './xOrder.js';
import type {
  FastScatterAggregationRequest, FastScatterAggregationSet, FastScatterPlotSpec, FastScatterPointColumns,
} from './types.js';

/** One resident session per renderer. Call reset when coordinates, order or schema change. */
export class ScatterAggregationProvider {
  private session: ScatterWasmAggregationSession | null | undefined;
  backend: ResolvedAggregationBackend = 'typescript';

  reset() {
    this.session = undefined;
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
    const input = withScatterXOrder(columns, sorted);
    if (this.session === undefined) {
      this.session = preference === 'typescript' ? null : ScatterWasmAggregationSession.create(input, spec, true);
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
    return request.mode === 'bubble'
      ? buildScatterBubbleLod(input, request)
      : buildFastScatterAggregation(input, request);
  }
}
