import { rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { boundColumns } from '../../xy-plot/core/columnCache.js';
import { createXyPointRef } from '../../xy-plot/core/pointRef.js';
import { findRow } from '../../xy-plot/core/sourceSelection.js';
import {
  axisToPixel, createXyPlotRects, pixelToAxis, rectToDevicePixels, type XyPlotRect,
} from '../../xy-plot/core/transforms.js';
import type { XyColumns, XyHoverEvent } from '../../xy-plot/core/types.js';
import { LineLevels, NO_POSITION } from './lineLevels.js';
import {
  LinePoints, MAX_LINE_INDEX, MAX_POINTS, packLineColor, packLineStyle, type LineArea, type LineRowStyle,
} from './linePoints.js';
import { createLineRows, findPosition, sortValues, type LineRows } from './lineRows.js';
import { createLineEntries, DEFAULT_LINE_COLORS, type LineEntry, type ResolvedLinePlotSpec } from './spec.js';
import type {
  LineColor, LineColumns, LineHoverEvent, LineHoverValue, LineLegendItem, LineLooks, LineTheme, LineViewport,
} from './types.js';

export const DEFAULT_LINE_THEME: Required<LineTheme> = {
  backgroundColor: [1, 1, 1, 1],
  hoverGuideColor: [0.35, 0.4, 0.48, 0.7],
  lineColors: DEFAULT_LINE_COLORS,
  selectedOverlayColor: [0.98, 0.72, 0.08, 0.95],
  subplotBackgroundColor: [0.965, 0.975, 0.988, 1],
};

/** Points of the first frame of a gesture. Later frames follow the speed of the computer. */
const PREVIEW_POINTS = 500_000;
const MIN_PREVIEW_POINTS = 60_000;
/** A preview should take this long to prepare. */
const PREVIEW_MS = 7;
/** First, smallest, largest and last value of a pixel column. */
const POINTS_PER_COLUMN = 4;
const MIN_COLUMNS = 32;
const SELECTION_HALO_CSS_PX = 2;
const DOT_CSS_PX = 4;
/** Dots of more lines would only hide them. */
const MAX_HOVER_DOTS = 64;
/** Rows this close to the pointer count as below it. */
const HOVER_REACH_CSS_PX = 3;
/** With more rows below the pointer, a line is as wide as the space between its peaks. */
const MAX_HOVER_ROWS = 32;
/** A line that ends further away has no value at the hovered position. */
const MAX_VALUE_DISTANCE_CSS_PX = 24;

export interface LineSceneOptions extends LineLooks {
  readonly columns: LineColumns;
  readonly focusedPlotId?: string | null;
  readonly hoverSourceIndex?: number | null;
  readonly navigatorCssPx?: number;
  readonly selectedSourceIndices?: Uint32Array;
  readonly spec: ResolvedLinePlotSpec;
  readonly viewport: LineViewport;
}

/** One draw call. */
export interface LineDraw {
  /** Second edge of an area in device pixels. */
  readonly baselinePx: number;
  readonly count: number;
  readonly first: number;
  /** `mark` has rounder ends than `line`. */
  readonly kind: 'area' | 'line' | 'mark';
  readonly opacity: number;
  /** Pixels that may change, in device pixels from the top left. */
  readonly scissor: { readonly height: number; readonly width: number; readonly x: number; readonly y: number };
}

export interface LineFrame {
  /** Changes with `points`. */
  readonly version: number;
  readonly draws: readonly LineDraw[];
  readonly hoverDraws: readonly LineDraw[];
  readonly hoverPoints: LinePoints;
  readonly points: LinePoints;
}

interface VisibleRows {
  readonly end: number;
  readonly start: number;
}

interface PixelColumns {
  readonly count: number;
  /** Position of the first row of each column, and the end of the last one. */
  readonly starts: Uint32Array;
}

/**
 * Turns the data of a line plot into the points that a renderer draws. Both
 * renderers use it, so they show the same rows.
 */
export class LineScene {
  private entries: LineEntry[] | null = null;
  private frame: LineFrame | null = null;
  private heightCssPx = 0;
  private hoverDirty = true;
  /** Line of the last `lookup`, since a row can belong to several lines. */
  private hoveredLine: { readonly lineId: string; readonly plotId: string; readonly sourceIndex: number } | null = null;
  private readonly hoverPoints = new LinePoints();
  private isPreview = false;
  private levels = new Map<string, LineLevels>();
  private readonly points = new LinePoints();
  private previewPoints = PREVIEW_POINTS;
  private rows: LineRows | null = null;
  private selectedLevels = new Map<string, LineLevels>();
  /** Values in the order of the lines. */
  private sorted = new Map<string, ArrayLike<number>>();
  private selectedMask: RowMask | null = null;
  private version = 0;
  private widthCssPx = 0;
  private widthPx = 0;

  constructor(private options: LineSceneOptions) {
    this.validate();
  }

  /** Rows of the drawn points, for diagnostics. */
  get pointCount(): number {
    return this.frame?.points.count ?? 0;
  }

  get rowCount(): number {
    return this.options.columns.x.length;
  }

  /** Whether the last frame left out details to keep up with a gesture. */
  get isCoarse(): boolean {
    return this.isPreview;
  }

  update(changes: Partial<LineSceneOptions>): void {
    const previous = this.options;
    const next: LineSceneOptions = { ...previous };
    for (const key of SCENE_KEYS) {
      if (changes[key] !== undefined || (key in changes && CLEARABLE_KEYS.has(key))) {
        Object.assign(next, { [key]: changes[key] });
      }
    }
    this.options = next;
    if (next.columns !== previous.columns) this.resetColumns(previous.columns);
    if (next.spec !== previous.spec || next.theme !== previous.theme || next.columns !== previous.columns) {
      this.entries = null;
      this.validate();
    }
    if (next.selectedSourceIndices !== previous.selectedSourceIndices) this.resetSelection();
    if (next.hoverSourceIndex !== previous.hoverSourceIndex) this.hoverDirty = true;
    if (SCENE_KEYS.some((key) => key !== 'hoverSourceIndex' && next[key] !== previous[key])) this.frame = null;
  }

  resize(widthCssPx: number, heightCssPx: number, widthPx: number): void {
    this.widthCssPx = widthCssPx;
    this.heightCssPx = heightCssPx;
    this.widthPx = widthPx;
    this.frame = null;
  }

  /** Rows were added at the end. Everything before stays as it was. */
  append(columns: LineColumns): void {
    const { rows } = this;
    const previousCount = this.options.columns.x.length;
    // Most streams bring their rows in order, and checking all of them again for every batch adds up.
    const isContinued = rows !== null && rows.order === null && rows.starts.length === 2 && rows.starts[1] === previousCount &&
      columns.series === undefined && columns.xOrder === undefined && isAscending(columns.x, Math.max(0, previousCount - 1));
    this.options = { ...this.options, columns };
    this.frame = null;
    this.entries = null;
    this.resetSelection();
    this.rows = null;
    this.sorted.clear();
    if (isContinued) {
      const { x } = columns;
      this.rows = { order: null, starts: Uint32Array.of(0, x.length), x };
      for (const [yKey, levels] of this.levels) levels.append(columns.y[yKey]!, null, columns.activeMask, x.length);
    } else {
      // Other rows get their order with the next image, which can wait for more of them.
      this.levels.clear();
    }
  }

  getFrame(isPreview = false): LineFrame {
    if (this.frame === null || (this.isPreview && !isPreview)) this.buildLines(isPreview);
    if (this.hoverDirty) {
      this.frame = { ...this.frame!, hoverDraws: this.buildHover() };
      this.hoverDirty = false;
    }
    return this.frame!;
  }

  /** The GPU needs longer than a frame, which the time to prepare one does not tell. */
  reducePreview(): void {
    this.previewPoints = Math.max(MIN_PREVIEW_POINTS, Math.min(this.previewPoints, this.pointCount) * 0.8);
  }

  /** Finds the line and row under the pointer. */
  lookup({ pointerCssX, pointerCssY, source }: {
    readonly pointerCssX: number; readonly pointerCssY: number; readonly source: LineHoverEvent['source'];
  }): LineHoverEvent | null {
    const startedAt = performance.now();
    const rect = this.getPlotRects().find(({ heightCssPx, widthCssPx, xCssPx, yCssPx }) =>
      pointerCssX >= xCssPx && pointerCssX <= xCssPx + widthCssPx && pointerCssY >= yCssPx && pointerCssY <= yCssPx + heightCssPx);
    const yRange = rect && this.options.viewport.yByPlot[rect.id];
    if (rect === undefined || yRange === undefined) return null;
    const { viewport } = this.options;
    const toX = (pixel: number) => pixelToAxis(pixel, viewport.x, rect.xCssPx, rect.xCssPx + rect.widthCssPx);
    // Rows outside of the view only matter for the segments that lead to them.
    const reachStart = Math.max(viewport.x.min, toX(pointerCssX - HOVER_REACH_CSS_PX));
    const reachEnd = Math.min(getAfter(viewport.x.max), toX(pointerCssX + HOVER_REACH_CSS_PX));
    const { order, starts, x } = this.getRows();
    // The same pixel columns as those of the drawn lines.
    const columnStep = 1 / this.getArea(rect)!.xScale;
    const firstColumn = Math.floor(reachStart / columnStep);
    const columnCount = Math.ceil(2 * HOVER_REACH_CSS_PX * this.widthPx / this.widthCssPx) + 1;
    let best: { distance: number; entry: LineEntry; lineDistance: number; position: number } | null = null;
    let candidateCount = 0;
    for (const entry of this.getEntries()) {
      if (entry.plotId !== rect.id) continue;
      const levels = this.getLevels(entry.yKey);
      const seriesStart = starts[entry.series]!;
      const seriesEnd = starts[entry.series + 1]!;
      const toPoint = (position: number) => this.getCanvasPoint(rect, order?.[position] ?? position, entry.yKey);
      // The closest row of this line, and how far away the line itself is.
      let row: { distance: number; position: number } | null = null;
      let lineDistance = Infinity;
      const consider = (position: number) => {
        if (position === NO_POSITION) return;
        if (x[position]! < viewport.x.min || x[position]! > viewport.x.max) return;
        const point = toPoint(position);
        const distance = Math.hypot(point.canvasX - pointerCssX, point.canvasY - pointerCssY);
        candidateCount += 1;
        lineDistance = Math.min(lineDistance, distance);
        if (row === null || distance < row.distance) row = { distance, position };
      };
      // Many rows can lie below the pointer. Their peaks are what people point at.
      const from = findPosition(x, reachStart, seriesStart, seriesEnd, seriesEnd - seriesStart);
      const to = findPosition(x, reachEnd, from, seriesEnd);
      const before = levels.last(seriesStart, from);
      const after = levels.first(to, seriesEnd);
      consider(before);
      consider(after);
      if (to - from <= MAX_HOVER_ROWS) {
        let previous = before;
        for (let position = from; position <= to; position += 1) {
          const next = position === to ? after : levels.isActive(position) ? position : NO_POSITION;
          if (next === NO_POSITION) continue;
          if (position < to) consider(position);
          if (previous !== NO_POSITION && (next - previous === 1 || this.options.connectGaps === true)) {
            lineDistance = Math.min(lineDistance, getSegmentDistance(pointerCssX, pointerCssY, toPoint(previous), toPoint(next)));
          }
          previous = next;
        }
      } else {
        const { after: right, before: left } = this.getNeighbors(entry, toX(pointerCssX));
        consider(left);
        consider(right);
        // The rows can end before the pointer, next to a gap that the line crosses.
        if (left !== NO_POSITION && right !== NO_POSITION && (right - left === 1 || this.options.connectGaps === true)) {
          lineDistance = Math.min(lineDistance, getSegmentDistance(pointerCssX, pointerCssY, toPoint(left), toPoint(right)));
        }
        // A line with up to 8 rows per pixel column draws all of them, however many share one X. Single columns can have more.
        const firstVisible = findPosition(x, viewport.x.min, seriesStart, seriesEnd, seriesEnd - seriesStart);
        const visibleCount = findPosition(x, getAfter(viewport.x.max), to, seriesEnd, seriesEnd - to) - firstVisible;
        const drawsAll = visibleCount <= 2 * POINTS_PER_COLUMN * rect.widthCssPx * this.widthPx / this.widthCssPx;
        // So many rows fill the space between their peaks, except for gaps. More gaps would only be noise.
        for (let start = levels.first(from, to), part = 1; start !== NO_POSITION; part += 1) {
          const end = this.options.connectGaps === true || part === MAX_HOVER_ROWS ? to : levels.firstMissing(start, to);
          for (let column = 1, position = start; column <= columnCount && position < end; column += 1) {
            const next = column === columnCount ? end : findPosition(x, (firstColumn + column) * columnStep, position, end, end - position);
            if (drawsAll || next - position <= 4 * POINTS_PER_COLUMN) {
              for (; position < next; position += 1) if (levels.isActive(position)) consider(position);
              continue;
            }
            levels.find(position, next);
            consider(levels.first(position, next));
            consider(levels.last(position, next));
            consider(levels.min);
            consider(levels.max);
            position = next;
          }
          levels.find(start, end);
          const { max, min } = levels;
          lineDistance = Math.min(lineDistance, Math.max(0, toPoint(max).canvasY - pointerCssY, pointerCssY - toPoint(min).canvasY));
          start = levels.first(end, to);
        }
      }
      // The assignments happen in a callback, which TypeScript does not follow.
      const closest = row as { distance: number; position: number } | null;
      if (closest === null) continue;
      // The pointer is on every line that is this close, so the closest row decides.
      lineDistance = Math.max(HOVER_REACH_CSS_PX, lineDistance);
      if (best === null || lineDistance < best.lineDistance ||
        (lineDistance === best.lineDistance && closest.distance < best.distance)) best = { ...closest, entry, lineDistance };
    }
    if (best === null) return null;
    return this.createHover(best.entry, order?.[best.position] ?? best.position, rect, source, {
      candidateCount, distancePx: best.distance, startedAt,
    });
  }

  /** Every line with its looks. */
  getLines(): LineLegendItem[] {
    return this.getEntries().map((entry) => ({
      ...getIdentity(entry), dash: entry.dash, opacity: entry.opacity, width: entry.width,
    }));
  }

  /** Describes a row that something else than the pointer chose. */
  getRowHover(row: number, plotId: string): LineHoverEvent | null {
    const rect = this.getPlotRects().find(({ id }) => id === plotId);
    if (rect === undefined || this.options.viewport.yByPlot[plotId] === undefined) return null;
    const entry = this.getRowEntry(row, plotId);
    return entry === undefined ? null
      : this.createHover(entry, row, rect, 'programmatic', { candidateCount: 1, distancePx: 0, startedAt: performance.now() });
  }

  private createHover(
    entry: LineEntry, row: number, rect: XyPlotRect, source: XyHoverEvent['source'],
    { candidateCount, distancePx, startedAt }: {
      readonly candidateCount: number; readonly distancePx: number; readonly startedAt: number;
    },
  ): LineHoverEvent {
    const { columns } = this.options;
    const line = this.createValue(entry, row, rect);
    this.hoveredLine = { lineId: entry.id, plotId: entry.plotId, sourceIndex: line.sourceIndex };
    this.hoverDirty = true;
    return {
      candidateCount,
      canvasPoint: line.canvasPoint,
      distancePx,
      line,
      pinned: false,
      point: createXyPointRef({
        columns: columns as XyColumns, fallbackId: columns.ids[row], plotId: entry.plotId,
        sourceIndex: line.sourceIndex, x: line.x, y: line.y, yKey: entry.yKey,
      }),
      source,
      sourcePointIndex: row,
      values: this.getValues(row, entry),
      durationMs: performance.now() - startedAt,
    };
  }

  /** The hovered row, and the nearest row of every other line. */
  private getValues(row: number, hovered: LineEntry): LineHoverValue[] {
    const { columns, viewport } = this.options;
    const { order, starts, x } = this.getRows();
    const rects = new Map(this.getPlotRects().map((rect) => [rect.id, rect]));
    const hoveredX = columns.x[row]!;
    const reach = MAX_VALUE_DISTANCE_CSS_PX * (viewport.x.max - viewport.x.min) /
      Math.max(1, (rects.get(hovered.plotId) ?? [...rects.values()][0])?.widthCssPx ?? 1);
    return this.getEntries().flatMap((entry) => {
      const rect = rects.get(entry.plotId);
      if (rect === undefined || viewport.yByPlot[entry.plotId] === undefined) return [];
      if (entry === hovered) return [this.createValue(entry, row, rect)];
      const start = starts[entry.series]!;
      const end = starts[entry.series + 1]!;
      if (start === end || x[start]! - reach > hoveredX || x[end - 1]! + reach < hoveredX) return [];
      // Lines of one table have their value in the same row.
      if (entry.series === hovered.series && this.isRowActive(entry.yKey, row)) return [this.createValue(entry, row, rect)];
      const { after, before } = this.getNeighbors(entry, hoveredX);
      // Rows outside of the view are not drawn.
      const position = [after, before]
        .filter((at) => at !== NO_POSITION && x[at]! >= Math.min(viewport.x.min, hoveredX) && x[at]! <= Math.max(viewport.x.max, hoveredX))
        .sort((left, right) => Math.abs(x[left]! - hoveredX) - Math.abs(x[right]! - hoveredX))[0];
      if (position === undefined || Math.abs(x[position]! - hoveredX) > reach) return [];
      return [this.createValue(entry, order?.[position] ?? position, rect)];
    });
  }

  private createValue(entry: LineEntry, row: number, rect: XyPlotRect): LineHoverValue {
    const { columns } = this.options;
    return {
      ...getIdentity(entry),
      color: this.getRowColor(entry, row),
      canvasPoint: this.getCanvasPoint(rect, row, entry.yKey),
      sourceIndex: columns.sourceIndex?.[row] ?? row,
      x: columns.x[row]!,
      y: columns.y[entry.yKey]![row]!,
    };
  }

  private getCanvasPoint(rect: XyPlotRect, row: number, yKey: string) {
    const { columns, viewport } = this.options;
    return {
      canvasX: axisToPixel(columns.x[row]!, viewport.x, rect.xCssPx, rect.xCssPx + rect.widthCssPx),
      canvasY: axisToPixel(
        columns.y[yKey]![row]!, viewport.yByPlot[rect.id]!, rect.yCssPx + rect.heightCssPx, rect.yCssPx,
      ),
    };
  }

  private getRowEntry(row: number, plotId: string): LineEntry | undefined {
    const series = this.options.columns.series?.[row] ?? 0;
    const candidates = this.getEntries().filter((entry) =>
      entry.plotId === plotId && entry.series === series && this.isRowActive(entry.yKey, row));
    const sourceIndex = this.options.columns.sourceIndex?.[row] ?? row;
    const { hoveredLine } = this;
    return candidates.find(({ id }) =>
      hoveredLine?.sourceIndex === sourceIndex && hoveredLine.plotId === plotId && hoveredLine.lineId === id) ?? candidates[0];
  }

  private isRowActive(yKey: string, row: number): boolean {
    const { activeMask, x, y } = this.options.columns;
    return (activeMask === undefined || (activeMask[row >>> 5]! >>> (row & 31) & 1) === 1) &&
      Number.isFinite(x[row]) && Number.isFinite(y[yKey]![row]);
  }

  /** The rows with a value before and after `target`. */
  private getNeighbors({ series, yKey }: LineEntry, target: number): { after: number; before: number } {
    const { starts, x } = this.getRows();
    const levels = this.getLevels(yKey);
    const start = starts[series]!;
    const end = starts[series + 1]!;
    const middle = findPosition(x, target, start, end, end - start);
    return { after: levels.first(middle, end), before: levels.last(start, middle) };
  }

  private getPlotRects(): XyPlotRect[] {
    const { focusedPlotId, navigatorCssPx, spec } = this.options;
    return createXyPlotRects(spec, {
      focusedPlotId, heightCssPx: this.heightCssPx, navigatorCssPx: navigatorCssPx ?? 36, widthCssPx: this.widthCssPx,
    });
  }

  private getArea(rect: XyPlotRect): LineArea | null {
    const { viewport } = this.options;
    const yRange = viewport.yByPlot[rect.id];
    if (yRange === undefined) return null;
    const { heightCssPx, widthCssPx, xCssPx, yCssPx } = rectToDevicePixels(rect, this.widthPx / this.widthCssPx);
    return {
      bottom: yCssPx + heightCssPx,
      left: xCssPx,
      right: xCssPx + widthCssPx,
      top: yCssPx,
      xMin: viewport.x.min,
      xScale: widthCssPx / Math.max(1e-9, viewport.x.max - viewport.x.min),
      yMax: yRange.max,
      yScale: heightCssPx / Math.max(1e-9, yRange.max - yRange.min),
    };
  }

  private buildLines(isPreview: boolean, maxPoints = MAX_POINTS): void {
    const startedAt = performance.now();
    const { points } = this;
    const { areaBaseline = 0, areaOpacity = 0.2, lineWidthScale = 1, visualizationMode } = this.options;
    const theme = { ...DEFAULT_LINE_THEME, ...this.options.theme };
    const pixelRatio = this.widthPx / this.widthCssPx;
    const { order, starts, x } = this.getRows();
    const entries = this.getEntries();
    const areas = this.getPlotRects().map((rect) => ({ area: this.getArea(rect), id: rect.id }));
    const plotWidthPx = Math.max(1, ...areas.map(({ area }) => area === null ? 0 : area.right - area.left));
    const visible = this.getVisibleRows();
    const hasSelection = (this.options.selectedSourceIndices?.length ?? 0) > 0;
    const { columnPx, isFull, isReduced } = this.getColumnWidth(entries, visible, plotWidthPx, hasSelection, isPreview, maxPoints);
    const columnsBySeries = new Map<number, PixelColumns>();
    const slotCount = entries.length * (hasSelection ? 3 : 1) + 1;
    const toIndex = (slot: number) => slotCount > MAX_LINE_INDEX ? Math.floor(slot * MAX_LINE_INDEX / slotCount) : slot;
    const draws: LineDraw[] = [];

    points.reset();
    for (const { area, id } of areas) {
      if (area === null) continue;
      const scissor = { height: area.bottom - area.top, width: area.right - area.left, x: area.left, y: area.top };
      const addDraw = (first: number, kind: LineDraw['kind'], baselinePx = 0, opacity = 1) => {
        if (points.count - first > 1) draws.push({ baselinePx, count: points.count - first, first, kind, opacity, scissor });
      };
      points.addMark(area.left, area.top, area.right, area.top, packUnitColor(theme.subplotBackgroundColor), packLineStyle(0, 1));
      addDraw(points.count - 2, 'area', area.bottom);

      const addLine = (entry: LineEntry, slot: number, levels: LineLevels, style: LineRowStyle, breaks?: LineLevels, haloPx = 0) => {
        const { end, start } = visible[entry.series]!;
        const count = end - start;
        // Finding the peaks of a line with few more rows takes longer than drawing them.
        const dense = count > (isFull ? 1 : 2) * POINTS_PER_COLUMN * plotWidthPx / columnPx;
        let pixelColumns: PixelColumns | null = null;
        if (dense) {
          pixelColumns = columnsBySeries.get(entry.series) ?? this.getPixelColumns(area, visible[entry.series]!, columnPx);
          columnsBySeries.set(entry.series, pixelColumns);
        }
        const dashAlongX = count > plotWidthPx / 2;
        const dash = entry.dash !== 'solid' && dashAlongX && this.isBusy(levels, visible[entry.series]!, area)
          ? 'solid' : entry.dash;
        points.addLine({
          area,
          breaks,
          columnCount: pixelColumns?.count ?? 0,
          columnStarts: pixelColumns?.starts ?? null,
          connectGaps: this.options.connectGaps === true,
          dash,
          dashAlongX,
          dotWidthPx: Math.max(style.widthPx - haloPx, DOT_CSS_PX * lineWidthScale * pixelRatio) + haloPx,
          end,
          index: toIndex(slot),
          levels,
          order,
          seriesEnd: starts[entry.series + 1]!,
          seriesStart: starts[entry.series]!,
          start,
          style,
          x,
          y: this.getSorted(entry.yKey),
        });
      };

      const firstLine = points.count;
      entries.forEach((entry, index) => {
        if (entry.plotId === id) addLine(entry, index + 1, this.getLevels(entry.yKey), this.getStyle(entry, pixelRatio));
      });
      if (visualizationMode === 'area') {
        addDraw(firstLine, 'area', this.getBaseline(area, areaBaseline), areaOpacity);
      }
      addDraw(firstLine, 'line');
      const firstDot = points.count;
      points.addDots();
      addDraw(firstDot, 'mark');

      if (hasSelection) {
        const halo = packUnitColor(theme.selectedOverlayColor);
        const firstSelected = points.count;
        entries.forEach((entry, index) => {
          if (entry.plotId !== id) return;
          const levels = this.getSelectedLevels(entry.yKey);
          // Rows that are not selected interrupt the selected part of a line.
          const breaks = this.getLevels(entry.yKey);
          const style = this.getStyle(entry, pixelRatio);
          const slot = entries.length + 1 + index * 2;
          const haloPx = 2 * SELECTION_HALO_CSS_PX * pixelRatio;
          addLine({ ...entry, dash: 'solid' }, slot, levels, {
            color: halo,
            ...(style.getWidthPx && { getWidthPx: (row: number) => style.getWidthPx!(row) + haloPx }),
            widthPx: style.widthPx + haloPx,
          }, breaks, haloPx);
          addLine(entry, slot + 1, levels, style, breaks);
        });
        addDraw(firstSelected, 'line');
        const firstSelectedDot = points.count;
        points.addDots();
        addDraw(firstSelectedDot, 'mark');
      }
    }
    // Gaps and cut lines need more points than the rows alone.
    if (points.count > 1.1 * MAX_POINTS && columnPx < plotWidthPx) {
      this.buildLines(isPreview, 0.9 * maxPoints * MAX_POINTS / points.count);
      return;
    }
    this.version += 1;
    this.isPreview = isPreview && isReduced;
    this.hoverDirty = true;
    this.frame = { draws, hoverDraws: [], hoverPoints: this.hoverPoints, points, version: this.version };
    if (this.isPreview) {
      const speed = PREVIEW_MS / Math.max(0.5, performance.now() - startedAt);
      this.previewPoints = Math.min(MAX_POINTS, Math.max(
        MIN_PREVIEW_POINTS, this.previewPoints * Math.min(1.5, Math.max(0.5, speed)),
      ));
    }
  }

  /** Vertical guide at the hovered position, with a dot on every line. */
  private buildHover(): LineDraw[] {
    const { hoverPoints } = this;
    const { columns, hoverSourceIndex, viewport } = this.options;
    hoverPoints.reset();
    if (hoverSourceIndex == null) return [];
    const row = columns.sourceIndex === undefined ? hoverSourceIndex : findRow(columns.sourceIndex, hoverSourceIndex);
    const x = columns.x[row];
    if (x === undefined || !(x >= viewport.x.min && x <= viewport.x.max)) return [];
    const theme = { ...DEFAULT_LINE_THEME, ...this.options.theme };
    const pixelRatio = this.widthPx / this.widthCssPx;
    const rects = this.getPlotRects();
    const hovered = (this.hoveredLine === null ? undefined : this.getRowEntry(row, this.hoveredLine.plotId)) ??
      rects.map(({ id }) => this.getRowEntry(row, id)).find((entry) => entry !== undefined);
    if (hovered === undefined) return [];
    const values = this.getValues(row, hovered);
    const draws: LineDraw[] = [];
    let index = MAX_LINE_INDEX + 1;
    const guide = packUnitColor(theme.hoverGuideColor);
    const ring = packUnitColor(theme.subplotBackgroundColor);
    for (const rect of rects) {
      const area = this.getArea(rect);
      if (area === null) continue;
      const first = hoverPoints.count;
      // Sharp on every display: the edges lie between two pixels.
      const guidePx = Math.max(1, Math.round(pixelRatio));
      const guideX = Math.round(area.left + (x - area.xMin) * area.xScale - guidePx / 2) + guidePx / 2;
      hoverPoints.addMark(guideX, area.top, guideX, area.bottom, guide, packLineStyle(index, guidePx));
      index += 1;
      const shown = values.filter((value) => value.plotId === rect.id && (
        values.length <= MAX_HOVER_DOTS || value.lineId === hovered.id ||
        (value.series !== undefined && value.series === hovered.series)));
      for (const { canvasPoint: { canvasX, canvasY }, color, lineId } of shown) {
        const isHovered = lineId === hovered.id && rect.id === hovered.plotId;
        const size = (isHovered ? 9 : 6) * pixelRatio;
        const px = canvasX * pixelRatio;
        const py = canvasY * pixelRatio;
        hoverPoints.addMark(px, py, px, py, ring, packLineStyle(index, size + 3 * pixelRatio));
        hoverPoints.addMark(px, py, px, py, packLineColor([color[0], color[1], color[2], 255]), packLineStyle(index + 1, size));
        index += 2;
      }
      draws.push({
        baselinePx: 0, count: hoverPoints.count - first, first, kind: 'mark', opacity: 1,
        scissor: { height: area.bottom - area.top, width: area.right - area.left, x: area.left, y: area.top },
      });
    }
    return draws;
  }

  private getBaseline({ bottom, top, yMax, yScale }: LineArea, baseline: number | 'bottom' | 'top'): number {
    if (baseline === 'bottom') return bottom;
    if (baseline === 'top') return top;
    // Far outside is as good as the edge, and keeps the digits of the GPU.
    return Math.min(bottom + 1024, Math.max(top - 1024, top + (yMax - baseline) * yScale));
  }

  /** Wider columns when all lines together have more points than a frame should draw. */
  private getColumnWidth(
    entries: readonly LineEntry[], visible: readonly VisibleRows[], widthPx: number, hasSelection: boolean, isPreview: boolean,
    maxPoints: number,
  ): { columnPx: number; isFull: boolean; isReduced: boolean } {
    const fullCount = POINTS_PER_COLUMN * widthPx;
    const counts = entries.map(({ series }) => Math.min(fullCount, visible[series]!.end - visible[series]!.start));
    const layers = hasSelection ? 3 : 1;
    // Tens of thousands of lines do not fit otherwise.
    const minColumns = Math.max(1, MIN_COLUMNS * maxPoints / MAX_POINTS);
    const getWidth = (allowed: number) => {
      // Short lines leave their share to the long ones.
      let rest = allowed / layers;
      let longCount = counts.length;
      let share = 0;
      for (const count of counts) if (count === 0) longCount -= 1;
      for (let round = 0; round < 8 && longCount > 0; round += 1) {
        share = rest / longCount;
        rest = allowed / layers;
        longCount = 0;
        for (const count of counts) {
          if (count > share) longCount += 1;
          else rest -= count;
        }
      }
      return longCount === 0 ? 1
        : Math.min(Math.max(1, widthPx / minColumns), Math.max(1, fullCount / Math.max(share, rest / longCount)));
    };
    const settledPx = getWidth(maxPoints);
    const columnPx = isPreview ? getWidth(this.previewPoints * maxPoints / MAX_POINTS) : settledPx;
    // Lines with few rows per column are drawn as they are, as long as there is room for them.
    const lineCount = fullCount / columnPx;
    const drawnCount = entries.reduce((sum, { series }) => {
      const count = visible[series]!.end - visible[series]!.start;
      return sum + (count > 2 * lineCount ? lineCount : count);
    }, 0);
    return { columnPx, isFull: drawnCount * layers > maxPoints, isReduced: columnPx > settledPx };
  }

  /** Positions of the rows inside the viewport, for each series. */
  private getVisibleRows(): VisibleRows[] {
    const { viewport } = this.options;
    const { starts, x } = this.getRows();
    const afterMax = getAfter(viewport.x.max);
    return Array.from({ length: starts.length - 1 }, (_, series) => {
      const seriesStart = starts[series]!;
      const seriesEnd = starts[series + 1]!;
      const start = findPosition(x, viewport.x.min, seriesStart, seriesEnd, seriesEnd - seriesStart);
      return { end: findPosition(x, afterMax, start, seriesEnd, seriesEnd - start), start };
    });
  }

  /**
   * Columns start at multiples of their width in data coordinates. A line then
   * keeps its points while it moves, instead of flickering.
   */
  private getPixelColumns(area: LineArea, { end, start }: VisibleRows, columnPx: number): PixelColumns {
    const { viewport } = this.options;
    const { x } = this.getRows();
    const step = columnPx / area.xScale;
    const origin = Math.floor(viewport.x.min / step);
    const count = Math.max(1, Math.ceil(viewport.x.max / step) - origin);
    const starts = new Uint32Array(count + 1);
    starts[0] = start;
    let position = start;
    let guess = Math.ceil((end - start) / count);
    for (let column = 1; column < count; column += 1) {
      const next = findPosition(x, (origin + column) * step, position, end, guess);
      guess = next - position;
      starts[column] = next;
      position = next;
    }
    starts[count] = end;
    return { count, starts };
  }

  /** Whether a line goes up and down so often that gaps in it would look like noise. */
  private isBusy(levels: LineLevels, { end, start }: VisibleRows, area: LineArea): boolean {
    const { viewport } = this.options;
    const { x } = this.getRows();
    const samples = 32;
    const step = (viewport.x.max - viewport.x.min) / samples;
    let height = 0;
    let found = 0;
    for (let sample = 0; sample < samples; sample += 1) {
      const from = findPosition(x, viewport.x.min + sample * step, start, end, end - start);
      const to = findPosition(x, viewport.x.min + sample * step + 3 / area.xScale, from, end);
      if (to - from < 2) continue;
      levels.find(from, to);
      if (levels.min === NO_POSITION) continue;
      found += 1;
      height += Math.min(area.bottom - area.top, levels.getSpan() * area.yScale);
    }
    return found > 0 && height / found > 8;
  }

  /** Style of a row, or of the whole line when no column changes it. */
  private getStyle(entry: LineEntry, pixelRatio: number): LineRowStyle {
    const { columns: { color, opacity, width }, lineWidthScale = 1, opacityScale = 1 } = this.options;
    const scale = lineWidthScale * pixelRatio;
    // Thinner lines would fade away.
    const toWidthPx = (value: number) => Math.max(1, value * scale);
    const lineOpacity = entry.opacity * opacityScale;
    return {
      color: packLineColor(entry.color, lineOpacity),
      ...(color !== undefined || opacity !== undefined ? {
        getColor: (row: number) => packLineColor(this.getRowColor(entry, row), lineOpacity * (opacity?.[row] ?? 1)),
      } : {}),
      ...(width !== undefined ? {
        getWidthPx: (row: number) => toWidthPx(width[row]! > 0 ? width[row]! : entry.width),
      } : {}),
      widthPx: toWidthPx(entry.width),
    };
  }

  private getRowColor(entry: LineEntry, row: number): LineColor {
    const { color, colorFormat } = this.options.columns;
    if (color === undefined) return entry.color;
    const isPacked = color instanceof Uint32Array;
    if (isPacked && colorFormat === 'rgba8') throw new TypeError('Uint32 color columns must use the rgba32 format.');
    const own: LineColor = isPacked
      ? [color[row]! >>> 24, (color[row]! >>> 16) & 255, (color[row]! >>> 8) & 255, color[row]! & 255]
      : [color[row * 4]!, color[row * 4 + 1]!, color[row * 4 + 2]!, color[row * 4 + 3]!];
    // A row without a color of its own has the color of its line.
    return own[3] === 0 ? entry.color : own;
  }

  private getEntries(): LineEntry[] {
    const { columns, spec, theme } = this.options;
    return this.entries ??= createLineEntries(spec, columns, this.getRows().starts.length - 1, theme?.lineColors);
  }

  private getRows(): LineRows {
    return this.rows ??= createLineRows(this.options.columns);
  }

  private getLevels(yKey: string): LineLevels {
    let levels = this.levels.get(yKey);
    if (levels === undefined) {
      const { activeMask } = this.options.columns;
      const { order, starts } = this.getRows();
      levels = new LineLevels(this.getSorted(yKey), order, activeMask, starts.at(-1)!);
      this.levels.set(yKey, levels);
    }
    return levels;
  }

  private getSorted(yKey: string): ArrayLike<number> {
    let values = this.sorted.get(yKey);
    if (values === undefined) {
      const { order, starts } = this.getRows();
      values = sortValues(this.options.columns.y[yKey]!, order, starts);
      this.sorted.set(yKey, values);
    }
    return values;
  }

  private getSelectedLevels(yKey: string): LineLevels {
    let levels = this.selectedLevels.get(yKey);
    if (levels === undefined) {
      const { order, starts } = this.getRows();
      levels = new LineLevels(this.getSorted(yKey), order, this.selectedMask ??= this.createSelectedMask(), starts.at(-1)!);
      this.selectedLevels.set(yKey, levels);
    }
    return levels;
  }

  /** Selected rows that are visible. */
  private createSelectedMask(): RowMask {
    const { columns: { activeMask, sourceIndex, x }, selectedSourceIndices = [] } = this.options;
    const mask = new Uint32Array(rowMaskLength(x.length));
    for (let index = 0; index < selectedSourceIndices.length; index += 1) {
      const row = sourceIndex === undefined ? selectedSourceIndices[index]! : findRow(sourceIndex, selectedSourceIndices[index]!);
      if (row >= 0 && row < x.length) mask[row >>> 5]! |= (activeMask?.[row >>> 5] ?? 0xffff_ffff) & (1 << (row & 31));
    }
    return mask;
  }

  /** Only the columns of a client view keep their values. Other arrays can have been filled again. */
  private resetColumns(previous: LineColumns): void {
    const { columns } = this.options;
    const isSameData = boundColumns.has(columns as XyColumns) && boundColumns.has(previous as XyColumns);
    if (!isSameData || columns.x !== previous.x || columns.xOrder !== previous.xOrder || columns.series !== previous.series) {
      this.rows = null;
      this.levels.clear();
      this.sorted.clear();
    } else {
      if (columns.activeMask !== previous.activeMask) this.levels.clear();
      for (const yKey of Object.keys(previous.y)) {
        if (columns.y[yKey] === previous.y[yKey]) continue;
        this.levels.delete(yKey);
        this.sorted.delete(yKey);
      }
    }
    this.resetSelection();
  }

  private resetSelection(): void {
    this.selectedLevels.clear();
    this.selectedMask = null;
  }

  private validate(): void {
    const { columns, spec } = this.options;
    for (const { id, lines } of spec.plots) {
      for (const { yKey } of lines) {
        const { length } = columns.y[yKey] ?? {};
        if (length === undefined) throw new TypeError(`Line subplot "${id}" needs the column "${yKey}".`);
        if (length !== columns.x.length) {
          throw new TypeError(`The column "${yKey}" has ${length} rows for ${columns.x.length} points.`);
        }
      }
    }
  }
}

const SCENE_KEYS = [
  'areaBaseline', 'areaOpacity', 'columns', 'connectGaps', 'focusedPlotId', 'hoverSourceIndex', 'lineWidthScale',
  'navigatorCssPx', 'opacityScale', 'selectedSourceIndices', 'spec', 'theme', 'viewport', 'visualizationMode',
] as const satisfies readonly (keyof LineSceneOptions)[];
/** `undefined` leaves other options as they are. */
const CLEARABLE_KEYS: ReadonlySet<string> = new Set(['focusedPlotId', 'hoverSourceIndex', 'navigatorCssPx']);

function getIdentity({ color, hasSeries, id: lineId, label, plotId, series, yKey }: LineEntry) {
  return { color, label, lineId, plotId, yKey, ...(hasSeries && { series }) };
}

function isAscending(x: ArrayLike<number>, from: number): boolean {
  let previous = -Infinity;
  for (let row = from; row < x.length; row += 1) {
    const value = x[row]!;
    if (!(value >= previous && Number.isFinite(value))) return false;
    previous = value;
  }
  return true;
}

/** Several rows can lie exactly at the end of the view. This is the next number after it. */
function getAfter(max: number): number {
  return max === 0 ? Number.MIN_VALUE : max + Math.abs(max) * Number.EPSILON;
}

type CanvasPoint = LineHoverValue['canvasPoint'];

function getSegmentDistance(x: number, y: number, from: CanvasPoint, to: CanvasPoint): number {
  const deltaX = to.canvasX - from.canvasX;
  const deltaY = to.canvasY - from.canvasY;
  const length = deltaX * deltaX + deltaY * deltaY;
  const share = length === 0 ? 0 : Math.min(1, Math.max(0, ((x - from.canvasX) * deltaX + (y - from.canvasY) * deltaY) / length));
  return Math.hypot(from.canvasX + share * deltaX - x, from.canvasY + share * deltaY - y);
}

function packUnitColor([red, green, blue, alpha]: readonly [number, number, number, number]): number {
  return packLineColor([red * 255, green * 255, blue * 255, alpha * 255]);
}
