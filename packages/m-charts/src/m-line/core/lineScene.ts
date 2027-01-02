import { getRows, getRowsCount, listRows, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, resizeRowMask, rowMaskLength } from '../../client-data-view/core/rowMask.js';
import { createSourceSelection } from '../../client-data-view/core/sourceSelection.js';
import { hasOwnSource } from '../../plot-engine/core/rowNumbers.js';
import { runInSlices, runNow, yieldToPage, type RowWork } from '../../plot-engine/core/rowWork.js';
import { boundColumns } from '../../xy-plot/core/columnCache.js';
import { createXyPointRef } from '../../xy-plot/core/pointRef.js';
import { getYRange } from '../../xy-plot/core/yAxes.js';
import { createRowStyles, type RowStyles } from '../../xy-plot/core/rowStyles.js';
import { findRow } from '../../xy-plot/core/sourceSelection.js';
import { getStyleColumnKey, getStylePainting } from '../../xy-plot/core/styleColumns.js';
import {
  axisToPixel, createXyPlotRects, rectToDevicePixels, type XyPlotRect,
} from '../../xy-plot/core/transforms.js';
import type { XyColumns, XyHoverEvent } from '../../xy-plot/core/types.js';
import { LineLevels, NO_POSITION } from './lineLevels.js';
import { LineLookup } from './lineLookup.js';
import {
  LinePicture, POINTS_PER_COLUMN, type LineContent, type LineDashLook, type LineDashLooks, type LineLayer, type LineTransform,
} from './linePicture.js';
import {
  LinePoints, MAX_LINE_INDEX, MAX_POINTS, packLineColor, packLineStyle, type LineArea, type LineRowStyle,
} from './linePoints.js';
import { countSeries, findNearPosition, findPosition, findRowPosition, type LineRowChanges, type LineValues } from './lineRows.js';
import { createLineTable, LineTable } from './lineTable.js';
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
const MAX_FRAME_POINTS = 4000;
/** At least for the first frame of a picture without an older one, and for new rows of a stream. Missing lines would be worse than one long frame. */
const FIRST_PICTURE_MS = 30;
/** Give a disjoint jump time to draw a line, even with no pixels to reuse. */
const JUMP_PICTURE_MS = 8;
/** Time per part even when the selection search used up the frame. */
const MIN_PICTURE_MS = 1;
/** Prepared beside the view, as a share of its width, so that a pan finds it. */
const MARGIN_X = 0.3;
const SELECTION_HALO_CSS_PX = 2;
const DOT_CSS_PX = 4;
/** Dots of more lines would only hide them. */
const MAX_HOVER_DOTS = 64;
/** A line that ends further away has no value at the hovered position. */
const MAX_VALUE_DISTANCE_CSS_PX = 24;

/** Nobody sees that a line shows the rows of the filter before for so long. */
const MAX_OUTDATED_MS = 50;
/** Larger tables may take longer than a frame. */
const MAX_WAITED_ROWS = 2 ** 17;
/** They still get this time before their first picture shows only some of the rows. */
const MAX_WAIT_MS = 8;

export interface LineSceneOptions extends LineLooks {
  readonly columns: LineColumns;
  readonly focusedPlotId?: string | null;
  readonly hoverSourceIndex?: number | null;
  readonly navigatorCssPx?: number;
  readonly selectedSourceIndices?: Rows;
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

/** Where a frame has a subplot. */
export interface LineView {
  readonly area: LineArea;
  /** Other scales sharing this background and the WebGL preview texture. */
  readonly otherAreas: readonly LineArea[];
  /** Color behind the lines. */
  readonly background: readonly [red: number, green: number, blue: number];
  /** The same objects as long as only the viewport changes. */
  readonly contents: readonly object[];
  readonly id: string;
}

export interface LineFrame {
  readonly draws: readonly LineDraw[];
  /** In front of everything else. */
  readonly hoverDraws: readonly LineDraw[];
  readonly views: readonly LineView[];
}

/** Selected rows have pictures of their own, so that a selection leaves the lines as they are. */
type LinePart = 'lines' | 'selection';
/** Depth that the selection has for itself, however many lines there are. */
const SELECTION_SLOTS = 4096;

interface LineEntryGroup {
  /** By series. */
  readonly entries: readonly LineEntry[];
  readonly plotId: string;
  readonly yKey: string;
}

/** Pictures of one part of a subplot. */
interface LinePictures {
  /** Zero before the first frame, -1 while a visible picture is unfinished. */
  lastReady: number;
  /** Whether the last one took more than a frame. */
  isLate: boolean;
  /** Whether the next one had to start again since the last one was ready. */
  isRestarted: boolean;
  /** The next one, which is not ready. */
  next: LinePicture | null;
  shown: LinePicture | null;
  /** An older one of a wider range, for zooming out again. */
  wide: LinePicture | null;
}

interface TableWork {
  /** Y columns that have other values since the work began. */
  readonly changedKeys: Set<string>;
  readonly columns: LineColumns;
  readonly steps: RowWork<LineTable>;
}

function getScissor({ bottom, top, left, right }: LineArea, x = left, end = right) {
  return { height: bottom - top, width: end - x, x, y: top };
}

const NO_TRANSFORM: LineTransform = { scaleX: 1, scaleY: 1, x: 0, y: 0 };

/** Consecutive lines on one scale share a picture. A later run on that scale can blend over another. */
interface LineRun {
  id: string;
  plotId: string;
  yAxisId?: string;
  start: number;
  end: number;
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
  /** One source id can occur on several lines. Share their row mask across all Y columns. */
  private selectedOccurrences: Uint32Array | undefined;
  /** What the pictures show, by part and subplot. Another object means that they are out of date. */
  private readonly contents = new Map<string, LineContent>();
  private drawShare = 1;
  private entries: LineEntry[] | null = null;
  private isStreaming = false;
  private runs: LineRun[] | null = null;
  private entryGroups: readonly LineEntryGroup[] | null = null;
  private frame: LineFrame | null = null;
  private heightCssPx = 0;
  private hoverDirty = true;
  private hoverDraws: readonly LineDraw[] = [];
  /** Line of the last `lookup`, since a row can belong to several lines. */
  private hoveredLine: { readonly lineId: string; readonly plotId: string; readonly sourceIndex: number; readonly row: number } | null = null;
  private readonly hoverPoints = new LinePoints();
  private isIncomplete = false;
  /** Of lines without pictures. */
  private lastFrame: LineFrame | null = null;
  /** Since when the frames show other rows than they should. */
  private outdatedSince: number | null = null;
  /** Contents that only miss new rows, and the X where these begin. */
  private readonly outdated = new Map<string, { readonly content: LineContent; readonly x: number }>();
  /** Lines and backgrounds of the last frame, without those of the pictures. */
  private readonly points = new LinePoints();
  private readonly pictures = new Map<string, LinePictures>();
  private readonly rowStyles = new Map<'color' | 'opacity' | 'width', RowStyles | undefined>();
  /** Draws only some of the rows. */
  private sample: LineScene | null = null;
  /** Lines with a known first and last selected row. */
  private searchedEntries = 0;
  /** One snapshot for all runs. The latest brush stays in the options while this one is drawn. */
  private selectedRows: Rows | undefined;
  private selecting = false;
  private readonly selectedLevels = new Map<string, LineLevels>();
  /** Whether there are pictures of rows that the table no longer has. */
  private hasOldRows = false;
  private seriesCount: number | null = null;
  /** By the index of the line. */
  private readonly styles: LineRowStyle[] = [];
  private table: LineTable | null = null;
  private widthCssPx = 0;
  private widthPx = 0;
  /** Of the widths of the rows. */
  private widthRange: readonly [min: number, max: number] | null = null;
  /** Reads the whole table, or a part that is missing. */
  private work: TableWork | null = null;
  /** Ends with the work. */
  private finishing: Promise<void> | null = null;

