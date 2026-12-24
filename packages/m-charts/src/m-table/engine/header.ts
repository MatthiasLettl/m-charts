import type { ResolvedTableColumn } from '../core/columns.js';
import type { TableGeometry } from '../core/layout.js';
import type { TableSort } from '../core/types.js';

const SVG = 'http://www.w3.org/2000/svg';

interface HeaderCell {
  readonly element: HTMLDivElement;
  readonly label: HTMLSpanElement;
  readonly rank: HTMLSpanElement;
  readonly resizer: HTMLDivElement;
  readonly slot: HTMLDivElement;
  readonly sort: SVGSVGElement;
  readonly unit: HTMLSpanElement;
}

export interface TableHeader {
  readonly element: HTMLDivElement;
  dispose(): void;
  getCell(columnId: string): HTMLElement | null;
  getSlot(columnId: string): HTMLElement | null;
  /** The column at an element of the header, and whether it is the handle for the width. */
  find(target: EventTarget | null): { readonly columnId: string; readonly isResizer: boolean } | null;
  layout(geometry: TableGeometry, columns: readonly ResolvedTableColumn[], selectAllLabel: string): void;
  scroll(left: number): void;
  setChecked(state: 'all' | 'none' | 'some'): void;
  setFocused(columnId: string | null): void;
  setMoving(columnId: string | null): void;
  setResizing(columnId: string | null): void;
  setSort(sort: readonly TableSort[]): void;
}

