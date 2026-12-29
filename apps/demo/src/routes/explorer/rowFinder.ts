import { createTableClientDataView, type ClientDataPredicate, type RowMask } from '@matthiaslettl/m-charts';
import type { TableColumn } from '../../data/explorerTable.ts';

export type FindRows = (predicate: ClientDataPredicate) => RowMask;

/** Finds the rows that pass, on all cores where the page may use them. */
export function createRowFinder(columns: readonly TableColumn[], rowCount: number): FindRows {
  const view = createTableClientDataView({ columns: { rowCount, values: Object.fromEntries(columns.map(({ key, values }) => [key, values])) } });
  return (predicate) => {
    view.replaceState({ ...view.exportState(), filters: [{ id: 'find', predicate }] });
    return view.evaluate().activeMask;
  };
}

/** What moves through the rows at first: the time, where there is one. */
export const findWindowColumn = (columns: readonly TableColumn[]): TableColumn | undefined =>
  columns.find(({ kind }) => kind === 'time') ?? columns.find(({ key }) => key === 'hour') ?? columns.find(({ kind }) => kind === 'number');
