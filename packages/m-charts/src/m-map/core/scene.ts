import { getRowsCount, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, createRowMask, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { boundColumns } from '../../xy-plot/core/columnCache.js';
import { findRow } from '../../xy-plot/core/sourceSelection.js';
import { hasSameStyles } from '../../xy-plot/core/styleColumns.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import {
  copyRowValues, createMapBuffer, createRowValues, STROKE_WORDS, StrokePoints, touchMapBuffer, type MapBuffer, type MapRowValues,
} from './buffers.js';
import { MapCamera, type MapCameraState } from './camera.js';
import { getWorldCopies, toAltitude, WORLD_UNITS, type MapPositions } from './mercator.js';
import { PathDetail } from './pathDetail.js';
import { hidesPaths, MAX_SHIFT, PathLevels, STROKE_START, WAY_BUDGET, type PathLevel } from './pathLevels.js';
import { PathTable } from './pathTable.js';
import { PointOrder, type DrawnRows } from './pointOrder.js';
import type { RowFlags } from './rowFlags.js';
import { RowLooks } from './rowLooks.js';
import { BLOCK_ROWS, createWayTest, findBlocks, hasPosition, isInSample, pickInGroup } from './spatialOrder.js';
import { countSeries, DEFAULT_MAP_THEME, type ResolvedMapLayer, type ResolvedMapSpec } from './spec.js';
import { createStrokeEnds, getPieceUnits, StrokeTrace, type StrokeEnds } from './strokeTrace.js';
import type { MapColumns, MapLooks, MapRayLayer, MapTheme } from './types.js';
import { getVisibleUnits, type UnitArea } from './viewport.js';

/** Rows of a point layer in one frame. More of them come from an image, see `PointImages`. */
const MAX_POINTS = 3_000_000;
const MIN_PREVIEW_POINTS = 125_000;
const MAX_STROKE_POINTS = 1_000_000;
/** More of them can exceed a buffer of the GPU. Then an even sample is better than nothing. */
const MAX_BUFFER_POINTS = 4_000_000;
/** One of how many ways of a path to look at, to tell how many of them have room. */
const ESTIMATE_WAYS = 64;
/** The first scale of a view up to the horizon, which finer ones follow near the camera. */
const HORIZON_POINTS = 300_000;
const MAX_PREVIEW_STROKE_POINTS = 300_000;
/** Highlights of more rows only cover the visible area, and points then come from the rows of their layer. */
const MAX_HIGHLIGHTS = 250_000;
const SELECTION_HALO_CSS_PX = 2;
const HOVER_HALO_CSS_PX = 2.5;
/** Preparing strokes for a preview takes at most this share of the time. */
const PREVIEW_SHARE = 0.25;
const FREE_PREPARE_MS = 5;
type HaloColor = readonly [number, number, number, number];

interface MapPartBase {
  /** Number of the copy of the world. The one around the center is 0. */
  readonly copy: number;
  /** Channels from 0 to 1. Draws the outline of the marks instead of the marks. */
  readonly haloColor: HaloColor | null;
  readonly haloPx: number;
  readonly layerId: string;
  readonly opacity: number;
  /** Rows that one drawn row stands for. */
  readonly weight: number;
}

export interface MapPointPart extends MapPartBase {
  readonly kind: 'point';
  /** The runs of all rows, when `runs` only has a sample until an image of them is ready. */
  readonly allRuns: readonly number[] | null;
  readonly altitudes: MapRowValues | null;
  /** Objects that change with anything but the order of the rows. */
  readonly contents: readonly unknown[];
  readonly flags: RowFlags | null;
  /** Of selected or hovered rows, which change more often than layers. */
  readonly isHighlight: boolean;
  /** Values of more rows that the GPU should keep, since a later frame needs them again. */
  readonly kept: readonly MapRowValues[];
  /** Color and style per row, or a buffer with one of each for all rows. */
  readonly looks: MapBuffer | MapRowValues;
  /** Of the largest point in CSS pixels. */
  readonly maxRadius: number;
  readonly positions: MapRowValues;
  /** First row and number of rows, one after the other, from back to front. */
  readonly runs: readonly number[];
}

export interface MapStrokePart extends MapPartBase {
  readonly kind: 'stroke';
  readonly count: number;
  /** Paths have one color even where they cross themselves. */
  readonly isPath: boolean;
  /** Steps to the east or west of the longest stroke. */
  readonly maxWay: number;
  /** In CSS pixels. */
  readonly maxWidth: number;
  readonly points: MapBuffer;
}

export type MapPart = MapPointPart | MapStrokePart;

/** All rows of some point parts, drawn before the frame. */
export interface MapImage {
  dispose(): void;
}

export interface MapImagePart {
  /** Where to find the ground of the view in the image, see `getImageMatrix`. By default the image shows the same view. */
  readonly ground?: Float32Array;
  readonly image: MapImage;
  /** More parts that the GPU should keep, since the next image needs them. */
  readonly kept?: readonly MapPart[];
  readonly kind: 'image';
  /** What the image shows. */
  readonly parts: readonly MapPart[];
}

export interface MapFrame {
  readonly camera: MapCamera;
  readonly heightPx: number;
  /** From back to front. */
  readonly parts: readonly (MapImagePart | MapPart)[];
  readonly pixelRatio: number;
  readonly sizeScale: number;
  readonly widthPx: number;
}

export interface MapSceneOptions extends MapLooks {
  readonly columns: MapColumns;
  readonly hoverSourceIndex?: number | null;
  readonly selectedRows?: Rows;
  readonly spec: ResolvedMapSpec;
}

/** Strokes for an area around the view at one scale. */
interface StrokeImage {
  /** Null contains the whole world. */
  readonly area: UnitArea | null;
  readonly buffer: MapBuffer;
  readonly count: number;
  /** For a view up to the horizon. */
  readonly detail: PathDetail | null;
  /** A preview that a frame without a gesture replaces. */
  readonly isReduced: boolean;
  readonly key: string;
  /** The rows of a path that it shows. */
  readonly level: PathLevel | null;
  /** What its colors come from. */
  looks: RowLooks;
  readonly maxWay: number;
  readonly originX: number;
  readonly originY: number;
  readonly weight: number;
}

/** What a layer needs to draw and to find its rows. */
export interface LayerData {
  readonly altitude: ArrayLike<number> | undefined;
  readonly ends: StrokeEnds | undefined;
  readonly layer: ResolvedMapLayer;
  readonly looks: RowLooks;
  readonly order: PointOrder;
  /** Lowest and highest altitude in meters. */
  readonly altitudeRange: readonly [number, number];
  /** Only for paths. */
  readonly path: PathLevels | undefined;
  readonly endAltitude: ArrayLike<number> | undefined;
}

/** Values of the rows with some positions, for the version of the positions. */
type ValuesByPositions = WeakMap<MapRowValues, { readonly values: MapRowValues; readonly version: number }>;

