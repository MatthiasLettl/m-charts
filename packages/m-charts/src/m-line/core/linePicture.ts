import { PEAK_ROWS } from '../../plot-engine/core/rowKernels.js';
import { getCoverWeight, LineCover } from './lineCover.js';
import { NO_POSITION, type LineLevels } from './lineLevels.js';
import { LinePoints, type LineArea, type LineRowStyle, type LineRun } from './linePoints.js';
import { findNearPosition, findPosition } from './lineRows.js';
import { THIN_LINE_PX } from './shaders.js';
import type { LineDash } from './types.js';

/** First, smallest, largest and last value of a pixel column. */
export const POINTS_PER_COLUMN = 4;
/** Rows of a group that are read one by one. The index takes over for more. */
const MAX_SCANNED_ROWS = 48;
/** With this many groups of the index, two more make hardly a difference. */
const MIN_INDEXED_GROUPS = 16;
/** The smallest part of a picture that is worth a draw call. */
const MIN_STRIP_PX = 128;
/** Room above and below the view for moving it, as a share of its height. */
const MARGIN_Y = 0.25;
/** Scales that move no point further than this are the same. */
const SAME_SCALE_PX = 0.05;
/** Pixels per column once a strip has this share of its points. The lines in front stay exact, and most others are hidden. */
const COLUMN_STEPS = [[0.5, 1], [0.75, 4], [0.9, 16], [1, 64], [Infinity, 256]] as const;
/** The last lines of a full picture hide nothing any more when all of them together have at most this share of its points. */
const MAX_REST = 0.25;

/** A line, its selected part, or the halo around that. */
export interface LineLayer {
  /** Rows that interrupt the line even with `connectGaps`, unless the line contains them. */
  readonly breaks?: LineLevels | undefined;
  /** Pattern of the line, unless the picture finds no room for it. */
  readonly dash: LineDash;
  readonly dotWidthPx: number;
  readonly hasArea: boolean;
  /** Stays the same when rows are added. */
  readonly id: number;
  /** Layers with a higher index are in front. */
  readonly index: number;
  readonly levels: LineLevels;
  readonly seriesEnd: number;
  readonly seriesStart: number;
  readonly style: LineRowStyle;
  /** Values by position. */
  readonly y: ArrayLike<number>;
}

/** How a layer that is not solid looks in one picture. */
export interface LineDashLook {
  readonly dash: LineDash;
  /** The pattern follows X instead of the length of the line. */
  readonly dashAlongX: boolean;
}
/** By the ID of the layer. */
export type LineDashLooks = ReadonlyMap<number, LineDashLook>;
const SOLID: LineDashLook = { dash: 'solid', dashAlongX: false };

/** Everything that a picture of one subplot shows, whatever its viewport is. */
export interface LineContent {
  /** Y value, or an edge of the view. */
  readonly areaBaseline: number | 'bottom' | 'top';
  readonly areaOpacity: number;
  readonly connectGaps: boolean;
  /** The first one is in front. */
  readonly layers: readonly LineLayer[];
  /** Points of an image. More lines get wider pixel columns. */
  readonly maxPoints: number;
  /** How far marks reach beside their row. */
  readonly maxReachPx: number;
  readonly maxWidthPx: number;
  readonly minWidthPx: number;
  readonly order: Uint32Array | null;
  readonly x: ArrayLike<number>;
  /** Range of all rows, where a picture can end. */
  readonly xRange: readonly [min: number, max: number];
  readonly yRange: readonly [min: number, max: number];
}

/** What moves the points of a strip to the canvas. */
export interface LineTransform {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly x: number;
  readonly y: number;
}

/**
 * A view of a subplot that is prepared once, and then moved and scaled by the
 * GPU. It grows in strips to the left and right, so moving it only prepares what
 * is new. Rows that other lines hide are left out.
 */
export class LinePicture {
  /** Side by side, in their order. */
  readonly strips: LineStrip[] = [];
  /** First and last column with rows. */
  private dataEnd = 0;
  private dataStart = 0;
  /** Data X of the left edge of column 0. */
  private readonly origin: number;
  /** New columns for a place that shows older rows until these are complete. */
  private replacement: LineStrip | null = null;
  /** First and last visible pixel from the top of the view that it was made for. */
  private readonly windowBottom: number;
  private readonly windowTop: number;

