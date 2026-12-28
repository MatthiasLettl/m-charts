import { withProjectedXOrder } from './xOrder.js';
import { isNumberArray } from '../../client-data-view/core/columnScan.js';
import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createRowPainter, type RowPainting } from '../../plot-engine/core/rowKernels.js';
import { isFormulaField, setValueRows } from '../../client-data-view/core/formulaColumn.js';
import { getStylePaints } from '../../client-data-view/core/styles.js';
import { decodeClientField, getClientSource, isClientSource, projectClientField, type ClientProjection } from '../../client-data-view/core/encoding.js';
import { createEvaluation, extendEvaluation } from '../../client-data-view/core/evaluation.js';
import type { XyEncodedAxis } from './encodedAxis.js';
import {
  createClientDataView,
  type ClientComputedStyleChannel,
  type ClientDataField,
  type ClientDataSet,
  type ClientDataValue,
  type ClientDataView,
  type ClientDataViewEvaluation,
  type ClientDataViewState,
  type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { defineStyleColumn, hasStylesAlike, renameSizeToWidth } from './styleColumns.js';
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

interface XyViewCache {
  source: XyColumns;
  evaluation: ClientDataViewEvaluation;
  projections: ReadonlyMap<string, ClientProjection>;
  /** What the projections were made of. */
  projected: ReadonlyMap<string, readonly [field: ClientDataField, source: XyColumns['x']]>;
  fields: ClientDataViewEvaluation['fields'];
  mapping: string;
  coordinates: XyColumns;
  result: XyClientViewEvaluation;
  fallbackColor: number;
}
const xyViewCaches = new WeakMap<XyClientViewBinding, XyViewCache>();

/** @internal Views of streams. Their rows stay in the order of the source, as sorting all of them again would cost more with every batch. */
export const streamedViews = new WeakSet<XyClientViewBinding>();

export function evaluateXyClientView(
  binding: XyClientViewBinding,
  sourceColumns: XyColumns,
  defaultPointColor: readonly [number, number, number, number] = [0, 0, 0, 255],
  /** Size of the rows that no style changes. */
  defaultSize = 4,
  /** False for charts that never look rows up by their X value. */
  isXOrdered = true,
): XyClientViewEvaluation {
  const evaluation = binding.view.evaluate();
  if (evaluation.metrics.rowCount !== sourceColumns.x.length) {
    throw new TypeError(
      `The client view has ${evaluation.metrics.rowCount} rows for ${sourceColumns.x.length} points.`,
    );
  }
  const mapping = JSON.stringify([binding.xField, binding.yFieldByKey]);
  const previous = xyViewCaches.get(binding);
  const hasSameSource = previous?.source === sourceColumns && previous.mapping === mapping;
  const reuseCoordinates = hasSameSource && previous.fields === evaluation.fields;
  /** The last result is right for the first rows. */
  const first = previous !== undefined && previous.source !== sourceColumns && previous.mapping === mapping &&
    continues(sourceColumns, previous.source) && continues(evaluation, previous.evaluation) ? previous : undefined;
  const xFieldKey = binding.xField ?? sourceColumns.xKey ?? 'x';
  const xField = requireXyCoordinateField(evaluation, xFieldKey);
  const transformedX = !isClientSource(xField, sourceColumns.x);
  const transformedYKeys = reuseCoordinates ? previous.result.transformedYKeys : new Set<string>();
  const projections = new Map<string, ClientProjection>();
  const projected = new Map<string, readonly [ClientDataField, XyColumns['x']]>();
  let coordinates: XyColumns;
  if (reuseCoordinates) {
    coordinates = previous.coordinates;
  } else {
    const sourceAxes = (sourceColumns as XyColumns & { axisByColumn?: Record<string, XyEncodedAxis> }).axisByColumn;
    const axisByColumn = { ...sourceAxes };
    const project = (key: string, field: ClientDataField, source: XyColumns['x']) => {
      const [knownField, knownSource] = hasSameSource ? previous.projected.get(key) ?? [] : [];
      const known = knownField === field && knownSource === source ? previous!.projections.get(key) : undefined;
      const projection = known ?? projectClientField(field, source, sourceAxes?.[key], first?.projections.get(key), true);
      projections.set(key, projection);
      projected.set(key, [field, source]);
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
    coordinates = Object.assign({ ...sourceColumns, ...getRenewedSeries(sourceColumns, evaluation.fields), x, y }, { axisByColumn });
    // Few rows get a sorted display order, also for an unchanged unsorted
    // source. Source indices/IDs and source buffers keep their original order.
    // With many rows, one pass over all of them and the grid of a hover are
    // far quicker than sorting them first.
    coordinates = isXOrdered && !streamedViews.has(binding) && x.length <= MAX_SORTED_ROWS ? withProjectedXOrder(coordinates) : { ...coordinates, xOrder: undefined };
  }
  const sourceStyleMode = binding.view.getState().sourceStyleMode ?? 'preserve';
  const fallbackColor = ((defaultPointColor[0] << 24) | (defaultPointColor[1] << 16) |
    (defaultPointColor[2] << 8) | defaultPointColor[3]) >>> 0;
  const reuseStyles = previous?.source === sourceColumns &&
    previous.result.styles === evaluation.styles &&
    previous.result.sourceStyleMode === sourceStyleMode && previous.fallbackColor === fallbackColor;
  const renderColumns: XyColumns = reuseStyles
    ? extendEvaluation(previous.result.renderColumns, {
      axisByColumn: (coordinates as XyColumns & { axisByColumn?: Record<string, XyEncodedAxis> }).axisByColumn,
      ...getRenewedSeries(sourceColumns, evaluation.fields), x: coordinates.x, xOrder: coordinates.xOrder, y: coordinates.y,
    })
    : applyComputedStyles(
      coordinates, evaluation, sourceStyleMode, fallbackColor, defaultSize,
      previous?.source === sourceColumns ? previous.result.renderColumns : undefined,
      first?.fallbackColor === fallbackColor ? first.result.renderColumns : undefined,
    );
  const interactionColumns: XyColumns = extendEvaluation(renderColumns, { activeMask: evaluation.activeMask });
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
    source: sourceColumns, evaluation, projections: reuseCoordinates ? previous.projections : projections,
    projected: reuseCoordinates ? previous.projected : projected,
    fields: evaluation.fields, mapping, coordinates, result, fallbackColor,
  });
  // Few rows get no number where a filter hides them, so that a kernel can add some of those before.
  const keepsPositions = first !== undefined && (!transformedX || continues(coordinates.x, first.coordinates.x)) &&
    [...transformedYKeys].every((key) => continues(coordinates.y[key]!, first.coordinates.y[key]!));
  // Without the styles of hidden rows, a chart would keep what it drew for them, also after a filter that shows them.
  if (keepsPositions && first.fallbackColor === fallbackColor && hasStylesAlike(interactionColumns, first.result.interactionColumns)) {
    markAppended(interactionColumns, first.result.interactionColumns);
    markAppended(result, first.result);
  }
  return result;
}