interface LayerState extends LayerData {
  altitudes: ValuesByPositions;
  image: StrokeImage | null;
  /** Larger squares in a view up to the horizon, when it has too many rows. */
  coarseness: number;
  lookBuffer: MapBuffer | null;
  lookValues: ValuesByPositions;
  readonly points: StrokePoints;
  prepareMs: number;
  preparedAt: number;
}

interface CachedOrder {
  readonly order: PointOrder;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

/** Rows that get an outline in front of all layers. */
interface Highlight {
  parts: MapPart[];
  /** The area that the parts contain, when they do not contain every row. */
  window: { readonly area: UnitArea | null; readonly originX: number; readonly originY: number } | null;
}

/** Prepares what the renderers draw, and keeps it as long as nothing changes. */
export class MapScene {
  /** Whether the last frame left something out that a frame without a gesture shows. */
  isCoarse = false;
  camera: MapCamera;
  private readonly endsByPositions = new WeakMap<Uint32Array, { count: number; key: string; ends: StrokeEnds; sources: readonly unknown[] }[]>();
  private readonly endOrders = new WeakMap<StrokeEnds, PointOrder>();
  private hover: Highlight | null = null;
  private hoverScale = '';
  private layers: LayerState[] | null = null;
  /** The layers before the last change, whose paths can still be useful. */
  private lastLayers: readonly LayerState[] = [];
  private readonly orders = new Map<string, CachedOrder>();
  private pixelRatio = 1;
  /** Points that were too many for the GPU. */
  private previewLimit = Infinity;
  private previewPoints = 1_000_000;
  private selectedMask: RowMask | null = null;
  private selection: Highlight | null = null;
  private selectionDetails: readonly (PathDetail | null)[] = [];
  private selectionScale = '';
  private seriesCount = 0;
  private state: MapCameraState;
  private readonly trace = new StrokeTrace();
  private height = 1;
  private width = 1;

  constructor(private options: MapSceneOptions, state: MapCameraState) {
    this.state = state;
    this.camera = new MapCamera(state, 1, 1);
  }

  get rowCount(): number {
    return this.options.columns.x.length;
  }

  get theme(): Required<MapTheme> {
    return { ...DEFAULT_MAP_THEME, ...this.options.theme };
  }

  get sizeScale(): number {
    const { sizeScale = 1 } = this.options;
    return Number.isFinite(sizeScale) && sizeScale > 0 ? sizeScale : 1;
  }

  update(changes: Partial<MapSceneOptions>): void {
    const previous = this.options;
    const next = { ...previous, ...changes };
    this.options = next;
    if (next.columns !== previous.columns) {
      this.updateColumns(previous);
    } else if (next.spec !== previous.spec || next.theme?.layerColors !== previous.theme?.layerColors) {
      this.resetLayers();
    }
    if (next.selectedRows !== previous.selectedRows) {
      this.selection = null;
      this.selectedMask = null;
    }
    if (next.hoverSourceIndex !== previous.hoverSourceIndex) this.hover = null;
    if (next.theme !== previous.theme) {
      this.hover = null;
      this.selection = null;
    }
  }

  setCamera(state: MapCameraState): void {
    this.state = state;
    this.camera = new MapCamera(state, this.width, this.height);
  }

  resize(widthCssPx: number, heightCssPx: number, pixelRatio: number): void {
    this.width = Math.max(1, widthCssPx);
    this.height = Math.max(1, heightCssPx);
    this.pixelRatio = pixelRatio;
    this.setCamera(this.state);
  }

  /** New rows at the end of the table. The rows before them stay as they are. */
  append(columns: MapColumns): void {
    const previous = this.options.columns;
    const start = previous.x.length;
    this.options = { ...this.options, columns };
    for (const [key, { order }] of this.orders) {
      const { x, y } = getPositionColumns(columns, key);
      order.append({ x, y }, columns.activeMask);
      this.orders.set(key, { order, x, y });
    }
    const layers = this.layers ?? [];
    this.resetLayers();
    this.lastLayers = [];
    this.layers = this.createLayers(layers, start);
    // The looks of the rows before stay as well.
    this.layers.forEach((state, index) => {
      const old = layers[index];
      if (old === undefined || old.looks.isUniform !== state.looks.isUniform) return;
      state.altitudes = old.altitudes;
      state.lookValues = old.lookValues;
      state.prepareMs = old.prepareMs;
    });
    if (start > columns.x.length) throw new RangeError('A stream can only add rows.');
  }

  /** Draws fewer rows in the next preview, since the GPU is still busy with the last one. */
  reducePreview(): void {
    this.previewLimit = this.previewPoints;
    this.previewPoints = Math.max(MIN_PREVIEW_POINTS, this.previewPoints * 0.7);
  }

  /** With `room` the view has more space on every side, in CSS pixels, and no hovered row. */
  getFrame(isPreview: boolean, room = 0): MapFrame & { readonly parts: readonly MapPart[] } {
    if (room > 0) {
      const { camera } = this;
      this.camera = camera.withRoom(room);
      try {
        return this.createFrame(isPreview, false);
      } finally {
        this.camera = camera;
      }
    }
    return this.createFrame(isPreview, true);
  }

  /** @internal In device pixels. */
  getSize(): Omit<MapFrame, 'camera' | 'parts'> {
    const { camera, pixelRatio, sizeScale } = this;
    return { heightPx: Math.round(camera.height * pixelRatio), pixelRatio, sizeScale, widthPx: Math.round(camera.width * pixelRatio) };
  }

  /** @internal Whether no row has a height. */
  isOnGround(): boolean {
    return this.getLayers().every(({ altitudeRange: [min, max] }) => min === 0 && max === 0);
  }

  /** @internal */
  getHoverParts(): readonly MapPart[] {
    // Strokes follow the surface of a globe.
    const hoverScale = this.getScaleKey(false);
    if (hoverScale !== this.hoverScale) this.hover = null;
    this.hoverScale = hoverScale;
    return this.withOpacity(this.addCopies((this.hover ??= this.createHover()).parts));
  }

  private withOpacity(parts: readonly MapPart[]): readonly MapPart[] {
    const { opacityScale: opacity = 1 } = this.options;
    return parts.map((part) => (part.haloColor === null ? { ...part, opacity } : part));
  }

  private createFrame(isPreview: boolean, hasHover: boolean): MapFrame & { readonly parts: readonly MapPart[] } {
    this.isCoarse = false;
    const parts: MapPart[] = [];
    if (isPreview) {
      // Slow just below the limit, since every frame that exceeds it is late.
      this.previewPoints = Math.min(MAX_POINTS, this.previewPoints * (this.previewPoints < this.previewLimit * 0.75 ? 1.1 : 1.001));
    }
    for (const state of this.getLayers()) {
      if (state.layer.type === 'point') parts.push(...this.createPointParts(state, isPreview));
      else parts.push(...this.addCopies(this.createStrokeParts(state, isPreview)));
    }
    parts.push(...this.withOpacity(this.getSelectionParts(isPreview)), ...(hasHover ? this.getHoverParts() : []));
    return { ...this.getSize(), camera: this.camera, parts };
  }