  /** `onTable` hears about a large table once all of its rows are in order. */
  constructor(private options: LineSceneOptions, private readonly onTable?: () => void) {
    this.validate();
  }

  /** Drawn points, for diagnostics. */
  get pointCount(): number {
    return this.frame?.draws.reduce((sum, { count, kind }) => kind === 'area' ? sum : sum + count, 0) ?? 0;
  }

  get columns(): LineColumns {
    return this.options.columns;
  }

  get rowCount(): number {
    return this.options.columns.x.length;
  }

  /** Whether the first picture may show only some of the rows. */
  get isLarge(): boolean {
    return this.rowCount > MAX_WAITED_ROWS;
  }

  /** Share of the points that a slow GPU draws while a view moves. Only the lines behind the others are left out. */
  setDrawShare(share: number): void {
    if (share === this.drawShare) return;
    this.drawShare = share;
    this.frame = null;
  }

  /** Whether the last frame shows an older picture, a part of the new one, or only some of the rows. */
  get isCoarse(): boolean {
    return this.isIncomplete || this.table?.isSample === true;
  }

  update(changes: Partial<LineSceneOptions>): void {
    const previous = this.options;
    const next: LineSceneOptions = { ...previous };
    for (const key of SCENE_KEYS) {
      // The list of selected rows is only written when something reads it.
      const value = key === 'selectedSourceIndices' ? getRows(changes, key) : changes[key];
      if (value !== undefined || (key in changes && CLEARABLE_KEYS.has(key))) Object.assign(next, { [key]: value });
    }
    this.options = next;
    if (next.columns !== previous.columns) this.resetColumns(previous.columns);
    if (next.spec !== previous.spec || next.theme !== previous.theme || next.columns !== previous.columns) {
      this.resetEntries();
      this.validate();
    }
    if (next.spec !== previous.spec) {
      this.resetSelection();
      this.releaseMissing();
    }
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
    if (this.rowStyles.size > 0) this.styles.length = 0;
    this.rowStyles.clear();
    if (this.widthRange !== null) {
      const added = this.getRowStyles('width')?.getPositiveRange(previous.x.length) ?? [Infinity, 0];
      this.widthRange = [Math.min(this.widthRange[0], added[0]), Math.max(this.widthRange[1], added[1])];
    }
    this.dropSample();
    if (columns.xOrder !== undefined) this.resetRows();
    const knownCount = this.table?.rows.starts.length ?? this.seriesCount;
    // Nobody has asked for the lines yet.
    if (knownCount === null) return;
    const seriesCount = this.seriesCount = Math.max(knownCount, countSeries(columns, previous.x.length));
    const hasSameLines = seriesCount === knownCount &&
      this.options.spec.plots.every(({ lines }) => lines.every(({ yKey }) => getColumnTitle(columns, yKey) === getColumnTitle(previous, yKey)));
    if (!hasSameLines) this.resetEntries();
    if (this.table === null) return;
    // While others are put in order, the new rows wait, except for those of new lines.
    if (this.table.isSample) {
      if (seriesCount !== knownCount) this.showTable(LineTable.createSample(columns, seriesCount));
      return;
    }
    const changes = this.table.append(columns);
    if (!hasSameLines) {
      this.resetContents();
      this.releaseMissing();
    } else if (this.contents.size + this.outdated.size > 0) this.outdateContents(this.findFirstChange(changes));
  }

  /**
   * What the viewport shows now. Preparing many lines takes several frames until `deadline` has room for all of them.
   * `isMoving` keeps on with a picture for a viewport that has changed since. With `isStreaming`, a picture that only
   * lacks the new rows may take longer, since these would leave a hole at the end of the lines.
   */
  getFrame(deadline = Infinity, isMoving = false, isStreaming = false): LineFrame {
    this.isStreaming = isStreaming;
    this.prepareTable(deadline);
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
    this.frame = this.lastFrame = null;
    this.sample?.releasePictures();
  }

  dispose(): void {
    this.work = null;
    this.releasePictures();
    this.dropSample();
    for (const points of [this.points, this.hoverPoints]) points.release();
  }

  private dropSample(): void {
    this.sample?.dispose();
    this.sample = null;
  }

  /** Pictures of subplots that are gone. */
  private releaseMissing(): void {
    if (!this.pictures.size) return;
    const keys = new Set(this.getRuns().flatMap(({ id, start, end }) => start === end ? [] : [`lines:${id}`, `selection:${id}`]));
    for (const key of this.pictures.keys()) if (!keys.has(key)) this.releasePicture(key);
  }

  private releasePicture(key: string): void {
    const { next, shown, wide } = this.pictures.get(key)!;
    for (const picture of [next, shown, wide]) picture?.release();
    this.pictures.delete(key);
  }

  private getParts(): readonly LinePart[] {
    return getRowsCount(this.options.selectedSourceIndices) > 0 ? ['lines', 'selection'] : ['lines'];
  }

  private resetEntries(): void {
    this.entries = null;
    this.runs = null;
    this.entryGroups = null;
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
    for (const yKey of new Set(this.getEntries().map((entry) => entry.yKey))) {
      const levels = this.getLevels(yKey);
      series.forEach((code, index) => {
        const last = levels.last(starts[code]!, unchanged[index]!);
        first = Math.min(first, x[last === NO_POSITION ? unchanged[index]! : last]!);
      });
    }
    return first;
  }

  /** Resolves when a hover no longer has to wait for the rest of the rows. Null when it does not wait. */
  waitForRows(): Promise<void> | null {
    return this.table?.isSample === true ? this.finishing : null;
  }

  /** A hover is always exact, also while the picture shows only some of the rows. */
  private completeTable(): void {
    if (this.table?.isSample !== true) return;
    this.prepareTable(Infinity);
    this.onTable?.();
  }

