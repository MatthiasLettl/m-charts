import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { decodeClientField, projectClientField, type ClientProjection } from '../../client-data-view/core/encoding.js';
import { extendEvaluation } from '../../client-data-view/core/evaluation.js';
import { setValueRows } from '../../client-data-view/core/formulaColumn.js';
import {
  createClientDataView, type ClientDataField, type ClientDataSet,
  type ClientDataView, type ClientDataViewEvaluation, type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { getClientViewFilterMask } from '../../client-data-view/core/controller.js';
import { composeClientRowColors, createClientRowPainting, uniformClientColor } from '../../client-data-view/core/chartProjection.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createRowPainter, KERNEL_ROWS, type RowPainter } from '../../plot-engine/core/rowKernels.js';
import { classifyColors, encodeColors, followColors, hasOtherColor, isMany, type EncodedColors, type ManyColors, type RowColors } from './colorClasses.js';
import { registerHistogramColors, registerHistogramProjection } from './histogramRows.js';
import type { HistogramColumns, HistogramParameterSpec, HistogramValueColumn } from './types.js';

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
  readonly evaluation: ClientDataViewEvaluation; readonly fallback: string; readonly filterMask: RowMask; readonly isColored: boolean; readonly mapping: string; readonly projections: ReadonlyMap<string, ClientProjection>;
  readonly result: HistogramClientViewEvaluation; readonly source: HistogramColumns;
}>();
export function evaluateHistogramClientView(
  binding: HistogramClientViewBinding, source: HistogramColumns,
  defaultColor: readonly number[] = [31, 107, 173, 235],
): HistogramClientViewEvaluation {
  const evaluation = binding.view.evaluate();
  if (evaluation.metrics.rowCount !== source.ids.length) throw new TypeError('Histogram client view row count does not match source columns.');
  const previous = caches.get(binding);
  const mapping = JSON.stringify(binding.fieldByParameter);
  const isSameSource = previous?.source === source;
  /** The last result is right for the first rows. */
  const first = previous !== undefined && !isSameSource && previous.mapping === mapping &&
    continues(source, previous.source) && continues(evaluation, previous.evaluation) ? previous : undefined;
  const reuseValues = isSameSource && previous.evaluation.fields === evaluation.fields && previous.mapping === mapping;
  let parameters = reuseValues ? previous.result.columns.parameters : source.parameters;
  let valuesByParameter: Record<string, HistogramValueColumn> = reuseValues ? previous.result.columns.valuesByParameter : {};
  const projections = new Map<string, ClientProjection>(reuseValues ? previous.projections : []);
  if (!reuseValues) for (const key of Object.keys(source.valuesByParameter)) {
    const name = binding.fieldByParameter?.[key] ?? key;
    const field = evaluation.fields[name];
    if (field === undefined) throw new TypeError(`Histogram client-view field for "${key}" is missing.`);
    const parameter = source.parameters?.find((p) => p.key === key);
    const known = isSameSource && previous.mapping === mapping && previous.evaluation.fields[name] === field ? previous.projections.get(key) : undefined;
    const projection = known ?? projectClientField(field, source.valuesByParameter[key]!, parameter, first?.projections.get(key), true);
    if (!projection.changed) {
      valuesByParameter[key] = projection.values as HistogramValueColumn;
      continue;
    }
    projections.set(key, projection);
    const projected: HistogramParameterSpec = {
      key, label: parameter?.label ?? key, source: parameter?.source,
      ...projection.encoding,
      // A projection has a text for every row.
      epochNsValues: projection.encoding.epochNsValues as readonly string[] | undefined,
    };
    parameters = parameter === undefined ? [...parameters ?? [], projected] : parameters!.map((known) => known === parameter ? projected : known);
    valuesByParameter[key] = projection.getCodes?.() ?? projection.values as HistogramValueColumn;
  }

  // A filter makes new fields for formulas, but their numbers stay the same.
  const before = isSameSource && previous.mapping === mapping ? previous.result.columns : null;
  if (before !== null && Object.keys(valuesByParameter).every((key) => valuesByParameter[key] === before.valuesByParameter[key]) &&
    (parameters === before.parameters || describe(parameters) === describe(before.parameters))) ({ parameters, valuesByParameter } = before);

  const sourceStyleMode = binding.view.getState().sourceStyleMode ?? 'preserve';
  const fallback = JSON.stringify(defaultColor);
  const knownColors = previous?.result.sourceStyleMode === sourceStyleMode && previous.fallback === fallback ? colorsByEvaluation.get(previous.result) : undefined;
  const allColors = isSameSource && knownColors && previous.result.styles === evaluation.styles ? knownColors
    : createColors(evaluation, sourceStyleMode === 'preserve', source, defaultColor, first && knownColors);
  // Rules that color none of the rows behind the filters leave an uncolored source uncolored, with identical stacks.
  const filterMask = getClientViewFilterMask(binding.view) ?? evaluation.activeMask;
  const old = knownColors && first;
  const isColored = allColors === knownColors && previous!.filterMask === filterMask ? previous!.isColored
    : old?.isColored || !allColors.isEmpty && (allColors.hasRule?.(filterMask, old?.source.ids.length ?? 0) ?? true);
  const colors = isColored ? allColors : createNoColors(source);
  const columns = addColors({ ...source, activeMask: evaluation.activeMask, parameters, valuesByParameter }, colors);
  if (colors.rows !== undefined) registerHistogramColors(columns, colors.rows);
  registerHistogramProjection(columns);
  setValueRows(columns, Object.entries(valuesByParameter).map(([key, values]) => [values, evaluation.fields[binding.fieldByParameter?.[key] ?? key]]));
  // Few rows get no number where a filter hides them, so that a kernel can add some of those before.
  if (first && [...projections.keys()].every((key) => continues(valuesByParameter[key]!, first.result.columns.valuesByParameter[key]!))) {
    markAppended(columns, first.result.columns);
  }
  const result = extendEvaluation(evaluation, { columns, sourceStyleMode });
  colorsByEvaluation.set(result, allColors);
  caches.set(binding, { evaluation, fallback, filterMask, isColored, mapping, projections, result, source });
  return result;
}

