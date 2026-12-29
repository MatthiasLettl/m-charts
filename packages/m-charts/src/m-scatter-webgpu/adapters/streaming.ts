import { iterateWithAbort } from '../../plot-engine/core/streamSource.js';
import { createLazyEpochNsValues, createLazyStringArray } from '../../xy-plot/engine/streamColumns.js';
import {
  mountXyStream, throwIfAborted, yieldToBrowser,
  type XyStreamBatch, type XyStreamChart, type XyStreamOptions, type XyStreamProgress, type XyStreamSource, type XyStreamingController,
} from '../../xy-plot/engine/streaming.js';
import { allocateStyleColumns, decodeStyleWords } from '../core/decodeStyles.js';
import { createScatterSchemaBatchEncoder } from '../../m-scatter/core/axisSchema.js';
import { observedScatterRange } from '../../m-scatter/core/transforms.js';
import type { FastScatterPlotInstance } from '../../m-scatter/engine/types.js';
import {
  calculateFastScatterDomain,
  createDefaultFastScatterViewport,
  encodeFastScatterSchemaRows,
  type FastScatterDatasetSchema,
  type FastScatterEncodedAxis,
  type FastScatterEncodedSchemaColumns,
  type FastScatterPlotSpec,
  type FastScatterPointColumns,
  type FastScatterTypedNumericArray,
  type FastScatterViewport,
} from '../../m-scatter/core/index.js';
import { createFastScatterWebgpuPlot } from '../engine/createScatterWebgpuPlot.js';
import type {
  FastScatterWebgpuPlotInstance,
  FastScatterWebgpuPlotOptions,
  FastScatterWebgpuPlotUpdateOptions,
} from '../engine/types.js';

export interface FastScatterRecordBatchSource {
  readonly batches: AsyncIterable<readonly Readonly<Record<string, unknown>>[]>;
  /** Optional final count. The legacy materializing loader requires it. */
  readonly count?: number;
  readonly idAt?: (sourceIndex: number) => string;
  readonly numericStorage?: 'float32' | 'float64';
  readonly schema: FastScatterDatasetSchema;
}

export interface FastScatterKnownCountRecordBatchSource
  extends FastScatterRecordBatchSource {
  readonly count: number;
}

export interface FastScatterStreamProgress {
  readonly loadedCount: number;
  readonly totalCount: number;
}

export type FastScatterWebgpuStreamBatch = XyStreamBatch<FastScatterPointColumns>;

export type FastScatterWebgpuStreamSource = XyStreamSource<FastScatterWebgpuStreamBatch, FastScatterPlotSpec>;

export type FastScatterWebgpuLiveStreamProgress = XyStreamProgress;

export type FastScatterWebgpuStreamingController = XyStreamingController<FastScatterPointColumns>;

export interface FastScatterWebgpuStreamingPlotInstance
  extends Omit<FastScatterWebgpuPlotInstance, 'update'> {
  readonly streaming: FastScatterWebgpuStreamingController;
  update(
    options: Omit<
      FastScatterWebgpuPlotUpdateOptions,
      'columns' | 'dataDomain' | 'spec'
    >,
  ): void;
}

export interface FastScatterWebgpuStreamingPlotOptions
  extends Omit<
    FastScatterWebgpuPlotOptions,
    'clientView' | 'columns' | 'dataDomain' | 'pointCapacity' | 'spec' | 'viewport'
  >, Pick<XyStreamOptions, 'clientView'> {
  readonly dataSource: FastScatterWebgpuStreamSource;
  readonly onStreamProgress?: (progress: FastScatterWebgpuLiveStreamProgress) => void;
  readonly signal?: AbortSignal;
  readonly viewport?: FastScatterViewport;
  readonly viewportPolicy?: 'expand' | 'preserve';
  /** Disable the default pause binding when the application owns interaction policy. */
  readonly pauseViewportFollowingOnInteraction?: boolean;
}

export interface LoadFastScatterRecordBatchSourceOptions {
  readonly onProgress?: (progress: FastScatterStreamProgress) => void;
  readonly signal?: AbortSignal;
}

export interface LoadedFastScatterRecordBatchSource {
  readonly columns: FastScatterPointColumns;
  readonly spec: FastScatterPlotSpec;
}

