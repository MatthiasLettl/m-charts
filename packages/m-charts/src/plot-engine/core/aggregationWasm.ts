import { M_CHARTS_AGGREGATION_WASM_BASE64 } from './aggregationWasmBinary.js';

export type AggregationBackend = 'auto' | 'rust-wasm' | 'typescript';
export type ResolvedAggregationBackend = Exclude<AggregationBackend, 'auto'>;

// Share compilation, never linear memory or chart state. No WebAssembly global
// is accessed until an eligible dataset requests a session.
let compiled: { module: WebAssembly.Module; binaryBytes: number } | undefined;

export function getAggregationWasm() {
  if (!compiled) {
    const binary = decodeBase64(M_CHARTS_AGGREGATION_WASM_BASE64);
    compiled = { module: new WebAssembly.Module(binary), binaryBytes: binary.byteLength };
  }
  return compiled;
}

/** @internal */
export function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  if (typeof globalThis.atob === 'function') {
    const decoded = globalThis.atob(value);
    const bytes = new Uint8Array(new ArrayBuffer(decoded.length));
    for (let index = 0; index < decoded.length; index += 1) {
      bytes[index] = decoded.charCodeAt(index);
    }
    return bytes;
  }
  const BufferConstructor = (
    globalThis as typeof globalThis & {
      Buffer?: {
        from(value: string, encoding: string): Uint8Array;
      };
    }
  ).Buffer;
  if (BufferConstructor === undefined) {
    throw new Error('No base64 decoder is available.');
  }
  const source = BufferConstructor.from(value, 'base64');
  const bytes = new Uint8Array(new ArrayBuffer(source.byteLength));
  bytes.set(source);
  return bytes;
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
