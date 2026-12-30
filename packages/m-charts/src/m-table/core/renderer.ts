import type { RowMask } from '../../client-data-view/core/rowMask.js';
import type { ResolvedTableColumn, TableColumnSource } from './columns.js';
import { getBoxRange, getBoxX, MIN_TEXT_ROW_HEIGHT, type TableColumnBox, type TableGeometry } from './layout.js';
import { BLOCK_ROWS, MAX_CATEGORIES, type TableColumnLevels } from './levels.js';
import { toCssColor, type TableRowLooks } from './looks.js';
import { hasRow, type TableRowOrder } from './rows.js';
import { TableTextFitter } from './text.js';
import { DEFAULT_FONT_SIZE, toCssFont, type ResolvedTableTheme, type TableFonts } from './theme.js';
import type { TableCellStyle, TableColumnSpec, TableRowColor, TableViewport } from './types.js';

export const CELL_PADDING = 10;
/** Rows that a line reads until the statistics of all rows are ready. */
const SAMPLES_PER_LINE = 8;
const MARK_WIDTH = 4;
const TINT_ALPHA = 0.18;
export const CHECKBOX_SIZE = 16;
/** The color of zooms in every chart, also for the focus. */
const ACCENT_COLOR = '#2563eb';
const MAX_TEXT_LENGTH = 48;

/** What the overview needs to know about a column, the same for every order of the rows. */
export interface TableColumnLook {
  /** The frequent values, or null for free text. Not set for numbers. */
  readonly categories?: ReadonlyMap<unknown, number> | null;
  readonly domain?: { readonly max: number; readonly min: number };
}

export interface TableFrame {
  readonly brush: {
    readonly action: 'select' | 'zoom'; readonly columnIds?: readonly string[]; readonly from: number; readonly replaceCells?: boolean; readonly to: number;
  } | null;
  readonly flash: { readonly row: number; readonly strength: number } | null;
  /** Position of the row and index of the column that the keyboard is at. */
  readonly focus: { readonly cellOnly?: boolean; readonly columnId: string | null; readonly position: number } | null;
  readonly fonts: TableFonts;
  readonly geometry: TableGeometry;
  readonly hoverRow: number;
  readonly cellGroups: ReadonlyMap<string, readonly RowMask[]> | null;
  readonly cells: { has(row: number, id: string): boolean; hasColumn(id: string): boolean } | null;
  readonly looks: TableRowLooks;
  /** Where a row is, or -1 while it is hidden. */
  getPosition(row: number): number;
  readonly order: TableRowOrder;
  readonly rowColor: TableRowColor;
  readonly selected: RowMask | null;
  /** Selected rows per block, once they are counted. */
  readonly selectedCounts: Uint8Array | null;
  readonly theme: ResolvedTableTheme;
  readonly viewport: TableViewport;
  getLevels(column: ResolvedTableColumn): TableColumnLevels | null;
  getLook(column: ResolvedTableColumn): TableColumnLook;
}

/** One line of the overview: a row, or all rows from `from` up to `to`. */
interface Line {
  readonly from: number;
  readonly height: number;
  readonly to: number;
  readonly y: number;
}

/** The font of a column. Numbers and times have their own family. */
export function getColumnFont({ source, spec }: ResolvedTableColumn, fonts: TableFonts, maxSize = Infinity): string {
  const isNumber = source.kind === 'numeric' || source.kind === 'datetime-ns';
  const font = { ...fonts.base, ...(isNumber && fonts.number), ...spec.font };
  return toCssFont({ ...font, size: Math.min(maxSize, font.size ?? DEFAULT_FONT_SIZE) });
}

/** Rows that share a line of the overview. 1 while every row has a line of its own. */
export function getRowsPerLine({ rowHeight }: TableViewport, devicePixelRatio: number): number {
  return Math.max(1, 1 / (rowHeight * devicePixelRatio));
}

