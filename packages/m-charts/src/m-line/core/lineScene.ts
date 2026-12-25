import { rowMaskLength } from '../../client-data-view/core/rowMask.js';
import { boundColumns } from '../../xy-plot/core/columnCache.js';
import { createXyPointRef } from '../../xy-plot/core/pointRef.js';
import { findRow } from '../../xy-plot/core/sourceSelection.js';
import {
  axisToPixel, createXyPlotRects, pixelToAxis, rectToDevicePixels, type XyPlotRect,
} from '../../xy-plot/core/transforms.js';
import type { XyColumns, XyHoverEvent } from '../../xy-plot/core/types.js';
import { LineLevels, NO_POSITION } from './lineLevels.js';
import {
  LinePicture, POINTS_PER_COLUMN, type LineContent, type LineDashLook, type LineDashLooks, type LineLayer, type LineTransform,
} from './linePicture.js';
import {
  LinePoints, MAX_LINE_INDEX, MAX_POINTS, packLineColor, packLineStyle, type LineArea, type LineRowStyle,
} from './linePoints.js';
import {
  appendLineRows, appendLineValues, createActiveBits, createLineRows, createLineValues, createStreamedRows, findNearPosition, findPosition,
  findRowPosition, type LineRowChanges, type LineRows, type LineValues,
} from './lineRows.js';
import { createLineEntries, DEFAULT_LINE_COLORS, getColumnTitle, type LineEntry, type ResolvedLinePlotSpec } from './spec.js';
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

/** So few points are prepared for every frame. Others stay on the GPU while the view moves. */
const MAX_FRAME_POINTS = 16_000;
/** Prepared beside the view, as a share of its width, so that a pan finds it. */
const MARGIN_X = 0.3;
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
  readonly points: LinePoints;
  /** Pixels that may change, in device pixels from the top left. */
  readonly scissor: { readonly height: number; readonly width: number; readonly x: number; readonly y: number };
  readonly transform: LineTransform;
}

export interface LineFrame {
  readonly draws: readonly LineDraw[];
  /** In front of everything else. */
  readonly hoverDraws: readonly LineDraw[];
}

/** Selected rows have pictures of their own, so that a selection leaves the lines as they are. */
type LinePart = 'lines' | 'selection';
/** Depth that the selection has for itself, however many lines there are. */
const SELECTION_SLOTS = 4096;

/** Pictures of one part of a subplot. */
interface LinePictures {
  /** Whether the next one had to start again since the last one was ready. */
  isRestarted: boolean;
  /** The next one, which is not ready. */
  next: LinePicture | null;
  shown: LinePicture | null;
  /** An older one of a wider range, for zooming out again. */
  wide: LinePicture | null;
}

