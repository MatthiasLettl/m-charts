import { M_CHARTS_AGGREGATION_WASM } from './aggregationWasmBinary.js';
import { decodeBinary } from './binaryText.js';

export type AggregationBackend = 'auto' | 'rust-wasm' | 'typescript';
export type ResolvedAggregationBackend = Exclude<AggregationBackend, 'auto'>;

// Share compilation, never linear memory or chart state. No WebAssembly global
// is accessed until an eligible dataset requests a session.
let compiled: { module: WebAssembly.Module; binaryBytes: number } | undefined;

export function getAggregationWasm() {
  if (!compiled) {
    const binary = decodeBinary(M_CHARTS_AGGREGATION_WASM);
    compiled = { module: new WebAssembly.Module(binary), binaryBytes: binary.byteLength };
  }
  return compiled;
}

// The WASM selection bitmap is indexed by source ID and sized by row count.
// Sparse external IDs need the exact TypeScript path for that computation.
export function hasSourceIndexOutsideRowRange(
  values: Iterable<number> | undefined,
  rowCount: number,
): boolean {
  if (values === undefined) return false;
  for (const value of values) {
    if (Number.isFinite(value) && value >= rowCount) return true;
  }
  return false;
}
