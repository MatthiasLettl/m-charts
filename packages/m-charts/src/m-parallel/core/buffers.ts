import { createTimeMetadata, encodeAxisTimes, readAxisTime, readAxisTimes, type AxisTimes } from './axisTimes.js';
import { hasKnownCodes, isNumericColumn, readColumnRange } from './columnRange.js';
import { clientRowIsActive } from '../../client-data-view/core/chartProjection.js';
import type { NumericRange } from './selection.js';
import type {
  ParallelFastAxisKey,
  ParallelFastAxisMetadata,
  ParallelFastAxisSpec,
  ParallelFastCategorySpec,
  ParallelFastColumns,
  ParallelFastColorArray,
  ParallelFastOpacityArray,
  ParallelFastRgbaView,
  ParallelFastValueArray,
} from './types.js';

export type ParallelParameter = ParallelFastAxisKey;

export interface ParallelDataset {
  metadata: {
    attributes: {
      parameters: readonly ParallelParameter[];
    };
  };
  records: readonly (Record<ParallelParameter, unknown> & {
    id: string;
    selected?: boolean;
  })[];
}

const PARALLEL_PARAMETERS: readonly ParallelParameter[] = [];

export interface ParallelAxisDomain {
  max: number;
  min: number;
  span: number;
}

export type ParallelAxisDomains = Record<ParallelParameter, ParallelAxisDomain>;
export interface ParallelCompactNumericView {
  readonly __parallelCompactGetValue?: (index: number) => number;
  readonly __parallelCompactNumericView: true;
  readonly [index: number]: number;
  readonly length: number;
}
export type ParallelRawValuesByAxis = Record<
  ParallelParameter,
  | Float32Array
  | Float64Array
  | Uint8Array
  | Uint16Array
  | Uint32Array
  | ParallelCompactNumericView
>;
export type ParallelNormalizedValuesByAxis = Record<ParallelParameter, Float32Array>;

export interface ParallelLineSeriesBuffers {
  gapCount: number;
  pointsPerRecord: number;
  sampleCount: number;
  x: Float32Array;
  y: Float32Array;
}

export interface ParallelSelectedLineSeriesBuffers extends ParallelLineSeriesBuffers {
  selectedRecordCount: number;
}

export interface ParallelWebglSegmentBuffers {
  positions: Float32Array;
  segmentCount: number;
  sourceIndices: Uint32Array;
  sourceIndicesByVertex?: Uint32Array;
  valuesPerVertex: 2;
  verticesPerSegment: 2;
}

export interface ParallelSelectedWebglSegmentBuffers extends ParallelWebglSegmentBuffers {
  selectedRecordCount: number;
}

export interface ParallelBuffers {
  /** Optional source-row visibility mask used by client views. */
  activeMask?: Uint32Array;
  axisCount: number;
  axisMetadataByAxis?: Readonly<Record<ParallelParameter, ParallelFastAxisMetadata>>;
  axisOrder: readonly ParallelParameter[];
  domainsByAxis: ParallelAxisDomains;
  ids: readonly string[];
  lineSeriesBuffers: ParallelLineSeriesBuffers;
  missingValueCountByAxis?: Readonly<Record<ParallelParameter, number>>;
  /** True when normalized values should be derived from raw values and domains. */
  normalizedValuesDerivedFromRaw?: boolean;
  normalizedValuesByAxis: ParallelNormalizedValuesByAxis;
  preselectedCount: number;
  preselectedSourceIndices: Uint32Array;
  rawValuesByAxis: ParallelRawValuesByAxis;
  recordIdentityBySourceIndex?: readonly ParallelSelectedRecord[];
  recordCount: number;
  styleBuffers?: ParallelStyleBuffers;
  /** Optional GPU-native pages supplied by a streaming decoder. */
  webgpuPackedData?: ParallelWebgpuPackedData;
  webglSegmentBuffers?: ParallelWebglSegmentBuffers;
}

export interface ParallelWebgpuPackedPage {
  count: number;
  densityStyles: Uint32Array;
  start: number;
  values: Uint32Array;
}

export interface ParallelWebgpuPackedData {
  createPages(): AsyncIterable<ParallelWebgpuPackedPage>;
  representativeRecordLimit?: number;
  representativeSourceIndices?: Promise<Uint32Array>;
  /** Reserved record capacity used by renderers that append streamed pages. */
  streamingCapacity?: number;
}

export interface ParallelSelectedRecord {
  id: string;
  sourceIndex: number;
  table: string;
}

export interface ParallelStyleBuffers {
  color: Uint8Array | ParallelFastRgbaView;
  colorFormat: 'rgba8';
  /** Empty when alpha is already embedded in `color` by a compact GPU build. */
  opacity: Float32Array;
  styledRecordCount: number;
}

export interface CreateParallelBuffersOptions {
  /** Reuses compatible encoded typed columns instead of copying them. */
  compactTypedColumns?: boolean;
  /** Reuses RGBA8 input and omits the redundant unit-opacity allocation. */
  compactStyleBuffers?: boolean;
  /** Avoids the compatibility line-strip allocation for GPU-native backends. */
  includeLineSeriesBuffers?: boolean;
  /** Derives normalized values on demand instead of retaining full columns. */
  deriveNormalizedValues?: boolean;
  includeWebglSegmentBuffers?: boolean;
  /** Reuses Float32 columns that already exactly cover a zero-to-one domain. */
  reuseUnitNormalizedColumns?: boolean;
  /** Uses half-sized raw columns when the source precision permits it. */
  rawStorage?: 'float32' | 'float64';
  /** Trusts already encoded compact typed columns and skips category validation. */
  trustedEncodedTypedColumns?: boolean;
  /** Uses caller-supplied exact domains instead of rescanning every column. */
  preparedDomainsByAxis?: ParallelAxisDomains;
  /** Uses caller-supplied exact missing counts with prepared domains. */
  preparedMissingValueCountByAxis?: Readonly<Record<ParallelParameter, number>>;
}

export interface CreateParallelWebgpuBuffersOptions {
  packedData?: ParallelWebgpuPackedData;
  preparedDomainsByAxis?: ParallelAxisDomains;
  preparedMissingValueCountByAxis?: Readonly<Record<ParallelParameter, number>>;
  trustedEncodedTypedColumns?: boolean;
}

export type ParallelBrushIntervalInput =
  | NumericRange
  | readonly NumericRange[]
  | null
  | undefined;

export type ParallelBrushIntervals = Partial<
  Record<ParallelParameter, ParallelBrushIntervalInput>
>;

/**
 * Visible raw-value ranges for parallel axes. Missing axes use their complete
 * dataset domain. Viewports never change brush membership.
 */
export type ParallelAxisViewports = Partial<
  Record<ParallelParameter, NumericRange | null | undefined>
>;

export interface ParallelActiveBrushInterval extends NumericRange {
  axisRangeIndex: number;
  parameter: ParallelParameter;
}

export interface ParallelBrushSelectionResult {
  activeBrushes: readonly ParallelActiveBrushInterval[];
  selectedCount: number;
  sourceIndexCreationMs?: number;
  sourceIndices: Uint32Array;
}

export interface ParallelNearestRecordQuery {
  axisPosition: number;
  buffers: ParallelBuffers;
  maxDistancePx: number;
  normalizedValue: number;
  plotHeightPx: number;
  plotWidthPx: number;
}

export interface ParallelNearestRecordResult {
  /** All active records within the hover tolerance, in source order. */
  sourceIndices?: Uint32Array;
  /** CSS-pixel radius used for the group lookup. */
  hitRadiusPx?: number;
  activeAxis: ParallelParameter;
  activeAxisValue: number;
  distancePx: number;
  id: string;
  normalizedAxisValue: number;
  projectedAxisPosition: number;
  projectedNormalizedValue: number;
  record?: ParallelSelectedRecord;
  recordIndex: number;
  segmentEndAxis: ParallelParameter;
  segmentStartAxis: ParallelParameter;
}

export interface ParallelRoutedSegment {
  endAxis: ParallelParameter;
  endAxisIndex: number;
  endNormalizedValue: number;
  startAxis: ParallelParameter;
  startAxisIndex: number;
  startNormalizedValue: number;
}

/** @internal What the values of an axis stand for. Later batches of a stream go on with the same one. */
export type ParallelAxisEncoder =
  | {
      kind: 'numeric';
      metadata: ParallelFastAxisMetadata;
    }
  | {
      dictionary: Map<string, number>;
      categories: { encoded: number; label: string; value: string }[];
      /** Whether numbers are places in the list of names. Without a list at the start they never are, and null leaves it to the names. */
      isCoded: boolean | null;
      /** Whether the metadata of a batch has this list, so that new categories need another one. */
      isShared: boolean;
      /** Whether one of the names is not a number. */
      hasTexts: boolean;
      kind: 'categorical' | 'boolean';
      metadata: ParallelFastAxisMetadata;
      /** The last list of names that all have their number, and its length then. */
      named: { readonly count: number; readonly list: readonly ParallelFastCategorySpec[] | undefined };
    }
  | {
      epochNsValues: (string | undefined)[];
      kind: 'datetime-ns';
      metadata: ParallelFastAxisMetadata;
      origin: bigint | null;
      /** Null when `epochNsValues` holds them. */
      times: AxisTimes | null;
    };

