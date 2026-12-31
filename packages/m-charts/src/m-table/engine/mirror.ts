import type { ResolvedTableColumn } from '../core/columns.js';

/** Screen readers need no more rows at once. */
const MAX_ROWS = 60;

export interface TableMirrorState {
  /** 2 when boxes take the place of the first column. */
  readonly columnStart: number;
  readonly columns: readonly ResolvedTableColumn[];
  readonly first: number;
  readonly focus: { readonly columnId: string | null; readonly position: number } | null;
  readonly last: number;
  readonly rowCount: number;
  /** The id of the element that shows a cell, or null for a cell on the canvas. */
  getElementId(columnId: string, position: number): string | null;
  isCellSelected(row: number, columnId: string): boolean;
  isSelected(row: number): boolean;
  toRow(position: number): number;
}

export interface TableMirror {
  readonly element: HTMLDivElement;
  /** Writes the visible rows and returns the id of the focused cell. */
  update(state: TableMirrorState): string | null;
}

/** The visible rows as elements, since screen readers cannot read a canvas. */
export function createTableMirror(document: Document, idPrefix: string): TableMirror {
  const element = document.createElement('div');
  element.className = 'table-plot-mirror';
  element.setAttribute('role', 'rowgroup');
  Object.assign(element.style, {
    clipPath: 'inset(50%)', height: '1px', left: '0', overflow: 'hidden', pointerEvents: 'none', position: 'absolute', top: '0', userSelect: 'none',
    whiteSpace: 'nowrap', width: '1px',
  });
  return {
    element,
    update({ columns, columnStart, first, focus, getElementId, isCellSelected, isSelected, last, rowCount, toRow }) {
      const start = focus !== null && focus.position >= first && focus.position < last
        ? Math.max(first, Math.min(focus.position - (MAX_ROWS >> 1), last - MAX_ROWS)) : first;
      const end = Math.min(rowCount, last, start + MAX_ROWS);
      const rows: HTMLElement[] = [];
      let focusedId: string | null = null;
      for (let position = start; position < end; position += 1) {
        const row = toRow(position);
        const line = document.createElement('div');
        line.setAttribute('role', 'row');
        line.setAttribute('aria-rowindex', String(position + 2));
        line.setAttribute('aria-selected', String(isSelected(row)));
        const owned: string[] = [];
        line.append(...columns.flatMap((column, index) => {
          const isFocused = focus?.position === position && focus.columnId === column.id;
          const elementId = column.spec.render === undefined ? null : getElementId(column.id, position);
          if (elementId !== null) {
            owned.push(elementId);
            if (isFocused) focusedId = elementId;
            return [];
          }
          const cell = document.createElement('span');
          cell.setAttribute('role', 'gridcell');
          if (isCellSelected(row, column.id)) cell.setAttribute('aria-selected', 'true');
          cell.setAttribute('aria-colindex', String(index + columnStart));
          cell.textContent = column.format(row);
          if (isFocused) focusedId = cell.id = `${idPrefix}-cell-${position}-${index}`;
          return cell;
        }));
        if (owned.length > 0) line.setAttribute('aria-owns', owned.join(' '));
        rows.push(line);
      }
      element.replaceChildren(...rows);
      return focusedId;
    },
  };
}