  /** @internal Layers with what they need to find rows, from back to front. */
  getLayers(): readonly LayerState[] {
    return this.layers ??= this.createLayers();
  }

  isRowActive(row: number): boolean {
    const { activeMask, x } = this.options.columns;
    return row >= 0 && row < x.length && (activeMask === undefined || (activeMask[row >>> 5]! >>> (row & 31) & 1) === 1);
  }

  /** Row of the table with an ID, or -1. */
  findRow(sourceIndex: number): number {
    const { sourceIndex: ids, x } = this.options.columns;
    const row = ids === undefined ? sourceIndex : findRow(ids, sourceIndex);
    return row < x.length ? row : -1;
  }

  /** The visible ground with a margin in CSS pixels. Null when it has no simple limits. */
  getArea(margin: number): UnitArea | null {
    const layers = this.getLayers();
    return getVisibleUnits(
      this.camera, margin,
      Math.min(0, ...layers.map(({ altitudeRange }) => altitudeRange[0])),
      Math.max(0, ...layers.map(({ altitudeRange }) => altitudeRange[1])),
    );
  }

  /** @internal The copies of the world with marks. `reach` is how far a mark goes from its middle, in worlds. */
  getCopies(reach = 0): readonly number[] {
    const { camera } = this;
    if (camera.globeness > 0) return [0];
    const area = getVisibleUnits(camera, 0, 0, 0);
    // The horizon shows as many copies as anyone could want.
    const [min, max] = area === null ? [-1.5 * WORLD_UNITS, 1.5 * WORLD_UNITS] : [area.minX, area.maxX];
    return getWorldCopies(min, max, 0.5 + reach);
  }

  /** Adds the copies of the world that are visible next to each other on a flat map. */
  private addCopies(parts: readonly MapPart[]): readonly MapPart[] {
    // The middle of a stroke is on the copy that is closest to the center, and its ends can be on the next one.
    return parts.flatMap((part) => this.getCopies(part.kind === 'stroke' ? part.maxWay / 2 / WORLD_UNITS : 0)
      .map((copy) => (copy === 0 ? part : { ...part, copy })));
  }

  private updateColumns({ columns: previous, spec, theme }: MapSceneOptions): void {
    const { columns } = this.options;
    // Only the columns of a client view never change in place.
    const isBound = boundColumns.has(columns as unknown as XyColumns) && boundColumns.has(previous as unknown as XyColumns);
    for (const [key, cached] of this.orders) {
      const { x, y } = getPositionColumns(columns, key, true);
      if (x === undefined || y === undefined || x.length !== cached.order.rowCount) {
        this.orders.delete(key);
        continue;
      }
      if (isBound && x === cached.x && y === cached.y) continue;
      if (cached.order.matches({ x, y })) this.orders.set(key, { ...cached, x, y });
      else this.orders.delete(key);
    }
    const old = this.layers;
    this.resetLayers();
    if (!isBound) this.lastLayers = [];
    for (const { order } of this.orders.values()) order.setMask(columns.activeMask, !isBound);
    if (!isBound || old === null) return;
    // A filter keeps the looks of the rows.
    const isSameLook = spec === this.options.spec && theme?.layerColors === this.options.theme?.layerColors && hasSameStyles(columns, previous) &&
      columns.rotationDegrees === previous.rotationDegrees && columns.series === previous.series;
    if (!isSameLook) return;
    this.getLayers().forEach((state, index) => {
      const last = old[index]!;
      if (last.order !== state.order) return;
      const { layer } = state;
      if (last.altitude === state.altitude) state.altitudes = last.altitudes;
      const isTurned = layer.type === 'point' && layer.angleKey !== undefined && columns.y[layer.angleKey] !== previous.y[layer.angleKey];
      if (!isTurned) [state.lookBuffer, state.lookValues] = [last.lookBuffer, last.lookValues];
    });
  }

  private resetLayers(): void {
    this.hover = null;
    this.lastLayers = this.layers ?? this.lastLayers;
    this.layers = null;
    this.selection = null;
    this.selectedMask = null;
  }

  /** The rows of a path, which stay the same as long as only their looks change. */
  private getPath(layer: ResolvedMapLayer, points: PointOrder, altitude: ArrayLike<number> | undefined, others: readonly LayerState[], isStream: boolean): PathLevels {
    const { columns: { activeMask, series } } = this.options;
    const connectsGaps = layer.type === 'line' && layer.connectGaps === true;
    const paths = [...others, ...this.lastLayers].flatMap(({ path }) => path ?? []);
    const table = paths.map((path) => path.table).find(({ columns, rowCount }) =>
      columns.points === points && columns.altitude === altitude && columns.series === series && rowCount === points.rowCount) ??
      new PathTable({ altitude, points, series, seriesCount: this.seriesCount });
    return paths.find((path) => path.table === table && path.mask === activeMask && path.connectsGaps === connectsGaps) ??
      new PathLevels(table, activeMask, connectsGaps, isStream);
  }

  /** `previous` are the layers before the rows from `start` were added. */
  private createLayers(previous: readonly LayerState[] = [], start = 0): LayerState[] {
    const { columns, spec } = this.options;
    this.seriesCount = countSeries(columns.series, start === 0 ? 1 : this.seriesCount, start);
    const palette = this.theme.layerColors;
    const layers: LayerState[] = [];
    spec.layers.forEach((layer, index) => {
      if (layer.visible === false) return;
      const starts = this.getOrder(layer.xKey, layer.yKey);
      const old = previous.find((state) => state.layer.id === layer.id);
      const ends = layer.type !== 'ray' && layer.type !== 'segment' ? undefined
        // The same object, since the order of the rows and their blocks belong to it.
        : old?.ends !== undefined ? Object.assign(old.ends, createStrokeEnds(layer, columns, old.ends))
          : this.getEnds(layer, starts.positions);
      const order = ends === undefined ? starts : this.getEndOrder(starts, ends);
      const altitude = layer.altitudeKey === undefined ? undefined : columns.y[layer.altitudeKey];
      const endAltitude = layer.type === 'segment' && layer.endAltitudeKey !== undefined ? columns.y[layer.endAltitudeKey] : altitude;
      const path = layer.type === 'line' ? this.getPath(layer, order, altitude, layers, previous.length > 0) : undefined;
      const last = path && this.lastLayers.find((state) => state.path === path && state.layer.id === layer.id);
      layers.push({
        altitude,
        altitudeRange: getRange(
          [altitude, endAltitude === altitude ? undefined : endAltitude], old?.altitudeRange, old && start,
        ),
        altitudes: new WeakMap(),
        coarseness: last?.coarseness ?? 1,
        endAltitude,
        ends,
        image: last?.image ?? null,
        layer,
        lookBuffer: null,
        lookValues: new WeakMap(),
        looks: new RowLooks(layer, spec, index, columns, this.seriesCount, palette, old && { looks: old.looks, start }),
        order,
        path,
        points: last?.points ?? new StrokePoints(),
        prepareMs: last?.prepareMs ?? 0,
        preparedAt: last?.preparedAt ?? 0,
      });
    });
    const orders = new Map([...this.orders.values()].map(({ order }) => [order, [] as MapPositions[]]));
    for (const { ends, order } of layers) if (ends !== undefined) orders.set(order, [...orders.get(order) ?? [], ends]);
    for (const [order, ends] of orders) order.setEnds(ends);
    return layers;
  }