  constructor(public content: LineContent, readonly area: LineArea, public dashes: LineDashLooks) {
    const { bottom, top, xMin, xScale, yMax, yScale } = area;
    // Columns start at multiples of their width in data coordinates. A line then
    // has the same points in every view of this scale, instead of flickering.
    const step = 1 / xScale;
    this.origin = Math.floor(xMin / step) * step;
    this.setDataRange();
    const reach = content.maxReachPx + 1;
    const height = bottom - top;
    const [yLow, yHigh] = this.getYRange();
    this.windowBottom = Math.min(height * (1 + MARGIN_Y), Math.max(height, (yMax - yLow) * yScale + reach));
    this.windowTop = Math.max(-height * MARGIN_Y, Math.min(0, (yMax - yHigh) * yScale - reach));
  }

  /** There are new rows, and nothing changes to the left of `x`. */
  extend(content: LineContent, dashes: LineDashLooks, x: number): void {
    this.content = content;
    this.dashes = dashes;
    this.setDataRange();
    const column = Math.floor((x - this.origin) * this.area.xScale - content.maxReachPx) - 1;
    for (const strip of this.strips) strip.validEnd = Math.min(strip.validEnd, column);
    if (this.replacement !== null) this.replacement.validEnd = Math.min(this.replacement.validEnd, column);
  }

  /** Whether a strip is not ready. */
  get isPreparing(): boolean {
    return this.replacement !== null || this.strips.some((strip) => !strip.isComplete);
  }

  /** Whether the picture shows every pixel of an area as it should be, once its strips are complete. */
  isExactFor({ bottom, left, right, top, xScale, yMax, yScale }: LineArea): boolean {
    const { area, content: { maxReachPx } } = this;
    const [yLow, yHigh] = this.getYRange();
    if (Math.abs(area.xScale / xScale - 1) * (right - left) > SAME_SCALE_PX ||
      Math.abs(area.yScale / yScale - 1) * (bottom - top) > SAME_SCALE_PX) return false;
    // How far the picture has moved down since it was made.
    const offset = (yMax - area.yMax) * yScale;
    const first = Math.max(0, (yMax - yHigh) * yScale - maxReachPx);
    const last = Math.min(bottom - top, (yMax - yLow) * yScale + maxReachPx);
    return first >= last || (offset + this.windowTop <= first + SAME_SCALE_PX && offset + this.windowBottom >= last - SAME_SCALE_PX);
  }

  /** Prepares an area with room on both sides. Returns false if work remains for a later frame. */
  prepare(area: LineArea, roomPx: number, deadline: number, yieldBetweenStrips = false): boolean {
    const [start, end] = this.getColumns(area, roomPx);
    // Do not keep the coverage grid of an abandoned pan or margin.
    this.trimStrips(start, end, true);
    for (;;) {
      const strip = this.replacement ??
        this.strips.find((other) => !other.isComplete && other.start < end && other.end > start) ?? this.addStrip(start, end);
      if (strip === null) return true;
      if (!strip.build(deadline)) return false;
      if (strip === this.replacement) this.replace(strip);
      // A pan can uncover more columns every frame. Leave the next strip for a later turn.
      if (yieldBetweenStrips && performance.now() >= deadline) break;
    }
    return this.findMissing(start, end) === null;
  }

  /** Whether a strip can contribute a pixel to this viewport. */
  overlaps(area: LineArea): boolean {
    return this.strips.some(({ start, end }) => this.toPixel(start, area) < area.right && this.toPixel(end, area) > area.left);
  }

  /** Width of all strips in data coordinates. */
  getWidth(): number {
    return this.strips.length === 0 ? 0 : (this.strips.at(-1)!.end - this.strips[0]!.start) / this.area.xScale;
  }

  /** Device pixel of the left edge of a column in an area. */
  toPixel(column: number, { left, xMin, xScale }: LineArea): number {
    return Math.round(left + (this.origin - xMin) * xScale + column * xScale / this.area.xScale);
  }

  /** Keep completed strips one view beyond the edges, or drop just the unfinished work outside the view. */
  trim(area: LineArea, unfinished = false): void {
    this.trimStrips(...this.getColumns(area, unfinished ? 0 : area.right - area.left), unfinished);
  }