const NS_PER_MS = 1_000_000n;
const BYTES_PER_RGBA_COLOR = 4;
export const PARALLEL_FAST_SMALL_DISCRETE_TICK_LIMIT = 12;
export const PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y = -0.0625;
export const PARALLEL_BELOW_VIEWPORT_ROUTE_NORMALIZED_Y = -0.03125;
export const PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y = 1.0625;
export const PARALLEL_MISSING_AXIS_DISPLAY_VALUE = 0.04;
export const PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE = 0.06;
export const PARALLEL_AXIS_MIN_DISPLAY_VALUE = 0.08;
export const PARALLEL_AXIS_MAX_DISPLAY_VALUE = 0.96;
export const PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE = 0.99;

export function createParallelBuffers(
  dataset: ParallelDataset,
  options: CreateParallelBuffersOptions = {},
): ParallelBuffers {
  const axisOrder = [...dataset.metadata.attributes.parameters];
  const recordCount = dataset.records.length;
  const rawValuesByAxis = createAxisMap(
    axisOrder,
    () => new Float64Array(recordCount),
  ) as ParallelRawValuesByAxis;
  const domainsByAxis = createAxisMap(axisOrder, () => ({
    max: Number.NEGATIVE_INFINITY,
    min: Number.POSITIVE_INFINITY,
    span: 0,
  })) as ParallelAxisDomains;
  const ids = new Array<string>(recordCount);
  const missingValueCountByAxis = createAxisMap(axisOrder, () => 0) as Record<
    ParallelParameter,
    number
  >;
  const preselectedIndices: number[] = [];

  for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
    const record = dataset.records[recordIndex];
    ids[recordIndex] = record.id;
    if (record.selected === true) {
      preselectedIndices.push(recordIndex);
    }

    for (const parameter of axisOrder) {
      const value = Number(record[parameter]);
      (rawValuesByAxis[parameter] as Float64Array)[recordIndex] = value;

      if (!Number.isFinite(value)) {
        missingValueCountByAxis[parameter] += 1;
        continue;
      }

      const domain = domainsByAxis[parameter];
      if (value < domain.min) {
        domain.min = value;
      }
      if (value > domain.max) {
        domain.max = value;
      }
    }
  }

  for (const parameter of axisOrder) {
    const domain = domainsByAxis[parameter];

    // No value was found.
    if (domain.min > domain.max) {
      domain.min = 0;
      domain.max = 0;
    }

    domain.span = domain.max - domain.min;
  }

  const normalizedValuesByAxis = createNormalizedValuesByAxis(
    rawValuesByAxis,
    domainsByAxis,
    axisOrder,
    recordCount,
  );
  const lineSeriesBuffers = createLazyLineSeriesBuffers(
    normalizedValuesByAxis,
    axisOrder,
    recordCount,
  );

  return {
    axisCount: axisOrder.length,
    axisMetadataByAxis: createDefaultAxisMetadataByAxis(axisOrder, domainsByAxis),
    axisOrder,
    domainsByAxis,
    ids,
    lineSeriesBuffers,
    missingValueCountByAxis,
    normalizedValuesByAxis,
    preselectedCount: preselectedIndices.length,
    preselectedSourceIndices: Uint32Array.from(preselectedIndices),
    rawValuesByAxis,
    recordCount,
    ...(options.includeWebglSegmentBuffers
      ? {
          webglSegmentBuffers: createParallelWebglSegmentBuffers(
            normalizedValuesByAxis,
            axisOrder,
            recordCount,
          ),
        }
      : {}),
  };
}

export function createParallelFastBuffers(
  columns: ParallelFastColumns,
  options: CreateParallelBuffersOptions = {},
): ParallelBuffers {
  return encodeParallelColumns(columns, options);
}

/** Adds the encoders of new axes to `streamEncoders`, and uses the others. */
function encodeParallelColumns(
  columns: ParallelFastColumns, options: CreateParallelBuffersOptions, streamEncoders?: Map<ParallelParameter, ParallelAxisEncoder>,
): ParallelBuffers {
  const encoders = streamEncoders ?? new Map<ParallelParameter, ParallelAxisEncoder>();
  const axisOrder = [...columns.axisOrder];
  const recordCount = columns.ids.length;
  const axisSpecByKey = new Map((columns.axes ?? []).map((axis) => [axis.key, axis]));
  const rawValuesByAxis = {} as ParallelRawValuesByAxis;
  const domainsByAxis = createAxisMap(axisOrder, () => ({
    max: Number.NEGATIVE_INFINITY,
    min: Number.POSITIVE_INFINITY,
    span: 0,
  })) as ParallelAxisDomains;
  const axisMetadataByAxis: Record<ParallelParameter, ParallelFastAxisMetadata> = {};
  const missingValueCountByAxis = createAxisMap(axisOrder, () => 0) as Record<
    ParallelParameter,
    number
  >;

  for (const parameter of axisOrder) {
    const axisValues = columns.valuesByAxis[parameter];
    const domain = domainsByAxis[parameter];
    const spec = axisSpecByKey.get(parameter);
    const known = encoders.get(parameter);
    const encoder = known ?? createParallelAxisEncoder(parameter, spec, streamEncoders !== undefined);
    encoders.set(parameter, encoder);
    // A later batch can name more categories. The others keep their numbers.
    const names = spec?.categories;
    if (known?.kind === 'categorical' && names !== undefined && (names !== known.named.list || names.length !== known.named.count)) {
      for (const { label, value } of createInitialCategories(names, false)) if (!known.dictionary.has(value)) addCategory(known, value, label);
      known.named = { count: names.length, list: names };
    }

    if (axisValues === undefined) {
      throw new Error(`Parallel-fast axis "${parameter}" is missing typed values.`);
    }
    if (axisValues.length !== recordCount) {
      throw new Error(
        `Parallel-fast axis "${parameter}" has ${axisValues.length} values for ${recordCount} IDs.`,
      );
    }
    const times = encoder.kind === 'datetime-ns' ? encodeTimes(encoder, axisValues, parameter) : null;
    const sourceValues = times ?? axisValues;
    const preparedDomain = options.preparedDomainsByAxis?.[parameter];
    // Typed numbers need no conversion, and codes that match their categories change nothing.
    const isTyped = isNumericColumn(sourceValues) &&
      (encoder.kind === 'numeric' || times !== null || options.trustedEncodedTypedColumns === true && hasTrustedCodes(encoder, sourceValues));
    const range = preparedDomain === undefined && isTyped ? readColumnRange(sourceValues) : null;
    const knownDomain = preparedDomain ?? (range && { max: range.max, min: range.min, span: range.max - range.min });
    const isNarrow = options.rawStorage === 'float32' && !(knownDomain && needsDoubles(knownDomain));
    const reusableValues = times !== null ? isNarrow ? null : times : options.compactTypedColumns
      ? getReusableParallelRawValues(
          sourceValues,
          encoder,
          options.trustedEncodedTypedColumns === true,
        )
      : null;
    const rawValues = reusableValues ?? (isNarrow ? new Float32Array(recordCount) : new Float64Array(recordCount));
    rawValuesByAxis[parameter] = rawValues;
    if (reusableValues === null && isTyped) (rawValues as Float32Array | Float64Array).set(sourceValues);
    const codesAreKnown = encoder.kind !== 'numeric' && reusableValues !== null && isNumericColumn(sourceValues) &&
      (options.trustedEncodedTypedColumns !== true || (encoder.kind === 'boolean' && preparedDomain === undefined && hasNamedCodes(encoder, sourceValues)));

    if (preparedDomain !== undefined) {
      domain.min = preparedDomain.min;
      domain.max = preparedDomain.max;
      domain.span = preparedDomain.span;
      missingValueCountByAxis[parameter] =
        options.preparedMissingValueCountByAxis?.[parameter] ?? 0;
      if (reusableValues === null && !isTyped) for (let row = 0; row < recordCount; row += 1) {
        (rawValues as Float32Array | Float64Array)[row] = encodeParallelAxisValue(encoder, sourceValues, parameter, row);
      }
    } else if (range !== null) {
      Object.assign(domain, { max: range.max, min: range.min });
      missingValueCountByAxis[parameter] = range.missing;
    } else if (!codesAreKnown) for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
      const value = encodeParallelAxisValue(
        encoder,
        sourceValues,
        parameter,
        recordIndex,
      );
      if (reusableValues === null) {
        (rawValues as Float32Array | Float64Array)[recordIndex] = value;
      }

      if (!Number.isFinite(value)) {
        missingValueCountByAxis[parameter] += 1;
        continue;
      }
      if (value < domain.min) {
        domain.min = value;
      }
      if (value > domain.max) {
        domain.max = value;
      }
    }

    if (encoder.kind === 'categorical' || encoder.kind === 'boolean') {
      // Trusted codes can have no name yet.
      const largest = isTyped ? (preparedDomain ?? range)!.max : -1;
      const count = Math.max(encoder.categories.length, Number.isFinite(largest) ? Math.floor(largest) + 1 : 0);
      domain.min = count === 0 ? 0 : -0.5;
      domain.max = count === 0 ? 0 : count - 0.5;
    } else if (
      recordCount === 0 ||
      domain.min === Number.POSITIVE_INFINITY ||
      domain.max === Number.NEGATIVE_INFINITY
    ) {
      domain.min = 0;
      domain.max = 0;
    }
    domain.span = domain.max - domain.min;
    if (reusableValues === null && rawValues instanceof Float32Array && needsDoubles(domain)) {
      const exact = new Float64Array(recordCount);
      for (let row = 0; row < recordCount; row += 1) exact[row] = encodeParallelAxisValue(encoder, sourceValues, parameter, row);
      rawValuesByAxis[parameter] = exact;
    }
    axisMetadataByAxis[parameter] = finalizeParallelAxisMetadata(
      encoder,
      domain,
    );
  }

  const normalizedValuesByAxis = createNormalizedValuesByAxis(
    rawValuesByAxis,
    domainsByAxis,
    axisOrder,
    recordCount,
    options.reuseUnitNormalizedColumns === true,
    options.deriveNormalizedValues === true,
  );
  const lineSeriesBuffers =
    options.includeLineSeriesBuffers === false
      ? createEmptyParallelLineSeriesBuffers(axisOrder.length)
      : createLazyLineSeriesBuffers(
          normalizedValuesByAxis,
          axisOrder,
          recordCount,
        );
  const preselectedSourceIndices = columns.preselectedSourceIndices ?? new Uint32Array(0);
  const styleBuffers = createParallelStyleBuffers(
    columns,
    recordCount,
    options.compactStyleBuffers === true,
  );

  return {
    axisCount: axisOrder.length,
    axisMetadataByAxis,
    axisOrder,
    domainsByAxis,
    ids: columns.ids,
    lineSeriesBuffers,
    missingValueCountByAxis,
    ...(options.deriveNormalizedValues
      ? { normalizedValuesDerivedFromRaw: true }
      : {}),
    normalizedValuesByAxis,
    preselectedCount: preselectedSourceIndices.length,
    preselectedSourceIndices,
    rawValuesByAxis,
    recordIdentityBySourceIndex: columns.recordIdentityBySourceIndex,
    recordCount,
    ...(styleBuffers ? { styleBuffers } : {}),
    ...(options.includeWebglSegmentBuffers
      ? {
          webglSegmentBuffers: createParallelWebglSegmentBuffers(
            normalizedValuesByAxis,
            axisOrder,
            recordCount,
          ),
        }
      : {}),
  };
}