export interface FastScatterJsonRecordBatchSourceOptions {
  readonly batchSize?: number;
  readonly count?: number;
  readonly idAt?: (sourceIndex: number) => string;
  readonly numericStorage?: 'float32' | 'float64';
  readonly schema: FastScatterDatasetSchema;
}

export interface FastScatterKnownCountJsonRecordBatchSourceOptions
  extends FastScatterJsonRecordBatchSourceOptions {
  readonly count: number;
}

export interface FastScatterWebgpuDataSourcePlotOptions
  extends Omit<FastScatterWebgpuPlotOptions, 'columns' | 'spec' | 'viewport'> {
  readonly dataSource: FastScatterKnownCountRecordBatchSource;
  readonly onStreamProgress?: (progress: FastScatterStreamProgress) => void;
  readonly signal?: AbortSignal;
}

/**
 * Encodes application or streamed-JSON record batches one batch at a time for
 * the live WebGPU append API. A declared count becomes a capacity hint and
 * validates the final number of records; it is optional for live loading.
 */
export function createFastScatterWebgpuStreamSourceFromRecordBatches(
  source: FastScatterRecordBatchSource,
): FastScatterWebgpuStreamSource {
  if (
    source.count !== undefined &&
    (!Number.isSafeInteger(source.count) || source.count < 0)
  ) {
    throw new Error('A streamed scatter record source requires a non-negative record count.');
  }
  const empty = encodeFastScatterSchemaRows([], source.schema);
  return {
    batches: interruptibleBatches((signal) => encodeLiveRecordBatches(source, signal)),
    ...(source.count === undefined || source.count === 0
      ? {}
      : { expectedCount: source.count }),
    spec: empty.spec,
  };
}

export async function createFastScatterWebgpuPlotFromDataSource(
  hostElement: HTMLElement,
  options: FastScatterWebgpuDataSourcePlotOptions,
): Promise<FastScatterWebgpuPlotInstance> {
  const { dataSource, onStreamProgress, signal, ...plotOptions } = options;
  const loaded = await loadFastScatterRecordBatchSource(dataSource, {
    onProgress: onStreamProgress,
    signal,
  });
  const viewport = createDefaultFastScatterViewport(
    calculateFastScatterDomain(loaded.columns, loaded.spec),
  );
  return createFastScatterWebgpuPlot(hostElement, {
    ...plotOptions,
    columns: loaded.columns,
    spec: loaded.spec,
    viewport,
  });
}

/**
 * Creates a WebGPU scatter plot after the first batch and appends later batches
 * directly into persistent GPU buffers. Existing static-column creation remains
 * unchanged.
 */
export async function createFastScatterWebgpuStreamingPlot(
  hostElement: HTMLElement,
  options: FastScatterWebgpuStreamingPlotOptions,
): Promise<FastScatterWebgpuStreamingPlotInstance> {
  return mountScatterStream(hostElement, options, createFastScatterWebgpuPlot);
}

const scatterStream: XyStreamChart = {
  decodePackedStyles(words) {
    const styles = allocateStyleColumns(words.length);
    decodeStyleWords({ data: words, maxPointSize: 8, styleStrideBytes: 4 }, words.length, styles);
    return styles;
  },
  getPackedOptions: (words, count, maxPointSize) => ({
    packedStyles: {
      data: words, maxPointSize: maxPointSize ?? getPackedStyleMaxPointSize(words, 0, count), styleStrideBytes: 4,
    },
  }),
  getYKeys: ({ yKey }) => [yKey],
  name: 'scatter',
};

/** @internal Acquire the source exactly once, including on an automatic renderer retry. */
export async function mountScatterStream<T extends FastScatterPlotInstance & { readonly interactive: Promise<void> }>(
  hostElement: HTMLElement,
  options: FastScatterWebgpuStreamingPlotOptions,
  mount: (
    host: HTMLElement,
    settings: FastScatterWebgpuPlotOptions,
    webglColumns: () => FastScatterPointColumns,
  ) => T | Promise<T>,
): Promise<Omit<T, 'update'> & Pick<FastScatterWebgpuStreamingPlotInstance, 'streaming' | 'update'>> {
  return mountXyStream<FastScatterWebgpuPlotOptions, T>(hostElement, options, mount, scatterStream);
}

export const createScatterWebgpuStreamingPlot = createFastScatterWebgpuStreamingPlot;