  private getEnds(layer: Parameters<typeof createStrokeEnds>[0], { count, x }: MapPositions): StrokeEnds {
    const { columns } = this.options;
    if (!boundColumns.has(columns as unknown as XyColumns)) return createStrokeEnds(layer, columns);
    // A client view changes the filter often, but never the positions.
    const keys = layer.type === 'segment' ? [layer.endXKey, layer.endYKey] : [layer.angleKey, layer.lengthKey];
    const key = JSON.stringify(layer.type === 'segment' ? keys : [...keys, layer.length]);
    // A transformation replaces a column.
    const sources = keys.map((name) => (name === undefined ? undefined : columns.y[name]));
    const known = this.endsByPositions.get(x) ?? [];
    const entry = known.find((other) => other.key === key && other.count === count && other.sources.every((source, index) => source === sources[index]));
    if (entry !== undefined) return entry.ends;
    const ends = createStrokeEnds(layer, columns);
    this.endsByPositions.set(x, [...known.filter((other) => other.key !== key), { count, ends, key, sources }]);
    return ends;
  }

  /** Only the rows with an end, since a table with few of them would otherwise use up the room of a frame. */
  private getEndOrder(starts: PointOrder, ends: StrokeEnds): PointOrder {
    if (ends.valid === null) return starts;
    const { activeMask } = this.options.columns;
    const { positions } = starts;
    const known = this.endOrders.get(ends);
    if (known?.positions.count === positions.count) {
      known.setMask(activeMask);
      return known;
    }
    const valid = ends.valid.slice();
    if (positions.valid !== null) for (let word = 0; word < valid.length; word += 1) valid[word]! &= positions.valid[word] ?? 0;
    const order = known ?? new PointOrder({ ...positions, valid });
    if (known === undefined) order.setMask(activeMask);
    else order.extend({ ...positions, valid }, activeMask);
    this.endOrders.set(ends, order);
    return order;
  }

  private getOrder(xKey: string | undefined, yKey: string): PointOrder {
    const { columns } = this.options;
    const key = JSON.stringify([xKey ?? null, yKey]);
    let cached = this.orders.get(key);
    if (cached === undefined) {
      const { x, y } = getPositionColumns(columns, key);
      const order = new PointOrder(null, { x, y }, !boundColumns.has(columns as unknown as XyColumns));
      order.setMask(columns.activeMask);
      cached = { order, x, y };
      this.orders.set(key, cached);
    }
    return cached.order;
  }

  /** Space around the view in CSS pixels in which marks can still be visible. */
  private getMargin({ looks }: LayerData): number {
    return looks.maxRadius * this.sizeScale * 2 + SELECTION_HALO_CSS_PX + 2;
  }

  /** All visible points of a layer, or the ones of a mask. */
  private createPointParts(state: LayerState, isPreview: boolean, mask?: RowMask): MapPointPart[] {
    const { layer, order } = state;
    const { camera } = this;
    const area = this.getArea(this.getMargin(state));
    const copies = this.getCopies();
    const drawn = order.getDrawn(
      copies.map((copy) => getCopyArea(area, copy)), camera.originX, camera.originY, mask === undefined ? this.previewPoints : this.previewPoints / 2,
      { isAtRest: !isPreview, limit: mask === undefined ? MAX_POINTS : MAX_POINTS / 2, mask },
    );
    const { allRuns, flags, isDraft, kept, runs, values, weight } = drawn;
    if (values.length === 0) return [];
    if (isDraft || (isPreview && weight > 1)) this.isCoarse = true;
    const [altitudes, looks] = [this.getAltitudes(state, drawn), this.getLooks(state, drawn)];
    return copies.flatMap((copy, index) => (runs[index]!.length === 0 && !allRuns?.[index]?.length ? [] : [{
      allRuns: allRuns && allRuns[index]!,
      altitudes,
      contents: [order.contents, state.looks, state.altitude, mask],
      copy,
      flags,
      haloColor: null,
      haloPx: 0,
      isHighlight: mask !== undefined,
      kept: kept === null ? [] : [kept, ...[state.lookValues, state.altitudes].flatMap((known) => known.get(kept)?.values ?? [])],
      kind: 'point',
      layerId: layer.id,
      looks,
      maxRadius: state.looks.maxRadius,
      opacity: this.options.opacityScale ?? 1,
      positions: values,
      runs: runs[index]!,
      weight,
    }]));
  }

  private getLooks(state: LayerState, drawn: DrawnRows): MapBuffer | MapRowValues {
    const { looks } = state;
    if (looks.isUniform) return state.lookBuffer ??= createMapBuffer(Uint32Array.of(looks.getColor(0), looks.getPointStyle(0)));
    const { rows, values } = drawn;
    return getValuesOf(state.lookValues, values, 2, (start, count, out) => looks.writePoints(rows, start, count, out));
  }

  private getAltitudes({ altitude, altitudes }: LayerState, { rows, values }: DrawnRows): MapRowValues | null {
    return altitude === undefined ? null : getValuesOf(altitudes, values, 1, (start, count, out) => {
      const floats = new Float32Array(out.buffer, out.byteOffset, count);
      for (let index = 0; index < count; index += 1) floats[index] = toAltitude(altitude, rows[start + index]!);
    });
  }

  private createStrokeParts(state: LayerState, isPreview: boolean): MapPart[] {
    const image = this.getStrokeImage(state, isPreview);
    if (image.count === 0) return [];
    return [this.createStrokePart(state, image.buffer, image.count, image.weight, image.maxWay)];
  }

  private createStrokePart({ layer, looks, path }: LayerState, points: MapBuffer, count: number, weight: number, maxWay: number): MapStrokePart {
    return {
      copy: 0,
      count,
      haloColor: null,
      haloPx: 0,
      isPath: path !== undefined,
      kind: 'stroke',
      layerId: layer.id,
      maxWay,
      maxWidth: looks.maxRadius * 2,
      opacity: this.options.opacityScale ?? 1,
      points,
      weight,
    };
  }

  /** Steps per square that is smaller than half a device pixel, as a power of 4. */
  private getShift(): number {
    const shift = Math.floor(Math.log2(0.5 / (this.camera.pxPerUnit * this.pixelRatio)));
    return Math.min(30, Math.max(0, shift - shift % 2));
  }

