import { streamFastScatterJsonRecordBatches } from '@matthiaslettl/m-charts';

import { type BenchmarkColumn, benchmarkRowMaker, type BenchmarkRows, createRowId, SIGNAL_RANGE, TIME_ORIGIN_NS } from './benchmarkRows.ts';
import { type BenchmarkRecord, type BenchmarkTables, encodeRecords } from './benchmarkTables.ts';
import { getHttpStreamPath, HTTP_STREAM_PAGES, HTTP_STREAM_ROWS, readHttpStreamPage } from './httpStream.ts';
import { makeRowChunks } from './loadRows.ts';
import type { MixedTableRecord } from './mixedTableFixtures.ts';
import {
  WEBGPU_SERVER_STREAM_BATCH_SIZE,
  WEBGPU_SERVER_STREAM_COUNT,
  WEBGPU_SERVER_STREAM_ENDPOINT,
  WEBGPU_SERVER_STREAM_PROTOCOL,
  WEBGPU_SERVER_STREAM_PROTOCOL_HEADER,
  WEBGPU_SERVER_STREAM_TIMESTAMP_ORIGIN_NS,
} from './webgpuServerStreamProtocol.ts';

export type BenchmarkStreamKind = 'function' | 'http' | 'local';

export interface BenchmarkStreamOptions {
  readonly kind: BenchmarkStreamKind;
  /** Only the local stream has as many rows as one likes. */
  readonly rows: number;
  /** Rows of the second table. They come last. */
  readonly secondary: readonly MixedTableRecord[];
  readonly signal: AbortSignal;
}

export interface BenchmarkBatch<Column extends BenchmarkColumn> {
  readonly columns: BenchmarkTables<Column>;
  readonly count: number;
  readonly firstRow: number;
}

export interface BenchmarkStream<Column extends BenchmarkColumn> {
  /** Starts from the first row again when it is read a second time, as another renderer does. */
  readonly batches: AsyncIterable<BenchmarkBatch<Column>>;
  readonly createId: (row: number) => string;
  readonly first: BenchmarkBatch<Column>;
  readonly originNs: bigint;
  /** Without the second table. */
  readonly rows: number;
  readonly signalRange: { readonly max: number; readonly min: number };
  readonly url: string;
}

type Source<Column extends BenchmarkColumn> = Pick<BenchmarkStream<Column>, 'createId' | 'originNs' | 'rows' | 'signalRange' | 'url'> & {
  readonly read: () => AsyncGenerator<BenchmarkRows, void, undefined>;
};

function openSource<Column extends BenchmarkColumn>(columns: readonly Column[], { kind, rows, signal }: BenchmarkStreamOptions): Source<Column> {
  const made = { originNs: TIME_ORIGIN_NS, signalRange: SIGNAL_RANGE };
  if (kind === 'local') {
    return { ...made, createId: createRowId(rows), read: () => makeRowChunks(benchmarkRowMaker, { columns, rows }, signal), rows, url: 'generated' };
  }
  if (kind === 'http') {
    return {
      ...made,
      createId: createRowId(HTTP_STREAM_ROWS),
      async *read() {
        for (let page = 0; page < HTTP_STREAM_PAGES; page += 1) {
          const response = await fetch(getHttpStreamPath(page), { signal });
          if (!response.ok) throw new Error(`HTTP streaming page ${page} is unavailable (${response.status}).`);
          yield readHttpStreamPage(await response.arrayBuffer());
        }
      },
      rows: HTTP_STREAM_ROWS,
      url: getHttpStreamPath(0),
    };
  }
  return {
    createId: (row) => `server-${String(row).padStart(6, '0')}`,
    originNs: WEBGPU_SERVER_STREAM_TIMESTAMP_ORIGIN_NS,
    async *read() {
      const { body, headers, ok, status } = await fetch(WEBGPU_SERVER_STREAM_ENDPOINT, { headers: { Accept: 'application/json' }, signal });
      if (!ok || body === null) throw new Error(`Server-function stream is unavailable (${status}).`);
      if (headers.get(WEBGPU_SERVER_STREAM_PROTOCOL_HEADER) !== WEBGPU_SERVER_STREAM_PROTOCOL) {
        await body.cancel();
        throw new Error('Server-function stream uses an unsupported protocol version.');
      }
      let row = 0;
      for await (const records of streamFastScatterJsonRecordBatches(body, WEBGPU_SERVER_STREAM_BATCH_SIZE)) {
        yield encodeRecords(columns, records as unknown as readonly BenchmarkRecord[], row, WEBGPU_SERVER_STREAM_TIMESTAMP_ORIGIN_NS);
        row += records.length;
      }
    },
    rows: WEBGPU_SERVER_STREAM_COUNT,
    signalRange: { max: 110, min: 25 },
    url: WEBGPU_SERVER_STREAM_ENDPOINT,
  };
}

/** Tests slow the stream down to use the chart between two batches. */
function waitBetweenBatches(signal: AbortSignal) {
  const delay = import.meta.env?.DEV ? Number(new URLSearchParams(window.location.search).get('__e2eStreamDelayMs')) : 0;
  return delay > 0 ? new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.min(5_000, delay));
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  }) : undefined;
}

/** Rows that arrive in batches. It waits for the first one, so that a source that fails shows before the chart starts. */
export async function openBenchmarkStream<Column extends BenchmarkColumn>(
  columns: readonly Column[], options: BenchmarkStreamOptions,
): Promise<BenchmarkStream<Column>> {
  const { secondary, signal } = options;
  const { read, ...source } = openSource(columns, options);

  async function* readAll(): AsyncGenerator<BenchmarkBatch<Column>, void, undefined> {
    let firstRow = 0;
    for await (const part of read()) {
      if (firstRow > 0) await waitBetweenBatches(signal);
      signal.throwIfAborted();
      const count = Object.values(part)[0]!.length;
      const missing = columns.filter((key) => part[key] === undefined);
      // Only the rows of the second table have these values.
      const all = missing.length === 0 ? part : {
        ...part, ...Object.fromEntries(missing.map((key) => [key, new Float32Array(count).fill(Number.NaN)])),
      };
      yield { columns: all as BenchmarkTables<Column>, count, firstRow };
      firstRow += count;
    }
    if (secondary.length > 0) yield { columns: encodeRecords(columns, secondary, firstRow), count: secondary.length, firstRow };
  }

  let started: AsyncGenerator<BenchmarkBatch<Column>, void, undefined> | null = readAll();
  const first = await started.next();
  if (first.done) throw new Error('The stream did not have any rows.');
  return {
    ...source,
    batches: {
      async *[Symbol.asyncIterator]() {
        const rest = started ?? readAll();
        const isFirst = started !== null;
        started = null;
        try {
          if (isFirst) yield first.value;
          yield* rest;
        } finally {
          await rest.return();
        }
      },
    },
    first: first.value,
  };
}