// Async generators queue return() and throw() behind an outstanding next().
// Interrupt the read first so the encoder and decoder can run their cleanup.
function interruptibleBatches<T>(create: (signal: AbortSignal) => AsyncGenerator<T>): AsyncGenerator<T> {
  const controller = new AbortController();
  const batches = create(controller.signal);
  const finish = batches.return.bind(batches);
  const fail = batches.throw.bind(batches);
  batches.return = (value) => {
    controller.abort();
    return finish(value);
  };
  batches.throw = (error) => {
    controller.abort(error);
    return fail(error);
  };
  return batches;
}

function recordBatches({ batches }: FastScatterRecordBatchSource, signal?: AbortSignal) {
  // Keep the original for-await behavior for JavaScript hosts passing arrays.
  return signal && typeof batches[Symbol.asyncIterator] === 'function'
    ? iterateWithAbort(batches, signal)
    : batches;
}

async function* encodeLiveRecordBatches(
  source: FastScatterRecordBatchSource,
  signal: AbortSignal,
): AsyncGenerator<FastScatterWebgpuStreamBatch> {
  const encode = createScatterSchemaBatchEncoder(source.schema);
  let loadedCount = 0;
  for await (const records of recordBatches(source, signal)) {
    if (records.length === 0) continue;
    if (source.count !== undefined && loadedCount + records.length > source.count) {
      throw new Error(
        `Stream supplied more records than its declared count ${source.count}.`,
      );
    }
    const { columns: encodedColumns } = encode(records);
    const y = Object.fromEntries(
      Object.entries(encodedColumns.y).map(([key, values]) => [
        key,
        source.numericStorage === 'float64' || values instanceof Uint8Array ||
            values instanceof Uint16Array
          ? values
          : Float32Array.from(values),
      ]),
    );
    const columns: LiveEncodedColumns = {
      ...encodedColumns,
      ids: source.idAt === undefined
        ? encodedColumns.ids
        : Array.from(
            { length: records.length },
            (_, index) => source.idAt!(loadedCount + index),
          ),
      y,
    };
    loadedCount += records.length;
    // Record the actual extrema after conversion to the requested storage.
    yield { columns: finalizeAxes(columns) };
    await yieldToBrowser();
  }
  if (source.count !== undefined && loadedCount !== source.count) {
    throw new Error(
      `Stream ended after ${loadedCount} records; expected ${source.count}.`,
    );
  }
}

export async function loadFastScatterRecordBatchSource(
  source: FastScatterKnownCountRecordBatchSource,
  options: LoadFastScatterRecordBatchSourceOptions = {},
): Promise<LoadedFastScatterRecordBatchSource> {
  const count = source.count;
  if (count === undefined || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('A streamed scatter source requires a non-negative, known record count.');
  }
  throwIfAborted(options.signal);
  const encode = createScatterSchemaBatchEncoder(source.schema);
  const empty = encode([]);
  let output: MutableColumns | null = null;
  let loadedCount = 0;

  for await (const records of recordBatches(source, options.signal)) {
    throwIfAborted(options.signal);
    if (records.length === 0) continue;
    if (loadedCount + records.length > count) {
      throw new Error(
        `Stream supplied more records than its declared count ${count}.`,
      );
    }
    const encoded = encode(records);
    output ??= allocateColumns(encoded.columns, count, source);
    copyColumns(output, encoded.columns, loadedCount);
    loadedCount += records.length;
    options.onProgress?.({ loadedCount, totalCount: count });
    await yieldToBrowser();
  }

  if (loadedCount !== count) {
    throw new Error(
      `Stream ended after ${loadedCount} records; expected ${count}.`,
    );
  }
  const columns = finalizeAxes(output ?? allocateColumns(empty.columns, 0, source));
  return { columns, spec: empty.spec };
}

export function createFastScatterJsonRecordBatchSource(
  stream: ReadableStream<Uint8Array>,
  options: FastScatterKnownCountJsonRecordBatchSourceOptions,
): FastScatterKnownCountRecordBatchSource;
export function createFastScatterJsonRecordBatchSource(
  stream: ReadableStream<Uint8Array>,
  options: FastScatterJsonRecordBatchSourceOptions,
): FastScatterRecordBatchSource;
export function createFastScatterJsonRecordBatchSource(
  stream: ReadableStream<Uint8Array>,
  options: FastScatterJsonRecordBatchSourceOptions,
): FastScatterRecordBatchSource {
  return {
    batches: streamFastScatterJsonRecordBatches(stream, options.batchSize),
    ...(options.count === undefined ? {} : { count: options.count }),
    ...(options.idAt === undefined ? {} : { idAt: options.idAt }),
    ...(options.numericStorage === undefined
      ? {}
      : { numericStorage: options.numericStorage }),
    schema: options.schema,
  };
}

