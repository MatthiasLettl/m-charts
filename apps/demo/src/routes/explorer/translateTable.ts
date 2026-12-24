import type { ExplorerTable, TableColumn } from '../../data/explorerTable.ts';
import type { ExplorerTexts } from '../../intl/texts/explorer.ts';

/** The samples have names in English. Only the shown names change, never keys or values. */
export function translateSample<Table extends ExplorerTable>(table: Table, t: ExplorerTexts): Table {
  const columns = table.columns.map((column): TableColumn => ({
    ...column, label: t.known(column.label), ...(column.categories !== undefined && { categories: column.categories.map(t.known) }),
  }));
  return { ...table, columns, name: t.known(table.name), rowsLabel: t.known(table.rowsLabel) };
}

/** A file keeps its own names. Only those that the page made up for it change. */
export function translateFile<Table extends ExplorerTable>(table: Table, t: ExplorerTexts): Table {
  const rename = (name: string) => {
    const unnamed = /^Column (\d+)$/u.exec(name);
    const others = /^\((\d+) others\)$/u.exec(name);
    return unnamed !== null ? t('Column {$number}', { number: unnamed[1]! }) : others !== null ? t('({$count} others)', { count: others[1]! }) : name;
  };
  const columns = table.columns.map((column): TableColumn => ({
    ...column,
    label: column.key === 'row' ? t.known(column.label) : rename(column.label),
    ...(column.categories !== undefined && { categories: column.categories.map(rename) }),
  }));
  return { ...table, columns, rowsLabel: t.known(table.rowsLabel) };
}