  /** Changes with the geometry of outlined strokes. Only large selections depend on the scale of a flat map. */
  private getScaleKey(isLarge: boolean): string {
    const isGlobe = this.camera.globeness > 0;
    return isGlobe || isLarge ? `${isGlobe ? 'globe' : 'flat'} ${this.getShift()}` : 'flat';
  }

  private getStrokeImage(state: LayerState, isPreview: boolean): StrokeImage {
    const { camera } = this;
    const { looks, path, points } = state;
    const startedAt = performance.now();
    const shift = this.getShift();
    const isGlobe = camera.globeness > 0;
    const margin = this.getMargin(state);
    const visible = this.getArea(margin);
    const isDetailed = path !== undefined && visible === null && !isGlobe && path.isLarge(shift, MAX_STROKE_POINTS);
    const key = `${shift} ${isGlobe} ${isDetailed} ${looks.hasDashes}`;
    const last = state.image;
    if (last !== null && last.key === key && (isPreview || !last.isReduced) &&
        (last.detail === null ? containsArea(last, visible, camera) : last.detail.suits(camera, this.pixelRatio))) {
      this.isCoarse ||= last.isReduced;
      if (last.looks !== looks) {
        looks.paintStrokes(points, path !== undefined);
        touchMapBuffer(last.buffer);
        last.looks = looks;
      }
      return last;
    }
    if (last !== null && last.looks === looks && isPreview && state.prepareMs > FREE_PREPARE_MS &&
        startedAt - state.preparedAt < state.prepareMs / PREVIEW_SHARE) {
      this.isCoarse = true;
      return last;
    }
    // Room to move around before the next image.
    const area = visible === null ? null : growArea(visible, 0.5);
    const pieceUnits = isGlobe ? getPieceUnits(camera.radiusPx) : Infinity;
    const limit = isPreview ? MAX_PREVIEW_STROKE_POINTS : MAX_STROKE_POINTS;
    let detail: PathDetail | null = null;
    let level: PathLevel | null = null;
    let isReduced: boolean;
    let weight = 1;
    if (path === undefined) {
      const drawn = this.addStrokes(state, points, area, pieceUnits, limit);
      weight = drawn.weight;
      isReduced = drawn.isDraft || (isPreview && weight > 1);
    } else if (isDetailed) {
      const { isReady, levels } = path.chooseScales(shift, HORIZON_POINTS);
      const drawn = this.addDetailedPaths(state, points, levels, shift, isPreview);
      ({ detail } = drawn);
      level = levels.at(-1)!;
      isReduced = !isReady || (isPreview && drawn.canRefine);
    } else {
      const { originX, originY } = camera;
      const chosen = path.choose({ area, isPreview, maxPoints: limit, originX, originY, shift });
      const drawn = this.addPaths(state, points, area, pieceUnits, chosen.level, limit);
      ({ level } = drawn);
      isReduced = !chosen.isReady || (isPreview && (level.shift > shift || drawn.thinning > 1));
    }
    looks.paintStrokes(points, path !== undefined);
    this.isCoarse ||= isReduced;
    const buffer = last?.buffer ?? createMapBuffer(points.words, 0);
    buffer.data = points.words;
    buffer.length = points.count * STROKE_WORDS;
    touchMapBuffer(buffer);
    state.image = {
      area, buffer, count: points.count, detail, isReduced, key, level, looks, maxWay: points.maxWay, originX: camera.originX, originY: camera.originY, weight,
    };
    state.preparedAt = performance.now();
    // A view at rest has more points than the ones on the way.
    if (isPreview) state.prepareMs = state.preparedAt - startedAt;
    return state.image;
  }

  /** Rows for a view up to the horizon, with as much detail as there are levels. With a mask only the ways that start at its rows. */
  private addDetailedPaths(
    state: LayerState, out: StrokePoints, levels: readonly PathLevel[], shift: number, isPreview: boolean, mask?: RowMask,
  ): { readonly canRefine: boolean; readonly detail: PathDetail } {
    // The squares can grow until they would hide short paths. After that there are fewer ways between rows.
    const maxCoarseness = 2 ** (state.path!.getSample().findShift(null, 0, 0, shift, Math.min(MAX_SHIFT, shift + 8), 0) - shift);
    let coarseness = Math.min(maxCoarseness, state.coarseness);
    // Ways of a level with many rows are short enough to leave some of them out as a whole.
    const known = levels.findIndex(({ count }) => count >= MAX_STROKE_POINTS);
    const depth = known < 0 ? levels.length - 1 : known;
    const createDetail = () => new PathDetail(this.camera, this.pixelRatio, coarseness);
    // A few ways tell how many points all of them have, and how many when each of them is on its own.
    const estimate = () => {
      let [all, cuts] = [0, 0];
      createDetail().visit(levels, mask, { depth, size: ESTIMATE_WAYS }, (_row, _x, _y, _hasNext, isCut = false) => {
        if (isCut) cuts += 1;
        else all += 1;
        return true;
      });
      return { all: all * ESTIMATE_WAYS, alone: (all + cuts) * ESTIMATE_WAYS };
    };
    let points = estimate();
    // Outlines have the same squares as the path, and views on the way the ones of the last view at rest.
    if (!isPreview && mask === undefined) {
      while (points.all > MAX_STROKE_POINTS && coarseness < maxCoarseness) {
        coarseness *= 2;
        points = estimate();
      }
      while (points.all < MAX_STROKE_POINTS / 2 && coarseness > 1) {
        coarseness /= 2;
        const finer = estimate();
        if (finer.all > MAX_STROKE_POINTS) {
          coarseness *= 2;
          break;
        }
        points = finer;
      }
      state.coarseness = coarseness;
    }
    const limit = (isPreview ? MAX_PREVIEW_STROKE_POINTS : MAX_STROKE_POINTS) * WAY_BUDGET;
    let thinning = points.all <= limit * 0.95 ? 1 : Math.max(2, Math.ceil(points.alone / limit * 1.05));
    const distances = this.getDistances(state);
    for (;;) {
      const detail = createDetail();
      out.clear();
      const isComplete = detail.visit(levels, mask, { depth, size: thinning }, (row, x, y, hasNext) => {
        out.add(x, y, row, hasNext, distances === null ? 0 : distances[row]!, toAltitude(state.altitude, row));
        return out.count < limit;
      });
      if (isComplete) return { canRefine: thinning > 1 || (coarseness > 1 && points.all < MAX_STROKE_POINTS / 2), detail };
      // The estimate was too low.
      thinning = Math.max(2, Math.ceil(thinning * 1.5));
    }
  }

