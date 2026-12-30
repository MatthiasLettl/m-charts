import type { ResolvedTableColumn } from '../core/columns.js';
import { getBoxX, MIN_TEXT_ROW_HEIGHT, type TableGeometry } from '../core/layout.js';
import { getColumnFont } from '../core/renderer.js';
import type { TableFonts } from '../core/theme.js';
import type { TableRowRef, TableViewport } from '../core/types.js';

/** What an element shows. It only runs `render` again when one of these changes. */
interface CellElement {
  readonly element: HTMLElement;
  cleanup: (() => void) | null;
  position: number;
  row: number;
}

interface ElementColumn {
  readonly cells: Map<number, CellElement>;
  readonly element: HTMLDivElement;
  column: ResolvedTableColumn;
}

export interface TableElementsState {
  readonly fonts: TableFonts;
  readonly geometry: TableGeometry;
  readonly rowCount: number;
  readonly viewport: TableViewport;
  describeRow(row: number, position: number): TableRowRef;
  isCellSelected(row: number, columnId: string): boolean;
  toRow(position: number): number;
}

export interface TableElements {
  readonly element: HTMLDivElement;
  dispose(): void;
  /** The cell that an element of the application is in. */
  findCell(target: EventTarget | null): { readonly columnId: string; readonly position: number } | null;
  /** The id of the element at a cell, or null for a cell that is only drawn. */
  getCellId(columnId: string, position: number): string | null;
  update(state: TableElementsState): void;
}

/** Elements of the application for the visible rows of each column with `render`. */
export function createTableElements(document: Document, idPrefix: string): TableElements {
  const create = (className: string, parent?: HTMLElement) => {
    const element = document.createElement('div');
    element.className = className;
    parent?.append(element);
    return element;
  };
  const element = create('table-plot-elements');
  const pinned = create('table-plot-elements-pinned', element);
  const scrolled = create('table-plot-elements-scroll', element);
  for (const part of [element, pinned, scrolled]) {
    Object.assign(part.style, { overflow: 'hidden', pointerEvents: 'none', position: 'absolute' });
    // Unlike hidden, this keeps the browser from scrolling to an element with the focus.
    part.style.overflow = 'clip';
  }
  Object.assign(element.style, { left: '0', touchAction: 'var(--m-charts-touch-action, none)' });
  Object.assign(pinned.style, { bottom: '0', left: '0', top: '0' });
  Object.assign(scrolled.style, { bottom: '0', top: '0' });
  const columns = new Map<string, ElementColumn>();

  const clear = (cell: CellElement) => {
    const { cleanup } = cell;
    cell.cleanup = null;
    cell.row = -1;
    cleanup?.();
  };
  const remove = (id: string, { cells, element: own }: ElementColumn) => {
    columns.delete(id);
    own.remove();
    for (const cell of cells.values()) clear(cell);
  };
  const createCell = (columnId: string, slot: number, parent: HTMLElement): CellElement => {
    const own = create('table-plot-element', parent);
    own.id = `${idPrefix}-element-${columnId}-${slot}`;
    own.setAttribute('role', 'gridcell');
    Object.assign(own.style, { boxSizing: 'border-box', left: '0', pointerEvents: 'auto', position: 'absolute', right: '0', top: '0' });
    return { cleanup: null, element: own, position: -1, row: -1 };
  };

  return {
    element,
    dispose() {
      for (const [id, column] of columns) remove(id, column);
      element.remove();
    },
    findCell(target) {
      for (const [columnId, { cells }] of columns) {
        for (const { element: own, position } of cells.values()) if (own.contains(target as Node | null)) return { columnId, position };
      }
      return null;
    },
    getCellId(columnId, position) {
      // The overview hides all of them.
      if (element.hidden) return null;
      const { cells } = columns.get(columnId) ?? {};
      return [...cells?.values() ?? []].find((cell) => cell.row >= 0 && cell.position === position)?.element.id ?? null;
    },
    update({ describeRow, fonts, geometry, isCellSelected, rowCount, toRow, viewport }) {
      const { bodyHeight, bodyWidth, boxes, checkboxWidth, headerHeight, pinnedWidth } = geometry;
      const { left, rowHeight, top } = viewport;
      for (const [id, column] of columns) if (!boxes.some((box) => box.column.id === id && box.column.spec.render)) remove(id, column);
      const isVisible = rowHeight >= MIN_TEXT_ROW_HEIGHT && boxes.some(({ column }) => column.spec.render);
      element.hidden = !isVisible;
      if (!isVisible) return;
      Object.assign(element.style, { height: `${bodyHeight}px`, top: `${headerHeight}px`, width: `${bodyWidth}px` });
      pinned.style.width = `${pinnedWidth}px`;
      Object.assign(scrolled.style, { left: `${pinnedWidth}px`, width: `${Math.max(0, bodyWidth - pinnedWidth)}px` });
      const first = Math.max(0, Math.floor(top));
      const last = Math.min(rowCount, Math.ceil(top + bodyHeight / rowHeight));
      // A row keeps its element while it scrolls, so only new rows need work.
      const slots = Math.ceil(bodyHeight / rowHeight) + 1;
      boxes.forEach((box, index) => {
        const { column, isPinned, width } = box;
        const { render } = column.spec;
        if (render === undefined) return;
        const x = getBoxX(box, geometry, left) - (isPinned ? 0 : pinnedWidth);
        let own = columns.get(column.id);
        if (own === undefined) columns.set(column.id, own = { cells: new Map(), column, element: create('table-plot-element-column') });
        const isChanged = own.column !== column;
        own.column = column;
        const parent = isPinned ? pinned : scrolled;
        if (own.element.parentElement !== parent) parent.append(own.element);
        Object.assign(own.element.style, {
          bottom: '0', font: getColumnFont(column, fonts, rowHeight * 0.72), left: '0', position: 'absolute', top: '0',
          transform: `translateX(${x}px)`, width: `${width}px`,
        });
        own.element.dataset.align = column.align;
        own.element.dataset.columnId = column.id;
        for (const [slot, cell] of own.cells) {
          if (slot < slots) continue;
          clear(cell);
          cell.element.remove();
          own.cells.delete(slot);
        }
        const used = new Set<number>();
        for (let position = first; position < last; position += 1) {
          const slot = position % slots;
          used.add(slot);
          let cell = own.cells.get(slot);
          if (cell === undefined) own.cells.set(slot, cell = createCell(column.id, slot, own.element));
          const row = toRow(position);
          cell.element.hidden = false;
          cell.element.style.height = `${rowHeight}px`;
          cell.element.style.transform = `translateY(${(position - top) * rowHeight}px)`;
          cell.element.setAttribute('aria-colindex', String(index + (checkboxWidth > 0 ? 2 : 1)));
          if (isCellSelected(row, column.id)) cell.element.setAttribute('aria-selected', 'true');
          else cell.element.removeAttribute('aria-selected');
          if (cell.row === row && cell.position === position && !isChanged) continue;
          clear(cell);
          Object.assign(cell, { position, row });
          cell.cleanup = render(cell.element, {
            ...describeRow(row, position), columnId: column.id, text: column.format(row), value: column.source.read(row),
          }) ?? null;
        }
        for (const [slot, cell] of own.cells) {
          if (used.has(slot) || cell.element.hidden) continue;
          clear(cell);
          cell.element.hidden = true;
        }
      });
    },
  };
}