/** Draws the cells below the header. */
export class TableRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly fitter: TableTextFitter;
  readonly #context: CanvasRenderingContext2D;
  #ratio = 1;

  constructor(canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('The browser cannot draw a table. It has no 2D canvas.');
    this.canvas = canvas;
    this.#context = context;
    this.fitter = new TableTextFitter(context);
  }

  resize(width: number, height: number, devicePixelRatio: number): void {
    this.#ratio = devicePixelRatio;
    const pixelWidth = Math.max(1, Math.round(width * devicePixelRatio));
    const pixelHeight = Math.max(1, Math.round(height * devicePixelRatio));
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
    this.canvas.style.width = `${pixelWidth / devicePixelRatio}px`;
    this.canvas.style.height = `${pixelHeight / devicePixelRatio}px`;
  }

  measureText(text: string, font: string): number {
    this.#context.font = font;
    return this.fitter.measure(text, font);
  }

  draw(frame: TableFrame): void {
    const context = this.#context;
    const { geometry: { bodyHeight, bodyWidth }, theme } = frame;
    context.setTransform(this.#ratio, 0, 0, this.#ratio, 0, 0);
    context.globalAlpha = 1;
    context.clearRect(0, 0, bodyWidth + 1, bodyHeight + 1);
    if (theme.backgroundColor !== 'transparent') {
      context.fillStyle = theme.backgroundColor;
      context.fillRect(0, 0, bodyWidth, bodyHeight);
    }
    if (frame.viewport.rowHeight >= MIN_TEXT_ROW_HEIGHT) this.#drawText(frame);
    else this.#drawOverview(frame);
    this.#drawBrush(frame);
  }

  #snap(value: number): number {
    return Math.round(value * this.#ratio) / this.#ratio;
  }

  /** Runs `draw` with the visible part of every column. */
  #forEachColumn(frame: TableFrame, draw: (box: TableColumnBox, x: number) => void): void {
    const context = this.#context;
    for (const box of frame.geometry.boxes) {
      const range = getBoxRange(box, frame.geometry, frame.viewport.left);
      if (range === null) continue;
      context.save();
      context.beginPath();
      context.rect(range.from, 0, range.to - range.from, frame.geometry.bodyHeight);
      context.clip();
      draw(box, getBoxX(box, frame.geometry, frame.viewport.left));
      context.restore();
    }
  }

  // Rows with text

  #drawText(frame: TableFrame): void {
    const context = this.#context;
    const { flash, focus, fonts, geometry: { bodyHeight, bodyWidth, boxes, checkboxWidth, pinnedWidth }, hoverRow, looks: { readColor, readOpacity }, order, rowColor, selected, theme } = frame;
    const { left, rowHeight, top } = frame.viewport;
    const first = Math.floor(top);
    const last = Math.min(order.count, Math.ceil(top + bodyHeight / rowHeight));
    const rows: { readonly row: number; readonly y: number }[] = [];
    for (let position = first; position < last; position += 1) {
      rows.push({ row: order.getRow(position), y: this.#snap((position - top) * rowHeight) });
    }
    const line = 1 / this.#ratio;
    const height = this.#snap(rowHeight);
    for (const { row, y } of rows) {
      if (rowColor === 'background') this.#fillTint(readColor, row, y, bodyWidth, height);
      if (selected !== null && hasRow(selected, row)) this.#fillSoftly(theme.selectionColor, getSelectionAlpha(theme), 0, y, bodyWidth, height);
      if (row === hoverRow) this.#fill(theme.hoverColor, 0, y, bodyWidth, height);
      if (flash !== null && row === flash.row) {
        this.#fillSoftly(ACCENT_COLOR, 0.35 * flash.strength, 0, y, bodyWidth, height);
      }
    }
    context.fillStyle = theme.lineColor;
    context.beginPath();
    for (const { y } of rows) context.rect(0, y + height - line, bodyWidth, line);
    context.fill();
    if (pinnedWidth > 0 && left > 0) this.#fill(theme.lineColor, pinnedWidth - 1, 0, 1, bodyHeight);

    this.#forEachColumn(frame, ({ column, width }, x) => {
      const { cellStyle } = column.spec;
      let styles: readonly (TableCellStyle | undefined)[] | null = null;
      if (cellStyle !== undefined) {
        styles = rows.map(({ row }) => cellStyle(column.source.read(row), row));
        styles.forEach((style, index) => {
          if (style?.backgroundColor !== undefined) this.#fill(style.backgroundColor, x, rows[index]!.y, width, height - line);
        });
      }
      if (column.spec.bar === true && column.source.readNumber !== null) this.#drawCellBars(frame, column, x, width, rows, height);
      if (column.spec.render !== undefined) return;
      const font = getColumnFont(column, fonts, rowHeight * 0.72);
      const maxWidth = width - 2 * CELL_PADDING;
      const { align } = column;
      const textX = align === 'right' ? x + width - CELL_PADDING : align === 'center' ? x + width / 2 : x + CELL_PADDING;
      context.font = font;
      context.textAlign = align;
      context.textBaseline = 'middle';
      context.fillStyle = theme.textColor;
      const hasOwnColors = styles !== null || rowColor === 'text';
      for (const [index, { row, y }] of rows.entries()) {
        const text = column.format(row);
        if (text === '') continue;
        if (hasOwnColors) context.fillStyle = styles?.[index]?.color ?? (rowColor === 'text' && readColor ? toCssColor(readColor(row)) : null) ?? theme.textColor;
        if (readOpacity !== undefined) context.globalAlpha = Math.max(0.3, readOpacity(row));
        context.fillText(this.fitter.fit(text, maxWidth, font), textX, y + height / 2 + 0.5);
      }
      context.globalAlpha = 1;
    });
    if (frame.cells) this.#drawCells(frame, rows, height, (index, id) => {
      const position = first + index;
      return position >= 0 && position < order.count && frame.cells!.has(rows[index]?.row ?? order.getRow(position), id);
    });
    if (checkboxWidth > 0) this.#drawCheckboxes(frame, rows, height);
    if (readColor !== undefined && rowColor === 'mark') {
      for (const { row, y } of rows) {
        const color = toCssColor(readColor(row));
        if (color !== null) this.#fill(color, 0, y, MARK_WIDTH, height - line);
      }
    }
    if (focus === null || focus.position < first || focus.position >= last) return;
    const y = this.#snap((focus.position - top) * rowHeight);
    context.strokeStyle = ACCENT_COLOR;
    const box = boxes.find(({ column }) => column.id === focus.columnId);
    const range = box === undefined ? null : getBoxRange(box, frame.geometry, left);
    if (!focus.cellOnly) {
      context.lineWidth = 1;
      context.globalAlpha = 0.6;
      context.strokeRect(0.5, y + 0.5, bodyWidth - 1, height - 1);
      context.globalAlpha = 1;
    }
    if (range === null) return;
    context.lineWidth = 2;
    context.strokeRect(range.from + 1, y + 1, range.to - range.from - 2, height - 2);
  }

  /** Draw the union once. Only outside edges get a border, also across the pinned edge. */
  #drawCells(frame: TableFrame, rows: readonly { readonly y: number }[], height: number, has: (index: number, id: string) => boolean): void {
    const { geometry, theme, viewport } = frame;
    const visible = geometry.boxes.flatMap((box) => {
      const range = getBoxRange(box, geometry, viewport.left);
      return range ? [{ ...range, id: box.column.id }] : [];
    });
    const color = theme.selectionColor;
    const edge = Math.min(1.5, height);
    const marks = visible.map(({ id }) => frame.cells!.hasColumn(id) ? rows.map((_, index) => has(index, id)) : []);
    visible.forEach(({ from, id, to }, column) => {
      const width = to - from;
      const selected = marks[column]!;
      selected.forEach((on, index) => {
        if (!on) return;
        const { y } = rows[index]!;
        this.#fillSoftly(color, getSelectionAlpha(theme), from, y, width, height);
        if (!(selected[index - 1] ?? has(index - 1, id))) this.#fill(color, from, y, width, edge);
        if (!(selected[index + 1] ?? has(index + 1, id))) this.#fill(color, from, y + height - edge, width, edge);
        if (!marks[column - 1]?.[index]) this.#fill(color, from, y, edge, height);
        if (!marks[column + 1]?.[index]) this.#fill(color, to - edge, y, edge, height);
      });
    });
  }

  #drawCheckboxes({ geometry: { checkboxWidth }, selected, theme }: TableFrame, rows: readonly { readonly row: number; readonly y: number }[], height: number): void {
    const context = this.#context;
    const size = this.#snap(Math.min(CHECKBOX_SIZE, height - 4));
    const x = this.#snap((checkboxWidth - size) / 2);
    const [ticked, empty, ticks] = [new Path2D(), new Path2D(), new Path2D()];
    for (const { row, y } of rows) {
      const top = this.#snap(y + (height - size) / 2);
      if (selected === null || !hasRow(selected, row)) {
        empty.roundRect(x + 0.75, top + 0.75, size - 1.5, size - 1.5, size / 5);
        continue;
      }
      ticked.roundRect(x, top, size, size, size / 4);
      ticks.moveTo(x + size * 0.26, top + size * 0.52);
      ticks.lineTo(x + size * 0.43, top + size * 0.69);
      ticks.lineTo(x + size * 0.75, top + size * 0.32);
    }
    context.fillStyle = theme.selectionColor;
    context.fill(ticked);
    context.strokeStyle = theme.mutedTextColor;
    context.lineWidth = 1.5;
    context.stroke(empty);
    context.strokeStyle = '#ffffff';
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.lineWidth = size / 8;
    context.stroke(ticks);
    context.lineCap = 'butt';
    context.lineJoin = 'miter';
  }

  #fillTint(readColor: TableRowLooks['readColor'], row: number, y: number, width: number, height: number): void {
    const color = readColor && toCssColor(readColor(row));
    if (color) this.#fillSoftly(color, TINT_ALPHA, 0, y, width, height);
  }

  #drawCellBars(
    frame: TableFrame, column: ResolvedTableColumn, x: number, width: number, rows: readonly { readonly row: number; readonly y: number }[],
    height: number,
  ): void {
    const toX = createBarScale(frame.getLook(column).domain, column.spec, x + 2, width - 4);
    const context = this.#context;
    context.globalAlpha = 0.22;
    for (const { row, y } of rows) {
      const value = column.source.readNumber!(row);
      if (Number.isNaN(value)) continue;
      const end = toX(value);
      this.#fill(value < 0 ? frame.theme.negativeBarColor : frame.theme.barColor, Math.min(toX.zero, end), y + 3, Math.abs(end - toX.zero), height - 6);
    }
    context.globalAlpha = 1;
  }

  // Overview

  /** Rows as thin lines, or a line of the screen for many rows. */
  #getLines({ geometry: { bodyHeight }, order: { count }, viewport: { rowHeight, top } }: TableFrame, blockRows: number): Line[] {
    const lines: Line[] = [];
    const pixel = 1 / this.#ratio;
    if (rowHeight >= pixel) {
      for (let position = Math.floor(top); position < Math.min(count, top + bodyHeight / rowHeight); position += 1) {
        const y = this.#snap((position - top) * rowHeight);
        const gap = rowHeight >= 3 ? 1 : 0;
        lines.push({ from: position, height: this.#snap((position + 1 - top) * rowHeight) - y - gap, to: position + 1, y });
      }
      return lines;
    }
    const step = pixel / rowHeight;
    let from = Math.round(top / blockRows) * blockRows;
    // The canvas has whole pixels. The last one also shows the end of the rows, even when their last block is short.
    const showsEnd = top + bodyHeight / rowHeight + 0.5 >= count;
    for (let index = 0; from < count && index < this.canvas.height; index += 1) {
      const end = top + (index + 1) * step;
      const to = end + 0.5 >= count || (showsEnd && index === this.canvas.height - 1) ? count : Math.min(count, Math.round(end / blockRows) * blockRows);
      if (to > from) lines.push({ from, height: pixel, to, y: index * pixel });
      from = Math.max(from, to);
    }
    return lines;
  }

  #drawOverview(frame: TableFrame): void {
    const { bodyHeight, bodyWidth } = frame.geometry;
    const { looks: { readColor }, order, rowColor, selected, selectedCounts, theme } = frame;
    const perLine = getRowsPerLine(frame.viewport, this.#ratio);
    const lines = this.#getLines(frame, 1);
    // Lines of a few rows are close to each other. Many rows are all over a table.
    const toRow = (position: number) => perLine >= 4 && order.getNearRow ? order.getNearRow(position) : order.getRow(position);
    if (rowColor === 'background') {
      for (const { from, height, to, y } of lines) this.#fillTint(readColor, toRow((from + to) >>> 1), y, bodyWidth, height);
    }
    if (selected !== null) {
      const blockLines = selectedCounts !== null && perLine >= BLOCK_ROWS ? this.#getLines(frame, BLOCK_ROWS) : lines;
      for (const { from, height, to, y } of blockLines) {
        const share = getSelectedShare(from, to, selected, blockLines === lines ? null : selectedCounts, toRow);
        if (share === 0) continue;
        // A few selected rows must be visible among thousands of others.
        this.#fillSoftly(theme.selectionColor, getSelectionAlpha(theme) * (0.45 + 0.55 * share), 0, y, bodyWidth, Math.max(height, 1 / this.#ratio));
      }
    }
    this.#forEachColumn(frame, ({ column, width }, x) => {
      if (column.spec.key === undefined) return;
      const look = frame.getLook(column);
      const levels = perLine >= BLOCK_ROWS ? frame.getLevels(column) : null;
      const padding = Math.min(6, width / 8);
      const area = { width: width - 2 * padding, x: x + padding };
      const level = levels?.levels.filter(({ rows }) => rows <= perLine).at(-1);
      const columnLines = level === undefined ? lines : this.#getLines(frame, level.rows);
      if (column.source.readNumber !== null) this.#drawNumberLines(frame, column, look, columnLines, level as never, area, toRow);
      else if (look.categories != null) this.#drawCategoryLines(frame, column, look.categories, columnLines, level as never, area, toRow);
      else this.#drawTextLines(frame, column, columnLines, area, toRow);
    });
    if (readColor !== undefined && rowColor !== 'background') {
      for (const { from, height, to, y } of lines) {
        const color = toCssColor(readColor(toRow((from + to) >>> 1)));
        if (color !== null) this.#fill(color, 0, y, MARK_WIDTH, height);
      }
    }
    if (frame.cells) {
      const cellLines = frame.cellGroups ? this.#getLines(frame, BLOCK_ROWS) : lines;
      this.#drawCells(frame, cellLines, Math.max(1 / this.#ratio, frame.viewport.rowHeight), (index, id) => {
        const line = cellLines[index];
        if (!line) return false;
        const { from, to } = line;
        if (frame.cellGroups) return frame.cellGroups.get(id)?.some((mask) => {
          for (let block = from / BLOCK_ROWS; block < to / BLOCK_ROWS; block += 1) if (hasRow(mask, block)) return true;
          return false;
        }) ?? false;
        const step = getStep(from, to);
        for (let position = from; position < to; position += step) if (frame.cells!.has(toRow(Math.floor(position)), id)) return true;
        return false;
      });
    }
    if (frame.focus !== null) {
      const y = this.#snap((frame.focus.position - frame.viewport.top) * frame.viewport.rowHeight);
      const box = frame.geometry.boxes.find(({ column }) => column.id === frame.focus?.columnId);
      const range = frame.focus.cellOnly && box ? getBoxRange(box, frame.geometry, frame.viewport.left) : { from: 0, to: bodyWidth };
      if (range && y >= 0 && y < bodyHeight) this.#fill(ACCENT_COLOR, range.from, Math.min(y, bodyHeight - 2), range.to - range.from, Math.max(2, frame.viewport.rowHeight));
    }
    for (const [row, color] of [[frame.hoverRow, theme.mutedTextColor], [frame.flash?.row ?? -1, ACCENT_COLOR]] as const) {
      const position = row < 0 ? -1 : frame.getPosition(row);
      const line = position < 0 ? undefined : lines.find(({ from, to }) => position >= from && position < to);
      if (line !== undefined) this.#fill(color, 0, Math.min(line.y, bodyHeight - 2), bodyWidth, Math.max(2, line.height));
    }
  }

  #drawNumberLines(
    { theme }: TableFrame, { source, spec }: ResolvedTableColumn, { domain }: TableColumnLook, lines: readonly Line[],
    level: Extract<TableColumnLevels, { kind: 'numbers' }>['levels'][number] | undefined, area: { readonly width: number; readonly x: number },
    toRow: (position: number) => number,
  ): void {
    const context = this.#context;
    const toX = createBarScale(domain, spec, area.x, area.width);
    const paths = { negative: new Path2D(), positive: new Path2D(), range: new Path2D() };
    const readNumber = source.readNumber!;
    for (const { from, height, to, y } of lines) {
      let count = 0;
      let max = -Infinity;
      let min = Infinity;
      let sum = 0;
      if (level !== undefined) {
        for (let block = from / level.rows, end = to / level.rows; block < end; block += 1) {
          const size = level.count[block]!;
          if (size === 0) continue;
          count += size;
          sum += level.mean[block]! * size;
          max = Math.max(max, level.max[block]!);
          min = Math.min(min, level.min[block]!);
        }
      } else {
        const step = getStep(from, to);
        for (let position = from + step / 2; position < to; position += step) {
          const value = readNumber(toRow(Math.floor(position)));
          if (Number.isNaN(value)) continue;
          count += 1;
          sum += value;
          if (value > max) max = value;
          if (value < min) min = value;
        }
      }
      if (count === 0) continue;
      const end = toX(sum / count);
      paths[end < toX.zero ? 'negative' : 'positive'].rect(Math.min(end, toX.zero), y, Math.max(0.5, Math.abs(end - toX.zero)), height);
      // Light up to the largest and smallest value, solid up to the average.
      if (max > min) paths.range.rect(Math.min(toX(min), toX.zero), y, Math.max(toX(max), toX.zero) - Math.min(toX(min), toX.zero), height);
    }
    context.fillStyle = theme.barColor;
    context.globalAlpha = 0.28;
    context.fill(paths.range);
    context.globalAlpha = 0.9;
    context.fill(paths.positive);
    context.fillStyle = theme.negativeBarColor;
    context.fill(paths.negative);
    context.globalAlpha = 1;
  }

  #drawCategoryLines(
    { theme }: TableFrame, { source }: ResolvedTableColumn, categories: ReadonlyMap<unknown, number>, lines: readonly Line[],
    level: Extract<TableColumnLevels, { kind: 'categories' }>['levels'][number] | undefined, area: { readonly width: number; readonly x: number },
    toRow: (position: number) => number,
  ): void {
    const paths = Array.from({ length: MAX_CATEGORIES + 1 }, () => new Path2D());
    const counts = new Float64Array(MAX_CATEGORIES + 1);
    for (const { from, height, to, y } of lines) {
      counts.fill(0);
      let count = 0;
      if (level !== undefined) {
        for (let block = from / level.rows, end = to / level.rows; block < end; block += 1) {
          for (let code = 0; code <= MAX_CATEGORIES; code += 1) counts[code]! += level.counts[block * (MAX_CATEGORIES + 1) + code]!;
        }
        for (const size of counts) count += size;
      } else {
        const step = getStep(from, to);
        for (let position = from + step / 2; position < to; position += step) {
          const code = getCategoryCode(source, source.values[toRow(Math.floor(position))], categories);
          if (code < 0) continue;
          counts[code]! += 1;
          count += 1;
        }
      }
      let { x } = area;
      for (let code = 0; code <= MAX_CATEGORIES && count > 0; code += 1) {
        const width = counts[code]! / count * area.width;
        if (width > 0) paths[code]!.rect(x, y, width, height);
        x += width;
      }
    }
    paths.forEach((path, code) => {
      this.#context.fillStyle = code === MAX_CATEGORIES ? theme.mutedTextColor : theme.categoryColors[code % theme.categoryColors.length]!;
      this.#context.fill(path);
    });
  }

  /** Texts that hardly repeat only show how long they are. */
  #drawTextLines(
    { theme }: TableFrame, column: ResolvedTableColumn, lines: readonly Line[], area: { readonly width: number; readonly x: number },
    toRow: (position: number) => number,
  ): void {
    const context = this.#context;
    context.fillStyle = theme.mutedTextColor;
    context.globalAlpha = 0.45;
    context.beginPath();
    for (const { from, height, to, y } of lines) {
      const length = column.format(toRow((from + to) >>> 1)).length;
      context.rect(area.x, y, Math.min(1, length / MAX_TEXT_LENGTH) * area.width, height);
    }
    context.fill();
    context.globalAlpha = 1;
  }

  #drawBrush({ brush, geometry, theme, viewport: { left, rowHeight, top } }: TableFrame): void {
    if (brush === null) return;
    const { bodyHeight, bodyWidth } = geometry;
    const from = Math.max(-1, this.#snap((brush.from - top) * rowHeight));
    const to = Math.min(bodyHeight + 1, Math.max(from + 1, this.#snap((brush.to - top) * rowHeight)));
    if (to < 0 || from > bodyHeight) return;
    const color = brush.action === 'zoom' ? ACCENT_COLOR : theme.selectionColor;
    if (brush.columnIds) {
      const ranges = geometry.boxes.flatMap((box) => brush.columnIds!.includes(box.column.id) ? getBoxRange(box, geometry, left) ?? [] : []);
      if (!ranges.length) return;
      const x = ranges[0]!.from;
      const width = ranges.at(-1)!.to - x;
      this.#fillSoftly(color, 0.16, x, from, width, to - from);
      this.#context.strokeStyle = color;
      this.#context.lineWidth = 2;
      this.#context.strokeRect(x + 1, from + 1, width - 2, to - from - 2);
      return;
    }
    this.#fillSoftly(color, 0.16, 0, from, bodyWidth, to - from);
    this.#fill(color, 0, from, bodyWidth, 1.5);
    this.#fill(color, 0, to - 1.5, bodyWidth, 1.5);
  }

  #fillSoftly(color: string, alpha: number, x: number, y: number, width: number, height: number): void {
    this.#context.globalAlpha = alpha;
    this.#fill(color, x, y, width, height);
    this.#context.globalAlpha = 1;
  }

  #fill(color: string, x: number, y: number, width: number, height: number): void {
    this.#context.fillStyle = color;
    this.#context.fillRect(x, y, width, height);
  }
}

