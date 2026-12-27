import type { ExplorerTable, TableColumn } from '../../data/explorerTable.ts';
import type { ReadNotes } from '../../data/readTableFile.ts';
import type { ExplorerTexts } from '../../intl/texts/explorer.ts';

/** The samples have names in English. Only the shown names change, never keys or values. */
export function translateSample<Table extends ExplorerTable>(table: Table, t: ExplorerTexts): Table {
  const columns = table.columns.map((column): TableColumn => ({
    ...column, label: t.known(column.label), ...(column.categories !== undefined && { categories: column.categories.map(t.known) }),
  }));
  return { ...table, columns, name: t.known(table.name), rowsLabel: t.known(table.rowsLabel) };
}

/** A file keeps its own names. Only those that the page made up for it change. */
export function translateFile<Table extends ExplorerTable & Pick<ReadNotes, 'unnamed'>>(table: Table, t: ExplorerTexts): Table {
  const columns = table.columns.map(({ categories, madeUp = 0, ...column }): TableColumn => ({
    ...column,
    label: column.key === 'row' ? t.known(column.label) : translateLabel(column.label, table, t),
    ...(categories !== undefined && { categories: translateCategories(categories, categories.length - madeUp, t) }),
  }));
  return { ...table, columns, rowsLabel: t.known(table.rowsLabel) };
}

export const translateLabel = (label: string, { unnamed }: Pick<ReadNotes, 'unnamed'>, t: ExplorerTexts): string =>
  (unnamed.includes(label) ? label.replace(/^Column (\d+)/u, (_, number: string) => t('Column {$number}', { number })) : label);

function translateCategories(categories: readonly string[], ownCount: number, t: ExplorerTexts): readonly string[] {
  const own = categories.slice(0, ownCount);
  return [...own, ...categories.slice(ownCount).map((name) => {
    const others = /^\((\d+) others\)/u.exec(name);
    const text = others === null ? t('(empty)') : t('({$count} others)', { count: others[1]! });
    // The file can use the same words.
    return own.includes(text) ? `${text} *` : text;
  })];
}