/** Labels, sort arrows and the slots of the application. Elements stay the same while a column exists. */
export function createTableHeader(document: Document, idPrefix: string, toggleAll: () => void): TableHeader {
  const create = (className: string, parent?: HTMLElement) => {
    const element = document.createElement('div');
    element.className = className;
    parent?.append(element);
    return element;
  };
  const element = create('table-plot-header');
  element.setAttribute('role', 'row');
  element.setAttribute('aria-rowindex', '1');
  Object.assign(element.style, { boxSizing: 'border-box', left: '0', overflow: 'hidden', position: 'absolute', right: '0', top: '0' });
  const pinned = create('table-plot-header-pinned', element);
  const viewport = create('table-plot-header-scroll', element);
  const scrolled = create('table-plot-header-content', viewport);
  for (const part of [pinned, viewport]) Object.assign(part.style, { bottom: '0', overflow: 'hidden', position: 'absolute', top: '0' });
  // Unlike hidden, this keeps the browser from scrolling to a button with the focus.
  for (const part of [element, pinned, viewport]) part.style.overflow = 'clip';
  Object.assign(scrolled.style, { bottom: '0', position: 'absolute', top: '0', width: '100%' });
  for (const part of [pinned, viewport, scrolled]) part.setAttribute('role', 'presentation');
  const selectAll = document.createElement('label');
  selectAll.className = 'table-plot-select-all';
  selectAll.setAttribute('role', 'columnheader');
  selectAll.setAttribute('aria-colindex', '1');
  Object.assign(selectAll.style, { bottom: '0', left: '0', position: 'absolute', top: '0' });
  const checkbox = document.createElement('input');
  checkbox.className = 'table-plot-checkbox';
  checkbox.type = 'checkbox';
  checkbox.addEventListener('change', toggleAll);
  selectAll.append(checkbox);
  const cells = new Map<string, HeaderCell>();
  let marks: { focused: string | null; moving: string | null; resizing: string | null } = { focused: null, moving: null, resizing: null };

  const createCell = (id: string): HeaderCell => {
    const cell = create('table-plot-column');
    cell.dataset.columnId = id;
    cell.id = `${idPrefix}-header-${id}`;
    cell.setAttribute('role', 'columnheader');
    Object.assign(cell.style, { bottom: '0', boxSizing: 'border-box', position: 'absolute', top: '0' });
    const title = create('table-plot-column-title', cell);
    const label = document.createElement('span');
    label.className = 'table-plot-column-label';
    const unit = document.createElement('span');
    unit.className = 'table-plot-column-unit';
    const sort = document.createElementNS(SVG, 'svg');
    sort.setAttribute('class', 'table-plot-column-sort');
    sort.setAttribute('viewBox', '0 0 8 8');
    sort.setAttribute('aria-hidden', 'true');
    const arrow = document.createElementNS(SVG, 'path');
    arrow.setAttribute('d', 'M4 1 7.5 7h-7z');
    arrow.setAttribute('fill', 'currentColor');
    sort.append(arrow);
    const rank = document.createElement('span');
    rank.className = 'table-plot-column-sort-rank';
    title.append(label, unit, sort, rank);
    const slot = create('table-plot-column-slot', cell);
    // Above the handle for the width, which is wide on touch screens.
    Object.assign(slot.style, { position: 'relative', zIndex: '2' });
    const resizer = create('table-plot-column-resizer', cell);
    resizer.setAttribute('aria-hidden', 'true');
    Object.assign(resizer.style, { bottom: '0', position: 'absolute', right: 'calc(var(--table-plot-resizer, 12px) / -2)', top: '0', width: 'var(--table-plot-resizer, 12px)', zIndex: '1' });
    return { element: cell, label, rank, resizer, slot, sort, unit };
  };
  const setText = (target: HTMLElement, text: string) => {
    if (target.textContent !== text) target.textContent = text;
    target.hidden = text === '';
  };
  const setMark = (kind: keyof typeof marks, name: string, columnId: string | null, getTarget: (cell: HeaderCell) => HTMLElement) => {
    if (marks[kind] === columnId) return;
    const [before, after] = [marks[kind], columnId].map((id) => id === null ? undefined : cells.get(id));
    if (before !== undefined) delete getTarget(before).dataset[name];
    if (after !== undefined) getTarget(after).dataset[name] = '';
    marks = { ...marks, [kind]: columnId };
  };

  return {
    element,
    dispose: () => element.remove(),
    find(target) {
      const at = target as Element | null;
      if (typeof at?.closest !== 'function' || !element.contains(at)) return null;
      const columnId = at.closest<HTMLElement>('[data-column-id]')?.dataset.columnId;
      return columnId === undefined ? null : { columnId, isResizer: at.closest('.table-plot-column-resizer') !== null };
    },
    getCell: (columnId) => cells.get(columnId)?.element ?? null,
    getSlot: (columnId) => cells.get(columnId)?.slot ?? null,
    layout({ bodyWidth, boxes, checkboxWidth, headerHeight, pinnedWidth }, columns, selectAllLabel) {
      element.style.height = `${headerHeight}px`;
      element.hidden = headerHeight === 0;
      Object.assign(pinned.style, { left: '0', width: `${pinnedWidth}px` });
      Object.assign(viewport.style, { left: `${pinnedWidth}px`, width: `${Math.max(0, bodyWidth - pinnedWidth)}px` });
      if (checkboxWidth === 0) selectAll.remove();
      else {
        if (selectAll.parentElement === null) pinned.prepend(selectAll);
        selectAll.style.width = `${checkboxWidth}px`;
        checkbox.setAttribute('aria-label', selectAllLabel);
      }
      for (const [id, cell] of cells) {
        if (columns.some((column) => column.id === id)) {
          if (!boxes.some(({ column }) => column.id === id)) cell.element.remove();
          continue;
        }
        cell.element.remove();
        cells.delete(id);
      }
      for (const column of columns) if (!cells.has(column.id)) cells.set(column.id, createCell(column.id));
      boxes.forEach(({ column, isPinned, offset, width }, index) => {
        const cell = cells.get(column.id)!;
        const parent = isPinned ? pinned : scrolled;
        // Moving an element takes the focus from what is in it.
        if (cell.element.parentElement !== parent) parent.append(cell.element);
        cell.element.setAttribute('aria-colindex', String(index + (checkboxWidth > 0 ? 2 : 1)));
        cell.element.dataset.align = column.align;
        cell.element.toggleAttribute('data-sortable', column.sortable);
        cell.element.style.left = `${offset}px`;
        cell.element.style.width = `${width}px`;
        // The first handle would be cut off behind the next column.
        cell.element.style.zIndex = String(boxes.length - index);
        setText(cell.label, column.label);
        cell.label.title = column.label;
        setText(cell.unit, column.unit ?? '');
      });
    },
    scroll(left) {
      // With a transform, Safari on iOS puts a popover of a slot at the edge of the page.
      scrolled.style.left = `${-left}px`;
    },
    setChecked(state) {
      checkbox.checked = state === 'all';
      checkbox.indeterminate = state === 'some';
    },
    setFocused: (columnId) => setMark('focused', 'focused', columnId, ({ element: cell }) => cell),
    setMoving: (columnId) => setMark('moving', 'moving', columnId, ({ element: cell }) => cell),
    setResizing: (columnId) => setMark('resizing', 'active', columnId, ({ resizer }) => resizer),
    setSort(sort) {
      for (const [id, cell] of cells) {
        const index = sort.findIndex(({ columnId }) => columnId === id);
        const direction = sort[index]?.direction;
        // `hidden` is no property of SVG elements.
        cell.sort.toggleAttribute('hidden', direction === undefined);
        cell.sort.style.transform = direction === 'descending' ? 'rotate(180deg)' : '';
        setText(cell.rank, direction !== undefined && sort.length > 1 ? String(index + 1) : '');
        cell.element.setAttribute('aria-sort', index === 0 ? direction! : index > 0 ? 'other' : 'none');
      }
    },
  };
}
