import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { decodeClientField, originalClientValues } from '../../client-data-view/core/encoding.js';
import {
  createClientDataView, type ClientDataField, type ClientDataSet, type ClientDataView, type ClientDataViewEvaluation, type ClientDataViewState,
  type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { createColumnSource, getColumnId, getColumnKey, getTableRowCount, NO_VALUES, resolveIndexDisplay, type TableColumnSource } from './columns.js';
import type { TableColumns, TablePlotSpec } from './types.js';

/** Decoded columns of larger tables would need too much memory. They decode a value when it is read. */
const MAX_DECODED_ROWS = 2_000_000;

export interface TableClientViewBinding {
  /** Fields of the view by the key of a column. By default they have the same name. */
  readonly fieldByKey?: Readonly<Record<string, string>>;
  readonly view: ClientDataView;
}

export interface CreateTableClientDataViewOptions {
  readonly asyncEvaluator?: CreateClientDataViewOptions['asyncEvaluator'];
  readonly columns: TableColumns;
  readonly datasetKey?: string;
  readonly datasetVersion?: string;
  /** More fields, or other ones for a column. */
  readonly fields?: Readonly<Record<string, ClientDataField>>;
  /** Compute a content fingerprint once when no version is supplied. */
  readonly fingerprint?: boolean;
  readonly onListenerError?: CreateClientDataViewOptions['onListenerError'];
  readonly state?: Partial<Omit<ClientDataViewState, 'revision' | 'version'>>;
}

/** Filters, formulas and styles over the columns of a table. */
export function createTableClientDataView(options: CreateTableClientDataViewOptions): ClientDataView {
  return createClientDataView({
    asyncEvaluator: options.asyncEvaluator, dataset: createTableClientDataSet(options), onListenerError: options.onListenerError, state: options.state,
  });
}

export function createTableClientDataSet(
  { columns, datasetKey, datasetVersion, fields: extra, fingerprint }: Omit<CreateTableClientDataViewOptions, 'state'>,
): ClientDataSet {
  const rowCount = getTableRowCount(columns);
  const fields: Record<string, ClientDataField> = { ...extra };
  for (const [key, own] of Object.entries(columns.values)) {
    const { axis, values } = resolveIndexDisplay(own, columns.axisByColumn?.[key]);
    fields[key] ??= axis === undefined
      ? { kind: createColumnSource(values, rowCount).kind, values }
      : decodeClientField(values, axis as Parameters<typeof decodeClientField>[1], rowCount > MAX_DECODED_ROWS);
  }
  return {
    datasetKey, datasetVersion: datasetVersion ?? (fingerprint ? createClientDataFingerprint({ fields, rowCount }, columns.ids ?? []) : undefined),
    fields, rowCount,
  };
}

/** @internal Columns that a client view changed or added, by the columns that the engine gets. */
export const viewSources = new WeakMap<TableColumns, Readonly<Record<string, TableColumnSource>>>();

/** @internal Reads a view. Columns that it does not change keep their arrays. */
export function createTableViewReader({ fieldByKey, view }: TableClientViewBinding, columns: TableColumns) {
  const rowCount = getTableRowCount(columns);
  let styled: { readonly key: string; readonly looks: Pick<TableColumns, 'color' | 'colorFormat' | 'opacity'>; readonly styles: unknown } | null = null;
  return (spec: TablePlotSpec): { readonly activeMask: Uint32Array; readonly columns: TableColumns } => {
    const evaluation = view.evaluate();
    if (evaluation.metrics.rowCount !== rowCount) {
      throw new TypeError(`The client view has ${evaluation.metrics.rowCount} rows for ${rowCount} rows of the table.`);
    }
    const sources = Object.fromEntries(spec.columns.map((column) => {
      const { kind } = column;
      const key = getColumnKey(column);
      if (key === undefined) return [getColumnId(column), NO_VALUES];
      const name = fieldByKey?.[key] ?? key;
      const field = evaluation.fields[name];
      if (field === undefined) throw new TypeError(`Client-view field "${name}" is missing.`);
      const own = columns.values[key];
      const shown = own && resolveIndexDisplay(own, columns.axisByColumn?.[key]).values;
      const isUnchanged = own !== undefined && (field.values === shown || originalClientValues(field) === shown);
      return [getColumnId(column), isUnchanged
        ? createColumnSource(own, rowCount, columns.axisByColumn?.[key], kind) : createColumnSource(field.values, rowCount, undefined, kind ?? field.kind)];
    }));
    const mode = view.getState().sourceStyleMode ?? 'preserve';
    if (styled === null || styled.styles !== evaluation.styles || styled.key !== mode) {
      styled = { key: mode, looks: mergeStyles(columns, evaluation, mode === 'preserve', rowCount), styles: evaluation.styles };
    }
    const { color: _color, colorFormat: _format, opacity: _opacity, ...rest } = columns;
    void [_color, _format, _opacity];
    const next = { ...rest, ...styled.looks, activeMask: evaluation.activeMask };
    viewSources.set(next, sources);
    return { activeMask: evaluation.activeMask, columns: next };
  };
}

/** Rows without a style keep no mark. */
function mergeStyles(
  source: TableColumns, { styles: { color, opacity } }: ClientDataViewEvaluation, isPreserved: boolean, rowCount: number,
): Pick<TableColumns, 'color' | 'colorFormat' | 'opacity'> {
  const own = isPreserved ? source : {} as TableColumns;
  let colors: Pick<TableColumns, 'color' | 'colorFormat'> = { color: own.color, colorFormat: own.colorFormat };
  if (color !== undefined) {
    const merged = new Uint32Array(rowCount);
    if (own.color instanceof Uint32Array) merged.set(own.color.subarray(0, rowCount));
    else if (own.color !== undefined) {
      const bytes = own.color;
      for (let row = 0, at = 0; row < rowCount; row += 1, at += 4) {
        merged[row] = (bytes[at]! << 24 | bytes[at + 1]! << 16 | bytes[at + 2]! << 8 | bytes[at + 3]!) >>> 0;
      }
    }
    for (let row = 0; row < rowCount; row += 1) if (color.assigned[row] !== 0) merged[row] = color.values[row]!;
    colors = { color: merged, colorFormat: 'rgba32' };
  }
  if (opacity === undefined) return { ...colors, opacity: own.opacity };
  const merged = own.opacity?.slice(0, rowCount) ?? new Float32Array(rowCount).fill(1);
  for (let row = 0; row < rowCount; row += 1) if (opacity.assigned[row] !== 0) merged[row] = opacity.values[row]!;
  return { ...colors, opacity: merged };
}