  private trimStrips(start: number, end: number, onlyUnfinished: boolean): void {
    for (let index = this.strips.length - 1; index >= 0; index -= 1) {
      const strip = this.strips[index]!;
      if ((onlyUnfinished && strip.isComplete) || (strip.start < end && strip.end > start)) continue;
      strip.release();
      this.strips.splice(index, 1);
    }
  }

  /** A superseded picture can still supply its completed strips while the next one is drawn. */
  release(onlyUnfinished = false): void {
    this.trimStrips(Infinity, -Infinity, onlyUnfinished);
    this.replacement?.release();
    this.replacement = null;
  }

  private setDataRange(): void {
    const { content: { maxReachPx, xRange: [min, max] }, origin } = this;
    const { xScale } = this.area;
    this.dataStart = Math.floor((min - origin) * xScale - maxReachPx - 1);
    this.dataEnd = Math.ceil((max - origin) * xScale + maxReachPx + 1);
  }

  private getColumns({ left, right, xMin, xScale }: LineArea, roomPx: number): [start: number, end: number] {
    const toColumn = (pixel: number) => (xMin - this.origin + pixel / xScale) * this.area.xScale;
    // One more on both sides, since a strip ends at a whole pixel wherever the view is.
    return [
      Math.max(this.dataStart, Math.floor(toColumn(-roomPx)) - 1), Math.min(this.dataEnd, Math.ceil(toColumn(right - left + roomPx)) + 1),
    ];
  }

  /** The first columns that have no strip with the current rows. */
  private findMissing(start: number, end: number): [start: number, end: number] | null {
    let from = start;
    for (const strip of this.strips) {
      const validEnd = Math.min(strip.end, strip.validEnd);
      if (validEnd <= Math.max(from, strip.start)) continue;
      if (strip.start > from) return from < end ? [from, Math.min(end, strip.start)] : null;
      from = validEnd;
    }
    return from < end ? [from, end] : null;
  }

  private addStrip(start: number, end: number): LineStrip | null {
    const missing = this.findMissing(start, end);
    if (missing === null) return null;
    const { strips } = this;
    let [from, to] = missing;
    const isOutdated = (strip: LineStrip) => strip.start < to && strip.end > from;
    if (strips.some(isOutdated)) {
      for (const strip of strips) if (isOutdated(strip)) to = Math.max(to, strip.end);
      // New rows at the end would leave a strip of a few pixels each time.
      const before = strips.find((strip) => strip.start < from && strip.end > from);
      if (before !== undefined && to - from < MIN_STRIP_PX) {
        from = to - MIN_STRIP_PX - before.start < MIN_STRIP_PX ? before.start : to - MIN_STRIP_PX;
      }
      return this.replacement = this.createStrip(from, to);
    }
    let index = strips.findIndex((strip) => strip.start >= to);
    if (index < 0) index = strips.length;
    const previousEnd = strips[index - 1]?.end ?? -Infinity;
    // Grows away from the strip beside it.
    const room = MIN_STRIP_PX - (to - from);
    if (room > 0 && previousEnd === from) to = Math.min(to + room, this.dataEnd, strips[index]?.start ?? Infinity);
    else if (room > 0) from = Math.max(from - room, this.dataStart, previousEnd);
    const strip = this.createStrip(from, to);
    strips.splice(index, 0, strip);
    return strip;
  }

  private createStrip(from: number, to: number): LineStrip {
    const { area } = this;
    return new LineStrip(this.content, from, to, {
      ...area, bottom: this.windowBottom - this.windowTop, left: -from, right: to - from, top: -this.windowTop, xMin: this.origin,
    }, {
      baseline: this.getBaseline() - this.windowTop, dashes: this.dashes, maxPoints: this.content.maxPoints * Math.min(1, (to - from) / (area.right - area.left)),
    });
  }

  /** Puts a strip in the place of the ones that it covers. */
  private replace(next: LineStrip): void {
    this.replacement = null;
    const { strips } = this;
    for (let index = strips.length - 1; index >= 0; index -= 1) {
      const strip = strips[index]!;
      if (strip.end <= next.start || strip.start >= next.end) continue;
      if (strip.start < next.start) {
        strip.end = next.start;
        continue;
      }
      strip.release();
      strips.splice(index, 1);
    }
    const index = strips.findIndex((strip) => strip.start >= next.end);
    strips.splice(index < 0 ? strips.length : index, 0, next);
  }