/** Not in the function above, where the getter would keep the result before this one. */
function addColors(columns: HistogramColumns, colors: ViewColors): HistogramColumns {
  return { ...columns, colorFormat: colors.format, get color() { return colors.getColors(); } };
}

/** Without the texts of all rows, which follow from their numbers. */
const describe = (parameters: HistogramColumns['parameters']): string =>
  JSON.stringify(parameters?.map((parameter) => ({ ...parameter, epochNsValues: undefined })));

interface ViewColors {
  /** The classes for the colors of the source, where rules leave them. */
  readonly base?: EncodedColors;
  /** The same colors without an array of them. */
  readonly rows?: ManyColors | RowColors;
  readonly format: HistogramColumns['colorFormat'];
  readonly rowCount: number;
  getColors(): HistogramColumns['color'];
  /** The array, if something has read it. */
  getWritten?(): Uint32Array | undefined;
  /** Without any color. */
  readonly isEmpty?: boolean;
  /** Whether kernels work out the colors, also those of rows that a filter hides. */
  readonly isPainted?: boolean;
  /** Whether a rule colors one of the rows of `mask`, from the row `from` on. Missing when the source has colors, or only shown rows have some. */
  hasRule?(mask: RowMask, from: number): boolean;
}

/** Rows whose colors are worked out at once. A kernel starts at a multiple of 32. */
const COLOR_ROWS = 2_048;
const colorsByEvaluation = new WeakMap<HistogramClientViewEvaluation, ViewColors>();

