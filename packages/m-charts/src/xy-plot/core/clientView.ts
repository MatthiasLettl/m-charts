import { withProjectedXOrder } from './xOrder.js';
import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { createRowPainter } from '../../plot-engine/core/rowKernels.js';
import { getStylePaints } from '../../client-data-view/core/styles.js';
import { decodeClientField, isClientSource, projectClientField } from '../../client-data-view/core/encoding.js';
import { createEvaluation } from '../../client-data-view/core/evaluation.js';
import type { XyEncodedAxis } from './encodedAxis.js';
import { RowColors, setRowColors } from './rowColors.js';
import {
  createClientDataView,
  type ClientComputedStyleChannel,
  type ClientDataField,
  type ClientDataSet,
  type ClientDataView,
  type ClientDataViewEvaluation,
  type ClientDataViewState,
  type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import type { XyColumns } from './types.js';

export interface XyClientViewBinding {
  readonly view: ClientDataView;
  readonly xField?: string;
  readonly yFieldByKey?: Readonly<Record<string, string>>;
}

export interface XyClientViewEvaluation {
  readonly activeMask: Uint32Array;
  readonly activeSourceIndices: Uint32Array;
  readonly interactionColumns: XyColumns;
  readonly metrics: ClientDataViewEvaluation['metrics'];
  readonly renderColumns: XyColumns;
  readonly revision: number;
  readonly sourceStyleMode: 'ignore' | 'preserve';
  readonly styles: ClientDataViewEvaluation['styles'];
  readonly transformedX: boolean;
  readonly transformedYKeys: ReadonlySet<string>;
}

export interface CreateXyClientDataViewOptions {
  readonly asyncEvaluator?: CreateClientDataViewOptions['asyncEvaluator'];
  readonly onListenerError?: CreateClientDataViewOptions['onListenerError'];
  readonly columns: XyColumns;
  /** Compute a content/identity fingerprint once when no server version is supplied. */
  readonly fingerprint?: boolean;
  readonly datasetKey?: string;
  readonly datasetVersion?: string;
  readonly fields?: Readonly<Record<string, ClientDataField>>;
  readonly state?: Partial<Omit<ClientDataViewState, 'revision' | 'version'>>;
}

export function createXyClientDataView(
  options: CreateXyClientDataViewOptions,
): ClientDataView {
  return createClientDataView({
    dataset: createXyClientDataSet(options),
    state: options.state,
    asyncEvaluator: options.asyncEvaluator, onListenerError: options.onListenerError,
  });
}

export function createXyClientDataSet(
  options: Omit<CreateXyClientDataViewOptions, 'state'>,
): ClientDataSet {
  const axisByColumn = (options.columns as XyColumns & { axisByColumn?: Record<string, XyEncodedAxis> }).axisByColumn;
  const xKey = options.columns.xKey ?? 'x';
  const fields: Record<string, ClientDataField> = {
    ...options.fields,
    [xKey]: options.fields?.[xKey] ?? decodeClientField(options.columns.x, axisByColumn?.[xKey]),
  };
  for (const [key, values] of Object.entries(options.columns.y)) {
    fields[key] ??= decodeClientField(values, axisByColumn?.[key]);
  }
  return {
    datasetKey: options.datasetKey,
    datasetVersion: options.datasetVersion ?? (options.fingerprint ? createClientDataFingerprint({ fields, rowCount: options.columns.x.length }, options.columns.ids) : undefined),
    fields,
    rowCount: options.columns.x.length,
  };
}

/** More rows than this are not sorted by X. */
const MAX_SORTED_ROWS = 100_000;
/** Up to this size an array of all colors is quicker than a look at single rows. */
const MAX_COLORED_ROWS = 100_000;

interface XyViewCache {
  source: XyColumns;
  fields: ClientDataViewEvaluation['fields'];
  mapping: string;
  coordinates: XyColumns;
  result: XyClientViewEvaluation;
  fallbackColor: number;
}
const xyViewCaches = new WeakMap<XyClientViewBinding, XyViewCache>();

export function evaluateXyClientView(
  binding: XyClientViewBinding,
  sourceColumns: XyColumns,
  defaultPointColor: readonly [number, number, number, number] = [0, 0, 0, 255],
  /** Size of the rows that no style changes. */
  defaultSize = 4,
  /** False for charts that never look rows up by their X value. */
  isXOrdered = true,
  /** Whether the chart reads the `RowColors` of many rows. */
  readsRowColors = false,
): XyClientViewEvaluation {
  const evaluation = binding.view.evaluate();
  if (evaluation.metrics.rowCount !== sourceColumns.x.length) {
    throw new TypeError(
      `The client view has ${evaluation.metrics.rowCount} rows for ${sourceColumns.x.length} points.`,
    );
  }
  const mapping = JSON.stringify([binding.xField, binding.yFieldByKey]);
  const previous = xyViewCaches.get(binding);
  const reuseCoordinates = previous?.source === sourceColumns &&
    previous.fields === evaluation.fields && previous.mapping === mapping;
  const xFieldKey = binding.xField ?? sourceColumns.xKey ?? 'x';
  const xField = requireXyCoordinateField(evaluation, xFieldKey);
  const transformedX = !isClientSource(xField, sourceColumns.x);
  const transformedYKeys = reuseCoordinates ? previous.result.transformedYKeys : new Set<string>();
  let coordinates: XyColumns;
  if (reuseCoordinates) {
    coordinates = previous.coordinates;
  } else {
    const sourceAxes = (sourceColumns as XyColumns & { axisByColumn?: Record<string, XyEncodedAxis> }).axisByColumn;
    const axisByColumn = { ...sourceAxes };
    const project = (key: string, field: ClientDataField, source: XyColumns['x']) => {
      const projection = projectClientField(field, source, sourceAxes?.[key]);
      if (projection.changed) {
        const old = sourceAxes?.[key];
        axisByColumn[key] = { columnKey: key, title: old?.title ?? key, parameterName: old?.parameterName ?? key, source: old?.source, ...projection.encoding, ...(projection.encoding.datetimeOriginNs === undefined ? {} : { datetimeOriginNsBigInt: BigInt(projection.encoding.datetimeOriginNs) }) } as XyEncodedAxis;
      }
      return toXyNumericArray(projection.values, source);
    };
    const y: Record<string, XyColumns['x']> = {};
    for (const [yKey, sourceValues] of Object.entries(sourceColumns.y)) {
      const fieldKey = binding.yFieldByKey?.[yKey] ?? yKey;
      const field = requireXyCoordinateField(evaluation, fieldKey);
      y[yKey] = project(yKey, field, sourceValues);
      if (!isClientSource(field, sourceValues)) (transformedYKeys as Set<string>).add(yKey);
    }
    const x = project(sourceColumns.xKey ?? 'x', xField, sourceColumns.x);
    coordinates = Object.assign({ ...sourceColumns, x, y }, { axisByColumn });
    // Few rows get a sorted display order, also for an unchanged unsorted
    // source. Source indices/IDs and source buffers keep their original order.
    // With many rows, one pass over all of them and the grid of a hover are
    // far quicker than sorting them first.
    coordinates = isXOrdered && x.length <= MAX_SORTED_ROWS ? withProjectedXOrder(coordinates) : { ...coordinates, xOrder: undefined };
  }
  const sourceStyleMode = binding.view.getState().sourceStyleMode ?? 'preserve';
  const fallbackColor = ((defaultPointColor[0] << 24) | (defaultPointColor[1] << 16) |
    (defaultPointColor[2] << 8) | defaultPointColor[3]) >>> 0;
  const reuseStyles = previous?.source === sourceColumns &&
    previous.result.styles === evaluation.styles &&
    previous.result.sourceStyleMode === sourceStyleMode && previous.fallbackColor === fallbackColor;
  const renderColumns = reuseStyles
    ? Object.assign({ ...previous.result.renderColumns, x: coordinates.x, xOrder: coordinates.xOrder, y: coordinates.y }, { axisByColumn: (coordinates as XyColumns & { axisByColumn?: Record<string, XyEncodedAxis> }).axisByColumn })
    : applyComputedStyles(coordinates, evaluation, sourceStyleMode, fallbackColor, defaultSize, readsRowColors && coordinates.x.length > MAX_COLORED_ROWS);
  const interactionColumns = { ...renderColumns, activeMask: evaluation.activeMask };
  const result: XyClientViewEvaluation = createEvaluation({
    activeMask: evaluation.activeMask,
    interactionColumns,
    metrics: evaluation.metrics,
    renderColumns,
    revision: evaluation.revision,
    sourceStyleMode,
    styles: evaluation.styles,
    transformedX,
    transformedYKeys,
  });
  xyViewCaches.set(binding, {
    source: sourceColumns, fields: evaluation.fields, mapping, coordinates, result, fallbackColor,
  });
  return result;
}

function applyComputedStyles(
  columns: XyColumns,
  evaluation: ClientDataViewEvaluation,
  sourceStyleMode: 'ignore' | 'preserve',
  fallbackColor: number,
  defaultSize: number,
  hasRowColors: boolean,
): XyColumns {
  const pointCount = columns.x.length;
  const computed = evaluation.styles;
  const painter = hasRowColors && computed.color !== undefined ? createColorPainter(columns, computed.color, sourceStyleMode, fallbackColor) : null;
  const color = painter !== null ? undefined : computed.color === undefined
    ? sourceStyleMode === 'preserve' ? columns.color : undefined
    : mergeColor(columns, computed.color, sourceStyleMode, fallbackColor);
  const colorFormat = color === undefined
    ? undefined
    : computed.color === undefined ? columns.colorFormat : 'rgba32';
  const opacity = mergeFloatChannel(
    sourceStyleMode === 'preserve' ? columns.opacity : undefined,
    computed.opacity,
    pointCount,
    1,
  );
  const size = mergeFloatChannel(
    sourceStyleMode === 'preserve' ? columns.size : undefined,
    computed.size,
    pointCount,
    defaultSize,
  );
  const rotation = mergeFloatChannel(
    sourceStyleMode === 'preserve' ? columns.rotation ?? columns.rotationRadians : undefined,
    computed.rotation,
    pointCount,
    0,
  );
  const shape = mergeShapeChannel(
    sourceStyleMode === 'preserve' ? columns.shape : undefined,
    computed.shape,
    pointCount,
  );
  const styled = {
    ...columns,
    color,
    colorFormat,
    opacity,
    rotation,
    rotationRadians: rotation,
    shape,
    size,
  };
  return painter === null ? styled : setRowColors(styled, new RowColors(painter, pointCount));
}

/** Null when only `mergeColor` can tell the colors. */
function createColorPainter(
  { color, x }: XyColumns, computed: ClientComputedStyleChannel<Uint32Array>, sourceStyleMode: 'ignore' | 'preserve', fallbackColor: number,
) {
  const source = sourceStyleMode === 'preserve' ? color : undefined;
  if (source !== undefined && !(source instanceof Uint32Array && source.length === x.length)) return null;
  const paints = getStylePaints(computed);
  return paints ? createRowPainter({ base: source ?? fallbackColor, paints }) : null;
}

function mergeColor(
  columns: XyColumns,
  computed: ClientComputedStyleChannel<Uint32Array>,
  sourceStyleMode: 'ignore' | 'preserve',
  fallbackColor: number,
): Uint32Array {
  const output = new Uint32Array(columns.x.length);
  const painter = createColorPainter(columns, computed, sourceStyleMode, fallbackColor);
  if (painter !== null) {
    painter.paint(0, output.length, output);
    return output;
  }
  output.fill(fallbackColor);
  if (sourceStyleMode === 'preserve') {
    if (columns.color instanceof Uint32Array) output.set(columns.color);
    else if (columns.color instanceof Uint8Array) {
      for (let index = 0; index < output.length; index += 1) {
        const offset = index * 4;
        output[index] = (
          ((columns.color[offset] ?? 0) << 24) |
          ((columns.color[offset + 1] ?? 0) << 16) |
          ((columns.color[offset + 2] ?? 0) << 8) |
          (columns.color[offset + 3] ?? 255)
        ) >>> 0;
      }
    }
  }
  const { assigned, values } = computed;
  for (let index = 0; index < output.length; index += 1) {
    if (assigned[index] !== 0) output[index] = values[index] ?? output[index]!;
  }
  return output;
}

function mergeFloatChannel(
  source: Float32Array | undefined,
  computed: ClientComputedStyleChannel<Float32Array> | undefined,
  pointCount: number,
  fallback: number,
): Float32Array | undefined {
  if (computed === undefined) return source;
  const output = new Float32Array(pointCount);
  const paints = getStylePaints(computed);
  if (paints !== undefined && (source === undefined || source.length === pointCount)) {
    const base = source === undefined
      ? new Uint32Array(Float32Array.of(fallback).buffer)[0]! : new Uint32Array(source.buffer, source.byteOffset, pointCount);
    const painter = createRowPainter({ base, paints });
    if (painter !== null) {
      painter.paint(0, pointCount, new Uint32Array(output.buffer));
      return output;
    }
  }
  if (source === undefined) output.fill(fallback);
  else output.set(source.subarray(0, pointCount));
  for (let index = 0; index < pointCount; index += 1) {
    if (computed.assigned[index] !== 0) output[index] = computed.values[index] ?? fallback;
  }
  return output;
}

function mergeShapeChannel(
  source: Uint8Array | undefined,
  computed: ClientComputedStyleChannel<Uint8Array> | undefined,
  pointCount: number,
): Uint8Array | undefined {
  if (computed === undefined) return source;
  const output = source === undefined ? new Uint8Array(pointCount) : new Uint8Array(source);
  for (let index = 0; index < pointCount; index += 1) {
    if (computed.assigned[index] !== 0) output[index] = computed.values[index] ?? 0;
  }
  return output;
}

function requireXyCoordinateField(
  evaluation: ClientDataViewEvaluation,
  key: string,
): ClientDataField {
  const field = evaluation.fields[key];
  if (field === undefined) throw new TypeError(`Client-view field "${key}" is missing.`);
  return field;
}

function toXyNumericArray(
  values: ClientDataField['values'],
  fallback: XyColumns['x'],
): XyColumns['x'] {
  if (values === fallback) return fallback;
  if (
    values instanceof Float32Array || values instanceof Float64Array ||
    values instanceof Uint8Array || values instanceof Uint16Array || values instanceof Uint32Array
  ) return values;
  const output = new Float64Array(values.length);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    output[index] = typeof value === 'number'
      ? value
      : typeof value === 'bigint' ? Number(value) : Number.NaN;
  }
  return output;
}