/** Remembers which rows have a value in the columns that a chart gets from its view. */
export function setXyValueRows({ view, xField, yFieldByKey }: XyClientViewBinding, xKey: string | undefined, shown: XyColumns): void {
  const { fields } = view.evaluate();
  setValueRows(shown, [[shown.x, fields[xField ?? xKey ?? 'x']], ...Object.entries(shown.y).map(([key, y]) => [y, fields[yFieldByKey?.[key] ?? key]] as const)]);
}

const lastWidths = new WeakMap<XyClientViewBinding, { readonly columns: XyColumns; readonly source: XyColumns }>();

/** For rows that are lines. Without a style they keep the color and width that the chart gives them. */
export function evaluateXyLineView(binding: XyClientViewBinding, source: XyColumns, isXOrdered = true): XyClientViewEvaluation {
  const evaluation = evaluateXyClientView(binding, source, [0, 0, 0, 0], 0, isXOrdered);
  const interactionColumns = renameSizeToWidth(evaluation.interactionColumns);
  const previous = lastWidths.get(binding);
  if (previous !== undefined && continues(evaluation.interactionColumns, previous.source)) markAppended(interactionColumns, previous.columns);
  lastWidths.set(binding, { columns: interactionColumns, source: evaluation.interactionColumns });
  return extendEvaluation(evaluation, { interactionColumns });
}