/** Builds compact columns for the WebGPU backend without WebGL vertex expansion. */
export function createParallelWebgpuBuffers(
  columns: ParallelFastColumns,
  options: CreateParallelWebgpuBuffersOptions = {},
): ParallelBuffers {
  return createParallelBatchBuffers(columns, options);
}

/** @internal The same for a batch of a stream. All batches share their encoders. */
export function createParallelBatchBuffers(
  columns: ParallelFastColumns, options: CreateParallelWebgpuBuffersOptions, encoders?: Map<ParallelParameter, ParallelAxisEncoder>,
): ParallelBuffers {
  const buffers = encodeParallelColumns(columns, {
    compactStyleBuffers: true,
    compactTypedColumns: true,
    deriveNormalizedValues: true,
    includeLineSeriesBuffers: false,
    includeWebglSegmentBuffers: false,
    preparedDomainsByAxis: options.preparedDomainsByAxis,
    preparedMissingValueCountByAxis: options.preparedMissingValueCountByAxis,
    rawStorage: 'float32',
    reuseUnitNormalizedColumns: true,
    trustedEncodedTypedColumns: options.trustedEncodedTypedColumns,
  }, encoders);
  if (options.packedData !== undefined) {
    buffers.webgpuPackedData = options.packedData;
  }
  return buffers;
}

function createEmptyParallelLineSeriesBuffers(
  axisCount: number,
): ParallelLineSeriesBuffers {
  return {
    gapCount: 0,
    pointsPerRecord: axisCount + 1,
    sampleCount: 0,
    x: new Float32Array(0),
    y: new Float32Array(0),
  };
}

export function materializeParallelSelectedIds(
  buffers: ParallelBuffers,
  sourceIndices: Uint32Array | readonly number[],
): string[] {
  const ids = new Array<string>(sourceIndices.length);
  let offset = 0;

  for (const sourceIndex of sourceIndices) {
    if (
      Number.isInteger(sourceIndex) &&
      sourceIndex >= 0 &&
      sourceIndex < buffers.recordCount
    ) {
      ids[offset] = buffers.ids[sourceIndex];
      offset += 1;
    }
  }

  return offset === ids.length ? ids : ids.slice(0, offset);
}

export function sampleParallelSelectedIdsFromSourceIndices(
  buffers: ParallelBuffers,
  sourceIndices: Uint32Array | readonly number[],
  limit: number,
): string[] {
  if (limit <= 0) {
    return [];
  }

  const sampleIds: string[] = [];

  for (const sourceIndex of sourceIndices) {
    if (
      Number.isInteger(sourceIndex) &&
      sourceIndex >= 0 &&
      sourceIndex < buffers.recordCount
    ) {
      sampleIds.push(buffers.ids[sourceIndex]);

      if (sampleIds.length >= limit) {
        break;
      }
    }
  }

  return sampleIds;
}

export function serializeParallelSelectedIdsForExport(
  buffers: ParallelBuffers,
  sourceIndices: Uint32Array | readonly number[],
): string {
  return materializeParallelSelectedIds(buffers, sourceIndices).join('\n');
}

export function materializeParallelSelectedRecords(
  buffers: Pick<ParallelBuffers, 'ids' | 'recordCount' | 'recordIdentityBySourceIndex'>,
  sourceIndices: Uint32Array | readonly number[],
): ParallelSelectedRecord[] {
  const records: ParallelSelectedRecord[] = [];

  for (const sourceIndex of sourceIndices) {
    if (
      !Number.isInteger(sourceIndex) ||
      sourceIndex < 0 ||
      sourceIndex >= buffers.recordCount
    ) {
      continue;
    }
    records.push(
      buffers.recordIdentityBySourceIndex?.[sourceIndex] ?? {
        id: buffers.ids[sourceIndex],
        sourceIndex,
        table: 'benchmark-primary',
      },
    );
  }

  return records;
}

export function resolveParallelRecordIdentity(
  buffers: Pick<ParallelBuffers, 'recordIdentityBySourceIndex'>,
  sourceIndex: number,
): ParallelSelectedRecord | undefined {
  return buffers.recordIdentityBySourceIndex?.[sourceIndex];
}

export function serializeParallelSelectedRecordsForExport(
  buffers: Pick<ParallelBuffers, 'ids' | 'recordCount' | 'recordIdentityBySourceIndex'>,
  sourceIndices: Uint32Array | readonly number[],
): string {
  const rows = materializeParallelSelectedRecords(buffers, sourceIndices).map(
    (record) => `${record.table}\t${record.id}`,
  );

  return `table\tid\n${rows.join('\n')}${rows.length === 0 ? '' : '\n'}`;
}

export function createSelectedParallelLineSeriesBuffers(
  buffers: ParallelBuffers,
  sourceIndices: Uint32Array | readonly number[],
): ParallelSelectedLineSeriesBuffers {
  const pointsPerRecord = buffers.axisCount + 1;
  const selectedRecordCount = sourceIndices.length;
  const sampleCount = selectedRecordCount * pointsPerRecord;
  const x = new Float32Array(sampleCount);
  const y = new Float32Array(sampleCount);
  let offset = 0;

  for (const sourceIndex of sourceIndices) {
    if (
      !Number.isInteger(sourceIndex) ||
      sourceIndex < 0 ||
      sourceIndex >= buffers.recordCount
    ) {
      continue;
    }

    for (let axisIndex = 0; axisIndex < buffers.axisOrder.length; axisIndex += 1) {
      const parameter = buffers.axisOrder[axisIndex];
      x[offset] = axisIndex;
      y[offset] = buffers.normalizedValuesByAxis[parameter][sourceIndex];
      offset += 1;
    }

    x[offset] = Number.NaN;
    y[offset] = Number.NaN;
    offset += 1;
  }

  if (offset !== sampleCount) {
    const validRecordCount = offset / pointsPerRecord;

    return {
      gapCount: validRecordCount,
      pointsPerRecord,
      sampleCount: offset,
      selectedRecordCount: validRecordCount,
      x: x.slice(0, offset),
      y: y.slice(0, offset),
    };
  }

  return {
    gapCount: selectedRecordCount,
    pointsPerRecord,
    sampleCount,
    selectedRecordCount,
    x,
    y,
  };
}

