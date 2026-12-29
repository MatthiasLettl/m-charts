import { markCalculatedTimes } from '../../client-data-view/core/fieldDecoding.js';
import { createReadonlyArrayView, GrowingColumn, PartList } from '../../plot-engine/core/growingColumn.js';
import { setRowNumbers } from '../../plot-engine/core/rowNumbers.js';
import type { XyEncodedAxis } from '../core/encodedAxis.js';
import type { XyColorArray, XyRecordIdentity, XyTypedNumericArray } from '../core/types.js';
import type { XyStreamBatch, XyStreamChart, XyStreamColumns } from './streaming.js';

type NumberColumns = Map<string, GrowingColumn<XyTypedNumericArray>>;

const OPTIONAL_COLUMNS = ['opacity', 'series', 'shape', 'size', 'sourceIndex', 'width'] as const;

/** @internal Every optional column with one number per row. */
export function getOptionalColumns(columns: Partial<XyStreamColumns>): Map<string, XyTypedNumericArray> {
  const found = new Map<string, XyTypedNumericArray>();
  for (const key of OPTIONAL_COLUMNS) if (columns[key] !== undefined) found.set(key, columns[key]);
  const rotation = columns.rotation ?? columns.rotationRadians;
  if (rotation !== undefined) found.set('rotation', rotation);
  return found;
}

/** Lists of names can end before the last row of their batch. */
const spanRows = <T>(items: readonly T[], length: number): readonly T[] =>
  items.length === length ? items : Array.from({ length }, (_, row) => items[row]!);

interface XyStreamStorageOptions {
  readonly capacity: number;
  readonly chart: XyStreamChart;
  readonly idAt?: (sourceIndex: number) => string;
  /** Whether the source announced this many rows. */
  readonly isExpected: boolean;
}

/** @internal The rows of a stream. A batch costs what it has, never what is already there. */
export class XyStreamStorage {
  axisByColumn?: Readonly<Record<string, XyEncodedAxis>>;
  /** Rows that the source has announced, or room that doubles as they arrive. */
  capacity: number;
  count = 0;
  readonly xKey?: string;
  private color?: GrowingColumn<XyColorArray>;
  private readonly columns: NumberColumns = new Map();
  private readonly hasPackedStyles: boolean;
  private readonly ids?: PartList<string>;
  private readonly options: XyStreamStorageOptions;
  /** Packed styles that the chart does not have yet, or null for one that needs columns instead. */
  private packedStyles?: GrowingColumn<Uint32Array> | null;
  private readonly recordIdentities?: PartList<XyRecordIdentity>;
  private readonly tables?: PartList<string>;
  private readonly x: GrowingColumn<XyTypedNumericArray>;
  private readonly y: NumberColumns = new Map();

  /** Reads the columns and their types from the first batch, without its rows. */
  constructor({ columns: first, packedStyles }: XyStreamBatch, options: XyStreamStorageOptions) {
    this.options = options;
    this.capacity = options.capacity;
    this.x = this.createColumn(first.x);
    this.xKey = first.xKey;
    for (const [key, values] of Object.entries(first.y)) this.y.set(key, this.createColumn(values));
    for (const [key, values] of getOptionalColumns(first)) this.columns.set(key, this.createColumn(values));
    if (first.color !== undefined) this.color = this.createColor(first.color);
    this.hasPackedStyles = packedStyles !== undefined;
    if (options.idAt === undefined) this.ids = new PartList();
    if (first.recordIdentityBySourceIndex) this.recordIdentities = new PartList();
    if (first.tableBySourceIndex) this.tables = new PartList();
  }

