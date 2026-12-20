import type { FastScatterPointColumns } from '../m-scatter/core/types.js';
import { allocateStyleColumns, decodeStyleWords } from '../m-scatter-webgpu/core/decodeStyles.js';
import type { FastScatterWebgpuPackedStyles } from '../m-scatter-webgpu/core/types.js';
import { iterateWithAbort } from '../plot-engine/core/streamSource.js';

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
  let offset = 0;
  for await (const { data, startPoint } of iterateWithAbort(styles.createPages(), signal)) {
    const length = data.byteLength / stride;
    if (startPoint !== offset || !Number.isInteger(length) || offset + length > count) {
      throw new RangeError('Expected consecutive scatter style pages within the source bounds.');
    }
    decodeStyleWords({ data, styleStrideBytes: stride, maxPointSize: styles.maxPointSize }, length, decoded, offset);
    offset += length;
  }
  if (offset !== count) throw new RangeError('Incomplete scatter style pages.');
  return { ...columns, ...decoded };
}