export function createSelectedParallelWebglSegmentBuffers(
  buffers: ParallelBuffers,
  sourceIndices: Uint32Array | readonly number[],
): ParallelSelectedWebglSegmentBuffers {
  const segmentsPerRecord = Math.max(0, buffers.axisCount - 1);
  const segmentCount = sourceIndices.length * segmentsPerRecord;
  const positions = new Float32Array(segmentCount * 2 * 2);
  const selectedSegmentSourceIndices = new Uint32Array(segmentCount);
  let selectedRecordCount = 0;
  let segmentIndex = 0;
  let positionOffset = 0;

  for (const sourceIndex of sourceIndices) {
    if (
      !Number.isInteger(sourceIndex) ||
      sourceIndex < 0 ||
      sourceIndex >= buffers.recordCount
    ) {
      continue;
    }

    selectedRecordCount += 1;

    forEachParallelRoutedSegment(
      buffers.normalizedValuesByAxis,
      buffers.axisOrder,
      sourceIndex,
      (segment) => {
        positions[positionOffset] = segment.startAxisIndex;
        positions[positionOffset + 1] = segment.startNormalizedValue;
        positions[positionOffset + 2] = segment.endAxisIndex;
        positions[positionOffset + 3] = segment.endNormalizedValue;
        selectedSegmentSourceIndices[segmentIndex] = sourceIndex;

        segmentIndex += 1;
        positionOffset += 4;
      },
    );
  }

  if (positionOffset !== positions.length || segmentIndex !== segmentCount) {
    return {
      positions: positions.slice(0, positionOffset),
      segmentCount: segmentIndex,
      selectedRecordCount,
      sourceIndices: selectedSegmentSourceIndices.slice(0, segmentIndex),
      sourceIndicesByVertex: expandSegmentSourceIndicesByVertex(
        selectedSegmentSourceIndices.slice(0, segmentIndex),
      ),
      valuesPerVertex: 2,
      verticesPerSegment: 2,
    };
  }

  return {
    positions,
    segmentCount: segmentIndex,
    selectedRecordCount,
    sourceIndices:
      segmentIndex === selectedSegmentSourceIndices.length
        ? selectedSegmentSourceIndices
        : selectedSegmentSourceIndices.slice(0, segmentIndex),
    sourceIndicesByVertex: expandSegmentSourceIndicesByVertex(
      segmentIndex === selectedSegmentSourceIndices.length
        ? selectedSegmentSourceIndices
        : selectedSegmentSourceIndices.slice(0, segmentIndex),
    ),
    valuesPerVertex: 2,
    verticesPerSegment: 2,
  };
}

export function findNearestParallelRecordByPoint({
  axisPosition,
  buffers,
  maxDistancePx,
  normalizedValue,
  plotHeightPx,
  plotWidthPx,
}: ParallelNearestRecordQuery): ParallelNearestRecordResult | null {
  if (
    buffers.recordCount === 0 ||
    buffers.axisCount < 2 ||
    maxDistancePx < 0 ||
    plotWidthPx <= 0 ||
    plotHeightPx <= 0 ||
    !Number.isFinite(axisPosition) ||
    !Number.isFinite(normalizedValue)
  ) {
    return null;
  }

  const clampedAxisPosition = clampNumber(
    axisPosition,
    0,
    Math.max(0, buffers.axisCount - 1),
  );
  const clampedNormalizedValue = projectParallelRenderedNormalizedValue(normalizedValue);
  const xScale = plotWidthPx / Math.max(1, buffers.axisCount - 1);
  const pointerX = clampedAxisPosition * xScale;
  const pointerY =
    (1 - parallelRenderedNormalizedValueToDisplayValue(clampedNormalizedValue)) *
    plotHeightPx;
  let nearest: ParallelNearestRecordResult | null = null;
  let nearestDistanceSquared = maxDistancePx * maxDistancePx;

  for (let recordIndex = 0; recordIndex < buffers.recordCount; recordIndex += 1) {
    if (!clientRowIsActive(buffers.activeMask, recordIndex)) continue;
    forEachParallelRoutedSegment(
      buffers.normalizedValuesByAxis,
      buffers.axisOrder,
      recordIndex,
      (segment) => {
        const startNormalized = projectParallelRenderedNormalizedValue(
          segment.startNormalizedValue,
        );
        const endNormalized = projectParallelRenderedNormalizedValue(
          segment.endNormalizedValue,
        );
        const startX = segment.startAxisIndex * xScale;
        const startY =
          (1 - parallelRenderedNormalizedValueToDisplayValue(startNormalized)) *
          plotHeightPx;
        const endX = segment.endAxisIndex * xScale;
        const endY =
          (1 - parallelRenderedNormalizedValueToDisplayValue(endNormalized)) *
          plotHeightPx;
        const deltaX = endX - startX;
        const deltaY = endY - startY;
        const segmentLengthSquared = deltaX * deltaX + deltaY * deltaY;
        const projection =
          segmentLengthSquared === 0
            ? 0
            : clampNumber(
                ((pointerX - startX) * deltaX + (pointerY - startY) * deltaY) /
                  segmentLengthSquared,
                0,
                1,
              );
        const projectedX = startX + deltaX * projection;
        const projectedY = startY + deltaY * projection;
        const distanceX = pointerX - projectedX;
        const distanceY = pointerY - projectedY;
        const distanceSquared = distanceX * distanceX + distanceY * distanceY;

        if (distanceSquared > nearestDistanceSquared) {
          return;
        }

        const activeAxisIndex = clampNumber(
          Math.round(clampedAxisPosition),
          0,
          buffers.axisCount - 1,
        );
        const activeAxis = buffers.axisOrder[activeAxisIndex];

        nearestDistanceSquared = distanceSquared;
        const record = resolveParallelRecordIdentity(buffers, recordIndex);
        nearest = {
          activeAxis,
          activeAxisValue: buffers.rawValuesByAxis[activeAxis][recordIndex],
          distancePx: Math.sqrt(distanceSquared),
          id: buffers.ids[recordIndex],
          normalizedAxisValue: buffers.normalizedValuesByAxis[activeAxis][recordIndex],
          projectedAxisPosition:
            segment.startAxisIndex +
            (segment.endAxisIndex - segment.startAxisIndex) * projection,
          projectedNormalizedValue: interpolateParallelRenderedNormalizedValue(
            startNormalized,
            endNormalized,
            projection,
          ),
          ...(record === undefined ? {} : { record }),
          recordIndex,
          segmentEndAxis: segment.endAxis,
          segmentStartAxis: segment.startAxis,
        };
      },
    );
  }

  return nearest;
}

export function normalizeParallelBrushIntervals(
  brushIntervals: ParallelBrushIntervals,
  axisOrder: readonly ParallelParameter[] = PARALLEL_PARAMETERS,
): ParallelActiveBrushInterval[] {
  const activeBrushes: ParallelActiveBrushInterval[] = [];

  for (const parameter of axisOrder) {
    const intervals = normalizeBrushIntervalInput(brushIntervals[parameter]);

    for (let axisRangeIndex = 0; axisRangeIndex < intervals.length; axisRangeIndex += 1) {
      const interval = intervals[axisRangeIndex];

      if (!Number.isFinite(interval.min) || !Number.isFinite(interval.max)) {
        throw new Error(
          `Parallel brush interval for ${parameter} must use finite min and max values.`,
        );
      }

      activeBrushes.push({
        axisRangeIndex,
        parameter,
        max: Math.max(interval.min, interval.max),
        min: Math.min(interval.min, interval.max),
      });
    }
  }

  return activeBrushes;
}

function createNormalizedValuesByAxis(
  rawValuesByAxis: ParallelRawValuesByAxis,
  domainsByAxis: ParallelAxisDomains,
  axisOrder: readonly ParallelParameter[],
  recordCount: number,
  reuseUnitNormalizedColumns = false,
  deriveNormalizedValues = false,
): ParallelNormalizedValuesByAxis {
  const normalizedValuesByAxis = {} as ParallelNormalizedValuesByAxis;
  for (const parameter of axisOrder) {
    if (deriveNormalizedValues) {
      normalizedValuesByAxis[parameter] = new Float32Array(0);
      continue;
    }
    defineLazy(normalizedValuesByAxis, parameter, () => {
      const rawValues = rawValuesByAxis[parameter];
      const { max, min, span } = domainsByAxis[parameter];
      if (reuseUnitNormalizedColumns && rawValues instanceof Float32Array && min === 0 && max === 1) return rawValues;
      const normalizedValues = new Float32Array(recordCount);
      for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
        const raw = rawValues[recordIndex]!;
        normalizedValues[recordIndex] = !Number.isFinite(raw) ? Number.NaN : span === 0 ? 0.5 : (raw - min) / span;
      }
      return normalizedValues;
    });
  }
  return normalizedValuesByAxis;
}

/** Computes a property when it is read for the first time. */
function defineLazy<T extends object, K extends keyof T>(target: T, key: K, compute: () => T[K]): void {
  const define = (descriptor: PropertyDescriptor) =>
    Object.defineProperty(target, key, { configurable: true, enumerable: true, ...descriptor });
  let result: { value: T[K] } | undefined;
  define({
    get() {
      if (result === undefined) {
        result = { value: compute() };
        // An object that the app has frozen keeps the getter.
        if (Object.getOwnPropertyDescriptor(target, key)!.configurable) define({ ...result, writable: true });
      }
      return result.value;
    },
    set(value: T[K]) { define({ value, writable: true }); },
  });
}

/** Whether the normalized values of an axis follow from its raw values, and need no column of their own. */
export function hasDerivedNormalizedValues(
  buffers: Pick<ParallelBuffers, 'normalizedValuesByAxis' | 'normalizedValuesDerivedFromRaw'>, parameter: ParallelParameter,
): boolean {
  return buffers.normalizedValuesDerivedFromRaw === true ||
    Object.getOwnPropertyDescriptor(buffers.normalizedValuesByAxis, parameter)?.get !== undefined;
}

