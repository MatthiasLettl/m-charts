import type { XyColumns, XyPointRef } from './types.js';

export function createXyPointRef({
  columns,
  fallbackId,
  plotId,
  sourceIndex,
  x,
  y,
  yKey,
}: {
  readonly columns: Pick<
    XyColumns,
    'ids' | 'recordIdentityBySourceIndex' | 'tableBySourceIndex'
  >;
  readonly fallbackId?: string;
  readonly plotId: string;
  readonly sourceIndex: number;
  readonly x: number;
  readonly y: number;
  readonly yKey: string;
}): XyPointRef {
  const id = columns.ids[sourceIndex] ?? fallbackId ?? String(sourceIndex);
  const record = resolveXyRecordIdentity(columns, sourceIndex, id);
  return {
    id,
    ...(record === undefined ? {} : { record }),
    plotId,
    sourceIndex,
    x,
    y,
    yKey,
  };
}

function resolveXyRecordIdentity(
  columns: Pick<
    XyColumns,
    'recordIdentityBySourceIndex' | 'tableBySourceIndex'
  >,
  sourceIndex: number,
  id: string,
): XyPointRef['record'] | undefined {
  const explicit = columns.recordIdentityBySourceIndex?.[sourceIndex];
  if (explicit !== undefined) {
    return explicit;
  }
  const table = columns.tableBySourceIndex?.[sourceIndex];
  if (table === undefined) {
    return undefined;
  }
  return { id, sourceIndex, table, tableKey: table };
}
