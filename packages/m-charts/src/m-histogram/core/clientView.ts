import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { decodeClientField, projectClientField } from '../../client-data-view/core/encoding.js';
import { extendEvaluation } from '../../client-data-view/core/evaluation.js';
import {
  createClientDataView, type ClientDataField, type ClientDataSet,
  type ClientDataView, type ClientDataViewEvaluation, type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { composeClientRowColors, createClientRowPainting, uniformClientColor } from '../../client-data-view/core/chartProjection.js';
import { createRowPainter, KERNEL_ROWS } from '../../plot-engine/core/rowKernels.js';
import { classifyColors, encodeColors, hasOtherColor, type ManyColors, type RowColors } from './colorClasses.js';
import { registerHistogramColors, registerHistogramProjection } from './histogramRows.js';
import type { HistogramColumns, HistogramValueColumn } from './types.js';

export interface HistogramClientViewBinding {
  readonly view: ClientDataView;
  readonly fieldByParameter?: Readonly<Record<string, string>>;
}
export interface CreateHistogramClientDataViewOptions {
  readonly columns: HistogramColumns;
  /** Compute a content/identity fingerprint once when no server version is supplied. */
  readonly fingerprint?: boolean;
  readonly datasetKey?: string;
  readonly datasetVersion?: string;
  readonly fields?: Readonly<Record<string, ClientDataField>>;
  readonly state?: CreateClientDataViewOptions['state'];
  readonly asyncEvaluator?: CreateClientDataViewOptions['asyncEvaluator'];
  readonly onListenerError?: CreateClientDataViewOptions['onListenerError'];
}
export interface HistogramClientViewEvaluation extends ClientDataViewEvaluation {
  readonly columns: HistogramColumns;
  readonly sourceStyleMode: 'preserve' | 'ignore';
}
export function createHistogramClientDataSet(options: CreateHistogramClientDataViewOptions): ClientDataSet {
  const fields: Record<string, ClientDataField> = { ...options.fields };
  for (const [key, values] of Object.entries(options.columns.valuesByParameter)) {
    fields[key] ??= decodeClientField(values, options.columns.parameters?.find((p) => p.key === key));
  }
  return { fields, rowCount: options.columns.ids.length, datasetKey: options.datasetKey, datasetVersion: options.datasetVersion ?? (options.fingerprint ? createClientDataFingerprint({ fields, rowCount: options.columns.ids.length }, options.columns.ids) : undefined) };
}
export function createHistogramClientDataView(options: CreateHistogramClientDataViewOptions): ClientDataView {
  return createClientDataView({ dataset: createHistogramClientDataSet(options), state: options.state, asyncEvaluator: options.asyncEvaluator, onListenerError: options.onListenerError });
}
const caches = new WeakMap<HistogramClientViewBinding, {
  source: HistogramColumns; fields: ClientDataViewEvaluation['fields']; mapping: string;
  result: HistogramClientViewEvaluation; fallback: string;
}>();
export function evaluateHistogramClientView(
  binding: HistogramClientViewBinding, source: HistogramColumns,
  defaultColor: readonly number[] = [31, 107, 173, 235],
): HistogramClientViewEvaluation {
  const evaluation = binding.view.evaluate();
  if (evaluation.metrics.rowCount !== source.ids.length) throw new TypeError('Histogram client view row count does not match source columns.');
  const previous = caches.get(binding);
  const mapping = JSON.stringify(binding.fieldByParameter);
  const reuseValues = previous?.source === source && previous.fields === evaluation.fields && previous.mapping === mapping;
  let parameters = reuseValues ? previous.result.columns.parameters : source.parameters;
  let valuesByParameter: Record<string, HistogramValueColumn> = reuseValues ? previous.result.columns.valuesByParameter : {};
  if (!reuseValues) for (const key of Object.keys(source.valuesByParameter)) {
    const field = evaluation.fields[binding.fieldByParameter?.[key] ?? key];
    if (field === undefined) throw new TypeError(`Histogram client-view field for "${key}" is missing.`);
    const parameter = source.parameters?.find((p) => p.key === key);
    const projection = projectClientField(field, source.valuesByParameter[key]!, parameter);
    const raw = projection.values;
    if (projection.changed) {
      parameters = [...(parameters ?? [])];
      const index = parameters.findIndex((p) => p.key === key);
      const projectedParameter: import('./types.js').HistogramParameterSpec = {
        key, label: parameter?.label ?? key, source: parameter?.source,
        ...projection.encoding,
        epochNsValues: projection.encoding.epochNsValues?.map((v) => v ?? ''),
      };
      if (index >= 0) (parameters as import('./types.js').HistogramParameterSpec[])[index] = projectedParameter;
      else (parameters as import('./types.js').HistogramParameterSpec[]).push(projectedParameter);
    }
    if (!projection.changed) {
      valuesByParameter[key] = source.valuesByParameter[key]!;
    } else if (field.kind === 'categorical' || field.kind === 'boolean') {
      valuesByParameter[key] = Uint32Array.from({ length: source.ids.length }, (_, row) =>
        Number.isFinite(raw[row]) ? raw[row]! : 0xffff_ffff);
    } else if (ArrayBuffer.isView(raw)) {
      valuesByParameter[key] = raw as import('./types.js').HistogramNumericArray;
    } else {
      valuesByParameter[key] = Float64Array.from({ length: source.ids.length }, (_, row) =>
        raw[row] != null ? Number(raw[row]) : NaN);
    }
  }

  // A filter makes new fields for formulas, but their numbers stay the same.
  const before = previous?.source === source && previous.mapping === mapping ? previous.result.columns : null;
  if (before !== null && Object.keys(valuesByParameter).every((key) => valuesByParameter[key] === before.valuesByParameter[key]) &&
    JSON.stringify(parameters) === JSON.stringify(before.parameters)) ({ parameters, valuesByParameter } = before);

  const sourceStyleMode = binding.view.getState().sourceStyleMode ?? 'preserve';
  const fallback = JSON.stringify(defaultColor);
  const reuseStyles = previous?.source === source && previous.result.styles === evaluation.styles && previous.result.sourceStyleMode === sourceStyleMode && previous.fallback === fallback;
  const colors = reuseStyles ? colorsByEvaluation.get(previous.result)! : createColors(evaluation, sourceStyleMode === 'preserve', source, defaultColor);
  const columns: HistogramColumns = {
    ...source, activeMask: evaluation.activeMask, parameters, valuesByParameter, colorFormat: colors.format,
    get color() { return colors.getColors(); },
  };
  if (colors.rows !== undefined) registerHistogramColors(columns, colors.rows);
  registerHistogramProjection(columns);
  const result = extendEvaluation(evaluation, { columns, sourceStyleMode });
  colorsByEvaluation.set(result, colors);
  caches.set(binding, { source, fields: evaluation.fields, mapping, result, fallback });
  return result;
}

interface ViewColors {
  /** The same colors without an array of them. */
  readonly rows?: ManyColors | RowColors;
  readonly format: HistogramColumns['colorFormat'];
  getColors(): HistogramColumns['color'];
}

const colorsByEvaluation = new WeakMap<HistogramClientViewEvaluation, ViewColors>();

function createColors(
  evaluation: ClientDataViewEvaluation, preserve: boolean, source: HistogramColumns, defaultColor: readonly number[],
): ViewColors {
  const { color: sourceColor, colorFormat } = source;
  const rowCount = source.ids.length;
  const hasStyles = evaluation.styles.color !== undefined || evaluation.styles.opacity !== undefined;
  if (!hasStyles && preserve) return { format: colorFormat, getColors: () => sourceColor };
  // Unstyled rows use the theme's default bar color, so styled and unstyled bars match the plain plot.
  const packedDefault = defaultColor.reduce((color, part) => color << 8 | part, 0) >>> 0;
  const isUncolored = preserve && sourceColor === undefined;
  const none: ViewColors = { format: colorFormat, getColors: () => undefined };
  const uniform = hasStyles ? uniformClientColor(evaluation, preserve, sourceColor, defaultColor) : packedDefault;
  if (uniform !== undefined) {
    return isUncolored && uniform === packedDefault ? none
      : {
        format: 'rgba32', getColors: createLazyColors(rowCount, (colors) => colors.fill(uniform)),
        ...(rowCount < KERNEL_ROWS ? {} : { rows: { classes: null, palette: Uint32Array.of(uniform) } }),
      };
  }
  const isPacked = sourceColor instanceof Uint32Array || colorFormat === 'rgba32';
  const painting = rowCount < KERNEL_ROWS ? null : createClientRowPainting(evaluation, preserve, sourceColor, isPacked, defaultColor);
  const painter = painting && createRowPainter(painting);
  if (painting !== null && painter !== null) {
    // Rules that color no row leave an uncolored source uncolored, with identical stacks.
    if (isUncolored && !hasOtherColor(painting, rowCount, packedDefault)) return none;
    const classes = classifyColors(painting, () => {
      const basePainter = createRowPainter({ base: painting.base, isBaseRedFirst: painting.isBaseRedFirst, paints: [] });
      return basePainter && encodeColors(rowCount, (start, target) => { basePainter.paint(start, start + target.length, target, 0); });
    });
    const getColors = createLazyColors(rowCount, (colors) => { painter.paint(0, rowCount, colors); });
    return { format: 'rgba32', getColors, rows: classes ?? { painting, read: (row) => getColors()[row]! } };
  }
  const colors = new Uint32Array(rowCount);
  const rgba = composeClientRowColors(evaluation, preserve, sourceColor, isPacked, defaultColor)!;
  for (let row = 0; row < rowCount; row += 1) {
    const at = row * 4;
    colors[row] = (rgba[at]! << 24) | (rgba[at + 1]! << 16) | (rgba[at + 2]! << 8) | rgba[at + 3]!;
  }
  return isUncolored && colors.every((color) => color === packedDefault) ? none : { format: 'rgba32', getColors: () => colors };
}

function createLazyColors(rowCount: number, write: (colors: Uint32Array) => void): () => Uint32Array {
  let colors: Uint32Array | undefined;
  return () => {
    if (colors === undefined) write(colors = new Uint32Array(rowCount));
    return colors;
  };
}