  /** Where the picture can show something. An area reaches from its line to the baseline. */
  private getYRange(): readonly [low: number, high: number] {
    const { areaBaseline, layers, yRange: [low, high] } = this.content;
    if (!layers.some(({ hasArea }) => hasArea)) return [low, high];
    if (areaBaseline === 'bottom') return [-Infinity, high];
    if (areaBaseline === 'top') return [low, Infinity];
    return [areaBaseline < low ? areaBaseline : low, areaBaseline > high ? areaBaseline : high];
  }

  /** An edge of the view moves with it, so the picture fills everything up to its own edge. */
  private getBaseline(): number {
    const { area: { yMax, yScale }, content: { areaBaseline }, windowBottom, windowTop } = this;
    return areaBaseline === 'top' ? windowTop : areaBaseline === 'bottom' ? windowBottom : (yMax - areaBaseline) * yScale;
  }
}

/** Some of the lines of a strip. */
interface LineChunk {
  readonly areas: LinePoints;
  readonly lines: LinePoints;
  readonly marks: LinePoints;
}
/** Each chunk takes its own draw call. The points of a smaller one go to the GPU again with the next ones. */
const MIN_CHUNK_POINTS = 2 ** 14;

/** Adds lines, and pauses with a true value where one ends. */
type LineSteps = Generator<unknown, void, void>;

/** Some columns of a picture. */
export class LineStrip {
  /** From front to back, so that new lines only need new chunks. */
  readonly chunks: LineChunk[] = [];
  isComplete = false;
  /** First column with older rows. */
  validEnd = Infinity;
  /**
   * Turns data into the pixels of the points, which start at 0 with some room before the first column. All strips
   * share one place in data coordinates, since a pixel can be smaller than the last digit of a number.
   */
  private readonly area: LineArea;
  private readonly baseline: number;
  /** First number in every group, and the first one after the last group. */
  private readonly bounds: Float64Array;
  /** Distance of the left edge of every group from `area.xMin`, and of the right edge of the last one. */
  private readonly edges: Float64Array;
  private columnStarts = new Uint32Array(0);
  /** Not needed any more once all lines are there. */
  private cover: LineCover | null;
  private readonly dashes: LineDashLooks;
  private readonly groupPx: number;
  private readonly maxPoints: number;
  private nextLayer = 0;
  private steps: LineSteps | null = null;
  private readonly roomPx: number;
  /** First position of each group, and the end of the last one. */
  private readonly rowStarts: Uint32Array;

  constructor(
    private readonly content: LineContent, readonly start: number, public end: number, area: LineArea,
    { baseline, dashes, maxPoints }: { readonly baseline: number; readonly dashes: LineDashLooks; readonly maxPoints: number },
  ) {
    const { bottom, xMin, xScale } = area;
    const { maxReachPx, maxWidthPx, minWidthPx } = content;
    // Lines from beside the strip reach into it.
    this.roomPx = Math.ceil(maxReachPx) + 2;
    const left = area.left + this.roomPx;
    this.area = { ...area, left, right: area.right + 2 * this.roomPx };
    this.baseline = baseline;
    this.dashes = dashes;
    this.maxPoints = maxPoints;
    this.cover = new LineCover(this.area.right, bottom, minWidthPx, 2 * maxReachPx, maxWidthPx > THIN_LINE_PX ? 0 : 1);
    const { groupCount, groupPx } = this.cover;
    this.groupPx = groupPx;
    this.edges = Float64Array.from({ length: groupCount + 1 }, (_, group) => (group * groupPx - left) / xScale);
    this.bounds = this.edges.map((edge) => getNumberFrom(xMin, edge));
    this.rowStarts = new Uint32Array(groupCount + 1);
  }

  get pointCount(): number {
    let count = 0;
    for (const { areas, lines, marks } of this.chunks) count += areas.count + lines.count + marks.count;
    return count;
  }

