import type { FastScatterPointColumns } from '../m-scatter/core/types.js';
import { allocateStyleColumns, decodeStyleWords } from '../m-scatter-webgpu/core/decodeStyles.js';
import type { FastScatterWebgpuPackedStyles } from '../m-scatter-webgpu/core/types.js';
import { createPauses } from '../plot-engine/core/pauses.js';
import { iterateWithAbort } from '../plot-engine/core/streamSource.js';

/** Rows between two looks at the clock. */
const CHUNK_ROWS = 262_144;

/** Decode page by page directly into the resident WebGL2 attributes. */
export async function readStylePages(
  columns: FastScatterPointColumns,
  styles: Extract<FastScatterWebgpuPackedStyles, { pointCount: number }>,
  signal?: AbortSignal,
): Promise<FastScatterPointColumns> {
  const count = columns.x.length;
  if (styles.pointCount !== count) throw new RangeError('Style point count must match the scatter columns.');
  const stride = styles.styleStrideBytes ?? 4;
  const decoded = allocateStyleColumns(count);
  const pause = createPauses();
  let offset = 0;
  for await (const { data, startPoint } of iterateWithAbort(styles.createPages(), signal)) {
    const length = data.byteLength / stride;
    if (startPoint !== offset || !Number.isInteger(length) || offset + length > count) {
      throw new RangeError('Expected consecutive scatter style pages within the source bounds.');
    }
    for (let row = 0; row < length; row += CHUNK_ROWS) {
      const rows = Math.min(CHUNK_ROWS, length - row);
      const part = data.subarray(row * stride / 4, (row + rows) * stride / 4);
      decodeStyleWords({ data: part, styleStrideBytes: stride, maxPointSize: styles.maxPointSize }, rows, decoded, offset + row);
      await pause();
    }
    offset += length;
  }
  if (offset !== count) throw new RangeError('Incomplete scatter style pages.');
  return { ...columns, ...decoded };
}