export function readParallelNormalizedValue(
  buffers: Pick<
    ParallelBuffers,
    | 'domainsByAxis'
    | 'normalizedValuesByAxis'
    | 'normalizedValuesDerivedFromRaw'
    | 'rawValuesByAxis'
  >,
  parameter: ParallelParameter,
  recordIndex: number,
): number {
  if (!hasDerivedNormalizedValues(buffers, parameter)) {
    return buffers.normalizedValuesByAxis[parameter]?.[recordIndex] ?? Number.NaN;
  }
  const rawValues = buffers.rawValuesByAxis[parameter];
  const compactGetter = (
    rawValues as ParallelCompactNumericView | undefined
  )?.__parallelCompactGetValue;
  const raw = compactGetter === undefined
    ? rawValues?.[recordIndex] ?? Number.NaN
    : compactGetter(recordIndex);
  const domain = buffers.domainsByAxis[parameter];
  if (!Number.isFinite(raw) || domain === undefined) return Number.NaN;
  const value = domain.span === 0 ? 0.5 : (raw - domain.min) / domain.span;
  // The same value before and after the column has been made.
  return buffers.normalizedValuesDerivedFromRaw === true ? value : Math.fround(value);
}

export function createParallelLineSeriesBuffers(
  normalizedValuesByAxis: ParallelNormalizedValuesByAxis,
  axisOrder: readonly ParallelParameter[],
  recordCount: number,
): ParallelLineSeriesBuffers {
  const pointsPerRecord = axisOrder.length + 1;
  const sampleCount = recordCount * pointsPerRecord;
  const x = new Float32Array(sampleCount);
  const y = new Float32Array(sampleCount);
  let offset = 0;

  for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
    for (let axisIndex = 0; axisIndex < axisOrder.length; axisIndex += 1) {
      const parameter = axisOrder[axisIndex];
      x[offset] = axisIndex;
      y[offset] = normalizedValuesByAxis[parameter][recordIndex];
      offset += 1;
    }

    x[offset] = Number.NaN;
    y[offset] = Number.NaN;
    offset += 1;
  }

  return {
    gapCount: recordCount,
    pointsPerRecord,
    sampleCount,
    x,
    y,
  };
}

/** The same buffers, but filled only when they are read. */
function createLazyLineSeriesBuffers(
  normalizedValuesByAxis: ParallelNormalizedValuesByAxis,
  axisOrder: readonly ParallelParameter[],
  recordCount: number,
): ParallelLineSeriesBuffers {
  const pointsPerRecord = axisOrder.length + 1;
  const buffers = { gapCount: recordCount, pointsPerRecord, sampleCount: recordCount * pointsPerRecord } as ParallelLineSeriesBuffers;
  let filled: ParallelLineSeriesBuffers | undefined;
  for (const key of ['x', 'y'] as const) {
    defineLazy(buffers, key, () => (filled ??= createParallelLineSeriesBuffers(normalizedValuesByAxis, axisOrder, recordCount))[key]);
  }
  return buffers;
}

export function createParallelWebglSegmentBuffers(
  normalizedValuesByAxis: ParallelNormalizedValuesByAxis,
  axisOrder: readonly ParallelParameter[],
  recordCount: number,
): ParallelWebglSegmentBuffers {
  const maxSegmentCount = Math.max(0, recordCount * (axisOrder.length - 1));
  const positions = new Float32Array(maxSegmentCount * 2 * 2);
  const sourceIndices = new Uint32Array(maxSegmentCount);
  let segmentIndex = 0;
  let positionOffset = 0;

  for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
    forEachParallelRoutedSegment(
      normalizedValuesByAxis,
      axisOrder,
      recordIndex,
      (segment) => {
        positions[positionOffset] = segment.startAxisIndex;
        positions[positionOffset + 1] = segment.startNormalizedValue;
        positions[positionOffset + 2] = segment.endAxisIndex;
        positions[positionOffset + 3] = segment.endNormalizedValue;
        sourceIndices[segmentIndex] = recordIndex;

        segmentIndex += 1;
        positionOffset += 4;
      },
    );
  }

  const compactSourceIndices =
    segmentIndex === sourceIndices.length
      ? sourceIndices
      : sourceIndices.slice(0, segmentIndex);

  return {
    positions:
      positionOffset === positions.length ? positions : positions.slice(0, positionOffset),
    segmentCount: segmentIndex,
    sourceIndices: compactSourceIndices,
    sourceIndicesByVertex: expandSegmentSourceIndicesByVertex(compactSourceIndices),
    valuesPerVertex: 2,
    verticesPerSegment: 2,
  };
}

export function forEachParallelRoutedSegment(
  normalizedValuesByAxis: ParallelNormalizedValuesByAxis,
  axisOrder: readonly ParallelParameter[],
  recordIndex: number,
  callback: (segment: ParallelRoutedSegment) => void,
): void {
  let axisIndex = 0;

  while (axisIndex < axisOrder.length - 1) {
    const startAxis = axisOrder[axisIndex];
    const startNormalizedValue = normalizedValuesByAxis[startAxis][recordIndex];

    if (!Number.isFinite(startNormalizedValue)) {
      axisIndex += 1;
      continue;
    }

    const nextAxisIndex = axisIndex + 1;
    const nextAxis = axisOrder[nextAxisIndex];
    const nextNormalizedValue = normalizedValuesByAxis[nextAxis][recordIndex];

    if (Number.isFinite(nextNormalizedValue)) {
      callback({
        endAxis: nextAxis,
        endAxisIndex: nextAxisIndex,
        endNormalizedValue: nextNormalizedValue,
        startAxis,
        startAxisIndex: axisIndex,
        startNormalizedValue,
      });
      axisIndex += 1;
      continue;
    }

    let reconnectAxisIndex = nextAxisIndex + 1;
    while (reconnectAxisIndex < axisOrder.length) {
      const reconnectAxis = axisOrder[reconnectAxisIndex];
      if (Number.isFinite(normalizedValuesByAxis[reconnectAxis][recordIndex])) {
        break;
      }
      reconnectAxisIndex += 1;
    }

    if (reconnectAxisIndex >= axisOrder.length) {
      break;
    }

    for (
      let routedAxisIndex = axisIndex;
      routedAxisIndex < reconnectAxisIndex;
      routedAxisIndex += 1
    ) {
      const routedStartAxis = axisOrder[routedAxisIndex];
      const routedEndAxis = axisOrder[routedAxisIndex + 1];
      callback({
        endAxis: routedEndAxis,
        endAxisIndex: routedAxisIndex + 1,
        endNormalizedValue:
          routedAxisIndex + 1 === reconnectAxisIndex
            ? normalizedValuesByAxis[routedEndAxis][recordIndex]
            : PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y,
        startAxis: routedStartAxis,
        startAxisIndex: routedAxisIndex,
        startNormalizedValue:
          routedAxisIndex === axisIndex
            ? startNormalizedValue
            : PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y,
      });
    }

    axisIndex = reconnectAxisIndex;
  }
}

export function projectParallelRenderedNormalizedValue(value: number): number {
  if (!Number.isFinite(value)) {
    return Number.NaN;
  }

  return clampNumber(
    value,
    PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y,
    PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y,
  );
}

export function projectParallelViewportNormalizedValue(value: number): number {
  if (!Number.isFinite(value)) {
    return Number.NaN;
  }
  if (value < 0) {
    return PARALLEL_BELOW_VIEWPORT_ROUTE_NORMALIZED_Y;
  }
  if (value > 1) {
    return PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y;
  }
  return value;
}

export function parallelRenderedNormalizedValueToDisplayValue(value: number): number {
  const projected = projectParallelRenderedNormalizedValue(value);
  if (!Number.isFinite(projected)) {
    return Number.NaN;
  }

  if (projected <= 0) {
    return (
      PARALLEL_MISSING_AXIS_DISPLAY_VALUE +
      ((projected - PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y) /
        (0 - PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y)) *
        (PARALLEL_AXIS_MIN_DISPLAY_VALUE - PARALLEL_MISSING_AXIS_DISPLAY_VALUE)
    );
  }

  if (projected <= 1) {
    return (
      PARALLEL_AXIS_MIN_DISPLAY_VALUE +
      projected *
        (PARALLEL_AXIS_MAX_DISPLAY_VALUE - PARALLEL_AXIS_MIN_DISPLAY_VALUE)
    );
  }

  return (
    PARALLEL_AXIS_MAX_DISPLAY_VALUE +
    ((projected - 1) /
      (PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y - 1)) *
      (PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE -
        PARALLEL_AXIS_MAX_DISPLAY_VALUE)
  );
}

export function parallelDisplayValueToRenderedNormalizedValue(value: number): number {
  if (!Number.isFinite(value)) {
    return Number.NaN;
  }

  const clampedValue = clampNumber(
    value,
    PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
    PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  );
  if (clampedValue <= PARALLEL_AXIS_MIN_DISPLAY_VALUE) {
    return (
      PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y +
      ((clampedValue - PARALLEL_MISSING_AXIS_DISPLAY_VALUE) /
        (PARALLEL_AXIS_MIN_DISPLAY_VALUE - PARALLEL_MISSING_AXIS_DISPLAY_VALUE)) *
        (0 - PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y)
    );
  }

  if (clampedValue <= PARALLEL_AXIS_MAX_DISPLAY_VALUE) {
    return (clampedValue - PARALLEL_AXIS_MIN_DISPLAY_VALUE) /
      (PARALLEL_AXIS_MAX_DISPLAY_VALUE - PARALLEL_AXIS_MIN_DISPLAY_VALUE);
  }

  return (
    1 +
    ((clampedValue - PARALLEL_AXIS_MAX_DISPLAY_VALUE) /
      (PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE -
        PARALLEL_AXIS_MAX_DISPLAY_VALUE)) *
      (PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y - 1)
  );
}