  /** Adds lines from front to back. Returns false when time is up. */
  build(deadline: number): boolean {
    const { cover } = this;
    if (this.isComplete || cover === null) return true;
    if (this.chunks.at(-1)?.lines.isFinal !== false) this.chunks.push(this.createChunk(cover, this.chunks.at(-1)));
    const { areas, lines, marks } = this.chunks.at(-1)!;
    const lists = [areas, lines, marks];
    const counts = lists.map(({ count }) => count);
    const steps = this.steps ??= this.addLayers(cover);
    let step = steps.next();
    while (step.done !== true && performance.now() < deadline) step = steps.next();
    this.isComplete = step.done === true;
    lines.addDots(marks);
    const isFinal = this.isComplete || (step.value === true && areas.count + lines.count + marks.count >= MIN_CHUNK_POINTS);
    lists.forEach((points, index) => {
      if (isFinal || points.count !== counts[index]) points.version += 1;
      if (isFinal) points.finishChunk();
    });
    if (this.isComplete) this.releaseCover();
    return this.isComplete;
  }

  /** Time decides where a chunk ends, so the order in which its lines are drawn does not depend on that. */
  private createChunk(cover: LineCover, previous: LineChunk | undefined): LineChunk {
    const chunk = { areas: new LinePoints(), lines: new LinePoints(cover), marks: new LinePoints() };
    for (const list of ['areas', 'lines', 'marks'] as const) {
      chunk[list].isFrontFirst = true;
      chunk[list].isBlended = (list === 'areas' && this.content.areaOpacity < 1) || previous?.[list].isSolid === false;
    }
    return chunk;
  }

  getTransform({ left, top, xMin, xScale, yMax, yScale }: LineArea): LineTransform {
    const { area } = this;
    const scaleX = xScale / area.xScale;
    const scaleY = yScale / area.yScale;
    return {
      scaleX, scaleY, x: left + (area.xMin - xMin) * xScale - area.left * scaleX, y: top + (yMax - area.yMax) * yScale - area.top * scaleY,
    };
  }

  release(): void {
    this.releaseCover();
    for (const { areas, lines, marks } of this.chunks) for (const points of [areas, lines, marks]) points.release();
  }

  private releaseCover(): void {
    this.cover?.release();
    this.cover = this.steps = null;
  }

  private *addLayers(cover: LineCover): LineSteps {
    const { content: { layers } } = this;
    for (; this.nextLayer < layers.length; this.nextLayer += 1) {
      if (this.nextLayer > 0) yield true;
      yield* this.addLayer(layers[this.nextLayer]!, cover, this.chunks.at(-1)!);
    }
  }

  private *addLayer(layer: LineLayer, cover: LineCover, { areas, lines }: LineChunk): LineSteps {
    const { area, bounds, content: { connectGaps, order, x } } = this;
    const { breaks, dotWidthPx, hasArea, index, levels, seriesEnd, seriesStart, style, y } = layer;
    const { groupCount } = cover;
    const start = findNearPosition(x, bounds[0]!, seriesStart, seriesEnd);
    const end = findNearPosition(x, bounds[groupCount]!, start, seriesEnd);
    // Nothing comes from the left or from the right.
    if (start === end && (start === seriesStart || end === seriesEnd)) return;
    const from = Math.max(seriesStart, start - 1);
    const to = Math.min(seriesEnd, end + 1);
    const isScanned = end - start <= MAX_SCANNED_ROWS * groupCount && levels.isComplete(from, to);
    while (!isScanned && !levels.prepare(from, to, 0)) yield;
    if (!isScanned && !connectGaps && levels.first(from, to) === NO_POSITION) return;
    if (isScanned) this.findGroups(layer, cover, start, end);
    else this.findGroupsWithGaps(layer, cover, start, end);
    const visibleCount = cover.testGroups();
    if (visibleCount === 0 && !hasArea) return;

    const share = (this.pointCount + lines.dotPointCount) / this.maxPoints;
    const columnPx = COLUMN_STEPS.find(([limit]) => share < limit)![1];
    // Finding the peaks of a line with few more rows takes longer than drawing them.
    const getMaxRows = (px: number) => 2 * POINTS_PER_COLUMN * area.right / px;
    const isDense = end - start > getMaxRows(columnPx);
    const [widestPx, restCount] = [COLUMN_STEPS.at(-1)![1], this.content.layers.length - this.nextLayer];
    if (share >= 0.9 && restCount * getMaxRows(widestPx) < MAX_REST * this.maxPoints) cover.stopHiding();
    const { dash, dashAlongX } = this.dashes.get(layer.id) ?? SOLID;
    const run: LineRun = {
      area, breaks, columnCount: 0, columnStarts: null, connectGaps, dash, dashAlongX, dotWidthPx, end, index, levels, order, seriesEnd,
      seriesStart, start, style, x, y,
    };
    if (visibleCount > 0) {
      yield* this.addVisible(lines, { ...run }, cover, isDense ? columnPx : null);
      lines.finishLine();
    }
    if (hasArea && this.findAreaGroups(layer, cover) > 0) {
      yield* this.addVisible(areas, { ...run }, cover, isDense ? columnPx : null);
      areas.finishLine();
      areas.dropDots();
    }
  }

