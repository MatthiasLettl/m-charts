import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { decodeClientField, getClientSource, isClientSource, type ClientAxisEncoding } from '../../client-data-view/core/encoding.js';
import { startsWith, type ColumnCodes } from '../../client-data-view/core/fieldAccess.js';
import { getFormula, getValueFormula } from '../../client-data-view/core/formulaColumn.js';
import { createListField, type ClientDataFields } from '../../client-data-view/core/growingFields.js';
import type { ClientDataFieldKind, ClientDataValue, ClientDataViewEvaluation } from '../../client-data-view/core/types.js';
import {
  createClientDataView, type ClientDataField, type ClientDataSet, type ClientDataView, type ClientDataViewState,
  type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { createColumnSource, getColumnId, getColumnKey, getTableRowCount, NO_VALUES, resolveIndexDisplay, type TableColumnSource } from './columns.js';
import { createRowLooks, createStyledLooks, type TableRowLooks } from './looks.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import { getRowMaskCount } from '../../client-data-view/core/rowMask.js';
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

/** Lists of a stream, which get longer in place, by their fields. */
const streamedLists = new WeakMap<ClientDataField, ArrayLike<ClientDataValue>>();

/** @internal The columns of a stream as fields. `kinds` has the ones that the first batch tells. */
export function createStreamedTableFields(columns: TableColumns, kinds: Map<string, ClientDataFieldKind>, extra: ClientDataFields): ClientDataFields {
  const length = getTableRowCount(columns);
  const fields: Record<string, ClientDataField> = { ...extra };
  for (const [key, values] of Object.entries(columns.values)) {
    if (extra[key] !== undefined) continue;
    const axis = columns.axisByColumn?.[key];
    let kind = kinds.get(key);
    if (kind === undefined) kinds.set(key, kind = axis?.kind ?? createColumnSource(values, length).kind);
    if (ArrayBuffer.isView(values)) fields[key] = axis === undefined ? { kind, values } : decodeClientField(values, axis as ClientAxisEncoding, true);
    else {
      const list = createListField(kind, length, (row) => values[row]);
      streamedLists.set(fields[key] = axis === undefined ? list : decodeClientField(list.values, axis as ClientAxisEncoding, true), values);
    }
  }
  return fields;
}

interface CodedAxis {
  readonly axis: XyEncodedAxis;
  readonly codes: ColumnCodes;
}

const axesByCodes = new WeakMap<object, CodedAxis>();

/** The axis of `known` still fits when a stream only added rows. */
function createCodedAxis(codes: ColumnCodes, kind: TableColumnKind, known: CodedAxis | undefined): CodedAxis {
  // Another formula can have the same codes for other values.
  const isLonger = known !== undefined && known.axis.kind === kind && continues(codes.codes, known.codes.codes) && startsWith(codes.values, known.codes.values);
  if (isLonger && codes.values.length === known.codes.values.length) return { axis: known.axis, codes };
  const categories = codes.values.flatMap((value, encoded) => value === null ? [] : [{ encoded, label: String(value), value }]);
  const axis = { categories, kind } as unknown as XyEncodedAxis;
  if (isLonger) markAppended(axis, known.axis);
  return { axis, codes };
}

/** The values of a formula stay the same when a filter hides some of them, so that the table keeps what it knows about them. */
function createFieldSource(field: ClientDataField, rowCount: number, kind: TableColumnKind, known: Map<string, CodedAxis>, id: string): TableColumnSource {
  const { activeMask, column } = getFormula(field) ?? getValueFormula(field) ?? {};
  // Without the hidden rows, for what a table measures.
  const withRows = (source: TableColumnSource): TableColumnSource =>
    activeMask === undefined || getRowMaskCount(activeMask) === rowCount ? source : { ...source, valueRows: activeMask };
  const codes = column !== undefined && 'codes' in column ? column.codes : null;
  // An application gets every value as the formula has it.
  const isPlain = codes?.values.every((value) => value === null || typeof value === (kind === 'boolean' ? 'boolean' : 'string'));
  if (!codes || !isPlain || (kind !== 'categorical' && kind !== 'boolean')) return withRows(createColumnSource(column?.getValues() ?? field.values, rowCount, undefined, kind));
  let coded = axesByCodes.get(codes);
  if (coded === undefined) axesByCodes.set(codes, coded = createCodedAxis(codes, kind, known.get(id)));
  known.set(id, coded);
  const source = createColumnSource(codes.codes, rowCount, coded.axis, kind);
  const missingCode = codes.values.indexOf(null);
  return withRows(missingCode < 0 ? source : { ...source, missingCode });
}

/** @internal Reads a view. Columns that it does not change keep their arrays. A stream passes longer ones later. */
export function createTableViewReader({ fieldByKey, view }: TableClientViewBinding, first: TableColumns) {
  const codedAxes = new Map<string, CodedAxis>();
  let styled: { readonly key: string; readonly looks: TableRowLooks; readonly styles: unknown } | null = null;
  return (spec: TablePlotSpec, columns = first): { readonly activeMask: Uint32Array; readonly columns: TableColumns; readonly source: ClientDataViewEvaluation } => {
    const evaluation = view.evaluate();
    const rowCount = getTableRowCount(columns);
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
      const isUnchanged = own !== undefined && (isClientSource(field, shown!) || streamedLists.get(field) === own);
      // A view has another object for a column that was filled again.
      const values = isUnchanged ? own : own !== undefined && own === shown ? getClientSource(field, own) : undefined;
      return [getColumnId(column), values !== undefined
        ? createColumnSource(values, rowCount, columns.axisByColumn?.[key], kind)
        : createFieldSource(field, rowCount, kind ?? field.kind, codedAxes, getColumnId(column))];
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
    return { activeMask: evaluation.activeMask, columns: next, source: evaluation };
  };
}