export function streamFastScatterJsonRecordBatches(
  stream: ReadableStream<Uint8Array>,
  requestedBatchSize = 16_384,
): AsyncGenerator<readonly Readonly<Record<string, unknown>>[]> {
  return interruptibleBatches((signal) => readJsonRecordBatches(stream, requestedBatchSize, signal));
}

async function* readJsonRecordBatches(
  stream: ReadableStream<Uint8Array>,
  requestedBatchSize: number,
  signal: AbortSignal,
): AsyncGenerator<readonly Readonly<Record<string, unknown>>[]> {
  const batchSize = Math.max(1, Math.floor(requestedBatchSize));
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let buffer = '';
  let recordsStarted = false;
  let scanIndex = 0;
  let recordStart = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  let finishedRecords = false;
  let batch: Readonly<Record<string, unknown>>[] = [];

  try {
    while (!finishedRecords) {
      const result = await reader.read();
      if (signal.aborted) return;
      buffer += decoder.decode(result.value, { stream: !result.done });
      if (!recordsStarted) {
        const recordsArrayStart = findTopLevelRecordsArrayStart(buffer);
        if (recordsArrayStart >= 0) {
          recordsStarted = true;
          scanIndex = recordsArrayStart;
        } else if (result.done) {
          throw new Error('Streamed scatter JSON does not contain a records array.');
        } else {
          continue;
        }
      }

      for (; scanIndex < buffer.length; scanIndex += 1) {
        const character = buffer[scanIndex]!;
        if (recordStart < 0) {
          if (character === ']') {
            finishedRecords = true;
            break;
          }
          if (character === '{') {
            recordStart = scanIndex;
            depth = 1;
            inString = false;
            escaped = false;
          } else if (!/[\s,]/u.test(character)) {
            throw new Error(`Unexpected token ${JSON.stringify(character)} in records array.`);
          }
          continue;
        }

        if (inString) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') inString = false;
          continue;
        }
        if (character === '"') inString = true;
        else if (character === '{' || character === '[') depth += 1;
        else if (character === '}' || character === ']') depth -= 1;

        if (depth === 0) {
          const value: unknown = JSON.parse(buffer.slice(recordStart, scanIndex + 1));
          if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            throw new Error('Every streamed scatter record must be a JSON object.');
          }
          batch.push(value as Readonly<Record<string, unknown>>);
          recordStart = -1;
          if (batch.length >= batchSize) {
            yield batch;
            batch = [];
          }
        }
      }

      if (recordStart >= 0) {
        buffer = buffer.slice(recordStart);
        scanIndex = buffer.length;
        recordStart = 0;
      } else {
        buffer = buffer.slice(scanIndex);
        scanIndex = 0;
      }
      if (result.done && !finishedRecords) {
        throw new Error('Streamed scatter JSON ended before the records array was closed.');
      }
    }
    if (batch.length > 0) yield batch;
  } finally {
    signal.removeEventListener('abort', cancel);
    // Transport cleanup may reject or stall. Release our lock immediately.
    if (!signal.aborted) cancel();
    reader.releaseLock();
  }
}

function findTopLevelRecordsArrayStart(value: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let stringStart = -1;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') {
        inString = false;
        if (depth === 1 && stringStart >= 0) {
          let next = index + 1;
          while (/\s/u.test(value[next] ?? '')) next += 1;
          if (value[next] === ':') {
            next += 1;
            while (/\s/u.test(value[next] ?? '')) next += 1;
            if (
              value[next] === '[' &&
              JSON.parse(value.slice(stringStart, index + 1)) === 'records'
            ) {
              return next + 1;
            }
          }
        }
      }
      continue;
    }
    if (character === '"') {
      inString = true;
      stringStart = index;
    } else if (character === '{' || character === '[') depth += 1;
    else if (character === '}' || character === ']') depth -= 1;
  }
  return -1;
}