export function interpolateParallelRenderedNormalizedValue(
  start: number,
  end: number,
  amount: number,
): number {
  const projectedStart = projectParallelRenderedNormalizedValue(start);
  const projectedEnd = projectParallelRenderedNormalizedValue(end);
  if (projectedStart === projectedEnd) return projectedStart;
  const interpolation = clampNumber(amount, 0, 1);
  if (interpolation === 0) return projectedStart;
  if (interpolation === 1) return projectedEnd;
  const startDisplay = parallelRenderedNormalizedValueToDisplayValue(start);
  const endDisplay = parallelRenderedNormalizedValueToDisplayValue(end);
  if (!Number.isFinite(startDisplay) || !Number.isFinite(endDisplay)) {
    return Number.NaN;
  }
  return parallelDisplayValueToRenderedNormalizedValue(
    startDisplay + (endDisplay - startDisplay) * interpolation,
  );
}

function normalizeBrushIntervalInput(
  interval: ParallelBrushIntervalInput,
): readonly NumericRange[] {
  if (interval === null || interval === undefined) {
    return [];
  }

  return Array.isArray(interval)
    ? (interval as readonly NumericRange[])
    : [interval as NumericRange];
}

export interface ParallelFastAxisTick {
  fullLabel?: string;
  label: string;
  value: number;
}

export function createParallelFastAxisTicks(
  axis: ParallelFastAxisMetadata | undefined,
  { count, range }: { count?: number; range: { max: number; min: number } },
): ParallelFastAxisTick[] {
  if (axis?.kind === 'categorical' || axis?.kind === 'boolean') {
    return createParallelCategoricalTicks(
      axis,
      range,
      count ?? PARALLEL_FAST_SMALL_DISCRETE_TICK_LIMIT,
    );
  }

  if (axis?.kind === 'datetime-ns') {
    return createParallelDatetimeNsTicks(axis, { count, range });
  }

  return createParallelNumericTicks(axis, { count, range });
}

function createParallelNumericTicks(
  axis: ParallelFastAxisMetadata | undefined,
  { count = 5, range }: { count?: number; range: { max: number; min: number } },
): ParallelFastAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const span = range.max <= range.min ? 1e-9 : range.max - range.min;

  const ticks = Array.from({ length: safeCount }, (_, index) => {
    const value = range.min + (span * index) / (safeCount - 1);

    return {
      label: formatParallelFastAxisValue(axis, value),
      value,
    };
  });

  // Keep the usual labels unless a zoom step is smaller than their precision.
  if (
    range.max > range.min && Number.isFinite(span) &&
    ticks.some((tick, index) => tick.label === ticks[index - 1]?.label)
  ) {
    const step = span / (safeCount - 1);
    const digits = Math.max(0, 1 - Math.floor(Math.log10(step)));
    const formatter = digits <= 20 ? new Intl.NumberFormat('en-US', { maximumFractionDigits: digits }) : null;
    const suffix = axis?.unit ? ` ${axis.unit}` : '';
    for (const tick of ticks) tick.label = (formatter?.format(tick.value) ?? String(tick.value)) + suffix;
  }
  return ticks;
}

function createParallelCategoricalTicks(
  axis: Extract<ParallelFastAxisMetadata, { kind: 'categorical' | 'boolean' }>,
  range: { max: number; min: number },
  count: number,
): ParallelFastAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const visibleCategories = axis.categories.filter(
    (category) => category.encoded >= range.min && category.encoded <= range.max,
  );

  return sampleParallelTickValues(visibleCategories, safeCount).map((category) => ({
    label:
      axis.kind === 'boolean'
        ? formatBooleanCategoryLabel(category.value, category.encoded)
        : category.label,
    value: category.encoded,
  }));
}

function createParallelDatetimeNsTicks(
  axis: Extract<ParallelFastAxisMetadata, { kind: 'datetime-ns' }>,
  { count = 5, range }: { count?: number; range: { max: number; min: number } },
): ParallelFastAxisTick[] {
  const safeCount = Math.max(2, Math.floor(count));
  const span = Math.max(1e-9, range.max - range.min);
  const ticks = Array.from({ length: safeCount }, (_, index) => {
    const value = range.min + (span * index) / (safeCount - 1);
    const epochNs = axis.datetimeOriginNsBigInt + BigInt(Math.round(value * Number(NS_PER_MS)));
    return { epochNs, fullLabel: formatDatetimeNsEpochValue(epochNs), label: '', value };
  });
  // Start at the precision the span suggests and add detail until no two
  // ticks share a label, e.g. "2024-06-02" becomes "06-02 07:12".
  const withDate = span >= ONE_DAY_MS;
  const precisions = PARALLEL_DATETIME_TICK_PRECISIONS.slice(
    PARALLEL_DATETIME_TICK_PRECISIONS.indexOf(selectParallelDatetimeTickPrecision(span)),
  );
  for (const precision of precisions) {
    const labels = ticks.map((tick) => formatParallelDatetimeNsTickValue(tick.epochNs, precision, withDate));
    ticks.forEach((tick, index) => {
      tick.label = labels[index]!;
    });
    if (new Set(labels).size === labels.length) break;
  }
  return ticks.map(({ fullLabel, label, value }) => ({ fullLabel, label, value }));
}

function sampleParallelTickValues<T>(
  values: readonly T[],
  count: number,
): readonly T[] {
  if (values.length <= count) {
    return values;
  }

  const maxIndex = values.length - 1;
  const sampled: T[] = [];
  let previousIndex = -1;

  for (let step = 0; step < count; step += 1) {
    const remainingSlots = count - step - 1;
    const targetIndex =
      step === count - 1
        ? maxIndex
        : Math.round((step * maxIndex) / Math.max(count - 1, 1));
    const nextIndex = Math.max(
      previousIndex + 1,
      Math.min(targetIndex, maxIndex - remainingSlots),
    );
    sampled.push(values[nextIndex]!);
    previousIndex = nextIndex;
  }

  return sampled;
}

export function formatParallelFastAxisValue(
  axis: ParallelFastAxisMetadata | undefined,
  value: number,
  sourceIndex?: number,
): string {
  if (!Number.isFinite(value)) {
    return 'n/a';
  }

  if (axis?.kind === 'categorical' || axis?.kind === 'boolean') {
    const category = axis.categories.find(
      (candidate) => candidate.encoded === Math.round(value),
    );

    return axis.kind === 'boolean'
      ? formatBooleanCategoryLabel(category?.value, value)
      : category?.label ?? String(value);
  }

  if (axis?.kind === 'datetime-ns') {
    const sourceValue =
      sourceIndex === undefined ? undefined : readAxisTime(axis, sourceIndex);

    return formatDatetimeNsEpochValue(
      sourceValue === undefined
        ? axis.datetimeOriginNsBigInt +
            BigInt(Math.round(value * Number(NS_PER_MS)))
        : sourceValue,
    );
  }

  const magnitude = Math.abs(value);
  const formatted =
    magnitude >= 1000
      ? value.toLocaleString('en-US', { maximumFractionDigits: 0 })
      : magnitude >= 10
        ? value.toLocaleString('en-US', { maximumFractionDigits: 1 })
        : value.toLocaleString('en-US', { maximumFractionDigits: 4 });

  return axis?.unit === undefined || axis.unit === ''
    ? formatted
    : `${formatted} ${axis.unit}`;
}