  /**
   * Draws the rows of a scale, or of a coarser one when that adds too many
   * strokes for one frame. If that would hide short paths, it draws a sample of
   * the ways between rows. With a mask only the ways that start at its rows.
   */
  private addPaths(
    state: LayerState, out: StrokePoints, area: UnitArea | null, pieceUnits: number, first: PathLevel, maxPoints: number, mask?: RowMask,
  ): { readonly level: PathLevel; readonly thinning: number } {
    const { camera: { originX, originY } } = this;
    const { altitude, path } = state;
    const maxShift = Math.min(MAX_SHIFT, this.getShift() + 8);
    const distances = this.getDistances(state);
    let level = first;
    let thinning = 1;
    /** Whether no coarser scale takes the place of this one. */
    let isLast = false;
    for (;;) {
      out.clear();
      const { count, rows, x, y } = level;
      const visible = findBlocks(level.blocks, area, originX, originY);
      let size = 0;
      for (let index = 0; index < visible.length; index += 2) size += (visible[index + 1]! - visible[index]!) * BLOCK_ROWS;
      // Neighbors in the table can be far away from each other, so the blocks of many short paths can cover the world.
      const isWayVisible = size > maxPoints ? createWayTest(level, area, originX, originY) : null;
      const isEverything = isWayVisible === null && mask === undefined && thinning === 1;
      const isDrawn = (index: number, row: number, next: number): boolean => isInSample(row, thinning) &&
        (mask === undefined || (mask[row >>> 5]! >>> (row & 31) & 1) === 1) && (isWayVisible === null || isWayVisible(index, next));
      const add = (index: number, row: number, isVisible: boolean) => {
        out.add(x[index]!, y[index]!, row, isVisible, distances === null ? 0 : distances[row]!, toAltitude(altitude, row));
      };
      const getLimit = () => (isLast ? maxPoints * WAY_BUDGET : maxPoints);
      let seen = 0;
      /** Takes a coarser scale or fewer ways when there are too many points. */
      const reduce = (): boolean => {
        if (out.count <= getLimit()) return false;
        if (!isLast) {
          const coarser = level.shift + 2 > maxShift ? undefined : path!.getCoarser(level);
          isLast = coarser === undefined || hidesPaths(level.lines, coarser.lines, count);
          if (!isLast) {
            level = coarser!;
            return true;
          }
        }
        const total = out.count * size / Math.max(1, seen);
        if (total <= getLimit()) return false;
        thinning = getThinning(total, getLimit(), thinning);
        return true;
      };
      let isReduced = false;
      for (let index = 0; index < visible.length && !isReduced; index += 2) {
        const end = Math.min(count, visible[index + 1]! * BLOCK_ROWS);
        let isOpen = false;
        for (let at = visible[index]! * BLOCK_ROWS; at < end; at += 1) {
          const entry = rows[at]!;
          const row = entry & ~STROKE_START;
          const hasNext = at + 1 < count && rows[at + 1]! < STROKE_START;
          if (hasNext && (isEverything || isDrawn(at, row, at + 1))) {
            add(at, row, true);
            if (pieceUnits !== Infinity) {
              const next = rows[at + 1]!;
              this.trace.setLine(x[at]!, y[at]!, x[at + 1]!, y[at + 1]!, pieceUnits);
              this.addTrace(out, row, x[at]!, y[at]!, toAltitude(altitude, row), toAltitude(altitude, next), distances === null ? 0 : distances[row]!);
            }
            isOpen = true;
          } else if (isOpen) {
            add(at, row, false);
            isOpen = false;
          } else if (!hasNext && entry >= STROKE_START && (isEverything || isDrawn(at, row, at))) {
            // A path of one point is a dot.
            add(at, row, true);
            add(at, row, false);
          }
          seen += 1;
          if ((at & 1023) === 1023 && (isReduced = reduce())) break;
        }
        if (isOpen && !isReduced) add(end, rows[end]!, false);
      }
      if (!isReduced && !reduce()) return { level, thinning };
    }
  }

  /** @internal The rows of a path that the last frame shows. */
  getDrawnLevel(state: LayerData): PathLevel {
    return this.getStrokeImage(state as LayerState, false).level!;
  }

  areOrdersSettled(): boolean {
    return this.getLayers().every(({ order, path }) => (path ?? order).isSettled);
  }

  /** Goes on with the order of large tables for a few milliseconds. True when nothing is left to do. */
  prepareOrders(budgetMs: number): boolean {
    const endsAt = performance.now() + budgetMs;
    for (const { order, path } of this.getLayers()) {
      while (!(path ?? order).advance()) if (performance.now() >= endsAt) return false;
    }
    return true;
  }

  /** The same at once, for a frame without a sample of the rows. */
  finishOrders(): void {
    for (const state of this.getLayers()) {
      const { order, path } = state;
      if (path === undefined) order.finish();
      else {
        do this.getStrokeImage(state, false);
        while (!path.isSettled && (path.finish(), true));
      }
    }
  }

  /** Prepares the next scale of large paths before a zoom needs it, for a few milliseconds. False when there is nothing left to do. */
  prepareLevel(budgetMs: number): boolean {
    const endsAt = performance.now() + budgetMs;
    for (const { path } of this.getLayers()) while (path?.prepare() === false) if (performance.now() >= endsAt) return true;
    return false;
  }

  /** The points of a trace after its start and before its end. */
  private addTrace(out: StrokePoints, row: number, x: number, y: number, altitude: number, endAltitude: number, distance: number): void {
    const { trace } = this;
    let way = distance;
    for (let index = 1; index < trace.count - 1; index += 1) {
      way += Math.hypot(trace.x[index]! - trace.x[index - 1]!, trace.y[index]! - trace.y[index - 1]!);
      out.add(
        (x + trace.x[index]!) >>> 0, clampUnits(y + trace.y[index]!), row, true, way >>> 0,
        altitude + (endAltitude - altitude) * index / (trace.count - 1),
      );
    }
  }

  /** Steps from the start of a path to every row, for patterns that continue from row to row. Null when there are none. */
  private getDistances({ looks, path }: LayerState): Uint32Array | null {
    return looks.hasDashes && path !== undefined ? path.table.distances : null;
  }

  private addStrokes(
    state: LayerState, out: StrokePoints, area: UnitArea | null, pieceUnits: number, maxPoints: number,
  ): { readonly isDraft: boolean; readonly weight: number } {
    const { camera } = this;
    const { ends, order } = state;
    const { isDraft, rows, runs: [runs], weight } = order.getDrawn([area], camera.originX, camera.originY, maxPoints / 2, { ends });
    const total = runs!.reduce((sum, count, index) => sum + (index % 2 === 1 ? count : 0), 0);
    const limit = maxPoints * WAY_BUDGET;
    for (let step = 1; ;) {
      const seen = this.addRuns(state, out, rows, runs!, step, pieceUnits, limit);
      if (out.count <= limit) return { isDraft, weight: weight * step };
      // How many points a stroke needs is only known afterwards.
      step = Math.max(step + 1, Math.ceil(step * total / seen * 1.1));
    }
  }

