import { getAggregationWasm } from '../../plot-engine/core/aggregationWasm.js';
import { BLOCK_ROWS, type RowBlock, type RowKernel } from './rowPasses.js';

interface HistogramWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  histogram_assign(rows: number): void;
  histogram_block_ptr(part: number): number;
  histogram_colors(rows: number): number;
  histogram_colors_begin(): void;
  histogram_count(rows: number, firstRow: number): void;
  histogram_count_begin(colorCount: number): void;
  histogram_count_finish(): void;
  histogram_grid(
    origin: number, size: number, firstBin: number, binCount: number, min: number, max: number, last: number,
  ): void;
  histogram_hide_rows(rows: number): void;
  histogram_list_len(list: number): number;
  histogram_list_ptr(list: number): number;
  histogram_measure(rows: number, min: number, max: number): void;
  histogram_measure_begin(): void;
  histogram_release(): void;
  histogram_result(index: number): number;
  histogram_tile(
    rows: number, width: number, offset: number, channelCount: number, hasCodes: number, hasSelection: number,
  ): void;
  histogram_tile_begin(width: number, stepCount: number): void;
  histogram_tile_finish(width: number): void;
}

/** The loops of histogram.rs. Throws where WebAssembly is not available. */
export function createWasmKernel(): RowKernel {
  const wasm = new WebAssembly.Instance(getAggregationWasm().module).exports as HistogramWasmExports;
  let block: RowBlock | undefined;

  function getBlock(): RowBlock {
    const { buffer } = wasm.memory;
    // Growing the memory leaves the arrays of before without a buffer.
    if (block?.values.buffer !== buffer) {
      const at = (part: number) => wasm.histogram_block_ptr(part);
      block = {
        always: new Uint32Array(buffer, at(5), BLOCK_ROWS / 32),
        base: new Uint32Array(buffer, at(1), BLOCK_ROWS / 32),
        bins: new Int32Array(buffer, at(7), BLOCK_ROWS),
        codes: new Uint8Array(buffer, at(2), BLOCK_ROWS),
        colors: new Uint32Array(buffer, at(3), BLOCK_ROWS),
        selected: new Uint32Array(buffer, at(6), BLOCK_ROWS / 32),
        steps: new Int32Array(buffer, at(4), BLOCK_ROWS),
        values: new Float64Array(buffer, at(0), BLOCK_ROWS),
      };
    }
    return block;
  }

  const readList = (list: number) =>
    new Uint32Array(wasm.memory.buffer, wasm.histogram_list_ptr(list), wasm.histogram_list_len(list)).slice();

  function release<T>(result: T): T {
    wasm.histogram_release();
    return result;
  }

  return {
    assign: wasm.histogram_assign,
    beginColors: wasm.histogram_colors_begin,
    beginCount: wasm.histogram_count_begin,
    beginMeasure: wasm.histogram_measure_begin,
    beginTile: wasm.histogram_tile_begin,
    count: wasm.histogram_count,
    encodeColors: (rows) => wasm.histogram_colors(rows) !== 0,
    endColors: () => release(readList(3)),
    endCount() {
      wasm.histogram_count_finish();
      return release({
        counts: readList(0),
        dropped: wasm.histogram_result(5),
        firstRows: readList(1),
        firstValues: new Float64Array(wasm.memory.buffer, wasm.histogram_list_ptr(2), wasm.histogram_list_len(2)).slice(),
      });
    },
    endMeasure: () => ({
      invalidCount: wasm.histogram_result(2),
      isAscending: wasm.histogram_result(4) !== 0,
      max: wasm.histogram_result(1),
      min: wasm.histogram_result(0),
      outsideCount: wasm.histogram_result(3),
    }),
    endTile(width) {
      wasm.histogram_tile_finish(width);
      return release(readList(0));
    },
    getBlock,
    hideRows(rows) {
      wasm.histogram_hide_rows(rows);
      return rows;
    },
    measure: wasm.histogram_measure,
    setGrid({ binCount, firstBin, last, max, min, origin, size }) {
      wasm.histogram_grid(origin, size, firstBin, binCount, min, max, last);
    },
    tile(rows, width, offset, channelCount, hasCodes, hasSelection) {
      wasm.histogram_tile(rows, width, offset, channelCount, Number(hasCodes), Number(hasSelection));
    },
  };
}
