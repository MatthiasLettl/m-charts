import { BENCHMARK_COLUMN_TYPES, type BenchmarkRows } from './benchmarkRows.ts';
import { COLUMN_TYPES, type RowColumns } from './rowMaker.ts';

/** The sample that the scatter plot reads page by page over HTTP. `scripts/generate-data.ts` writes the files. */
export const HTTP_STREAM_ROWS = 100_000;
export const HTTP_STREAM_PAGE_ROWS = 25_000;
export const HTTP_STREAM_PAGES = HTTP_STREAM_ROWS / HTTP_STREAM_PAGE_ROWS;
export const getHttpStreamPath = (page: number) => `/data/benchmark-rows-${page}.bin`;

/** A page has these columns one after the other, the widest first. */
export const HTTP_STREAM_COLUMNS = ['timeSteps', 'style', 'signalSteps', 'phase', 'accepted'] as const;

export function createHttpStreamPage(rows: BenchmarkRows, page: number): Uint8Array<ArrayBuffer> {
  const start = page * HTTP_STREAM_PAGE_ROWS;
  const columns = HTTP_STREAM_COLUMNS.map((key) => rows[key]!.slice(start, start + HTTP_STREAM_PAGE_ROWS));
  const bytes = new Uint8Array(columns.reduce((sum, { byteLength }) => sum + byteLength, 0));
  let offset = 0;
  for (const { buffer, byteLength } of columns) {
    bytes.set(new Uint8Array(buffer), offset);
    offset += byteLength;
  }
  return bytes;
}

export function readHttpStreamPage(buffer: ArrayBuffer): BenchmarkRows {
  let offset = 0;
  const columns: RowColumns = Object.fromEntries(HTTP_STREAM_COLUMNS.map((key) => {
    const values = new COLUMN_TYPES[BENCHMARK_COLUMN_TYPES[key]](buffer, offset, HTTP_STREAM_PAGE_ROWS);
    offset += values.byteLength;
    return [key, values];
  }));
  return columns;
}