  /** Finds the line and row under the pointer. */
  lookup({ pointerCssX, pointerCssY, source }: {
    readonly pointerCssX: number; readonly pointerCssY: number; readonly source: LineHoverEvent['source'];
  }): LineHoverEvent | null {
    const startedAt = performance.now();
    const { connectGaps = false, viewport } = this.options;
    const rect = this.getPlotRects().find(({ heightCssPx, widthCssPx, xCssPx, yCssPx }) =>
      pointerCssX >= xCssPx && pointerCssX <= xCssPx + widthCssPx && pointerCssY >= yCssPx && pointerCssY <= yCssPx + heightCssPx);
    const yRange = rect && viewport.yByPlot[rect.id];
    if (rect === undefined || yRange === undefined) return null;
    this.completeTable();
    const { ends, order, starts, x } = this.getTable().rows;
    const lookup = new LineLookup({
      connectGaps, heightPx: rect.heightCssPx, leftPx: rect.xCssPx, pixelRatio: this.widthPx / this.widthCssPx, pointerX: pointerCssX,
      pointerY: pointerCssY, topPx: rect.yCssPx, widthPx: rect.widthCssPx, x, xEnd: getAfter(viewport.x.max), xMax: viewport.x.max,
      xMin: viewport.x.min, xStep: 1 / this.getArea(rect)!.xScale, yMax: yRange.max, yMin: yRange.min,
    });
    let hovered: LineEntry | null = null;
    for (const { entries, plotId, yKey } of this.getEntryGroups()) {
      if (plotId !== rect.id) continue;
      const levels = this.getLevels(yKey);
      const { values } = this.getColumn(yKey);
      for (const entry of entries) {
        if (entry.yAxisId !== undefined) lookup.setYRange(getYRange(viewport, plotId, entry.yAxisId)!);
        if (lookup.test(levels, values, starts[entry.series]!, ends[entry.series]!)) hovered = entry;
      }
    }
    if (hovered === null) return null;
    return this.createHover(hovered, order?.[lookup.position] ?? lookup.position, rect, source, {
      candidateCount: lookup.candidateCount, distancePx: lookup.distance, startedAt,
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
    if (entry === undefined) return null;
    // Other lines can have their nearest value in any row.
    if (this.getEntryGroups().some(({ entries, yKey }) => entries.length > 1 || !this.isRowActive(yKey, row))) this.completeTable();
    return this.createHover(entry, row, rect, 'programmatic', { candidateCount: 1, distancePx: 0, startedAt: performance.now() });
  }

  private createHover(
    entry: LineEntry, row: number, rect: XyPlotRect, source: XyHoverEvent['source'],
    { candidateCount, distancePx, startedAt }: {
      readonly candidateCount: number; readonly distancePx: number; readonly startedAt: number;
    },
  ): LineHoverEvent {
    const { columns } = this.options;
    const line = this.createValue(entry, row, rect);
    this.hoveredLine = { lineId: entry.id, plotId: entry.plotId, row, sourceIndex: line.sourceIndex };
    this.hoverDirty = true;
    return {
      candidateCount,
      canvasPoint: line.canvasPoint,
      distancePx,
      line,
      pinned: false,
      point: { ...createXyPointRef({
        columns: columns as XyColumns, fallbackId: columns.ids[row], plotId: entry.plotId,
        sourceIndex: line.sourceIndex, x: line.x, y: line.y, yKey: entry.yKey,
      }), ...(entry.yAxisId !== undefined && { yAxisId: entry.yAxisId }) },
      source,
      sourcePointIndex: row,
      values: this.getValues(row, entry),
      durationMs: performance.now() - startedAt,
    };
  }

  /** The hovered row, and the nearest row of every other line. */
  private getValues(row: number, hovered: LineEntry): LineHoverValue[] {
    const values: LineHoverValue[] = [];
    this.findValueRows(row, hovered, this.getEntryGroups(), (entry, own, rect) => {
      values.push(this.createValue(entry, own, rect));
      return true;
    });
    return values;
  }

  /** Calls `onRow` with the row of each line that is closest to the hovered one, until it returns false. */
  private findValueRows(
    row: number, hovered: LineEntry, groups: readonly LineEntryGroup[], onRow: (entry: LineEntry, row: number, rect: XyPlotRect) => boolean,
  ): void {
    const { columns, viewport } = this.options;
    const { ends, order, starts, x } = this.getTable().rows;
    const rects = new Map(this.getPlotRects().map((rect) => [rect.id, rect]));
    const hoveredX = columns.x[row]!;
    const reach = MAX_VALUE_DISTANCE_CSS_PX * (viewport.x.max - viewport.x.min) /
      Math.max(1, (rects.get(hovered.plotId) ?? [...rects.values()][0])?.widthCssPx ?? 1);
    // Rows outside of the view are not drawn.
    const xMin = Math.max(hoveredX - reach, Math.min(viewport.x.min, hoveredX));
    const xMax = Math.min(hoveredX + reach, Math.max(viewport.x.max, hoveredX));
    for (const { entries, plotId, yKey } of groups) {
      const rect = rects.get(plotId);
      if (rect === undefined || viewport.yByPlot[plotId] === undefined) continue;
      const levels = this.getLevels(yKey);
      // Lines of one table have their value in the same row.
      const isHoveredRowActive = this.isRowActive(yKey, row);
      for (const entry of entries) {
        let own = row;
        if (entry !== hovered && (entry.series !== hovered.series || !isHoveredRowActive)) {
          const start = starts[entry.series]!;
          const end = ends[entry.series]!;
          if (start === end || x[start]! > xMax || x[end - 1]! < xMin) continue;
          const middle = findNearPosition(x, hoveredX, start, end);
          const after = levels.first(middle, end);
          const before = levels.last(start, middle);
          const afterDistance = after === NO_POSITION || x[after]! > xMax ? Infinity : x[after]! - hoveredX;
          const beforeDistance = before === NO_POSITION || x[before]! < xMin ? Infinity : hoveredX - x[before]!;
          if (afterDistance === Infinity && beforeDistance === Infinity) continue;
          const position = beforeDistance < afterDistance ? before : after;
          own = order === null ? position : order[position]!;
        }
        if (!onRow(entry, own, rect)) return;
      }
    }
  }

  private createValue(entry: LineEntry, row: number, rect: XyPlotRect): LineHoverValue {
    const { columns } = this.options;
    const color = this.getRowColor(entry, row);
    const canvasPoint = this.getCanvasPoint(rect, row, entry);
    const sourceIndex = columns.sourceIndex?.[row] ?? row;
    const x = columns.x[row]!;
    const y = columns.y[entry.yKey]![row]!;
    return { ...getIdentity(entry), color, canvasPoint, sourceIndex, x, y };
  }

  private getCanvasPoint(rect: XyPlotRect, row: number, { yKey, yAxisId }: LineEntry) {
    const { columns, viewport } = this.options;
    return {
      canvasX: axisToPixel(columns.x[row]!, viewport.x, rect.xCssPx, rect.xCssPx + rect.widthCssPx),
      canvasY: axisToPixel(
        columns.y[yKey]![row]!, getYRange(viewport, rect.id, yAxisId)!, rect.yCssPx + rect.heightCssPx, rect.yCssPx,
      ),
    };
  }

  private getRowEntry(row: number, plotId: string): LineEntry | undefined {
    const { series: codes, sourceIndex } = this.options.columns;
    const candidates = this.getEntryGroups().filter((group) => group.plotId === plotId && this.isRowActive(group.yKey, row))
      .map(({ entries }) => entries[codes?.[row] ?? 0]!);
    const { hoveredLine } = this;
    return candidates.find(({ id }) => hoveredLine?.sourceIndex === (sourceIndex?.[row] ?? row) &&
      hoveredLine.plotId === plotId && hoveredLine.lineId === id) ?? candidates[0];
  }

  private isRowActive(yKey: string, row: number): boolean {
    const { activeMask, x, y } = this.options.columns;
    return (activeMask === undefined || (activeMask[row >>> 5]! >>> (row & 31) & 1) === 1) &&
      Number.isFinite(x[row]) && Number.isFinite(y[yKey]![row]);
  }

  private getPlotRects(): XyPlotRect[] {
    const { focusedPlotId, navigatorCssPx, spec } = this.options;
    return createXyPlotRects(spec, {
      focusedPlotId, heightCssPx: this.heightCssPx, navigatorCssPx: navigatorCssPx ?? 36, widthCssPx: this.widthCssPx,
    });
  }

  private getArea(rect: XyPlotRect, axisId?: string): LineArea | null {
    const { viewport } = this.options;
    const yRange = getYRange(viewport, rect.id, axisId);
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

  /** Preserve the order of the spec, including for alternating series with translucent strokes or fills. */
  private getRuns(): readonly LineRun[] {
    if (this.runs) return this.runs;
    const runs: LineRun[] = [];
    const entries = this.getEntries();
    let index = 0;
    for (const { id: plotId, primaryYAxisId } of this.options.spec.plots) {
      const inPlot = () => entries[index]?.plotId === plotId;
      // Even an empty subplot needs one run for its background.
      do {
        const start = index;
        const yAxisId = inPlot() ? entries[index]!.yAxisId : primaryYAxisId;
        while (inPlot() && entries[index]!.yAxisId === yAxisId) index++;
        runs.push({ start, end: index, id: JSON.stringify([plotId, yAxisId, runs.length]), plotId, yAxisId });
      } while (inPlot());
    }
    return this.runs = runs;
  }

  private getAreas() {
    const rects = new Map(this.getPlotRects().map((rect) => [rect.id, rect]));
    return this.getRuns().map((run) => ({ ...run, area: this.getArea(rects.get(run.plotId)!, run.yAxisId) }));
  }

  private buildFrame(deadline: number, isMoving: boolean): void {
    const { points } = this;
    const startedAt = performance.now();
    const theme = { ...DEFAULT_LINE_THEME, ...this.options.theme };
    const areas = this.getAreas();
    const draws: LineDraw[] = [];
    const split = areas.length > this.options.spec.plots.length;
    const selection: LineDraw[] = [];
    const views: LineView[] = [];
    const [red, green, blue, alpha] = theme.subplotBackgroundColor;
    const mixBackground = (value: number, channel: 0 | 1 | 2) => value * alpha + theme.backgroundColor[channel] * (1 - alpha);
    let parts = this.getParts();
    const hasHighlights = parts.length > 1;
    const isPrepared = this.countPoints(areas, hasHighlights ? 3 : 1) > MAX_FRAME_POINTS;
    const limited = isPrepared && split && deadline !== Infinity;
    // Let a moving brush finish one snapshot. Clearing or asking for an exact frame takes effect immediately.
    if (this.selectedRows !== this.options.selectedSourceIndices && (!this.selecting || !limited || !hasHighlights)) this.resetSelection();
    const isReady = isPrepared || this.readLevels(areas, 'lines', deadline);
    const hasSelection = isPrepared || !hasHighlights || (isReady && this.readLevels(areas, 'selection', deadline));
    this.isIncomplete = !isReady || !hasSelection;
    if (this.isIncomplete) {
      const { lastFrame } = this;
      const now = performance.now();
      this.outdatedSince ??= now;
      const isRecent = now - this.outdatedSince < MAX_OUTDATED_MS;
      if (!isReady || (lastFrame !== null && isRecent)) {
        // A filter can change faster than all rows are read.
        this.frame = lastFrame !== null && isRecent ? lastFrame : this.getSampleFrame();
        this.hoverDirty = true;
        return;
      }
      parts = ['lines'];
    } else this.outdatedSince = null;
    points.reset();
    this.selecting = false;
    if (isPrepared) this.preparePictures(areas, parts, startedAt, deadline, isMoving, limited);
    let contents: LineContent[] = [];
    let otherAreas: LineArea[] = [];
    for (const run of areas) {
      const { area, id, plotId } = run;
      if (area === null) continue;
      const scissor = getScissor(area);
      const add = (out: LineDraw[], first: number, end: number, kind: LineDraw['kind'], baselinePx = 0, opacity = 1) => {
        if (end - first > 1) out.push({ baselinePx, count: end - first, first, kind, opacity, points, scissor, transform: NO_TRANSFORM });
      };
      if (views.at(-1)?.id !== plotId) {
        // All scales of a subplot share one background and one scissor rectangle.
        points.addMark(area.left, area.top, area.right, area.top, packUnitColor(theme.subplotBackgroundColor), packLineStyle(0, 1));
        add(draws, points.count - 2, points.count, 'area', area.bottom);
        contents = [];
        otherAreas = [];
        views.push({ area, background: [mixBackground(red, 0), mixBackground(green, 1), mixBackground(blue, 2)], contents, id: plotId, otherAreas });
      } else otherAreas.push(area);
      if (run.start === run.end) continue;
      let firstLine = points.count;
      for (const part of parts) {
        const baselinePx = getBaseline(area, this.options.areaBaseline ?? 0);
        const out = split && part === 'selection' ? selection : draws;
        if (isPrepared) {
          const key = `${part}:${id}`;
          const pictures = this.pictures.get(key)!;
          const content = this.contents.get(key);
          if (limited && part === 'selection' && (!content || pictures.shown?.content !== content)) this.selecting = true;
          if (content) contents.push(content);
          out.push(...this.getPictureDraws(pictures, area, baselinePx));
          continue;
        }
        const content = this.getContent(part, run);
        contents.push(content);
        for (let index = content.layers.length - 1; index >= 0; index -= 1) this.addLayer(content.layers[index]!, content, area);
        if (content.layers[0]?.hasArea === true) add(draws, firstLine, points.count, 'area', baselinePx, content.areaOpacity);
        if (!split && part !== parts.at(-1)) continue;
        add(out, firstLine, points.count, 'line');
        const firstDot = points.count;
        points.addDots();
        add(out, firstDot, points.count, 'mark');
        firstLine = points.count;
      }
    }
    // Translucent highlights need every line behind them, even on a different scale.
    if (split) {
      draws.sort((a, b) => Number(b.kind === 'area') - Number(a.kind === 'area'));
      draws.push(...selection);
    }
    this.hoverDirty = true;
    this.frame = { draws, hoverDraws: this.hoverDraws, views };
    this.lastFrame = isPrepared ? null : this.frame;
    if (this.hasOldRows && !this.isIncomplete) this.releaseOldRows();
  }

  /** Nothing shows them any more, for example when few rows replace many of them. */
  private releaseOldRows(): void {
    for (const [key, { next, shown, wide }] of [...this.pictures]) {
      const contents = [this.contents.get(key), this.outdated.get(key)?.content];
      if (![next, shown, wide].some((picture) => picture !== null && contents.includes(picture.content))) this.releasePicture(key);
    }
    this.hasOldRows = false;
  }

  /** The view with only some of the rows. */
  private getSampleFrame(): LineFrame {
    const { options } = this;
    if (this.sample === null) {
      this.sample = new LineScene(options);
      this.sample.table = LineTable.createSample(options.columns, this.getSeriesCount());
    } else this.sample.update(options);
    this.sample.resize(this.widthCssPx, this.heightCssPx, this.widthPx);
    return this.sample.getFrame();
  }

  /** Finds the peaks of the lines that are drawn without pictures. Returns false when time is up. */
  private readLevels(areas: ReturnType<LineScene['getAreas']>, part: LinePart, deadline: number): boolean {
    const { ends, starts } = this.getTable().rows;
    const sizes = new Map(areas.map(({ area, plotId }) => [plotId, area]));
    return this.getEntries().every(({ plotId, series, yKey }) => {
      const area = sizes.get(plotId);
      const [start, end] = [starts[series]!, ends[series]!];
      if (area == null || !isDense({ end, start }, area)) return true;
      const visible = this.getVisibleRows(start, end);
      const levels = isDense(visible, area) && (part === 'lines' ? this.getLevels(yKey) : this.getSelectedLevels(yKey));
      return !levels || levels.prepare(visible.start, visible.end, deadline);
    });
  }

  /** Makes the points of a line for this frame alone. */
  private addLayer(layer: LineLayer, { connectGaps, order, x }: LineContent, area: LineArea): void {
    const { breaks, dotWidthPx, index, levels, seriesEnd, seriesStart, style, y } = layer;
    const visible = this.getVisibleRows(seriesStart, seriesEnd);
    const pixelColumns = isDense(visible, area) ? this.getPixelColumns(area, visible) : null;
    this.points.addLine({
      area, breaks, columnCount: pixelColumns?.count ?? 0, columnStarts: pixelColumns?.starts ?? null, connectGaps,
      ...this.getDashLook(layer, area), dotWidthPx, end: visible.end, index, levels, order, seriesEnd, seriesStart, start: visible.start,
      style, x, y,
    });
  }

  /** Points of all lines in the view, or some number above `MAX_FRAME_POINTS`. */
  private countPoints(areas: ReturnType<LineScene['getAreas']>, layerCount: number): number {
    const { ends, starts } = this.getTable().rows;
    let count = 0;
    const entries = this.getEntries();
    for (const run of areas) {
      const { area } = run;
      if (area === null) continue;
      const fullCount = POINTS_PER_COLUMN * (area.right - area.left);
      for (let index = run.start; index < run.end; index++) {
        const { series } = entries[index]!;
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

  private getPictures(part: LinePart, id: string): LinePictures {
    const key = `${part}:${id}`;
    let pictures = this.pictures.get(key);
    if (pictures === undefined) this.pictures.set(key, pictures = { lastReady: 0, isLate: false, isRestarted: false, next: null, shown: null, wide: null });
    return pictures;
  }

  /** Prepare visible scales in turn, independently of the order in which the GPU blends their colors. */
  private preparePictures(
    areas: ReturnType<LineScene['getAreas']>, parts: readonly LinePart[], startedAt: number, deadline: number, isMoving: boolean, limited: boolean,
  ): void {
    const visible = areas.filter((run) => run.area && run.start < run.end);
    // Search once for all scales, leaving time and a separate slot for the base lines.
    const searching = parts.length > 1 && !this.findSelected((startedAt + deadline) / 2);
    if (limited) deadline = Math.max(deadline, performance.now() + MIN_PICTURE_MS * parts.length);
    for (const part of parts) {
      const jobs = visible.map((run) => ({ run, pictures: this.getPictures(part, run.id) }));
      if (searching && part === 'selection') break;
      // Abandoned strips lose their priority before scheduling. Even when all the
      // strips were abandoned, we can start drawing the new view in this frame.
      if (limited) {
        for (const { pictures, run } of jobs) {
          if (pictures.lastReady >= 0) continue;
          const { next, shown } = pictures;
          if (next) {
            // Finish a zoom only while its strips still reach the view.
            if (next.overlaps(run.area!)) continue;
            next.release();
            pictures.next = null;
          } else {
            shown!.trim(run.area!, true);
            if (shown!.isPreparing) continue;
          }
          pictures.lastReady = startedAt;
        }
        jobs.sort((a, b) => a.pictures.lastReady - b.pictures.lastReady);
      }
      // One unfinished strip per part and subplot. A changing brush cannot take
      // the slot that the base lines need after the next jump.
      let until = part === 'lines' && parts.length > 1 && !searching ? (performance.now() + deadline) / 2
        // New rows can have taken the time of the selection.
        : this.isStreaming && part !== 'lines' ? Math.max(deadline, performance.now() + (deadline - startedAt) / 2) : deadline;
      let left = jobs.length;
      const pending = new Set<string>();
      for (const { run, pictures } of jobs) {
        if (pending.has(run.plotId)) continue;
        const now = performance.now();
        // With no visible strips, let the base lines start even if the frame ran out of time.
        const { shown, next } = pictures;
        const first = part === 'lines' && !next && (!shown || (limited && !shown.overlaps(run.area!)));
        const key = `${part}:${run.id}`;
        const lacksRows = this.isStreaming && !next && shown?.isExactFor(run.area!) &&
          shown.content === (this.contents.get(key) ?? this.outdated.get(key)?.content);
        const end = first || lacksRows ? Math.max(until, startedAt + (shown && !lacksRows ? JUMP_PICTURE_MS : FIRST_PICTURE_MS)) : until;
        const turns = Math.min(left, this.options.spec.plots.length);
        left--;
        const ready = this.preparePicture(part, run, pictures, run.area!, now + (end - now) / turns, isMoving, limited);
        // The other scales keep their time when the new rows took more than their share.
        if (lacksRows) until += Math.max(0, performance.now() - now - Math.max(0, until - now) / turns);
        pictures.lastReady = ready ? now : -1;
        if (!ready) {
          this.isIncomplete = true;
          pending.add(run.plotId);
        }
      }
    }
    this.isIncomplete ||= searching || this.selectedRows !== this.options.selectedSourceIndices;
  }

  /** Returns false when a picture needs to keep its preparation slot for the next frame. */
  private preparePicture(
    part: LinePart, run: LineRun, pictures: LinePictures, area: LineArea, deadline: number, isMoving: boolean, limited: boolean,
  ): boolean {
    const key = `${part}:${run.id}`;
    // The next rows of a stream wait until the ones before are there.
    const current = pictures.next ?? pictures.shown;
    if (current?.isPreparing && current.content === this.outdated.get(key)?.content) {
      if (!current.prepare(area, 0, deadline)) return false;
      if (current === pictures.next) this.showNext(pictures);
    }
    const content = this.getContent(part, run);
    this.extendPictures(key, pictures, content, area);
    const finishStarted = isMoving || limited;
    const outdated = (picture: LinePicture) => picture.content !== content || !picture.isExactFor(area);
    for (;;) {
      const { shown } = pictures;
      if (shown !== null && !outdated(shown)) {
        pictures.next?.release();
        pictures.next = null;
        const ready = shown.prepare(area, 0, deadline, limited && pictures.lastReady < 0);
        shown.trim(area);
        if (ready) return true;
        // Between strips the view still needs another frame, but the slot is free.
        this.isIncomplete = true;
        return !shown.isPreparing;
      }
      // Views that change faster than they can be prepared still have to show something new from time to time.
      if (pictures.next !== null && !finishStarted && !pictures.isRestarted && outdated(pictures.next)) {
        pictures.next.release();
        pictures.next = null;
        pictures.isRestarted = true;
      }
      const isNew = pictures.next === null;
      // The old picture only fills gaps now. Keep its complete strips but free its coverage grid.
      if (isNew && limited) shown?.release(true);
      const next = pictures.next ??= new LinePicture(content, area, this.getDashLooks(content, area));
      // Following a view that gets wider and wider could take forever, so a picture only covers the one that it was made for.
      const isReady = finishStarted && !isNew ? next.prepare(next.area, 0, deadline) : next.prepare(area, isMoving ? this.getRoom(pictures, area) : 0, deadline);
      if (!isReady) {
        pictures.isLate = true;
        return false;
      }
      pictures.isLate = !isNew;
      this.showNext(pictures);
      // A linked selection or zoom can change every frame. Give the other scales a turn first.
      if (limited && !isNew && outdated(next)) {
        this.isIncomplete = true;
        return true;
      }
    }
  }

  /** What a view that gets wider shows at its edges while the next picture is on its way, unless an older one reaches further. */
  private getRoom({ isLate, shown, wide }: LinePictures, { left, right, xScale }: LineArea): number {
    const roomPx = MARGIN_X * (right - left);
    const isWide = [shown, wide].some((picture) => picture !== null && picture.getWidth() * xScale > right - left + 2 * roomPx);
    return isLate && !isWide ? roomPx : 0;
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
    // A cached picture never resumes work on an unfinished margin. Do not retain its grid.
    const getWidth = (picture: LinePicture | null) => picture?.content === next!.content && !picture!.isPreparing ? picture!.getWidth() : 0;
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
        const start = picture.toPixel(strip.start, area);
        const end = picture.toPixel(strip.end, area);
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
          const scissor = getScissor(area, left, right);
          const transform = strip.getTransform(area);
          for (const [kind, list] of [['area', 'areas'], ['line', 'lines'], ['mark', 'marks']] as const) {
            const chunks = strip.chunks.map((chunk) => chunk[list]);
            const [blended, solid]: [LineDraw[], LineDraw[]] = [[], []];
            let wanted = Math.max(2, Math.ceil(chunks.reduce((sum, { count }) => sum + count, 0) * this.drawShare));
            for (const points of chunks) {
              const add = (list: LineDraw[], first: number, count: number) => {
                if (count < 2) return;
                list.push({ baselinePx, count, first, kind, opacity: kind === 'area' ? picture.content.areaOpacity : 1, points, scissor, transform });
              };
              const count = Math.min(wanted, points.count);
              const solidCount = Math.min(count, points.solidCount);
              const solidStart = points.count - points.solidCount;
              wanted -= count;
              add(solid, solidStart, solidCount);
              add(blended, solidStart - (count - solidCount), count - solidCount);
            }
            // Blending needs the lines behind first.
            draws.push(...blended.reverse(), ...solid);
          }
        }
        missing = rest;
      }
    }
    return draws;
  }

  private getContent(part: LinePart, run: LineRun): LineContent {
    const key = `${part}:${run.id}`;
    let content = this.contents.get(key);
    if (content === undefined) this.contents.set(key, content = this.createContent(part, run));
    return content;
  }

  private createContent(part: LinePart, run: LineRun): LineContent {
    const { areaBaseline = 0, areaOpacity = 0.2, connectGaps = false, lineWidthScale = 1, visualizationMode } = this.options;
    const pixelRatio = this.widthPx / this.widthCssPx;
    const { ends, order, starts, x } = this.getTable().rows;
    const entries = this.getEntries();
    const lineSlots = Math.min(entries.length, MAX_LINE_INDEX - SELECTION_SLOTS);
    // Separate pictures in the same subplot still draw into one depth buffer.
    const sharedDepth = part === 'selection' && this.options.spec.plots.some((plot) => (plot.yAxes?.length ?? 0) > 1);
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
    const keys = new Set<string>();
    for (let index = run.start; index < run.end; index++) {
      const entry = entries[index]!;
      keys.add(entry.yKey);
      const seriesStart = starts[entry.series]!;
      const seriesEnd = ends[entry.series]!;
      let first = seriesStart;
      let last = seriesEnd - 1;
      if (part === 'selection') {
        const levels = this.getSelectedLevels(entry.yKey);
        first = levels.first(seriesStart, seriesEnd);
        if (first === NO_POSITION) continue;
        last = levels.last(seriesStart, seriesEnd);
      }
      if (first > last) continue;
      const style = this.styles[index] ??= this.getStyle(entry, pixelRatio);
      if (part === 'lines') layers.push(createLayer(index + 1, seriesStart, seriesEnd, entry, style));
      else {
        const offset = sharedDepth ? index * 2 : layers.length;
        layers.push(createLayer(offset + 1, seriesStart, seriesEnd, entry, {
          color: halo, widthPx: style.widthPx + haloPx, ...(style.readRows && {
            readRows: (rows, colors, widths) => {
              style.readRows!(rows, colors, widths);
              colors.fill(halo, 0, rows.length);
              for (let index = 0; index < rows.length; index += 1) widths[index]! += haloPx;
            },
          }),
        }, haloPx), createLayer(offset + 2, seriesStart, seriesEnd, entry, style));
      }
      widthRange[0] = Math.min(widthRange[0], style.widthPx);
      widthRange[1] = Math.max(widthRange[1], style.widthPx);
      xRange[0] = Math.min(xRange[0], x[first]!);
      xRange[1] = Math.max(xRange[1], x[last]!);
      hasDots ||= seriesEnd - seriesStart === 1;
    }
    for (const yKey of keys) {
      const { max, min } = this.getColumn(yKey);
      hasDots ||= this.getLevels(yKey).hasGaps;
      yRange[0] = Math.min(yRange[0], min);
      yRange[1] = Math.max(yRange[1], max);
    }
    const widths = layers.length > 0 ? this.getRowStyles('width') : undefined;
    if (widths !== undefined) {
      const [narrowest, widest] = this.widthRange ??= widths.getPositiveRange();
      const scale = lineWidthScale * pixelRatio;
      widthRange[0] = Math.min(widthRange[0], Math.max(1, narrowest * scale));
      widthRange[1] = Math.max(widthRange[1], Math.max(1, widest * scale));
    }
    const maxWidthPx = widthRange[1] + haloPx;
    // The selection is in front of every line. More layers than the depth has room for share a part of it.
    const [slot, slotCount, idCount] = part === 'lines' ? [0, lineSlots, entries.length]
      : [lineSlots, MAX_LINE_INDEX - lineSlots, sharedDepth ? 2 * entries.length : layers.length];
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
    // Keep the guide on the occurrence under the pointer when several series share this id.
    const hit = this.hoveredLine;
    const row = columns.sourceIndex === undefined ? hoverSourceIndex :
      hit && columns.sourceIndex[hit.row] === hoverSourceIndex ? hit.row : findRow(columns.sourceIndex, hoverSourceIndex);
    const x = columns.x[row];
    if (x === undefined || !(x >= viewport.x.min && x <= viewport.x.max)) return [];
    const theme = { ...DEFAULT_LINE_THEME, ...this.options.theme };
    const pixelRatio = this.widthPx / this.widthCssPx;
    const rects = this.getPlotRects();
    const hovered = (this.hoveredLine === null ? undefined : this.getRowEntry(row, this.hoveredLine.plotId)) ??
      rects.map(({ id }) => this.getRowEntry(row, id)).find((entry) => entry !== undefined);
    if (hovered === undefined) return [];
    const values = this.getHoverDots(row, hovered);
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
      for (const { canvasPoint: { canvasX, canvasY }, color, lineId, plotId } of values) {
        if (plotId !== rect.id) continue;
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
        scissor: getScissor(area),
      });
    }
    return draws;
  }

  /** The values of every line, or only of the hovered ones when there are too many. */
  private getHoverDots(row: number, hovered: LineEntry): LineHoverValue[] {
    const values: LineHoverValue[] = [];
    this.findValueRows(row, hovered, this.getEntryGroups(), (entry, own, rect) => {
      values.push(this.createValue(entry, own, rect));
      return values.length <= MAX_HOVER_DOTS;
    });
    if (values.length <= MAX_HOVER_DOTS) return values;
    values.length = 0;
    const isHovered = ({ hasSeries, id, series }: LineEntry) => id === hovered.id || (hasSeries && series === hovered.series);
    const groups = this.getEntryGroups().map((group) => ({ ...group, entries: group.entries.filter(isHovered) }));
    this.findValueRows(row, hovered, groups, (entry, own, rect) => values.push(this.createValue(entry, own, rect)) > 0);
    return values;
  }

  /** Positions of the rows of a line inside the viewport. */
  private getVisibleRows(seriesStart: number, seriesEnd: number): VisibleRows {
    const { viewport } = this.options;
    const { x } = this.getTable().rows;
    const start = findNearPosition(x, viewport.x.min, seriesStart, seriesEnd);
    return { end: findNearPosition(x, getAfter(viewport.x.max), start, seriesEnd), start };
  }

  /**
   * Columns start at multiples of their width in data coordinates. A line then
   * keeps its points while it moves, instead of flickering.
   */
  private getPixelColumns(area: LineArea, { end, start }: VisibleRows): PixelColumns {
    const { viewport } = this.options;
    const { x } = this.getTable().rows;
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
    const { x } = this.getTable().rows;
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
    const { lineWidthScale = 1, opacityScale = 1 } = this.options;
    const scale = lineWidthScale * pixelRatio;
    // Thinner lines would fade away.
    const toWidthPx = (value: number) => Math.max(1, value * scale);
    const lineOpacity = entry.opacity * opacityScale;
    const color = packLineColor(entry.color, lineOpacity);
    const widthPx = toWidthPx(entry.width);
    const channels = this.getColorChannels();
    const [ownColors, opacities, ownWidths] = [channels === undefined ? this.getRowStyles('color') : undefined, this.getRowStyles('opacity'), this.getRowStyles('width')];
    const hasRowColors = channels !== undefined || ownColors !== undefined || opacities !== undefined;
    if (!hasRowColors && ownWidths === undefined) return { color, widthPx };
    let numbers = new Float32Array(0);
    return {
      color, hasRowColors, widthPx,
      readRows(rows, colors, widths) {
        const count = rows.length;
        if (numbers.length < count) numbers = new Float32Array(count);
        if (ownWidths === undefined) widths.fill(widthPx, 0, count);
        else {
          ownWidths.readNumbers(rows, widths.subarray(0, count));
          for (let index = 0; index < count; index += 1) widths[index] = widths[index]! > 0 ? toWidthPx(widths[index]!) : widthPx;
        }
        if (!hasRowColors) {
          colors.fill(color, 0, count);
          return;
        }
        if (opacities === undefined) numbers.fill(1, 0, count);
        else opacities.readNumbers(rows, numbers.subarray(0, count));
        if (ownColors !== undefined) ownColors.readColors(rows, colors.subarray(0, count));
        else if (channels === undefined) colors.fill(0, 0, count);
        else for (let index = 0; index < count; index += 1) colors[index] = readChannels(channels, rows[index]!);
        for (let index = 0; index < count; index += 1) colors[index] = packRowColor(colors[index]!, entry.color, lineOpacity * numbers[index]!);
      },
    };
  }

  private getRowStyles(key: 'color' | 'opacity' | 'width'): RowStyles | undefined {
    if (!this.rowStyles.has(key)) this.rowStyles.set(key, createRowStyles(this.options.columns, key));
    return this.rowStyles.get(key);
  }

  /** Four bytes for each row, or undefined when the colors are packed. */
  private getColorChannels(): Uint8Array | undefined {
    const { columns } = this.options;
    if (getStyleColumnKey(columns, 'color') === undefined || getStylePainting(columns, 'color') !== undefined) return undefined;
    if (columns.color instanceof Uint8Array) return columns.color;
    if (columns.colorFormat === 'rgba8') throw new TypeError('Uint32 color columns must use the rgba32 format.');
    return undefined;
  }

  private getRowColor(entry: LineEntry, row: number): LineColor {
    const channels = this.getColorChannels();
    const color = channels === undefined ? this.getRowStyles('color')?.getColor(row) ?? 0 : readChannels(channels, row);
    // A row without a color of its own has the color of its line.
    return (color & 255) === 0 ? entry.color : [color >>> 24, color >>> 16 & 255, color >>> 8 & 255, color & 255];
  }

  private getEntries(): LineEntry[] {
    const { columns, spec, theme } = this.options;
    return this.entries ??= createLineEntries(spec, columns, this.getSeriesCount(), theme?.lineColors);
  }

  /** The lines by the column that they show, with one entry for each series. */
  private getEntryGroups(): readonly LineEntryGroup[] {
    if (this.entryGroups !== null) return this.entryGroups;
    const entries = this.getEntries();
    const size = this.options.columns.series === undefined ? 1 : this.getSeriesCount();
    return this.entryGroups = Array.from({ length: entries.length / size }, (_, group) => {
      const own = entries.slice(group * size, (group + 1) * size);
      return { entries: own, plotId: own[0]!.plotId, yKey: own[0]!.yKey };
    });
  }

  /** Whoever asks before the first frame waits for all rows. */
  private getTable(): LineTable {
    if (this.table === null) this.prepareTable(Infinity);
    return this.table!;
  }

  private getLevels(yKey: string): LineLevels {
    return this.getTable().getLevels(yKey);
  }

  private getColumn(yKey: string): LineValues {
    return this.getTable().getColumn(yKey);
  }

  private getSeriesCount(): number {
    return this.table?.rows.starts.length ?? (this.seriesCount ??= countSeries(this.options.columns));
  }

  /** Puts the rows in order. With many of them, some have to do until all are ready. */
  private prepareTable(deadline: number): void {
    const { columns, spec } = this.options;
    const yKeys = new Set(spec.plots.flatMap(({ lines }) => lines.map(({ yKey }) => yKey)));
    if (this.work === null) {
      const { table } = this;
      // Without work, some of the rows are all that this scene ever shows.
      if (table !== null && (table.isSample || [...yKeys].every((yKey) => table.has(yKey)))) return;
      this.work = { changedKeys: new Set(), columns, steps: createLineTable(columns, this.getSeriesCount(), yKeys, table) };
    }
    const { work } = this;
    if (deadline === Infinity || !this.isLarge) {
      this.adoptTable(work, runNow(work.steps));
      return;
    }
    if (this.table?.isSample === true) return;
    const waitsUntil = performance.now() + MAX_WAIT_MS;
    do {
      const step = work.steps.next();
      if (step.done) {
        this.adoptTable(work, step.value);
        return;
      }
    } while (performance.now() < waitsUntil);
    this.showTable(LineTable.createSample(columns, this.getSeriesCount()));
    this.finishing = this.finishTable(work);
  }

  private async finishTable(work: TableWork): Promise<void> {
    await yieldToPage();
    const table = await runInSlices(work.steps, () => this.work === work);
    if (table === null || this.work !== work) return;
    this.adoptTable(work, table);
    this.onTable?.();
  }

  /** The columns may have changed since the work began. */
  private adoptTable({ changedKeys, columns: before }: TableWork, table: LineTable): void {
    const { columns } = this.options;
    this.work = null;
    const isLonger = columns.x.length > before.x.length;
    table.update(before, changedKeys, false);
    if (isLonger) table.append(columns);
    table.update(columns, [], isLonger || columns.activeMask !== before.activeMask);
    this.showTable(table);
  }

  private showTable(table: LineTable): void {
    this.table = table;
    this.frame = null;
    this.hoverDirty = true;
    this.resetEntries();
    this.resetContents();
    this.resetSelection();
  }

  private getSelectedLevels(yKey: string): LineLevels {
    let levels = this.selectedLevels.get(yKey);
    if (levels === undefined) this.selectedLevels.set(yKey, levels = this.createSelectedLevels(yKey));
    return levels;
  }

  /** Finds the first and the last selected row of every line. Returns false when time is up. */
  private findSelected(deadline: number): boolean {
    const { ends, starts } = this.getTable().rows;
    const entries = this.getEntries();
    for (; this.searchedEntries < entries.length; this.searchedEntries += 1) {
      const { series, yKey } = entries[this.searchedEntries]!;
      if (!this.getSelectedLevels(yKey).prepareEnds(starts[series]!, ends[series]!, deadline)) return false;
    }
    return true;
  }

  /** Finds the selected rows that are visible. */
  private createSelectedLevels(yKey: string): LineLevels {
    const { columns } = this.options;
    const selected = this.selectedRows!;
    const { activeMask, sourceIndex, x } = columns;
    const table = this.getTable();
    const { rows } = table;
    const isLarge = getRowsCount(selected) > rows.size / 16;
    if (sourceIndex && !hasOwnSource(columns)) {
      if (!this.selectedOccurrences) {
        const ids = createSourceSelection(listRows(selected), x.length);
        const mask = new Uint32Array(rowMaskLength(x.length));
        for (let row = 0; row < x.length; row++) {
          if (ids.has(sourceIndex[row]!)) mask[row >>> 5]! |= 1 << (row & 31);
        }
        this.selectedOccurrences = activeMask ? combineRowMasks(mask, activeMask, 'intersect') : mask;
      }
      return table.createLevels(yKey, this.selectedOccurrences);
    }
    if (isLarge && selected instanceof RowList) {
      const mask = resizeRowMask(selected.mask, x.length);
      return table.createLevels(yKey, activeMask === undefined ? mask : combineRowMasks(mask, activeMask, 'intersect'));
    }
    const bits = new Uint32Array(rowMaskLength(isLarge ? x.length : rows.size));
    const levels = this.getLevels(yKey);
    for (const row of listRows(selected)) {
      if (isLarge) {
        if (row >= 0 && row < x.length) bits[row >>> 5]! |= (activeMask === undefined ? -1 : activeMask[row >>> 5]!) & (1 << (row & 31));
        continue;
      }
      // Few rows are found faster than all of them are sorted.
      const position = findRowPosition(rows, columns, row);
      if (position !== NO_POSITION && levels.isActive(position)) bits[position >>> 5]! |= 1 << (position & 31);
    }
    return isLarge ? table.createLevels(yKey, bits) : new LineLevels(this.getColumn(yKey).values, rows.size, bits);
  }

  /** Only the columns of a client view keep their values. Other arrays can have been filled again. */
  private resetColumns(previous: LineColumns): void {
    const { columns } = this.options;
    this.rowStyles.clear();
    this.widthRange = null;
    const isSameData = boundColumns.has(columns as XyColumns) && boundColumns.has(previous as XyColumns);
    if (!isSameData || columns.x !== previous.x || columns.xOrder !== previous.xOrder || columns.series !== previous.series) this.resetRows();
    else {
      const changedKeys = Object.keys(previous.y).filter((yKey) => columns.y[yKey] !== previous.y[yKey]);
      for (const yKey of changedKeys) this.work?.changedKeys.add(yKey);
      this.table?.update(columns, changedKeys, columns.activeMask !== previous.activeMask);
    }
    this.resetSelection();
  }

  private resetRows(): void {
    this.dropSample();
    this.hasOldRows = this.pictures.size > 0;
    this.seriesCount = null;
    this.table = null;
    this.work = null;
    this.resetEntries();
    this.resetContents();
  }

  private resetSelection(): void {
    this.selecting = false;
    this.selectedRows = this.options.selectedSourceIndices;
    this.searchedEntries = 0;
    this.selectedOccurrences = undefined;
    this.selectedLevels.clear();
    for (const cache of [this.contents, this.outdated]) {
      for (const key of cache.keys()) if (key.startsWith('selection:')) cache.delete(key);
    }
    if (!getRowsCount(this.selectedRows)) {
      for (const key of this.pictures.keys()) if (key.startsWith('selection:')) this.releasePicture(key);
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

/** Finding the peaks of a line with few more rows takes longer than drawing them. */
const isDense = ({ end, start }: VisibleRows, { left, right }: LineArea) => end - start > 2 * POINTS_PER_COLUMN * (right - left);

function getIdentity({ color, hasSeries, id: lineId, label, plotId, series, yKey, yAxisId }: LineEntry) {
  return { color, label, lineId, plotId, yKey, ...(hasSeries && { series }), ...(yAxisId !== undefined && { yAxisId }) };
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

/** The color of a row as in 0xRRGGBBAA. */
function readChannels(channels: Uint8Array, row: number): number {
  const at = row * 4;
  return (channels[at]! << 24 | channels[at + 1]! << 16 | channels[at + 2]! << 8 | channels[at + 3]!) >>> 0;
}

/** RGBA bytes in the order of the GPU. A row without a color of its own has the color of its line. */
function packRowColor(color: number, lineColor: LineColor, opacity: number): number {
  if ((color & 255) === 0) return packLineColor(lineColor, opacity);
  const alpha = Math.round(Math.min(255, Math.max(0, (color & 255) * opacity)));
  return (color >>> 24 | color >>> 8 & 0xff00 | (color & 0xff00) << 8 | alpha << 24) >>> 0;
}

function packUnitColor([red, green, blue, alpha]: readonly [number, number, number, number]): number {
  return packLineColor([red * 255, green * 255, blue * 255, alpha * 255]);
}