const NO_TRANSFORM: LineTransform = { scaleX: 1, scaleY: 1, x: 0, y: 0 };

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
  private readonly columns = new Map<string, LineValues>();
  /** What the pictures show, by part and subplot. Another object means that they are out of date. */
  private readonly contents = new Map<string, LineContent>();
  private entries: LineEntry[] | null = null;
  private frame: LineFrame | null = null;
  private heightCssPx = 0;
  private hoverDirty = true;
  private hoverDraws: readonly LineDraw[] = [];
  /** Line of the last `lookup`, since a row can belong to several lines. */
  private hoveredLine: { readonly lineId: string; readonly plotId: string; readonly sourceIndex: number } | null = null;
  private readonly hoverPoints = new LinePoints();
  private isIncomplete = false;
  private readonly levels = new Map<string, LineLevels>();
  /** Contents that only miss new rows, and the X where these begin. */
  private readonly outdated = new Map<string, { readonly content: LineContent; readonly x: number }>();
  /** Lines and backgrounds of the last frame, without those of the pictures. */
  private readonly points = new LinePoints();
  private readonly pictures = new Map<string, LinePictures>();
  private rows: LineRows | null = null;
  private readonly selectedLevels = new Map<string, LineLevels>();
  /** By the index of the line. */
  private readonly styles: LineRowStyle[] = [];
  private widthCssPx = 0;
  private widthPx = 0;
  /** Of the widths of the rows. */
  private widthRange: readonly [min: number, max: number] | null = null;

  constructor(private options: LineSceneOptions) {
    this.validate();
  }

  /** Drawn points, for diagnostics. */
  get pointCount(): number {
    return this.frame?.draws.reduce((sum, { count, kind }) => kind === 'area' ? sum : sum + count, 0) ?? 0;
  }

  get rowCount(): number {
    return this.options.columns.x.length;
  }

  /** Whether the last frame shows an older picture, or a part of the new one. */
  get isCoarse(): boolean {
    return this.isIncomplete;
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
    if (next.selectedSourceIndices !== previous.selectedSourceIndices) this.resetSelection(previous.selectedSourceIndices);
    if (next.hoverSourceIndex !== previous.hoverSourceIndex) this.hoverDirty = true;
    const isChanged = (key: (typeof SCENE_KEYS)[number]) => next[key] !== previous[key];
    if (SCENE_KEYS.some((key) => key !== 'hoverSourceIndex' && isChanged(key))) this.frame = null;
    if (SCENE_KEYS.some((key) => !VIEW_KEYS.has(key) && isChanged(key))) this.resetContents();
  }

  resize(widthCssPx: number, heightCssPx: number, widthPx: number): void {
    // The width of a line in device pixels.
    if (widthPx / widthCssPx !== this.widthPx / this.widthCssPx) this.resetContents();
    this.widthCssPx = widthCssPx;
    this.heightCssPx = heightCssPx;
    this.widthPx = widthPx;
    this.frame = null;
  }

  /** Rows were added at the end. Everything before stays as it was. */
  append(columns: LineColumns): void {
    const { columns: previous } = this.options;
    this.options = { ...this.options, columns };
    this.frame = null;
    this.hoverDirty = true;
    this.resetSelection();
    if (this.widthRange !== null && columns.width !== undefined) {
      const added = getPositiveRange(columns.width.subarray(previous.x.length));
      this.widthRange = [Math.min(this.widthRange[0], added[0]), Math.max(this.widthRange[1], added[1])];
    }
    if (columns.opacity !== undefined || columns.width !== undefined) this.styles.length = 0;
    if (this.rows === null) return;
    if (columns.activeMask !== undefined || columns.xOrder !== undefined) {
      this.resetRows();
      return;
    }
    let changes = appendLineRows(this.rows, columns, previous.x.length);
    if (changes === null) {
      changes = appendLineRows(createStreamedRows(this.rows), columns, previous.x.length)!;
      this.columns.clear();
      this.levels.clear();
    }
    const { rows } = changes;
    const hasSameLines = rows.starts.length === this.rows.starts.length &&
      this.options.spec.plots.every(({ lines }) => lines.every(({ yKey }) => getColumnTitle(columns, yKey) === getColumnTitle(previous, yKey)));
    this.rows = rows;
    for (const [yKey, column] of this.columns) {
      const values = appendLineValues(column, columns.y[yKey]!, changes);
      this.columns.set(yKey, values);
      const levels = this.levels.get(yKey);
      if (levels === undefined) continue;
      for (let range = 0; range < changes.ranges.length; range += 2) {
        const [start, end] = [changes.ranges[range]!, changes.ranges[range + 1]!];
        levels.update(values.values, rows.size, start, end, createActiveBits(values, rows.order, undefined, start, end));
      }
    }
    if (!hasSameLines) {
      this.entries = null;
      this.resetContents();
    } else if (this.contents.size + this.outdated.size > 0) this.outdateContents(this.findFirstChange(changes));
  }

  /**
   * What the viewport shows now. Preparing many lines takes several frames until `deadline` has room for all of them.
   * `isMoving` keeps on with a picture for a viewport that has changed since.
   */
  getFrame(deadline = Infinity, isMoving = false): LineFrame {
    if (this.frame === null || this.isIncomplete) this.buildFrame(deadline, isMoving);
    if (this.hoverDirty) {
      this.hoverDraws = this.buildHover();
      this.frame = { ...this.frame!, hoverDraws: this.hoverDraws };
      this.hoverDirty = false;
    }
    return this.frame!;
  }

  /** Prepares what lies beside the view. Returns false when time is up. */
  prepareMargins(deadline: number): boolean {
    for (const { area, id } of this.getAreas()) {
      for (const part of this.getParts()) {
        const key = `${part}:${id}`;
        const shown = this.pictures.get(key)?.shown;
        if (area === null || shown == null || shown.content !== this.contents.get(key) || !shown.isExactFor(area)) continue;
        if (!shown.prepare(area, MARGIN_X * (area.right - area.left), deadline)) return false;
      }
    }
    return true;
  }

  /** The GPU has lost the points, or nobody needs them any more. */
  releasePictures(): void {
    for (const key of [...this.pictures.keys()]) this.releasePicture(key);
    this.frame = null;
  }

  private releasePicture(key: string): void {
    const { next, shown, wide } = this.pictures.get(key)!;
    for (const picture of [next, shown, wide]) picture?.release();
    this.pictures.delete(key);
  }

  private getParts(): readonly LinePart[] {
    return (this.options.selectedSourceIndices?.length ?? 0) > 0 ? ['lines', 'selection'] : ['lines'];
  }

  private resetContents(): void {
    this.styles.length = 0;
    this.contents.clear();
    this.outdated.clear();
  }

  private outdateContents(x: number): void {
    for (const [key, content] of this.contents) this.outdated.set(key, { content, x: Infinity });
    for (const [key, { content, x: previousX }] of this.outdated) this.outdated.set(key, { content, x: Math.min(x, previousX) });
    this.contents.clear();
  }

  /** X of the last row that every line had before, since the next segment begins there. */
  private findFirstChange({ rows: { starts, x }, series, unchanged }: LineRowChanges): number {
    let first = Infinity;
    for (const [yKey] of this.columns) {
      const levels = this.getLevels(yKey);
      series.forEach((code, index) => {
        const last = levels.last(starts[code]!, unchanged[index]!);
        first = Math.min(first, x[last === NO_POSITION ? unchanged[index]! : last]!);
      });
    }
    return first;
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
    const { ends, order, starts, x } = this.getRows();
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
      const seriesEnd = ends[entry.series]!;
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
    const { ends, order, starts, x } = this.getRows();
    const rects = new Map(this.getPlotRects().map((rect) => [rect.id, rect]));
    const hoveredX = columns.x[row]!;
    const reach = MAX_VALUE_DISTANCE_CSS_PX * (viewport.x.max - viewport.x.min) /
      Math.max(1, (rects.get(hovered.plotId) ?? [...rects.values()][0])?.widthCssPx ?? 1);
    return this.getEntries().flatMap((entry) => {
      const rect = rects.get(entry.plotId);
      if (rect === undefined || viewport.yByPlot[entry.plotId] === undefined) return [];
      if (entry === hovered) return [this.createValue(entry, row, rect)];
      const start = starts[entry.series]!;
      const end = ends[entry.series]!;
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
    const { ends, starts, x } = this.getRows();
    const levels = this.getLevels(yKey);
    const start = starts[series]!;
    const end = ends[series]!;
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

  private getAreas(): { readonly area: LineArea | null; readonly id: string }[] {
    return this.getPlotRects().map((rect) => ({ area: this.getArea(rect), id: rect.id }));
  }

  private buildFrame(deadline: number, isMoving: boolean): void {
    const { points } = this;
    const theme = { ...DEFAULT_LINE_THEME, ...this.options.theme };
    const areas = this.getAreas();
    const draws: LineDraw[] = [];
    const isPrepared = this.countPoints(areas) > MAX_FRAME_POINTS;
    this.isIncomplete = false;
    points.reset();
    for (const { area, id } of areas) {
      if (area === null) continue;
      const scissor = { height: area.bottom - area.top, width: area.right - area.left, x: area.left, y: area.top };
      points.addMark(area.left, area.top, area.right, area.top, packUnitColor(theme.subplotBackgroundColor), packLineStyle(0, 1));
      const add = (first: number, end: number, kind: LineDraw['kind'], baselinePx = 0, opacity = 1) => {
        if (end - first > 1) draws.push({ baselinePx, count: end - first, first, kind, opacity, points, scissor, transform: NO_TRANSFORM });
      };
      add(points.count - 2, points.count, 'area', area.bottom);
      const firstLine = points.count;
      for (const part of this.getParts()) {
        const baselinePx = getBaseline(area, this.options.areaBaseline ?? 0);
        if (isPrepared) {
          const pictures = this.getPictures(part, id);
          if (!this.preparePicture(part, id, pictures, area, deadline, isMoving)) this.isIncomplete = true;
          draws.push(...this.getPictureDraws(pictures, area, baselinePx));
          continue;
        }
        const content = this.getContent(part, id);
        for (let index = content.layers.length - 1; index >= 0; index -= 1) this.addLayer(content.layers[index]!, content, area);
        if (content.layers[0]?.hasArea === true) add(firstLine, points.count, 'area', baselinePx, content.areaOpacity);
      }
      add(firstLine, points.count, 'line');
      const firstDot = points.count;
      points.addDots();
      add(firstDot, points.count, 'mark');
    }
    this.hoverDirty = true;
    this.frame = { draws, hoverDraws: this.hoverDraws };
  }

  /** Makes the points of a line for this frame alone. */
  private addLayer(layer: LineLayer, { connectGaps, order, x }: LineContent, area: LineArea): void {
    const { breaks, dotWidthPx, index, levels, seriesEnd, seriesStart, style, y } = layer;
    const visible = this.getVisibleRows(seriesStart, seriesEnd);
    // Finding the peaks of a line with few more rows takes longer than drawing them.
    const isDense = visible.end - visible.start > 2 * POINTS_PER_COLUMN * (area.right - area.left);
    const pixelColumns = isDense ? this.getPixelColumns(area, visible) : null;
    this.points.addLine({
      area, breaks, columnCount: pixelColumns?.count ?? 0, columnStarts: pixelColumns?.starts ?? null, connectGaps,
      ...this.getDashLook(layer, area), dotWidthPx, end: visible.end, index, levels, order, seriesEnd, seriesStart, start: visible.start,
      style, x, y,
    });
  }

  /** Points of all lines in the view, or some number above `MAX_FRAME_POINTS`. */
  private countPoints(areas: ReturnType<LineScene['getAreas']>): number {
    const { ends, starts } = this.getRows();
    const layerCount = (this.options.selectedSourceIndices?.length ?? 0) > 0 ? 3 : 1;
    let count = 0;
    for (const { area, id } of areas) {
      if (area === null) continue;
      const fullCount = POINTS_PER_COLUMN * (area.right - area.left);
      for (const { plotId, series } of this.getEntries()) {
        if (plotId !== id) continue;
        const start = starts[series]!;
        const end = ends[series]!;
        if (count + (end - start) * layerCount <= MAX_FRAME_POINTS) {
          count += (end - start) * layerCount;
          continue;
        }
        const visible = this.getVisibleRows(start, end);
        count += Math.min(fullCount, visible.end - visible.start) * layerCount;
        if (count > MAX_FRAME_POINTS) return count;
      }
    }
    return count;
  }

  private getPictures(part: LinePart, plotId: string): LinePictures {
    const key = `${part}:${plotId}`;
    let pictures = this.pictures.get(key);
    if (pictures === undefined) this.pictures.set(key, pictures = { isRestarted: false, next: null, shown: null, wide: null });
    return pictures;
  }

  /** Brings the pictures of a subplot closer to what the view should show. Returns false when time is up. */
  private preparePicture(part: LinePart, plotId: string, pictures: LinePictures, area: LineArea, deadline: number, isMoving: boolean): boolean {
    const key = `${part}:${plotId}`;
    // The next rows of a stream wait until the ones before are there.
    const current = pictures.next ?? pictures.shown;
    if (current !== null && current.isPreparing && current.content === this.outdated.get(key)?.content) {
      if (!current.prepare(area, 0, deadline)) return false;
      if (current === pictures.next) this.showNext(pictures);
    }
    const content = this.getContent(part, plotId);
    this.extendPictures(key, pictures, content, area);
    for (;;) {
      const { shown } = pictures;
      if (shown !== null && shown.content === content && shown.isExactFor(area)) {
        pictures.next?.release();
        pictures.next = null;
        shown.trim(area);
        return shown.prepare(area, 0, deadline);
      }
      // Views that change faster than they can be prepared still have to show something new from time to time.
      if (pictures.next !== null && !isMoving && !pictures.isRestarted && (pictures.next.content !== content || !pictures.next.isExactFor(area))) {
        pictures.next.release();
        pictures.next = null;
        pictures.isRestarted = true;
      }
      pictures.next ??= new LinePicture(content, area, this.getDashLooks(content, area));
      if (!pictures.next.prepare(area, 0, deadline)) return false;
      this.showNext(pictures);
    }
  }

  /** Pictures from before the last rows only have to prepare the part with these rows. */
  private extendPictures(key: string, { next, shown, wide }: LinePictures, content: LineContent, area: LineArea): void {
    const outdated = this.outdated.get(key);
    if (outdated === undefined) return;
    this.outdated.delete(key);
    for (const picture of [next, shown, wide]) {
      if (picture?.content === outdated.content) picture.extend(content, this.getDashLooks(content, area, picture.dashes), outdated.x);
    }
  }

  private showNext(pictures: LinePictures): void {
    const { next, shown, wide } = pictures;
    const getWidth = (picture: LinePicture | null) => {
      if (picture === null || picture.content !== next!.content) return 0;
      const [min, max] = picture.getRange();
      return max - min;
    };
    // The widest of the older ones fills the edges when someone zooms out again.
    const [kept, dropped] = getWidth(shown) > getWidth(wide) ? [shown, wide] : [wide, shown];
    dropped?.release();
    const isUseful = getWidth(kept) > getWidth(next);
    if (!isUseful) kept?.release();
    pictures.wide = isUseful ? kept : null;
    pictures.shown = next;
    pictures.next = null;
    pictures.isRestarted = false;
  }

  /** Every pixel column comes from the best picture that has it. */
  private getPictureDraws({ next, shown, wide }: LinePictures, area: LineArea, baselinePx: number): LineDraw[] {
    const draws: LineDraw[] = [];
    let missing: (readonly [start: number, end: number])[] = [[area.left, area.right]];
    for (const picture of [shown, next, wide]) {
      if (picture === null) continue;
      for (const strip of picture.strips) {
        const start = Math.round(picture.toPixel(strip.start, area));
        const end = Math.round(picture.toPixel(strip.end, area));
        // A picture that is not ready only fills in where nothing better is there.
        if (strip.pointCount === 0 && !strip.isComplete) continue;
        const rest: typeof missing = [];
        for (const [from, to] of missing) {
          const left = Math.max(from, start);
          const right = Math.min(to, end);
          if (left >= right) {
            rest.push([from, to]);
            continue;
          }
          if (from < left) rest.push([from, left]);
          if (right < to) rest.push([right, to]);
          const scissor = { height: area.bottom - area.top, width: right - left, x: left, y: area.top };
          const transform = strip.getTransform(area);
          for (const [kind, points] of [['area', strip.areas], ['line', strip.lines], ['mark', strip.marks]] as const) {
            if (points.count < 2) continue;
            draws.push({
              baselinePx, count: points.count, first: 0, kind, opacity: kind === 'area' ? picture.content.areaOpacity : 1, points, scissor, transform,
            });
          }
        }
        missing = rest;
      }
    }
    return draws;
  }

  private getContent(part: LinePart, plotId: string): LineContent {
    const key = `${part}:${plotId}`;
    let content = this.contents.get(key);
    if (content === undefined) this.contents.set(key, content = this.createContent(part, plotId));
    return content;
  }

  private createContent(part: LinePart, plotId: string): LineContent {
    const { areaBaseline = 0, areaOpacity = 0.2, columns: { width }, connectGaps = false, lineWidthScale = 1, visualizationMode } = this.options;
    const pixelRatio = this.widthPx / this.widthCssPx;
    const { ends, order, starts, x } = this.getRows();
    const entries = this.getEntries();
    const lineSlots = Math.min(entries.length, MAX_LINE_INDEX - SELECTION_SLOTS);
    const layers: LineLayer[] = [];
    const xRange: [number, number] = [Infinity, -Infinity];
    const yRange: [number, number] = [Infinity, -Infinity];
    const widthRange: [number, number] = [Infinity, 0];
    const haloPx = part === 'selection' ? 2 * SELECTION_HALO_CSS_PX * pixelRatio : 0;
    const halo = packUnitColor({ ...DEFAULT_LINE_THEME, ...this.options.theme }.selectedOverlayColor);
    let hasDots = part === 'selection';
    const createLayer = (id: number, seriesStart: number, seriesEnd: number, { dash, yKey }: LineEntry, style: LineRowStyle, own = 0): LineLayer => {
      const levels = this.getLevels(yKey);
      return {
        dash: own === 0 ? dash : 'solid', hasArea: part === 'lines' && visualizationMode === 'area', id, index: id, seriesEnd, seriesStart, style,
        dotWidthPx: Math.max(style.widthPx - own, DOT_CSS_PX * lineWidthScale * pixelRatio) + own, y: this.getColumn(yKey).values,
        // Rows that are not selected interrupt the selected part of a line.
        ...(part === 'lines' ? { levels } : { breaks: levels, levels: this.getSelectedLevels(yKey) }),
      };
    };
    entries.forEach((entry, index) => {
      if (entry.plotId !== plotId) return;
      const seriesStart = starts[entry.series]!;
      const seriesEnd = ends[entry.series]!;
      let first = seriesStart;
      let last = seriesEnd - 1;
      if (part === 'selection') {
        const levels = this.getSelectedLevels(entry.yKey);
        first = levels.first(seriesStart, seriesEnd);
        if (first === NO_POSITION) return;
        last = levels.last(seriesStart, seriesEnd);
      }
      if (first > last) return;
      const style = this.styles[index] ??= this.getStyle(entry, pixelRatio);
      if (part === 'lines') layers.push(createLayer(index + 1, seriesStart, seriesEnd, entry, style));
      else {
        layers.push(createLayer(layers.length + 1, seriesStart, seriesEnd, entry, {
          color: halo, ...(style.getWidthPx && { getWidthPx: (row: number) => style.getWidthPx!(row) + haloPx }), widthPx: style.widthPx + haloPx,
        }, haloPx), createLayer(layers.length + 2, seriesStart, seriesEnd, entry, style));
      }
      widthRange[0] = Math.min(widthRange[0], style.widthPx);
      widthRange[1] = Math.max(widthRange[1], style.widthPx);
      xRange[0] = Math.min(xRange[0], x[first]!);
      xRange[1] = Math.max(xRange[1], x[last]!);
      hasDots ||= seriesEnd - seriesStart === 1;
    });
    for (const yKey of new Set(entries.filter((entry) => entry.plotId === plotId).map(({ yKey }) => yKey))) {
      const { max, min } = this.getColumn(yKey);
      hasDots ||= this.getLevels(yKey).hasGaps;
      yRange[0] = Math.min(yRange[0], min);
      yRange[1] = Math.max(yRange[1], max);
    }
    if (width !== undefined && layers.length > 0) {
      const [narrowest, widest] = this.widthRange ??= getPositiveRange(width);
      const scale = lineWidthScale * pixelRatio;
      widthRange[0] = Math.min(widthRange[0], Math.max(1, narrowest * scale));
      widthRange[1] = Math.max(widthRange[1], Math.max(1, widest * scale));
    }
    const maxWidthPx = widthRange[1] + haloPx;
    // The selection is in front of every line. More layers than the depth has room for share a part of it.
    const [slot, slotCount, idCount] = part === 'lines' ? [0, lineSlots, entries.length]
      : [lineSlots, MAX_LINE_INDEX - lineSlots, layers.length];
    const toIndex = (id: number) => slot + (idCount > slotCount ? Math.ceil(id * slotCount / idCount) : id);
    return {
      areaBaseline, areaOpacity, connectGaps, layers: layers.map((layer) => ({ ...layer, index: toIndex(layer.id) })).reverse(), maxWidthPx,
      maxReachPx: Math.max(maxWidthPx, hasDots ? DOT_CSS_PX * lineWidthScale * pixelRatio + haloPx : 0) / 2,
      maxPoints: part === 'lines' ? MAX_POINTS : MAX_POINTS / 3, minWidthPx: widthRange[0], order, x,
      xRange: xRange[0] <= xRange[1] ? xRange : [0, 0], yRange: yRange[0] <= yRange[1] ? yRange : [0, 0],
    };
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
        baselinePx: 0, count: hoverPoints.count - first, first, kind: 'mark', opacity: 1, points: hoverPoints, transform: NO_TRANSFORM,
        scissor: { height: area.bottom - area.top, width: area.right - area.left, x: area.left, y: area.top },
      });
    }
    return draws;
  }

  /** Positions of the rows of a line inside the viewport. */
  private getVisibleRows(seriesStart: number, seriesEnd: number): VisibleRows {
    const { viewport } = this.options;
    const { x } = this.getRows();
    const start = findNearPosition(x, viewport.x.min, seriesStart, seriesEnd);
    return { end: findNearPosition(x, getAfter(viewport.x.max), start, seriesEnd), start };
  }

  /**
   * Columns start at multiples of their width in data coordinates. A line then
   * keeps its points while it moves, instead of flickering.
   */
  private getPixelColumns(area: LineArea, { end, start }: VisibleRows): PixelColumns {
    const { viewport } = this.options;
    const { x } = this.getRows();
    const step = 1 / area.xScale;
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

  /** A picture keeps the looks that it has. */
  private getDashLooks({ layers }: LineContent, area: LineArea, known?: LineDashLooks): LineDashLooks {
    return new Map(layers.filter(({ dash }) => dash !== 'solid').map((layer) => [layer.id, known?.get(layer.id) ?? this.getDashLook(layer, area)]));
  }

  /** Lines with more rows than the pattern has room for are drawn solid. */
  private getDashLook({ dash, levels, seriesEnd, seriesStart }: LineLayer, area: LineArea): LineDashLook {
    if (dash === 'solid') return { dash, dashAlongX: false };
    const visible = this.getVisibleRows(seriesStart, seriesEnd);
    const dashAlongX = visible.end - visible.start > (area.right - area.left) / 2;
    return { dash: dashAlongX && this.isBusy(levels, visible, area) ? 'solid' : dash, dashAlongX };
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
    return this.entries ??= createLineEntries(spec, columns, this.getRows().starts.length, theme?.lineColors);
  }

  private getRows(): LineRows {
    return this.rows ??= createLineRows(this.options.columns);
  }

  private getLevels(yKey: string): LineLevels {
    let levels = this.levels.get(yKey);
    if (levels === undefined) {
      const { order, size } = this.getRows();
      const column = this.getColumn(yKey);
      levels = new LineLevels(column.values, size, createActiveBits(column, order, this.options.columns.activeMask, 0, size));
      this.levels.set(yKey, levels);
    }
    return levels;
  }

  private getColumn(yKey: string): LineValues {
    let column = this.columns.get(yKey);
    if (column === undefined) this.columns.set(yKey, column = createLineValues(this.options.columns.y[yKey]!, this.getRows()));
    return column;
  }

  private getSelectedLevels(yKey: string): LineLevels {
    let levels = this.selectedLevels.get(yKey);
    if (levels === undefined) {
      levels = new LineLevels(this.getColumn(yKey).values, this.getRows().size, this.createSelectedBits(yKey));
      this.selectedLevels.set(yKey, levels);
    }
    return levels;
  }

  /** One bit per position with a selected row that is visible. Null when all of them are selected. */
  private createSelectedBits(yKey: string): Uint32Array | null {
    const { columns, selectedSourceIndices = [] } = this.options;
    const rows = this.getRows();
    const isLarge = selectedSourceIndices.length > rows.size / 16;
    const bits = new Uint32Array(rowMaskLength(isLarge ? columns.x.length : rows.size));
    const levels = this.getLevels(yKey);
    for (let index = 0; index < selectedSourceIndices.length; index += 1) {
      const own = selectedSourceIndices[index]!;
      const row = columns.sourceIndex === undefined ? own : findRow(columns.sourceIndex, own);
      if (isLarge) {
        if (row >= 0 && row < columns.x.length) bits[row >>> 5]! |= (columns.activeMask?.[row >>> 5] ?? 0xffff_ffff) & (1 << (row & 31));
        continue;
      }
      // Few rows are found faster than all of them are sorted.
      const position = findRowPosition(rows, columns, row);
      if (position !== NO_POSITION && levels.isActive(position)) bits[position >>> 5]! |= 1 << (position & 31);
    }
    return isLarge ? createActiveBits(this.getColumn(yKey), rows.order, bits, 0, rows.size) : bits;
  }

  /** Only the columns of a client view keep their values. Other arrays can have been filled again. */
  private resetColumns(previous: LineColumns): void {
    const { columns } = this.options;
    this.widthRange = null;
    const isSameData = boundColumns.has(columns as XyColumns) && boundColumns.has(previous as XyColumns);
    if (!isSameData || columns.x !== previous.x || columns.xOrder !== previous.xOrder || columns.series !== previous.series) this.resetRows();
    else {
      if (columns.activeMask !== previous.activeMask) this.levels.clear();
      for (const yKey of Object.keys(previous.y)) {
        if (columns.y[yKey] === previous.y[yKey]) continue;
        this.levels.delete(yKey);
        this.columns.delete(yKey);
      }
    }
    this.resetSelection();
  }

  private resetRows(): void {
    this.rows = null;
    this.columns.clear();
    this.levels.clear();
    this.entries = null;
    this.resetContents();
  }

  private resetSelection(previous?: Uint32Array): void {
    this.selectedLevels.clear();
    const isEmpty = (this.options.selectedSourceIndices?.length ?? 0) === 0;
    if (isEmpty && (previous === undefined || previous.length === 0)) return;
    for (const { id } of this.options.spec.plots) {
      const key = `selection:${id}`;
      this.contents.delete(key);
      this.outdated.delete(key);
      if (isEmpty && this.pictures.has(key)) this.releasePicture(key);
    }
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
/** Options that leave the lines as they are. */
const VIEW_KEYS: ReadonlySet<string> = new Set(['focusedPlotId', 'hoverSourceIndex', 'navigatorCssPx', 'selectedSourceIndices', 'viewport']);
/** `undefined` leaves other options as they are. */
const CLEARABLE_KEYS: ReadonlySet<string> = new Set(['focusedPlotId', 'hoverSourceIndex', 'navigatorCssPx']);

function getIdentity({ color, hasSeries, id: lineId, label, plotId, series, yKey }: LineEntry) {
  return { color, label, lineId, plotId, yKey, ...(hasSeries && { series }) };
}

/** Several rows can lie exactly at the end of the view. This is the next number after it. */
function getAfter(max: number): number {
  return max === 0 ? Number.MIN_VALUE : max + Math.abs(max) * Number.EPSILON;
}

function getBaseline({ bottom, top, yMax, yScale }: LineArea, baseline: number | 'bottom' | 'top'): number {
  if (baseline === 'bottom') return bottom;
  if (baseline === 'top') return top;
  // Far outside is as good as the edge, and keeps the digits of the GPU.
  return Math.min(bottom + 1024, Math.max(top - 1024, top + (yMax - baseline) * yScale));
}

/** Range of the values above 0. */
function getPositiveRange(values: Float32Array): readonly [min: number, max: number] {
  let min = Infinity;
  let max = 0;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (!(value > 0)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return max === 0 ? [Infinity, 0] : [min, max];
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
