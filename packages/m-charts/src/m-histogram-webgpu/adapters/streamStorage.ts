import type { HistogramColorArray, HistogramColumns, HistogramValueColumn } from '../../m-histogram/core/index.js';
import { markAppended } from '../../plot-engine/core/appendedRows.js';
import { createReadonlyArrayView, GrowingColumn, PartList, type NumberColumn } from '../../plot-engine/core/growingColumn.js';
import type { HistogramWebgpuStreamSource } from './streaming.js';

type HistogramStreamValue = bigint | boolean | number | string | null | undefined;

/** The rows of a stream. A batch costs what it has, never what is already there. */
export class HistogramStreamStorage {
  count = 0;
  /** The columns of the last call. */
  private last: HistogramColumns | null = null;
  private readonly color?: GrowingColumn<HistogramColorArray>;
  /** Null for a source that knows them by number. */
  private readonly ids: PartList<string> | null;
  /** Everything that does not belong to single rows. */
  private readonly rest: Pick<HistogramColumns, 'colorFormat' | 'displayFields' | 'parameters'>;
  private readonly recordIdentities?: PartList<NonNullable<HistogramColumns['recordIdentityBySourceIndex']>[number]>;
  private readonly sourceIndex?: GrowingColumn<Uint32Array>;
  private readonly tables?: PartList<string>;
  private readonly values = new Map<string, GrowingColumn | PartList<HistogramStreamValue>>();
  private rowCapacity: number;

  constructor(first: HistogramColumns, private readonly source: HistogramWebgpuStreamSource, count: number) {
    const { expectedCount, idAt, initialCapacity } = source;
    const { color, colorFormat, displayFields, parameters, recordIdentityBySourceIndex, sourceIndex, tableBySourceIndex } = first;
    this.ids = idAt === undefined ? new PartList() : null;
    this.rowCapacity = Math.max(count, initialCapacity ?? expectedCount ?? 1024);
    const rows = Math.max(count, expectedCount ?? this.rowCapacity);
    const create = <T extends NumberColumn>(like: T, width = 1) => new GrowingColumn(like, rows, { isExpected: expectedCount !== undefined, width });
    for (const [key, values] of Object.entries(first.valuesByParameter)) {
      this.values.set(key, ArrayBuffer.isView(values) ? create(values as NumberColumn) : new PartList());
    }
    if (color !== undefined) this.color = create(color, color.length / count);
    if (sourceIndex !== undefined) this.sourceIndex = create(sourceIndex);
    if (recordIdentityBySourceIndex !== undefined) this.recordIdentities = new PartList();
    if (tableBySourceIndex !== undefined) this.tables = new PartList();
    this.rest = {
      ...(colorFormat !== undefined && { colorFormat }), ...(displayFields !== undefined && { displayFields }), ...(parameters !== undefined && { parameters }),
    };
  }

  get capacity(): number {
    while (this.rowCapacity < this.count) this.rowCapacity *= 2;
    return this.rowCapacity;
  }

  /** Checks the types first, so that a wrong batch leaves nothing behind. */
  append(batch: HistogramColumns): void {
    const { color, ids, recordIdentityBySourceIndex, sourceIndex, tableBySourceIndex, valuesByParameter } = batch;
    for (const [key, target] of this.values) {
      const values = valuesByParameter[key];
      if (target instanceof GrowingColumn ? !target.accepts(values) : !Array.isArray(values)) {
        throw new Error(`Streamed histogram parameter "${key}" changed storage type.`);
      }
    }
    if (this.color !== undefined && !this.color.accepts(color)) throw new Error('Streamed histogram color storage changed between batches.');
    for (let index = 0; index < (sourceIndex?.length ?? 0); index += 1) {
      if (sourceIndex![index] !== this.count + index) {
        throw new Error('Streamed histogram source indices must be contiguous global row indices.');
      }
    }
    for (const [key, target] of this.values) (target as { append(values: unknown): void }).append(valuesByParameter[key]);
    this.color?.append(color!);
    this.sourceIndex?.append(sourceIndex!);
    this.ids?.append(ids);
    this.recordIdentities?.append(recordIdentityBySourceIndex!);
    this.tables?.append(tableBySourceIndex!);
    this.count += ids.length;
  }

  /** The first rows, or all rows so far. */
  getColumns(rowCount = this.count): HistogramColumns {
    const { color, last, recordIdentities, sourceIndex, tables } = this;
    if (last?.ids.length === rowCount) return last;
    const columns: HistogramColumns = {
      ids: this.ids?.view(0, rowCount) ?? createReadonlyArrayView(rowCount, this.source.idAt!),
      valuesByParameter: Object.fromEntries([...this.values].map(([key, values]) => [key, values.view(0, rowCount) as HistogramValueColumn])),
      ...(color && { color: color.view(0, rowCount) }),
      ...this.rest,
      ...(recordIdentities && {
        recordIdentityBySourceIndex: createReadonlyArrayView(rowCount, (row) => ({ ...recordIdentities.read(row)!, sourceIndex: row })),
      }),
      ...(sourceIndex && { sourceIndex: sourceIndex.view(0, rowCount) }),
      ...(tables && { tableBySourceIndex: tables.view(0, rowCount) }),
    };
    if (last !== null && last.ids.length < rowCount) markAppended(columns, last);
    return this.last = columns;
  }
}