const getSelectionAlpha = ({ isDark }: ResolvedTableTheme) => isDark ? 0.24 : 0.18;

/** Where bars begin. They start at zero unless the values are far away from it, like times or years. */
export function getBarDomain(domain: { readonly max: number; readonly min: number } | undefined, { domain: own }: TableColumnSpec) {
  const { max, min } = own ?? domain ?? { max: 1, min: 0 };
  if (own !== undefined) return { max, min, zero: Math.min(max, Math.max(min, 0)) };
  const isNearZero = min <= 0 ? max >= 0 || -max <= max - min : min <= max - min;
  const low = isNearZero ? Math.min(0, min) : min;
  const high = isNearZero ? Math.max(0, max) : max;
  return { max: high > low ? high : low + 1, min: low, zero: Math.min(high, Math.max(low, 0)) };
}

function createBarScale(domain: TableColumnLook['domain'], spec: TableColumnSpec, x: number, width: number): ((value: number) => number) & { readonly zero: number } {
  const { max, min, zero } = getBarDomain(domain, spec);
  const toX = (value: number) => x + Math.min(1, Math.max(0, (value - min) / (max - min))) * width;
  return Object.assign(toX, { zero: toX(zero) });
}

export function getCategoryCode({ missingCode }: TableColumnSource, value: unknown, categories: ReadonlyMap<unknown, number>): number {
  return value == null || value === missingCode ? -1 : categories.get(value) ?? (Number.isNaN(value) ? -1 : MAX_CATEGORIES);
}

/** The steps to read every row of a line, or some of them while the counts for longer lines are not ready. */
const getStep = (from: number, to: number): number => to - from <= BLOCK_ROWS ? 1 : (to - from) / SAMPLES_PER_LINE;

function getSelectedShare(from: number, to: number, selected: RowMask, counts: Uint8Array | null, toRow: (position: number) => number): number {
  let count = 0;
  if (counts !== null) {
    for (let block = from / BLOCK_ROWS, end = to / BLOCK_ROWS; block < end; block += 1) count += counts[block]!;
    return count / (to - from);
  }
  const step = getStep(from, to);
  for (let position = from + step / 2; position < to; position += step) if (hasRow(selected, toRow(Math.floor(position)))) count += 1;
  return count * step / (to - from);
}