type MutableColumns = FastScatterPointColumns & {
  axisByColumn?: Record<string, FastScatterEncodedAxis>;
  ids: readonly string[];
  y: Record<string, FastScatterTypedNumericArray>;
};

type LiveEncodedColumns = FastScatterPointColumns & {
  axisByColumn: FastScatterEncodedSchemaColumns['axisByColumn'];
};

function allocateColumns(
  template: FastScatterPointColumns,
  count: number,
  source: Pick<FastScatterRecordBatchSource, 'idAt' | 'numericStorage'>,
): MutableColumns {
  const y = Object.fromEntries(
    Object.entries(template.y).map(([key, values]) => [
      key,
      source.numericStorage === 'float64' && values instanceof Float64Array
        ? new Float64Array(count)
        : new Float32Array(count),
    ]),
  );
  const rotation = template.rotation === undefined && template.rotationRadians === undefined
    ? undefined
    : new Float32Array(count);
  return {
    ids: source.idAt === undefined
      ? new Array<string>(count)
      : createLazyStringArray(count, source.idAt),
    x: template.x instanceof Float32Array ? new Float32Array(count) : new Float64Array(count),
    y,
    ...('axisByColumn' in template
      ? { axisByColumn: { ...(template as FastScatterEncodedSchemaColumns).axisByColumn } }
      : {}),
    ...(template.xKey === undefined ? {} : { xKey: template.xKey }),
    ...(template.color instanceof Uint8Array
      ? { color: new Uint8Array(count * 4), colorFormat: 'rgba8' as const }
      : template.color instanceof Uint32Array
        ? { color: new Uint32Array(count), colorFormat: 'rgba32' as const }
        : {}),
    ...(template.opacity === undefined ? {} : { opacity: new Float32Array(count) }),
    ...(rotation === undefined ? {} : { rotation, rotationRadians: rotation }),
    ...(template.shape === undefined ? {} : { shape: new Uint8Array(count) }),
    ...(template.size === undefined ? {} : { size: new Float32Array(count) }),
  };
}

function copyColumns(
  output: MutableColumns,
  page: FastScatterEncodedSchemaColumns,
  offset: number,
): void {
  output.axisByColumn = page.axisByColumn;
  output.x.set(page.x, offset);
  for (const [key, values] of Object.entries(page.y)) output.y[key]?.set(values, offset);
  if (Array.isArray(output.ids)) {
    for (let index = 0; index < page.ids.length; index += 1) {
      output.ids[offset + index] = page.ids[index]!;
    }
  }
  if (output.color instanceof Uint8Array && page.color instanceof Uint8Array) {
    output.color.set(page.color, offset * 4);
  } else if (output.color instanceof Uint32Array && page.color instanceof Uint32Array) {
    output.color.set(page.color, offset);
  }
  output.opacity?.set(page.opacity ?? [], offset);
  output.rotation?.set(page.rotation ?? page.rotationRadians ?? [], offset);
  output.shape?.set(page.shape ?? [], offset);
  output.size?.set(page.size ?? [], offset);
}

function finalizeAxes(columns: MutableColumns): MutableColumns {
  if (columns.axisByColumn === undefined) return columns;
  const next: Record<string, FastScatterEncodedAxis> = {};
  for (const [key, axis] of Object.entries(columns.axisByColumn)) {
    const values = key === columns.xKey ? columns.x : columns.y[key];
    if (values === undefined || axis.kind === 'categorical' || axis.kind === 'boolean') {
      next[key] = axis;
      continue;
    }
    const domain = observedScatterRange(values) ?? { min: 0, max: 0 };
    next[key] = axis.kind === 'datetime-ns'
      ? {
          ...axis,
          domain,
          epochNsValues: createLazyEpochNsValues(
            axis.datetimeOriginNsBigInt,
            values,
            axis.encodedScaleMs ?? 1,
          ),
        }
      : { ...axis, domain };
  }
  columns.axisByColumn = next;
  return columns;
}

function getPackedStyleMaxPointSize(
  values: Uint32Array,
  startPoint: number,
  endPoint: number,
): number {
  let maxPointSize = 0;
  for (let index = startPoint; index < endPoint; index += 1) {
    maxPointSize = Math.max(maxPointSize, (((values[index] ?? 0) >>> 29) & 0x7) + 1);
  }
  return maxPointSize;
}