  append({ columns: batch, packedStyles }: XyStreamBatch): void {
    const { name } = this.options.chart;
    if (this.hasPackedStyles !== (packedStyles !== undefined)) throw new Error(`Streamed ${name} packed-style storage changed between batches.`);
    const styles = packedStyles && this.packedStyles === null ? this.options.chart.decodePackedStyles!(packedStyles) : batch;
    const parts: [string, GrowingColumn<XyTypedNumericArray> | undefined, XyTypedNumericArray | undefined][] = [
      ['x', this.x, batch.x], ...[...this.y].map(([key, column]) => [key, column, batch.y[key]] as [string, typeof column, XyTypedNumericArray]),
      ['color', this.color, styles.color],
    ];
    const optional = getOptionalColumns({ ...styles, sourceIndex: batch.sourceIndex });
    for (const key of new Set([...this.columns.keys(), ...optional.keys()])) parts.push([key, this.columns.get(key), optional.get(key)]);
    for (const [key, column, values] of parts) {
      if (column === undefined ? values !== undefined : !column.accepts(values)) {
        throw new Error(`Streamed ${name} column "${key}" changed its storage between batches.`);
      }
    }
    if ((this.tables === undefined) !== (batch.tableBySourceIndex === undefined) ||
      (this.recordIdentities === undefined) !== (batch.recordIdentityBySourceIndex === undefined)) {
      throw new Error(`Streamed ${name} metadata changed between batches.`);
    }

    for (const [, column, values] of parts) column?.append(values!);
    this.ids?.append(batch.ids);
    this.tables?.append(spanRows(batch.tableBySourceIndex!, batch.x.length));
    this.recordIdentities?.append(spanRows(batch.recordIdentityBySourceIndex!, batch.x.length));
    if (packedStyles !== undefined && this.packedStyles !== null) {
      this.packedStyles ??= new GrowingColumn(packedStyles, packedStyles.length);
      this.packedStyles.append(packedStyles);
    }
    this.count += batch.x.length;
    while (this.capacity < this.count) this.capacity *= 2;
    // The record encoder can discover more categories or the first timestamp
    // on a later page. Publish that metadata along with the appended values.
    const { axisByColumn } = batch as XyStreamColumns;
    if (axisByColumn) this.axisByColumn = axisByColumn;
  }

  /** Keeps packed styles as columns from now on, for a renderer that cannot read them. */
  unpackStyles(): void {
    const words = this.takePackedStyles();
    if (words === undefined) return;
    this.packedStyles = null;
    const styles = this.options.chart.decodePackedStyles!(words);
    this.color = this.createColor(styles.color!);
    this.color.append(styles.color!);
    for (const [key, values] of getOptionalColumns(styles)) {
      const column = this.createColumn(values);
      column.append(values);
      this.columns.set(key, column);
    }
  }

  /** The packed styles of the rows since the last call. */
  takePackedStyles(): Uint32Array | undefined {
    const words = this.packedStyles?.view();
    if (words !== undefined) this.packedStyles = undefined;
    return words;
  }

  /** The rows from `start` to `end`, without a copy of their numbers. */
  getColumns(start = 0, end = this.count): XyStreamColumns {
    const { axisByColumn: axes, ids, options: { idAt }, recordIdentities, tables, xKey } = this;
    const show = (columns: NumberColumns) => Object.fromEntries([...columns].map(([key, column]) => [key, column.view(start, end)]));
    const x = this.x.view(start, end);
    const y = show(this.y);
    const columns = show(this.columns);
    const color = this.color?.view(start, end);
    if (start === 0 && columns.sourceIndex !== undefined) setRowNumbers(columns.sourceIndex as Uint32Array);
    const axisByColumn = axes && Object.fromEntries(Object.entries(axes).map(([key, axis]) => {
      const values = key === xKey ? x : y[key];
      return [key, values === undefined || axis.kind !== 'datetime-ns' ? axis : {
        ...axis, epochNsValues: createLazyEpochNsValues(axis.datetimeOriginNsBigInt, values, axis.encodedScaleMs ?? 1),
      }];
    }));
    return {
      ids: ids?.view(start, end) ?? createLazyStringArray(end - start, (index) => idAt!(start + index)),
      x,
      y,
      ...columns,
      ...(columns.rotation && { rotationRadians: columns.rotation }),
      ...(axisByColumn && { axisByColumn }),
      ...(xKey !== undefined && { xKey }),
      ...(color && { color, colorFormat: color instanceof Uint8Array ? 'rgba8' : 'rgba32' }),
      ...(recordIdentities && { recordIdentityBySourceIndex: recordIdentities.view(start, end) }),
      ...(tables && { tableBySourceIndex: tables.view(start, end) }),
    } as XyStreamColumns;
  }

  private createColumn(like: XyTypedNumericArray): GrowingColumn<XyTypedNumericArray> {
    return new GrowingColumn(like, this.options.capacity, this.options);
  }

  private createColor(like: XyColorArray): GrowingColumn<XyColorArray> {
    return new GrowingColumn(like, this.options.capacity, { ...this.options, width: like instanceof Uint8Array ? 4 : 1 });
  }
}

/** @internal */
export function createLazyStringArray(length: number, getValue: (index: number) => string): readonly string[] {
  return createReadonlyArrayView(length, getValue);
}

/** @internal */
export function createLazyEpochNsValues(originNs: bigint, values: XyTypedNumericArray, encodedScaleMs = 1): readonly string[] {
  return markCalculatedTimes(createReadonlyArrayView(values.length, (index) => {
    const value = values[index]!;
    if (!Number.isFinite(value)) return '';
    return (originNs + BigInt(Math.round(value * encodedScaleMs * 1_000_000))).toString();
  }));
}