  /** Every `step`th row of some runs, up to a number of points. Returns how many rows it looked at. */
  private addRuns(
    state: LayerState, out: StrokePoints, rows: Uint32Array, runs: readonly number[], step: number, pieceUnits: number, limit: number,
  ): number {
    out.clear();
    let seen = 0;
    for (let index = 0; index < runs.length; index += 2) {
      const [start, count] = [runs[index]!, runs[index + 1]!];
      for (let offset = 0; offset < count; offset += step) {
        const row = rows[start + Math.min(count - 1, offset + pickInGroup(offset / step, step))]!;
        if (this.isRowActive(row)) this.addStroke(state, out, row, pieceUnits);
        if (out.count > limit) return seen + offset + 1;
      }
      seen += count;
    }
    return seen;
  }

  private addStroke(state: LayerState, out: StrokePoints, row: number, pieceUnits: number): void {
    const { ends, layer, order: { positions } } = state;
    if (ends === undefined || (ends.valid !== null && (ends.valid[row >>> 5]! >>> (row & 31) & 1) === 0)) return;
    const [x, y] = [positions.x[row]!, positions.y[row]!];
    const altitude = toAltitude(state.altitude, row);
    const endAltitude = toAltitude(state.endAltitude, row);
    out.add(x, y, row, true, 0, altitude);
    if (layer.type === 'ray' && ends.isCurved === true) {
      this.trace.setRay(layer as MapRayLayer, this.options.columns, row, positions, ends, pieceUnits);
      this.addTrace(out, row, x, y, altitude, endAltitude, 0);
    } else if (pieceUnits !== Infinity) {
      this.trace.setLine(x, y, ends.x[row]!, ends.y[row]!, pieceUnits);
      this.addTrace(out, row, x, y, altitude, endAltitude, 0);
    }
    out.add(ends.x[row]!, ends.y[row]!, row, false, 0, endAltitude);
  }

  /** @internal One bit per selected row that is visible. */
  getSelectedMask(): RowMask {
    if (this.selectedMask !== null) return this.selectedMask;
    const { columns: { activeMask, sourceIndex: ids }, selectedRows = [] } = this.options;
    const { rowCount } = this;
    let mask: RowMask;
    if (selectedRows instanceof RowList && ids === undefined && selectedRows.rowCount <= rowCount) {
      ({ mask } = selectedRows);
      // A stream added rows meanwhile.
      if (mask.length < rowMaskLength(rowCount)) (mask = createRowMask([], rowCount)).set(selectedRows.mask);
    } else {
      mask = createRowMask([], rowCount);
      for (const id of selectedRows instanceof RowList ? selectedRows.read() : selectedRows) {
        const row = ids === undefined ? id : this.findRow(id);
        if (row >= 0 && row < rowCount) mask[row >>> 5]! |= 1 << (row & 31);
      }
    }
    return this.selectedMask = activeMask === undefined ? mask : combineRowMasks(mask, activeMask, 'intersect');
  }

  private getSelectionParts(isPreview: boolean): readonly MapPart[] {
    const count = getRowsCount(this.options.selectedRows);
    if (count === 0) return [];
    const parts = this.addCopies(this.getSelection(isPreview).parts);
    if (count <= MAX_HIGHLIGHTS) return parts;
    const mask = this.getSelectedMask();
    return this.getLayers().flatMap((state) => {
      if (state.layer.type !== 'point' || !state.order.isReady) return parts.filter(({ layerId }) => layerId === state.layer.id);
      const marks = this.createPointParts(state, isPreview, mask);
      return [...marks.map((part) => ({ ...part, haloColor: this.theme.selectedOverlayColor, haloPx: SELECTION_HALO_CSS_PX, opacity: 1 })), ...marks];
    });
  }

  private getSelection(isPreview: boolean): Highlight {
    const { camera } = this;
    const last = this.selection;
    const isLarge = getRowsCount(this.options.selectedRows) > MAX_HIGHLIGHTS;
    const scaleKey = this.getScaleKey(isLarge);
    const details = isLarge ? this.getLayers().map(({ image }) => image?.detail ?? null) : [];
    if (last !== null && details.every((detail, index) => detail === (this.selectionDetails[index] ?? null)) && this.selectionScale === scaleKey &&
        (last.window === null || containsArea(last.window, this.getArea(0), camera))) return last;
    if (last !== null && isPreview) {
      this.isCoarse = true;
      return last;
    }
    this.selectionScale = scaleKey;
    this.selectionDetails = details;
    const mask = this.getSelectedMask();
    const halo = this.theme.selectedOverlayColor;
    if (!isLarge) {
      const rows: number[] = [];
      for (let word = 0; word < mask.length; word += 1) {
        for (let bits = mask[word]!; bits !== 0; bits &= bits - 1) rows.push(word * 32 + 31 - Math.clz32(bits & -bits));
      }
      return this.selection = {
        parts: this.getLayers().flatMap((state) => this.createHighlight(state, rows, halo, SELECTION_HALO_CSS_PX)), window: null,
      };
    }
    const visible = this.getArea(Math.max(0, ...this.getLayers().map((state) => this.getMargin(state))));
    const area = visible === null ? null : growArea(visible, 0.5);
    const pieceUnits = camera.globeness > 0 ? getPieceUnits(camera.radiusPx) : Infinity;
    const parts = this.getLayers().flatMap((state) => {
      const { ends, layer, order, path } = state;
      // Every frame reads them from the rows of the layer.
      if (layer.type === 'point' && order.isReady) return [];
      if (path !== undefined) {
        const points = new StrokePoints();
        const { detail, level } = this.getStrokeImage(state, false);
        // The same rows as the path itself, but not the last word until it is ready.
        if (state.image!.isReduced) this.selectionScale = '';
        if (detail !== null) this.addDetailedPaths(state, points, path.chooseScales(this.getShift(), HORIZON_POINTS).levels, this.getShift(), false, mask);
        else this.addPaths(state, points, area, pieceUnits, level!, MAX_STROKE_POINTS, mask);
        return this.createStrokeHighlight(state, points, halo, SELECTION_HALO_CSS_PX);
      }
      const rows: number[] = [];
      const { isDraft, rows: drawn, runs: [runs = []] } = order.getDrawn([area], camera.originX, camera.originY, Infinity, { ends });
      if (isDraft) this.selectionScale = '';
      for (let index = 0; index < runs.length; index += 2) {
        for (let position = runs[index]!; position < runs[index]! + runs[index + 1]!; position += 1) {
          const row = drawn[position]!;
          if ((mask[row >>> 5]! >>> (row & 31) & 1) === 1) rows.push(row);
        }
      }
      // A sample is as good as all of them when they cover the screen.
      const step = Math.ceil(rows.length / MAX_HIGHLIGHTS);
      return this.createHighlight(state, rows.filter((_, index) => isInSample(index, step)), halo, SELECTION_HALO_CSS_PX);
    });
    return this.selection = { parts, window: { area, originX: camera.originX, originY: camera.originY } };
  }

  private createHover(): Highlight {
    const { hoverSourceIndex } = this.options;
    if (hoverSourceIndex == null) return { parts: [], window: null };
    const row = this.findRow(hoverSourceIndex);
    if (!this.isRowActive(row)) return { parts: [], window: null };
    const halo = this.theme.hoverColor;
    return { parts: this.getLayers().flatMap((state) => this.createHighlight(state, [row], halo, HOVER_HALO_CSS_PX)), window: null };
  }