  /** Adds the groups where a line may show, with all rows or some of each pixel column. */
  private *addVisible(points: LinePoints, run: LineRun, { groupCount, groupPx, lists: { isVisible } }: LineCover, columnPx: number | null): LineSteps {
    const { rowStarts } = this;
    const { end: lastRow, start: firstRow } = run;
    for (let first = 0; first < groupCount; first += 1) {
      if (isVisible[first] !== 1) continue;
      let last = first;
      // Groups of one pixel column belong together, or its points would be there several times.
      const getEnd = () => columnPx === null ? (last + 1) * groupPx : this.getColumnEnd((last + 1) * groupPx, columnPx);
      for (let next = first + 1, end = getEnd(); next < groupCount && next * groupPx < end + 1e-6; next += 1) {
        if (isVisible[next] !== 1) continue;
        last = next;
        end = getEnd();
      }
      if (columnPx === null) {
        run.start = rowStarts[first]!;
        run.end = rowStarts[last + 1]!;
      } else this.findColumns(run, first * groupPx, (last + 1) * groupPx, columnPx, firstRow, lastRow);
      yield* points.addRun(run);
      first = last;
    }
  }

  /** Marks the groups where the area of the line may be visible, and adds what it hides itself. */
  private findAreaGroups({ levels, seriesEnd, seriesStart, style }: LineLayer, cover: LineCover): number {
    const { area: { xMin }, baseline, content: { areaOpacity, x }, edges } = this;
    // A color of each row can be transparent, and a gap leaves a hole.
    const weight = style.hasRowColors !== true && levels.isComplete(seriesStart, seriesEnd)
      ? getCoverWeight((style.color >>> 24) / 255 * areaOpacity) : 0;
    let from = 0;
    let end = cover.groupCount;
    while (from < end && edges[from]! < x[seriesStart]! - xMin) from += 1;
    while (end > from && edges[end]! > x[seriesEnd - 1]! - xMin) end -= 1;
    return cover.coverAreas(baseline, weight, from, end);
  }

  /** Finds the highest and lowest place of a line without gaps in each group. Reads every row, so there are not too many. */
  private findGroups({ seriesEnd, seriesStart, y }: LineLayer, { groupCount, lists: { bottoms, tops } }: LineCover, start: number, end: number): void {
    const { area: { top: topPx, xMin, yMax, yScale }, bounds, content: { x }, edges, rowStarts } = this;
    let position = start;
    // Y where the line enters the group.
    let edge = NaN;
    if (start > seriesStart && start < seriesEnd) edge = interpolate(x, y, start - 1, start, xMin, edges[0]!);
    for (let group = 0; group < groupCount; group += 1) {
      const groupEnd = bounds[group + 1]!;
      rowStarts[group] = position;
      let low = edge === edge ? edge : Infinity;
      let high = edge === edge ? edge : -Infinity;
      while (position < end && x[position]! < groupEnd) {
        const value = y[position]!;
        low = Math.min(low, value);
        high = Math.max(high, value);
        position += 1;
      }
      edge = NaN;
      if (position < seriesEnd && position > seriesStart) {
        edge = interpolate(x, y, position - 1, position, xMin, edges[group + 1]!);
        low = Math.min(low, edge);
        high = Math.max(high, edge);
      }
      tops[group] = topPx + (yMax - high) * yScale;
      bottoms[group] = topPx + (yMax - low) * yScale;
    }
    rowStarts[groupCount] = position;
  }