/** The series of lines and maps when an application filled them again. */
function getRenewedSeries(columns: object, { series: field }: ClientDataViewEvaluation['fields']): object {
  const { series } = columns as { readonly series?: ArrayLike<ClientDataValue> };
  const shown = series === undefined || field === undefined || isFormulaField(field) ? undefined : getClientSource(field, series);
  return shown === undefined ? {} : { series: shown };
}

/** Fields that only the columns of lines and maps have. */
export function getSeriesField(columns: object): Readonly<Record<string, ClientDataField>> {
  const { series } = columns as { readonly series?: ClientDataField['values'] };
  return series === undefined ? {} : { series: decodeClientField(series) };
}

/** Styles that a view computes are written when something reads them. Charts paint them a block at a time instead. */
function applyComputedStyles(
  columns: XyColumns,
  { styles }: ClientDataViewEvaluation,
  sourceStyleMode: 'ignore' | 'preserve',
  fallbackColor: number,
  defaultSize: number,
  previous: XyColumns | undefined,
  first: XyColumns | undefined,
): XyColumns {
  const keepsSource = sourceStyleMode === 'preserve';
  const rotation = keepsSource ? columns.rotation ?? columns.rotationRadians : undefined;
  const result: XyColumns = {
    ...columns,
    ...(!keepsSource && { color: undefined, opacity: undefined, shape: undefined, size: undefined }),
    rotation,
    rotationRadians: rotation,
  };
  if (result.color === undefined) result.colorFormat = undefined;
  if (styles.color !== undefined) {
    const { color } = styles;
    const source = result.color;
    result.colorFormat = 'rgba32';
    const base = source === undefined ? fallbackColor : readColorWords(source, columns.x.length);
    const paints = base === null ? undefined : getStylePaints(color);
    const painting = paints && { base: base!, isBaseRedFirst: source instanceof Uint8Array, paints };
    defineStyleColumn<Uint32Array>(
      result, ['color'], (known) => mergeColor(source, color, columns.x.length, fallbackColor, painting, known), painting, previous, first,
    );
  }
  for (const [keys, computed, fallback] of [
    [['opacity'], styles.opacity, 1], [['rotation', 'rotationRadians'], styles.rotation, 0], [['size'], styles.size, defaultSize],
  ] as const) {
    if (computed === undefined) continue;
    const source = result[keys[0]];
    const painting = createNumberPainting(source, computed, columns.x.length, fallback);
    defineStyleColumn<Float32Array>(
      result, keys, (known) => mergeFloatChannel(source, computed, columns.x.length, fallback, painting, known), painting, previous, first,
    );
  }
  if (styles.shape !== undefined) {
    const { shape } = styles;
    const source = result.shape;
    const painting = createShapePainting(source, shape, columns.x.length);
    defineStyleColumn<Uint8Array>(
      result, ['shape'], (known) => mergeShapeChannel(source, shape, columns.x.length, painting, known), painting, previous, first,
    );
  }
  return result;
}

/** The same memory with one word for each color, or null when only a loop can read them. */
function readColorWords(source: ArrayLike<number>, count: number): Uint32Array | null {
  if (source instanceof Uint32Array) return source.length === count ? source : null;
  return source instanceof Uint8Array && source.length === count * 4 && source.byteOffset % 4 === 0
    ? new Uint32Array(source.buffer, source.byteOffset, count) : null;
}

/** The words of the rows from `from`, a multiple of 32. Null when only the slower way gives all values. */
function writePainting(painting: RowPainting | undefined, count: number, from: number): Uint32Array<ArrayBuffer> | null {
  const painter = painting && createRowPainter(painting);
  if (!painter) return null;
  const output = new Uint32Array(count - from);
  painter.paint(from, count, output, 0);
  return output;
}

/** The first row to write behind the ones of `first`. Kernels start at a multiple of 32. */
const getFirstRow = (first: ArrayLike<number> | undefined): number => first === undefined ? 0 : first.length - first.length % 32;