/** `before` has the colors of the first rows. */
function createColors(
  evaluation: ClientDataViewEvaluation, preserve: boolean, source: HistogramColumns, defaultColor: readonly number[], before: ViewColors | undefined,
): ViewColors {
  const { color: sourceColor, colorFormat } = source;
  const rowCount = source.ids.length;
  const hasStyles = evaluation.styles.color !== undefined || evaluation.styles.opacity !== undefined;
  if (!hasStyles && preserve) return { format: colorFormat, getColors: () => sourceColor, rowCount };
  // Unstyled rows use the theme's default bar color, so styled and unstyled bars match the plain plot.
  const packedDefault = defaultColor.reduce((color, part) => color << 8 | part, 0) >>> 0;
  const isUncolored = preserve && sourceColor === undefined;
  const uniform = hasStyles ? uniformClientColor(evaluation, preserve, sourceColor, defaultColor) : packedDefault;
  if (uniform !== undefined) {
    return isUncolored && uniform === packedDefault ? createNoColors(source)
      : {
        format: 'rgba32', rowCount, ...createLazyColors(rowCount, (colors, from) => { colors.fill(uniform, from); }, before),
        ...(rowCount < KERNEL_ROWS ? {} : { rows: { classes: null, palette: Uint32Array.of(uniform) } }),
      };
  }
  const isPacked = sourceColor instanceof Uint32Array || colorFormat === 'rgba32';
  const painting = rowCount < KERNEL_ROWS ? null : createClientRowPainting(evaluation, preserve, sourceColor, isPacked, defaultColor);
  const painter = painting && createRowPainter(painting);
  // With few rows, hidden ones have no color, but another filter can show them.
  const known = before?.isPainted === (painter !== null) ? before : undefined;
  /** Whether no row before `from` has a color. */
  const isPlain = isUncolored && (known === undefined || known.isEmpty === true);
  // Kernels start at a multiple of 32.
  const from = known === undefined ? 0 : known.rowCount - known.rowCount % 32;
  if (painting !== null && painter !== null) {
    // Rules that color no row leave an uncolored source uncolored, with identical stacks.
    if (isPlain && !hasOtherColor(painting, rowCount, packedDefault, from)) return createNoColors(source, true);
    let base: EncodedColors | undefined;
    const classes = classifyColors(painting, () => {
      const plain = { base: painting.base, isBaseRedFirst: painting.isBaseRedFirst, paints: [] };
      const basePainter = createRowPainter(plain);
      base = basePainter ? encodeColors(rowCount, (start, target) => { basePainter.paint(start, start + target.length, target, 0); }, known?.base, plain) ?? undefined : undefined;
      return base ?? null;
    }, known?.rows && !isMany(known.rows) ? known.rows : undefined);
    const written = createLazyColors(rowCount, (colors, from) => { painter.paint(from, rowCount, colors); }, known?.rows && known);
    const rows = classes ?? { painting, read: createColorReader(painter, rowCount) };
    if (known?.rows) followColors(rows, known.rows);
    return { base, format: 'rgba32', isPainted: true, rowCount, rows, ...written, ...(isUncolored && { hasRule: (mask, first) => hasOtherColor(painting, rowCount, packedDefault, first, mask) }) };
  }
  const rgba = new Uint32Array(composeClientRowColors(evaluation, preserve, sourceColor, isPacked, defaultColor, undefined, from)!.buffer);
  const added = rgba.map((color) => (color << 24) | ((color & 0xff00) << 8) | ((color >>> 8) & 0xff00) | (color >>> 24));
  if (isPlain && added.every((color) => color === packedDefault)) return createNoColors(source);
  const first = isPlain ? undefined : known?.getColors() as Uint32Array | undefined;
  const colors = first === undefined ? new Uint32Array(rowCount).fill(packedDefault, 0, from) : extendColumn(first, rowCount, from);
  colors.set(added, from);
  return { format: 'rgba32', getColors: () => colors, getWritten: () => colors, isPainted: false, rowCount };
}

const createNoColors = ({ colorFormat, ids }: HistogramColumns, isPainted = false): ViewColors =>
  ({ format: colorFormat, getColors: () => undefined, isEmpty: true, isPainted, rowCount: ids.length });

/** Works out the colors around a row that is read, and not those of all rows. */
function createColorReader(painter: RowPainter, rowCount: number): (row: number) => number {
  let colors = new Uint32Array();
  let first = 0;
  return (row) => {
    if (row < first || row >= first + colors.length) {
      first = row - row % COLOR_ROWS;
      colors = new Uint32Array(Math.min(COLOR_ROWS, rowCount - first));
      painter.paint(first, first + colors.length, colors, 0);
    }
    return colors[row - first]!;
  };
}

/** `known` can have the first ones already. */
function createLazyColors(
  rowCount: number, write: (colors: Uint32Array, from: number) => void, known: ViewColors | undefined,
) {
  let written = known?.getWritten?.();
  return {
    getColors(): Uint32Array {
      if (written?.length !== rowCount) {
        const from = written === undefined ? 0 : written.length - written.length % 32;
        written = written === undefined ? new Uint32Array(rowCount) : extendColumn(written, rowCount, from);
        write(written, from);
      }
      return written;
    },
    getWritten: () => written,
  };
}