  /** The same with gaps, or with so many rows that only the index can read them. */
  private findGroupsWithGaps({ levels, seriesEnd, seriesStart, y }: LineLayer, { groupCount, lists: { bottoms, tops } }: LineCover, start: number, end: number): void {
    const { area: { top: topPx, xMin, yMax, yScale }, bounds, content: { x }, edges, rowStarts } = this;
    let position = start;
    // The rows with a value around the current place.
    let previous = levels.last(seriesStart, start);
    let next = levels.first(start, seriesEnd);
    let guess = 1;
    for (let group = 0; group < groupCount; group += 1) {
      let low = Infinity;
      let high = -Infinity;
      const add = (value: number) => {
        if (value < low) low = value;
        if (value > high) high = value;
      };
      rowStarts[group] = position;
      if (previous !== NO_POSITION && next !== NO_POSITION) add(interpolate(x, y, previous, next, xMin, edges[group]!));
      const to = findPosition(x, bounds[group + 1]!, position, end, guess);
      if (to > position) {
        guess = to - position;
        const last = levels.last(position, to);
        if (last !== NO_POSITION) {
          // Whole groups of the index are found faster than their exact rows, and hide a line just as surely.
          const step = guess > MIN_INDEXED_GROUPS * PEAK_ROWS ? PEAK_ROWS : 1;
          levels.find(Math.max(start, position - position % step), Math.min(end, Math.ceil(to / step) * step));
          add(y[levels.min]!);
          add(y[levels.max]!);
          previous = last;
          next = levels.first(to, seriesEnd);
        }
        position = to;
      }
      if (previous !== NO_POSITION && next !== NO_POSITION) add(interpolate(x, y, previous, next, xMin, edges[group + 1]!));
      tops[group] = topPx + (yMax - high) * yScale;
      bottoms[group] = topPx + (yMax - low) * yScale;
    }
    rowStarts[groupCount] = position;
  }

  /** End of the pixel column to the left of a place. */
  private getColumnEnd(pixel: number, columnPx: number): number {
    const offset = this.start % columnPx;
    return Math.ceil((pixel - this.roomPx + offset) / columnPx) * columnPx - offset + this.roomPx;
  }

  /** Pixel columns between two places, which start at multiples of their width. */
  private findColumns(
    run: LineRun, fromPx: number, toPx: number, columnPx: number, start: number, end: number,
  ): void {
    const { area: { left, right, xMin, xScale }, content: { x }, groupPx, roomPx, rowStarts } = this;
    const offset = this.start % columnPx;
    // Columns count from the origin of the picture, and pixels from the left edge of the room.
    const toIndex = (pixel: number) => (pixel - roomPx + offset) / columnPx;
    const toPixel = (index: number) => index * columnPx - offset + roomPx;
    const first = Math.floor(toIndex(fromPx));
    const count = Math.ceil(toIndex(toPx)) - first;
    if (this.columnStarts.length <= count) this.columnStarts = new Uint32Array(count * 2 + 1);
    const { columnStarts } = this;
    const group = Math.max(0, Math.floor(toPixel(first) / groupPx) - 1);
    let position = toPixel(first) <= 0 ? start : rowStarts[group]!;
    let guess = 1;
    for (let column = 0; column <= count; column += 1) {
      const pixel = toPixel(first + column);
      const next = pixel >= right ? end : pixel <= 0 ? start : findPosition(x, getNumberFrom(xMin, (pixel - left) / xScale), position, end, guess);
      if (column > 0) guess = next - position;
      columnStarts[column] = next;
      position = next;
    }
    run.columnCount = count;
    run.columnStarts = columnStarts;
    run.start = columnStarts[0]!;
    run.end = columnStarts[count]!;
  }
}

/** The first number that is not before a place. At a deep zoom, the next number can be many pixels away. */
function getNumberFrom(origin: number, distance: number): number {
  const number = origin + distance;
  return number - origin < distance ? number + Math.abs(number) * 0.75 * Number.EPSILON : number;
}

/** Y of the line between two rows, at a distance from an origin. */
function interpolate(x: ArrayLike<number>, y: ArrayLike<number>, from: number, to: number, origin: number, distance: number): number {
  const xFrom = x[from]!;
  const yFrom = y[from]!;
  const share = (distance - (xFrom - origin)) / (x[to]! - xFrom);
  // Rows can share one X.
  return share >= 0 && share <= 1 ? yFrom + share * (y[to]! - yFrom) : yFrom;
}