function mergeColor(
  source: XyColumns['color'],
  computed: ClientComputedStyleChannel<Uint32Array>,
  count: number,
  fallbackColor: number,
  painting: RowPainting | undefined,
  first: Uint32Array | undefined,
): Uint32Array {
  const from = getFirstRow(first);
  const painted = writePainting(painting, count, from);
  if (painted !== null && first === undefined) return painted;
  const output = first === undefined ? new Uint32Array(count) : extendColumn(first, count, from);
  if (painted !== null) {
    output.set(painted, from);
    return output;
  }
  output.fill(fallbackColor, from);
  if (source instanceof Uint32Array) output.set(source.subarray(from, count), from);
  else if (source instanceof Uint8Array) {
    for (let index = from; index < count; index += 1) {
      const offset = index * 4;
      output[index] = (
        ((source[offset] ?? 0) << 24) |
        ((source[offset + 1] ?? 0) << 16) |
        ((source[offset + 2] ?? 0) << 8) |
        (source[offset + 3] ?? 255)
      ) >>> 0;
    }
  }
  const { assigned, values } = computed;
  for (let index = from; index < count; index += 1) {
    if (assigned[index] !== 0) output[index] = values[index] ?? output[index]!;
  }
  return output;
}

function createNumberPainting(
  source: Float32Array | undefined, computed: ClientComputedStyleChannel<Float32Array>, count: number, fallback: number,
): RowPainting | undefined {
  const paints = getStylePaints(computed);
  if (paints === undefined || (source !== undefined && source.length !== count)) return undefined;
  const base = source === undefined
    ? new Uint32Array(Float32Array.of(fallback).buffer)[0]! : new Uint32Array(source.buffer, source.byteOffset, count);
  return { base, paints };
}

function mergeFloatChannel(
  source: Float32Array | undefined,
  computed: ClientComputedStyleChannel<Float32Array>,
  count: number,
  fallback: number,
  painting: RowPainting | undefined,
  first: Float32Array | undefined,
): Float32Array {
  const from = getFirstRow(first);
  const painted = writePainting(painting, count, from);
  if (painted !== null && first === undefined) return new Float32Array(painted.buffer);
  const output = first === undefined ? new Float32Array(count) : extendColumn(first, count, from);
  if (painted !== null) {
    output.set(new Float32Array(painted.buffer), from);
    return output;
  }
  if (source === undefined) output.fill(fallback, from);
  else output.set(source.subarray(from, count), from);
  const { assigned, values } = computed;
  for (let index = from; index < count; index += 1) {
    if (assigned[index] !== 0) output[index] = values[index] ?? fallback;
  }
  return output;
}

/** The steps that start with the shapes of the source, by the ones of the view. */
const shapePaints = new WeakMap<object, { readonly paints: RowPainting['paints']; readonly source: Uint8Array }>();

function createShapePainting(source: Uint8Array | undefined, computed: ClientComputedStyleChannel<Uint8Array>, count: number): RowPainting | undefined {
  const own = getStylePaints(computed);
  if (own === undefined || (source !== undefined && source.length !== count)) return undefined;
  if (source === undefined) return { base: 0, paints: own };
  let known = shapePaints.get(own);
  if (known?.source !== source) {
    const ramp = { isClamped: false, span: 1, start: 0, to: { max: 255, min: 0, numbers: [0, 1] } } as const;
    shapePaints.set(own, known = { paints: [{ op: 'ramp', ramp, rows: { op: 'all' }, values: source }, ...own], source });
  }
  return { base: 0, paints: known.paints };
}

function mergeShapeChannel(
  source: Uint8Array | undefined, computed: ClientComputedStyleChannel<Uint8Array>, count: number, painting: RowPainting | undefined, first: Uint8Array | undefined,
): Uint8Array {
  const from = getFirstRow(first);
  const painted = writePainting(painting, count, from);
  if (painted !== null && first === undefined) return new Uint8Array(new Float32Array(painted.buffer));
  const output = first === undefined ? new Uint8Array(count) : extendColumn(first, count, from);
  if (painted !== null) {
    output.set(new Float32Array(painted.buffer), from);
    return output;
  }
  if (source !== undefined) output.set(source.subarray(from, count), from);
  else if (first !== undefined) output.fill(0, from);
  const { assigned, values } = computed;
  for (let index = from; index < count; index += 1) {
    if (assigned[index] !== 0) output[index] = values[index] ?? 0;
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
  if (isNumberArray(values)) return values as XyColumns['x'];
  const output = new Float64Array(values.length);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    output[index] = typeof value === 'number'
      ? value
      : typeof value === 'bigint' ? Number(value) : Number.NaN;
  }
  return output;
}
