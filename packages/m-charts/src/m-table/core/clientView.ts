import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { decodeClientField, isClientSource } from '../../client-data-view/core/encoding.js';
import { getFormula, getValueFormula } from '../../client-data-view/core/formulaColumn.js';
import {
  createClientDataView, type ClientDataField, type ClientDataSet, type ClientDataView, type ClientDataViewState,
  type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { createColumnSource, getColumnId, getColumnKey, getTableRowCount, NO_VALUES, resolveIndexDisplay, type TableColumnSource } from './columns.js';
import { createRowLooks, createStyledLooks, type TableRowLooks } from './looks.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import type { TableColumnKind, TableColumns, TablePlotSpec } from './types.js';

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

const viewLooks = new WeakMap<TableColumns, TableRowLooks>();

/** @internal */
export function getRowLooks(columns: TableColumns): TableRowLooks {
  return viewLooks.get(columns) ?? createRowLooks(columns);
}

const axesByCodes = new WeakMap<object, XyEncodedAxis>();

/** The values of a formula stay the same when a filter hides some of them, so that the table keeps what it knows about them. */
function createFieldSource(field: ClientDataField, rowCount: number, kind: TableColumnKind): TableColumnSource {
  const column = getFormula(field)?.column ?? getValueFormula(field)?.column;
  const codes = column !== undefined && 'codes' in column ? column.codes : null;
  // An application gets every value as the formula has it.
  const isPlain = codes?.values.every((value) => value === null || typeof value === (kind === 'boolean' ? 'boolean' : 'string'));
  if (!codes || !isPlain || (kind !== 'categorical' && kind !== 'boolean')) return createColumnSource(column?.getValues() ?? field.values, rowCount, undefined, kind);
  let axis = axesByCodes.get(codes);
  if (axis === undefined) {
    const categories = codes.values.flatMap((value, encoded) => value === null ? [] : [{ encoded, label: String(value), value }]);
    axesByCodes.set(codes, axis = { categories, kind } as unknown as XyEncodedAxis);
  }
  return createColumnSource(codes.codes, rowCount, axis, kind);
}

/** @internal Reads a view. Columns that it does not change keep their arrays. */
export function createTableViewReader({ fieldByKey, view }: TableClientViewBinding, columns: TableColumns) {
  const rowCount = getTableRowCount(columns);
  let styled: { readonly key: string; readonly looks: TableRowLooks; readonly styles: unknown } | null = null;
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
      const isUnchanged = own !== undefined && isClientSource(field, shown!);
      return [getColumnId(column), isUnchanged
        ? createColumnSource(own, rowCount, columns.axisByColumn?.[key], kind) : createFieldSource(field, rowCount, kind ?? field.kind)];
    }));
    const mode = view.getState().sourceStyleMode ?? 'preserve';
    if (styled === null || styled.styles !== evaluation.styles || styled.key !== mode) {
      const own = mode === 'preserve' ? createRowLooks(columns) : {};
      styled = { key: mode, looks: createStyledLooks(own, evaluation.styles), styles: evaluation.styles };
    }
    const { color: _color, colorFormat: _format, opacity: _opacity, ...rest } = columns;
    void [_color, _format, _opacity];
    const next = { ...rest, activeMask: evaluation.activeMask };
    viewSources.set(next, sources);
    viewLooks.set(next, styled.looks);
    return { activeMask: evaluation.activeMask, columns: next };
  };
}