  /** The marks of some rows with an outline. */
  private createHighlight(state: LayerState, rows: readonly number[], haloColor: HaloColor, haloPx: number): MapPart[] {
    const { layer, looks, order } = state;
    const { valid, x, y } = order.readPositions(rows);
    const marks: number[] = [];
    rows.forEach((row, index) => {
      if (!hasPosition(valid, index)) return;
      // Moves the positions of the marks together.
      x[marks.length] = x[index]!;
      y[marks.length] = y[index]!;
      marks.push(row);
    });
    let part: MapPointPart;
    if (layer.type === 'point') {
      if (marks.length === 0) return [];
      const words = new Uint32Array(marks.length * 2);
      const lookWords = new Uint32Array(marks.length * 2);
      const altitudes = state.altitude === undefined ? null : new Float32Array(marks.length);
      marks.forEach((row, index) => {
        words[index * 2] = x[index]!;
        words[index * 2 + 1] = y[index]!;
        lookWords[index * 2] = looks.getColor(row);
        lookWords[index * 2 + 1] = looks.getPointStyle(row);
        if (altitudes !== null) altitudes[index] = toAltitude(state.altitude, row);
      });
      part = {
        allRuns: null,
        altitudes: altitudes && copyRowValues(1, altitudes),
        contents: [],
        copy: 0,
        flags: null,
        haloColor: null,
        haloPx: 0,
        isHighlight: true,
        kept: [],
        kind: 'point',
        layerId: layer.id,
        looks: copyRowValues(2, lookWords),
        maxRadius: looks.maxRadius,
        opacity: this.options.opacityScale ?? 1,
        positions: copyRowValues(2, words),
        runs: [0, marks.length],
        weight: 1,
      };
    } else {
      const points = new StrokePoints();
      const pieceUnits = this.camera.globeness > 0 ? getPieceUnits(this.camera.radiusPx) : Infinity;
      const { path } = state;
      path?.table.finish();
      const distances = this.getDistances(state);
      const add = (row: number) => {
        if (path === undefined) {
          this.addStroke(state, points, row, pieceUnits);
          return;
        }
        // Nothing follows the end of a path or a single point.
        const nextRow = path.table.findNext(row, path.mask, path.connectsGaps);
        const next = nextRow < 0 ? row : nextRow;
        const { x: [fromX, toX], y: [fromY, toY] } = order.readPositions([row, next]);
        const [from, to] = [toAltitude(state.altitude, row), toAltitude(state.altitude, next)];
        const distance = distances === null ? 0 : distances[row]!;
        points.add(fromX!, fromY!, row, true, distance, from);
        if (pieceUnits !== Infinity) {
          this.trace.setLine(fromX!, fromY!, toX!, toY!, pieceUnits);
          this.addTrace(points, row, fromX!, fromY!, from, to, distance);
        }
        points.add(toX!, toY!, next, false, 0, to);
      };
      for (let step = 1; ; step *= 2) {
        points.clear();
        for (let group = 0; group * step < marks.length && points.count <= MAX_BUFFER_POINTS; group += 1) {
          add(marks[Math.min(marks.length - 1, group * step + pickInGroup(group, step))]!);
        }
        if (points.count <= MAX_BUFFER_POINTS) break;
      }
      return this.createStrokeHighlight(state, points, haloColor, haloPx);
    }
    return [{ ...part, haloColor, haloPx, opacity: 1 }, part];
  }

  private createStrokeHighlight(state: LayerState, points: StrokePoints, haloColor: HaloColor, haloPx: number): MapPart[] {
    if (points.count === 0) return [];
    state.looks.paintStrokes(points, state.path !== undefined);
    const part = this.createStrokePart(state, createMapBuffer(points.words, points.count * STROKE_WORDS), points.count, 1, points.maxWay);
    return [{ ...part, haloColor, haloPx, opacity: 1 }, part];
  }
}

/** The renderers keep what they have of the same object. */
function getValuesOf(known: ValuesByPositions, positions: MapRowValues, size: number, write: MapRowValues['write']): MapRowValues {
  const { length, version } = positions;
  let entry = known.get(positions);
  if (entry?.version !== version) known.set(positions, entry = { values: createRowValues(size, length, write), version });
  return Object.assign(entry.values, { length, write });
}

/** One of how many ways between rows has room. Ways of a sample do not share their ends. */
const getThinning = (points: number, limit: number, last = 1): number =>
  Math.max(last + 1, Math.ceil(points * (last === 1 ? 2 : last) / limit * 1.05));

const clampUnits = (units: number) => Math.min(WORLD_UNITS - 1, Math.max(0, units));

/** With the range of the rows before `start`. */
function getRange(
  columns: readonly (ArrayLike<number> | undefined)[], [first, last]: readonly [number, number] = [0, 0], start = 0,
): readonly [number, number] {
  let min = first;
  let max = last;
  for (const values of columns) {
    if (values === undefined) continue;
    for (let row = start; row < values.length; row += 1) {
      const value = values[row]!;
      if (value < min && value > -Infinity) min = value;
      if (value > max && value < Infinity) max = value;
    }
  }
  return [min, max];
}

function getPositionColumns(columns: MapColumns, key: string, isOptional = false): { readonly x: ArrayLike<number>; readonly y: ArrayLike<number> } {
  const [xKey, yKey] = JSON.parse(key) as [string | null, string];
  const x = xKey === null ? columns.x : columns.y[xKey]!;
  const y = columns.y[yKey]!;
  if (!isOptional && (x === undefined || y === undefined)) throw new TypeError(`The map needs the column "${x === undefined ? xKey : yKey}".`);
  return { x, y };
}

/** The part of an area that one copy of the world fills, as steps from the center of the copy. */
function getCopyArea(area: UnitArea | null, copy: number): UnitArea | null {
  if (area === null) return null;
  const shift = copy * WORLD_UNITS;
  return { ...area, maxX: Math.min(WORLD_UNITS / 2, area.maxX - shift), minX: Math.max(-WORLD_UNITS / 2, area.minX - shift) };
}

function growArea(area: UnitArea, share: number): UnitArea {
  const roomX = (area.maxX - area.minX) * share;
  const roomY = (area.maxY - area.minY) * share;
  return { maxX: area.maxX + roomX, maxY: area.maxY + roomY, minX: area.minX - roomX, minY: area.minY - roomY };
}

function containsArea(
  { area, originX, originY }: { readonly area: UnitArea | null; readonly originX: number; readonly originY: number },
  inner: UnitArea | null, camera: MapCamera,
): boolean {
  if (area === null) return true;
  if (inner === null) return false;
  const x = (camera.originX - originX) | 0;
  const y = camera.originY - originY;
  return inner.minX + x >= area.minX && inner.maxX + x <= area.maxX && inner.minY + y >= area.minY && inner.maxY + y <= area.maxY;
}