export function formatParallelFastRecordAxisValue(
  buffers: Pick<ParallelBuffers, 'axisMetadataByAxis' | 'rawValuesByAxis'>,
  axis: ParallelParameter,
  recordIndex: number,
): string {
  return formatParallelFastAxisValue(
    buffers.axisMetadataByAxis?.[axis],
    buffers.rawValuesByAxis[axis]?.[recordIndex] ?? Number.NaN,
    recordIndex,
  );
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function createParallelAxisEncoder(
  parameter: ParallelParameter,
  spec: ParallelFastAxisSpec | undefined,
  isStream: boolean,
): ParallelAxisEncoder {
  const label = spec?.label ?? parameter;
  const unit = spec?.unit;
  const kind = spec?.kind ?? 'numeric';

  if (kind === 'categorical' || kind === 'boolean') {
    const categories = createInitialCategories(spec?.categories, kind === 'boolean');

    return {
      categories,
      dictionary: new Map(categories.map((category) => [category.value, category.encoded])),
      hasTexts: categories.some(({ value }) => isText(value)),
      isCoded: categories.length > 0 ? null : isStream && spec?.categories !== undefined,
      isShared: false,
      kind,
      metadata: {
        categories,
        domain: { max: 0, min: 0 },
        key: parameter,
        kind,
        label,
        ...(spec?.source === undefined ? {} : { source: spec.source }),
        unit,
      },
      named: { count: spec?.categories?.length ?? 0, list: spec?.categories },
    };
  }

  if (kind === 'datetime-ns') {
    return {
      epochNsValues: [],
      kind,
      metadata: {
        datetimeOriginNs: '0',
        datetimeOriginNsBigInt: 0n,
        domain: { max: 0, min: 0 },
        epochNsValues: [],
        key: parameter,
        kind,
        label,
        ...(spec?.source === undefined ? {} : { source: spec.source }),
        unit,
      },
      origin: null,
      times: null,
    };
  }

  return {
    kind: 'numeric',
    metadata: {
      domain: { max: 0, min: 0 },
      key: parameter,
      kind: 'numeric',
      label,
      ...(spec?.source === undefined ? {} : { source: spec.source }),
      unit,
    },
  };
}

/** Milliseconds since the first time of the axis. Null for times beyond 64 bits, which are read one by one. */
function encodeTimes(encoder: Extract<ParallelAxisEncoder, { kind: 'datetime-ns' }>, values: ParallelFastValueArray, parameter: ParallelParameter): Float64Array | null {
  const { __parallelCompactGetValue: readRow = (row: number) => values[row] } = values as { readonly __parallelCompactGetValue?: (row: number) => unknown };
  const times = readAxisTimes(values, (row) => {
    const value = readRow(row);
    return value === null || value === undefined ? null : parseDatetimeNsValue(value, parameter, row);
  });
  encoder.times = times;
  encoder.epochNsValues = times === null ? new Array<string | undefined>(values.length) : [];
  if (times === null) return null;
  const { origin, values: encoded } = encodeAxisTimes(times, encoder.origin);
  if (times.isWhole ? values.length > 0 : encoded.some((value) => !Number.isNaN(value))) encoder.origin = origin;
  return encoded;
}

/** Whether 32-bit floats move values by more than a 16-bit step of their axis, like the seconds of an hour in this century. */
function needsDoubles({ max, min, span }: ParallelAxisDomain): boolean {
  // An axis with one value shows at least half a unit on both sides of it.
  if (span === 0) return Math.abs(min) > 2 ** 8 && Math.fround(min) !== min;
  const largest = Math.max(Math.abs(min), Math.abs(max));
  // 32 bits end at 2 ** 128, and have fewer digits below 2 ** -126.
  return span > 0 && (largest > span * 2 ** 8 || largest >= 2 ** 127 || span < 2 ** -125);
}

function isReusableColumn(values: ParallelFastValueArray): values is Float32Array | Uint8Array | Uint16Array | Uint32Array {
  return values instanceof Float32Array || values instanceof Uint8Array || values instanceof Uint16Array || values instanceof Uint32Array;
}

function getReusableParallelRawValues(
  sourceValues: ParallelFastValueArray,
  encoder: ParallelAxisEncoder,
  trustedEncoded = false,
): ParallelRawValuesByAxis[ParallelParameter] | null {
  if (
    (sourceValues as Partial<ParallelCompactNumericView>)
      .__parallelCompactNumericView === true
  ) {
    return sourceValues as unknown as ParallelCompactNumericView;
  }
  if (!isReusableColumn(sourceValues)) {
    return null;
  }
  if (encoder.kind === 'numeric') {
    return sourceValues;
  }
  if (encoder.kind === 'datetime-ns') {
    return null;
  }

  // Without any names, codes get their numbers in the order of the rows.
  if (trustedEncoded && (encoder.kind === 'boolean' || hasTrustedCodes(encoder, sourceValues))) {
    return sourceValues;
  }
  return hasNamedCodes(encoder, sourceValues) ? sourceValues : null;
}

/** Whether every number is the place of the category with this name. */
function hasNamedCodes({ categories, kind }: Extract<ParallelAxisEncoder, { kind: 'categorical' | 'boolean' }>, values: Parameters<typeof hasKnownCodes>[0]): boolean {
  const isKnown = (code: number) => {
    const category = categories[code];
    return category?.encoded === code &&
      category.value === (kind === 'boolean' ? code === 0 ? 'false' : code === 1 ? 'true' : '' : String(code));
  };
  return hasKnownCodes(values, isKnown, categories.length);
}

/** Whether numbers are places in the list of categories. In arrays that charts can't read as they are, they can also be the names. */
function hasTrustedCodes(encoder: ParallelAxisEncoder, values: ParallelFastValueArray): boolean {
  return encoder.kind === 'categorical' && (encoder.isCoded ?? (encoder.hasTexts || isReusableColumn(values)));
}

const isText = (name: string): boolean => String(Number(name)) !== name;

function encodeParallelAxisValue(
  encoder: ParallelAxisEncoder,
  sourceValues: ParallelFastValueArray,
  parameter: ParallelParameter,
  recordIndex: number,
): number {
  const compactGetter = (
    sourceValues as ParallelFastValueArray & {
      __parallelCompactGetValue?: (index: number) => number;
    }
  ).__parallelCompactGetValue;
  const rawValue = compactGetter === undefined
    ? sourceValues[recordIndex]
    : compactGetter(recordIndex);

  if (rawValue === null || rawValue === undefined) {
    return Number.NaN;
  }

  if (encoder.kind === 'numeric') {
    const value = Number(rawValue);
    if (!Number.isFinite(value)) {
      if (typeof rawValue === 'number' && Number.isNaN(rawValue)) {
        return Number.NaN;
      }
      throw new Error(
        `Parallel-fast axis "${parameter}" at row ${recordIndex} must be a finite number or missing.`,
      );
    }

    return value;
  }

  if (encoder.kind === 'datetime-ns') {
    const epochNs = parseDatetimeNsValue(rawValue, parameter, recordIndex);
    const origin = encoder.origin ?? epochNs;
    encoder.origin = origin;
    encoder.epochNsValues[recordIndex] = epochNs.toString();

    return Number(epochNs - origin) / Number(NS_PER_MS);
  }

  const categoryKey = normalizeCategoryValue(
    rawValue,
    parameter,
    recordIndex,
    encoder.kind === 'boolean',
  );
  return encoder.dictionary.get(categoryKey) ?? addCategory(encoder, categoryKey, String(rawValue));
}

/** Returns its number. */
function addCategory(encoder: Extract<ParallelAxisEncoder, { kind: 'categorical' | 'boolean' }>, value: string, label: string): number {
  if (encoder.isShared) [encoder.categories, encoder.isShared] = [[...encoder.categories], false];
  const encoded = encoder.categories.length;
  encoder.dictionary.set(value, encoded);
  encoder.categories.push({ encoded, label, value });
  encoder.hasTexts ||= isText(value);
  return encoded;
}

function finalizeParallelAxisMetadata(
  encoder: ParallelAxisEncoder,
  domain: ParallelAxisDomain,
): ParallelFastAxisMetadata {
  if (encoder.kind === 'categorical' || encoder.kind === 'boolean') {
    encoder.isShared = true;
    return {
      categories: encoder.categories,
      domain: { max: domain.max, min: domain.min },
      key: encoder.metadata.key,
      kind: encoder.kind,
      label: encoder.metadata.label,
      ...(encoder.metadata.source === undefined
        ? {}
        : { source: encoder.metadata.source }),
      unit: encoder.metadata.unit,
    };
  }

  if (encoder.kind === 'datetime-ns') {
    const origin = encoder.origin ?? 0n;
    const metadata = {
      datetimeOriginNs: origin.toString(),
      datetimeOriginNsBigInt: origin,
      domain: { max: domain.max, min: domain.min },
      key: encoder.metadata.key,
      kind: 'datetime-ns' as const,
      label: encoder.metadata.label,
      ...(encoder.metadata.source === undefined
        ? {}
        : { source: encoder.metadata.source }),
      unit: encoder.metadata.unit,
    };
    return encoder.times === null ? { ...metadata, epochNsValues: Array.from(encoder.epochNsValues) } : createTimeMetadata(metadata, encoder.times);
  }

  return {
    ...encoder.metadata,
    domain: { max: domain.max, min: domain.min },
  };
}

function createDefaultAxisMetadataByAxis(
  axisOrder: readonly ParallelParameter[],
  domainsByAxis: ParallelAxisDomains,
): Record<ParallelParameter, ParallelFastAxisMetadata> {
  return createAxisMap(axisOrder, (parameter) => ({
    domain: {
      max: domainsByAxis[parameter].max,
      min: domainsByAxis[parameter].min,
    },
    key: parameter,
    kind: 'numeric',
    label: parameter,
  }));
}

function createInitialCategories(
  categories: readonly ParallelFastCategorySpec[] | undefined,
  booleanAxis: boolean,
): { encoded: number; label: string; value: string }[] {
  const sourceCategories =
    categories ?? (booleanAxis ? [{ value: false }, { value: true }] : []);

  return [...sourceCategories]
    .sort((first, second) => (first.order ?? 0) - (second.order ?? 0))
    .map((category, index) => ({
      encoded: index,
      label: category.label ?? String(category.value),
      value: String(category.value),
    }));
}

function normalizeCategoryValue(
  rawValue: unknown,
  parameter: ParallelParameter,
  recordIndex: number,
  booleanAxis: boolean,
): string {
  if (booleanAxis) {
    if (rawValue === 0 || rawValue === 1) {
      return String(rawValue === 1);
    }
    if (typeof rawValue !== 'boolean') {
      throw new Error(
        `Parallel-fast axis "${parameter}" at row ${recordIndex} must be boolean or missing.`,
      );
    }

    return String(rawValue);
  }

  if (
    typeof rawValue !== 'string' &&
    typeof rawValue !== 'number' &&
    typeof rawValue !== 'boolean'
  ) {
    throw new Error(
      `Parallel-fast axis "${parameter}" at row ${recordIndex} must be categorical or missing.`,
    );
  }

  return String(rawValue);
}

function parseDatetimeNsValue(
  rawValue: unknown,
  parameter: ParallelParameter,
  recordIndex: number,
): bigint {
  if (typeof rawValue === 'bigint') {
    return rawValue;
  }

  if (typeof rawValue === 'number') {
    if (!Number.isFinite(rawValue)) {
      throw new Error(
        `Parallel-fast axis "${parameter}" at row ${recordIndex} must be datetime-ns or missing.`,
      );
    }

    return BigInt(Math.trunc(rawValue));
  }

  if (typeof rawValue === 'string' && /^-?\d+$/u.test(rawValue)) {
    return BigInt(rawValue);
  }

  throw new Error(
    `Parallel-fast axis "${parameter}" at row ${recordIndex} must be datetime-ns or missing.`,
  );
}

function formatBooleanCategoryLabel(
  categoryValue: string | undefined,
  encodedValue: number,
): string {
  if (categoryValue === 'false' || categoryValue === 'true') {
    return categoryValue;
  }

  return Math.round(encodedValue) === 0 ? 'false' : 'true';
}

type ParallelDatetimeTickPrecision = 'date' | 'minute' | 'second' | 'fractional';

const PARALLEL_DATETIME_TICK_PRECISIONS: readonly ParallelDatetimeTickPrecision[] = [
  'date',
  'minute',
  'second',
  'fractional',
];

const ONE_SECOND_MS = 1000;
const ONE_HOUR_MS = 3_600_000;
const ONE_DAY_MS = 86_400_000;

function selectParallelDatetimeTickPrecision(spanMs: number): ParallelDatetimeTickPrecision {
  if (spanMs >= ONE_DAY_MS) {
    return 'date';
  }

  if (spanMs >= ONE_HOUR_MS) {
    return 'minute';
  }

  if (spanMs >= ONE_SECOND_MS) {
    return 'second';
  }

  return 'fractional';
}

function formatParallelDatetimeNsTickValue(
  epochNs: bigint,
  precision: ParallelDatetimeTickPrecision,
  withDate = false,
): string {
  const parts = getParallelUtcDateTimeParts(epochNs);

  if (precision === 'date') {
    return parts.date;
  }

  const fractional = parts.fractionalSecond.replace(/0+$/u, '');
  const time =
    precision === 'minute'
      ? `${parts.hour}:${parts.minute}`
      : precision === 'second'
        ? `${parts.hour}:${parts.minute}:${parts.second}`
        : `${parts.hour}:${parts.minute}:${parts.second}${fractional === '' ? '' : `.${fractional}`}`;

  // Multi-day spans keep the month and day once they need a time of day.
  return withDate ? `${parts.date.slice(5)} ${time}` : time;
}

function getParallelUtcDateTimeParts(epochNs: bigint): {
  date: string;
  fractionalSecond: string;
  hour: string;
  minute: string;
  second: string;
} {
  const epochMs = epochNs / NS_PER_MS;
  const subMsNs = epochNs % NS_PER_MS;
  const iso = new Date(Number(epochMs)).toISOString();

  return {
    date: iso.slice(0, 10),
    fractionalSecond: `${iso.slice(20, 23)}${subMsNs.toString().padStart(6, '0')}`,
    hour: iso.slice(11, 13),
    minute: iso.slice(14, 16),
    second: iso.slice(17, 19),
  };
}

function formatDatetimeNsEpochValue(epochNs: bigint): string {
  const date = new Date(Number(epochNs / NS_PER_MS));
  const iso = date.toISOString();
  const subMs = (epochNs % NS_PER_MS).toString().padStart(6, '0').replace(/0+$/u, '');

  return subMs === '' ? iso : iso.replace('Z', `${subMs}Z`);
}

function createParallelStyleBuffers(
  columns: ParallelFastColumns,
  recordCount: number,
  compact = false,
): ParallelStyleBuffers | undefined {
  if (columns.color === undefined && columns.opacity === undefined) {
    return undefined;
  }

  if (
    compact &&
    (columns.color instanceof Uint8Array || isParallelFastRgbaView(columns.color)) &&
    columns.opacity === undefined
  ) {
    if (columns.color.length !== recordCount * BYTES_PER_RGBA_COLOR) {
      throw new Error(
        `Parallel-fast color style buffer has ${columns.color.length} values for ${recordCount} records.`,
      );
    }
    return {
      color: columns.color as Uint8Array | ParallelFastRgbaView,
      colorFormat: 'rgba8',
      opacity: new Float32Array(0),
      styledRecordCount: recordCount,
    };
  }

  const color = normalizeParallelColorBuffer(columns.color, recordCount);
  const opacity = normalizeParallelOpacityBuffer(columns.opacity, recordCount);

  for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
    const alphaOffset = recordIndex * BYTES_PER_RGBA_COLOR + 3;
    color[alphaOffset] = Math.round((color[alphaOffset] / 255) * opacity[recordIndex] * 255);
  }

  return {
    color,
    colorFormat: 'rgba8',
    opacity,
    styledRecordCount: recordCount,
  };
}

function normalizeParallelColorBuffer(
  colors: ParallelFastColorArray | undefined,
  recordCount: number,
): Uint8Array {
  const rgba = new Uint8Array(recordCount * BYTES_PER_RGBA_COLOR);

  if (colors === undefined) {
    for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
      const offset = recordIndex * BYTES_PER_RGBA_COLOR;
      rgba[offset] = 255;
      rgba[offset + 1] = 255;
      rgba[offset + 2] = 255;
      rgba[offset + 3] = 255;
    }
    return rgba;
  }

  const expectedLength =
    colors instanceof Uint8Array || isParallelFastRgbaView(colors)
      ? recordCount * BYTES_PER_RGBA_COLOR
      : recordCount;
  if (colors.length !== expectedLength) {
    throw new Error(
      `Parallel-fast color style buffer has ${colors.length} values for ${recordCount} records.`,
    );
  }

  if (colors instanceof Uint8Array) {
    rgba.set(colors);
    return rgba;
  }

  if (isParallelFastRgbaView(colors)) {
    for (let index = 0; index < rgba.length; index += 1) {
      rgba[index] = colors[index] ?? 0;
    }
    return rgba;
  }

  for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
    const parsed = parseParallelHexColor(colors[recordIndex], recordIndex);
    const offset = recordIndex * BYTES_PER_RGBA_COLOR;
    rgba[offset] = parsed.r;
    rgba[offset + 1] = parsed.g;
    rgba[offset + 2] = parsed.b;
    rgba[offset + 3] = parsed.a;
  }

  return rgba;
}

function isParallelFastRgbaView(value: unknown): value is ParallelFastRgbaView {
  return typeof value === 'object' && value !== null &&
    (value as Partial<ParallelFastRgbaView>).__parallelCompactRgbaView === true;
}

function normalizeParallelOpacityBuffer(
  opacity: ParallelFastOpacityArray | undefined,
  recordCount: number,
): Float32Array {
  const normalized = new Float32Array(recordCount);

  if (opacity === undefined) {
    normalized.fill(1);
    return normalized;
  }

  if (opacity.length !== recordCount) {
    throw new Error(
      `Parallel-fast opacity style buffer has ${opacity.length} values for ${recordCount} records.`,
    );
  }

  for (let recordIndex = 0; recordIndex < recordCount; recordIndex += 1) {
    const value = opacity[recordIndex] ?? 1;

    if (!Number.isFinite(value)) {
      throw new Error(
        `Parallel-fast opacity style buffer at row ${recordIndex} must be a finite number.`,
      );
    }
    if (value < 0 || value > 1) {
      throw new Error(
        `Parallel-fast opacity style buffer at row ${recordIndex} must be between 0 and 1.`,
      );
    }

    normalized[recordIndex] = value;
  }

  return normalized;
}

function parseParallelHexColor(
  color: string | null | undefined,
  recordIndex: number,
): { a: number; b: number; g: number; r: number } {
  if (color === null || color === undefined) {
    return { a: 255, b: 255, g: 255, r: 255 };
  }

  const match =
    /^#(?<r>[0-9a-f]{2})(?<g>[0-9a-f]{2})(?<b>[0-9a-f]{2})(?<a>[0-9a-f]{2})?$/iu.exec(
      color,
    );

  if (match?.groups === undefined) {
    throw new Error(
      `Parallel-fast color style buffer at row ${recordIndex} must use #RRGGBB or #RRGGBBAA format.`,
    );
  }

  return {
    a: match.groups.a === undefined ? 255 : Number.parseInt(match.groups.a, 16),
    b: Number.parseInt(match.groups.b, 16),
    g: Number.parseInt(match.groups.g, 16),
    r: Number.parseInt(match.groups.r, 16),
  };
}

function expandSegmentSourceIndicesByVertex(sourceIndices: Uint32Array): Uint32Array {
  const sourceIndicesByVertex = new Uint32Array(sourceIndices.length * 2);

  for (let segmentIndex = 0; segmentIndex < sourceIndices.length; segmentIndex += 1) {
    const sourceIndex = sourceIndices[segmentIndex];
    const vertexOffset = segmentIndex * 2;
    sourceIndicesByVertex[vertexOffset] = sourceIndex;
    sourceIndicesByVertex[vertexOffset + 1] = sourceIndex;
  }

  return sourceIndicesByVertex;
}

function createAxisMap<T>(
  axisOrder: readonly ParallelParameter[],
  factory: (parameter: ParallelParameter, axisIndex: number) => T,
): Record<ParallelParameter, T> {
  return Object.fromEntries(
    axisOrder.map((parameter, axisIndex) => [
      parameter,
      factory(parameter, axisIndex),
    ]),
  ) as Record<ParallelParameter, T>;
}
