import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { getRowsCount, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, createRowMask, rowMaskLength, type RowMask } from '../../client-data-view/core/rowMask.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { mixBits } from '../../plot-engine/core/mixBits.js';
import { hasOwnSource } from '../../plot-engine/core/rowNumbers.js';
import { boundColumns } from '../../xy-plot/core/columnCache.js';
import { findRow } from '../../xy-plot/core/sourceSelection.js';
import { hasSameStyles } from '../../xy-plot/core/styleColumns.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import {
  CHUNK_ROWS, copyRowValues, createMapBuffer, createRowValues, getPartWords, STROKE_WORDS, StrokePoints, touchMapBuffer, type MapBuffer, type MapRowValues,
} from './buffers.js';
import { MapCamera, type MapCameraState } from './camera.js';
import { NO_WAY } from './hiddenStrokes.js';
import { LookCache, MAX_KEPT_ROWS } from './lookCache.js';
import { getWorldCopies, toAltitude, WORLD_UNITS, type MapPositions } from './mercator.js';
import { PathDetail } from './pathDetail.js';
import { STROKE_START, type ChosenLevel, type PathLevel, type PathLevels } from './pathLevels.js';
import { DIRECT_ROWS, hasManyBehind, PathParts } from './pathParts.js';
import type { PointSource } from './pointCulling.js';
import { PointOrder, type DrawnRows, type DrawOptions } from './pointOrder.js';
import type { RowFlags } from './rowFlags.js';
import { RowLooks } from './rowLooks.js';
import { BLOCK_ROWS, findBlocks, hasPosition, isInSample, pickInGroup } from './spatialOrder.js';
import { getColumnRange } from './columnRange.js';
import { countSeries, DEFAULT_MAP_THEME, type ResolvedMapLayer, type ResolvedMapSpec } from './spec.js';
import { containsArea, coversView, type PathView } from './strokeCulling.js';
import { createReachTest, type StrokeTest } from './strokeReach.js';
import { createStrokeEnds, getPieceUnits, StrokeTrace, type StrokeEnds } from './strokeTrace.js';
import type { MapColumns, MapLooks, MapRayLayer, MapTheme } from './types.js';
import { getVisibleUnits, type UnitArea } from './viewport.js';

/** Rows of a point layer in one frame of a gesture. */
const MAX_POINTS = 3_000_000;
/** The same at rest. More of them come from an image, see `PointImages`. A slow GPU needs about 20 ms for so many. */
const MAX_DIRECT_POINTS = 131_072;
const MIN_PREVIEW_POINTS = 125_000;
const START_PREVIEW_POINTS = 1_000_000;
/** What is left of a preview that was too slow. */
const REDUCED_SHARE = 0.7;
/** Points of strokes that a frame takes from a list without a look at what they hide. */
const MAX_STROKE_POINTS = 1_000_000;
/** More of them can exceed a buffer of the GPU. Then an even sample is better than nothing. */
const MAX_BUFFER_POINTS = 4_000_000;
/** Strokes in front of another one that hide it, when they are not transparent. */
const MIN_LAYERS = 4;
const MAX_LAYERS = 254;
/** The rest of a stroke behind so many others that nobody sees it. */
const HIDDEN_OPACITY = 0.02;
/** Strokes in front of the others until an image has all of them. */
const MAX_FRONT_POINTS = 300_000;
/** What a frame may spend on them, and on strokes that would leave gaps. */
const FRONT_MS = 8;
const STROKE_MS = 16;
/** About how long a point of a stroke takes without its color, until a frame tells. */
const STROKE_POINT_MS = 1.5e-5;
/** So many rows that are not in front take as long as a point. */
const ROWS_PER_POINT = 4;
const MIN_STROKE_POINTS = 16_384;
/** So many strokes tell how many of them only pass by a view. */
const SHARE_ROWS = 1024;
/** Above this share a look at each of them takes longer than it saves. */
const MOST_NEAR = 0.6;
/** Without a GPU a thousand long strokes take about 3 ms, and the page waits for them. The other ones follow in an image. */
const SOFTWARE_SHARE = 1 / 256;
/** Highlights of more rows only cover the visible area, and points then come from the rows of their layer. */
const MAX_HIGHLIGHTS = 250_000;
const SELECTION_HALO_CSS_PX = 2;
const HOVER_HALO_CSS_PX = 2.5;
/** Preparing strokes for a preview takes at most this share of the time. */
const PREVIEW_SHARE = 0.25;
const FREE_PREPARE_MS = 5;
/** What a frame may spend on the colors and styles of rows that were never drawn before. */
const NEW_LOOKS_MS = 8;
const MIN_NEW_LOOKS = 32_768;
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
  /** Whether rows of a stream are in front of the others, until they get their places between them. */
  readonly hasTail: boolean;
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
  /** To leave out the rows that others hide. Null when that is not possible. */
  readonly source: (PointSource & {
    /** Changes with the opacities and styles of the points, and with their colors when these are not the same for all points. */
    readonly looksKey: unknown;
    /** Colors and styles for some positions, one after the other. */
    readonly readLooks: (positions: Uint32Array, out: Uint32Array) => void;
    /** Of all points, or null when they can differ. */
    readonly shape: number | null;
  }) | null;
}

export interface MapStrokePart extends MapPartBase {
  /** All visible strokes from back to front, in parts with a number of points, when this one only has the ones in front. */
  readonly all: ((getMaxPoints: () => number) => Iterable<MapStrokePart>) | null;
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
  /** See `MapStrokePart`. The layer has the looks of the moment. */
  readonly all: ((state: LayerState, getMaxPoints: () => number) => Iterable<MapStrokePart>) | null;
  /** Null contains the whole world. */
  readonly area: UnitArea | null;
  readonly buffer: MapBuffer;
  readonly count: number;
  /** Position after the last row in the order, for strokes without a path. */
  readonly end: number;
  /** Whether a gesture left out strokes behind others, when a view at rest may have all of them. */
  readonly isCulled: boolean;
  /** A preview that a frame without a gesture replaces. */
  readonly isReduced: boolean;
  readonly key: string;
  /** The rows of a path that it shows, and the view they were made for. */
  readonly level: PathLevel | null;
  readonly view: PathView | null;
  /** What its colors come from. */
  looks: RowLooks;
  readonly maxWay: number;
  /** The one of the layer when the colors were made. */
  opacity: number;
  readonly originX: number;
  readonly originY: number;
  /** The longest piece of a curve, which depends on the size of the globe. */
  readonly pieceUnits: number;
  readonly weight: number;
}

/** Strokes of a part of a layer. */
interface StrokeState {
  image: StrokeImage | null;
  readonly points: StrokePoints;
  prepareMs: number;
  preparedAt: number;
}

/** Which ways of a path to draw. */
interface WayOptions {
  /** Paths of a pixel, one behind the other. */
  readonly layers: number;
  readonly mask?: RowMask | undefined;
  readonly pieceUnits: number;
  /** One of so many ways. */
  readonly thinning: number;
}

/** How many points of strokes a frame has room for. */
interface StrokeRoom {
  /** With the ones that only cover others. */
  readonly front: number;
  /** Up to so many it has all strokes that are visible, or else an even sample. */
  readonly most: number;
}

/** A row of a level, and the run of blocks with it. */
interface WayPlace {
  readonly place: number;
  readonly run: number;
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
  readonly path: PathParts | undefined;
  readonly endAltitude: ArrayLike<number> | undefined;
}

/** Values of the rows with some positions, for the version of the positions. */
type ValuesByPositions = WeakMap<MapRowValues, { readonly values: MapRowValues; readonly version: number }>;
type LooksByPositions = WeakMap<MapRowValues, { readonly cache: LookCache; readonly version: number }>;

interface LayerState extends LayerData {
  altitudes: ValuesByPositions;
  lookBuffer: MapBuffer | null;
  lookCaches: LooksByPositions;
  lookValues: ValuesByPositions;
  /** By part for paths. The rows of a stream change nothing about the ones before them. */
  readonly selected: Map<PathLevels | undefined, Selected>;
  /** The same. Without a path a part starts at a position in the order. */
  readonly strokes: Map<PathLevels | number, StrokeState>;
}

interface CachedOrder {
  readonly createdAt: number;
  readonly order: PointOrder;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
}

/** Browsers take up to about so long to give shared memory back. */
const MEMORY_MS = 20_000;

/** Rows that get an outline in front of all layers. */
interface Highlight {
  parts: MapPart[];
  /** The area that the parts contain, when they do not contain every row. */
  window: { readonly area: UnitArea | null; readonly originX: number; readonly originY: number } | null;
}

/** The selected rows of a layer or of a part of its paths. */
interface Selected extends Highlight {
  /** The strokes of the layer that these ones are some of. */
  readonly level: PathLevel | null;
  readonly mask: RowMask;
  /** See `getScaleKey`. Empty when it is only a sample. */
  readonly scale: string;
}

/** About how many of some rows are near, more than 0. */
function measureShare(rows: Uint32Array, runs: readonly number[], isNear: NonNullable<StrokeTest>): number {
  let [seen, near] = [0, 0];
  const total = runs.reduce((sum, count, index) => sum + (index % 2 === 1 ? count : 0), 0);
  const step = Math.max(1, total / SHARE_ROWS);
  for (let index = 0, offset = 0; index < runs.length; index += 2) {
    for (; offset < runs[index + 1]!; offset += step) {
      seen += 1;
      if (isNear(rows[runs[index]! + Math.floor(offset)]!)) near += 1;
    }
    offset -= runs[index + 1]!;
  }
  return Math.max(1, near) / Math.max(1, seen);
}

/** The part of a frame for some of the rows of a layer. */
function getShare({ front, most }: StrokeRoom, share: number): StrokeRoom {
  const getRoom = (points: number) => Math.max(points * share, Math.min(points, MIN_STROKE_POINTS));
  return { front: getRoom(front), most: getRoom(most) };
}

/** As many points as fit into a frame. */
class PointBudget {
  min = MIN_PREVIEW_POINTS;
  points = START_PREVIEW_POINTS;
  /** Points that were too many for the GPU. */
  limit = Infinity;
  /** Frames since the last one that was too slow. */
  private steadyFrames = 0;

  get isFarFromLimit(): boolean {
    return this.points < this.limit * 0.75;
  }

  /** Slow just below the limit, since every frame that exceeds it is late. After some time without one, there is room for more. */
  grow(max: number): void {
    this.steadyFrames += 1;
    const growth = this.isFarFromLimit ? 1.1 : Math.min(1.1, 1.0005 + this.steadyFrames ** 2 * 5e-8);
    this.points = Math.min(max, this.points * growth);
  }

  reduce(share: number): void {
    const points = this.points * Math.min(REDUCED_SHARE, Math.max(0.2, share));
    this.limit = points / REDUCED_SHARE;
    this.steadyFrames = 0;
    this.points = Math.max(this.min, points);
  }
}

/** Prepares what the renderers draw, and keeps it as long as nothing changes. */
export class MapScene {
  /** Whether the last frame left something out that a frame without a gesture shows. */
  isCoarse = false;
  camera: MapCamera;
  private readonly endsByPositions = new WeakMap<Uint32Array, { count: number; key: string; ends: StrokeEnds; sources: readonly unknown[] }[]>();
  private readonly endOrders = new WeakMap<StrokeEnds, PointOrder>();
  private hover: Highlight | null = null;
  private hoverKey = '';
  private layers: LayerState[] | null = null;
  /** The layers before the last change, whose paths can still be useful. */
  private lastLayers: readonly LayerState[] = [];
  /** The last time that data went that had only been there for a moment. */
  private hurriedAt = -Infinity;
  private readonly orders = new Map<string, CachedOrder>();
  private pixelRatio = 1;
  /** Of the last frame. */
  private budget = new PointBudget();
  /** Grows with the images of gestures, which can have more points than one frame has time for. */
  private readonly previewBudget = this.budget;
  private readonly restBudget = new PointBudget();
  /** Of the strokes that fit into a frame. */
  private strokeShare = 1;
  /** What a point of them took lately. */
  private strokePointMs = STROKE_POINT_MS;
  private maxHighlights = MAX_HIGHLIGHTS;
  private maxDirectPoints = MAX_DIRECT_POINTS;
  private maxPoints = MAX_POINTS;
  private selectedMask: RowMask | null = null;
  /** The one before a stream added rows. */
  private lastSelectedMask: RowMask | null = null;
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
    if (next.selectedRows !== previous.selectedRows) this.selectedMask = this.lastSelectedMask = null;
    if (next.selectedRows !== previous.selectedRows || next.theme !== previous.theme) for (const { selected } of this.layers ?? []) selected.clear();
    if (next.hoverSourceIndex !== previous.hoverSourceIndex || next.theme !== previous.theme) this.hover = null;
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
    const layers = this.getLayers();
    this.options = { ...this.options, columns };
    for (const [key, { createdAt, order }] of this.orders) {
      const { x, y } = getPositionColumns(columns, key);
      order.append({ x, y }, columns.activeMask);
      this.orders.set(key, { createdAt, order, x, y });
    }
    const selectedMask = continues(columns.activeMask ?? null, previous.activeMask ?? null) ? this.selectedMask ?? this.lastSelectedMask : null;
    this.resetLayers();
    this.lastSelectedMask = selectedMask;
    this.lastLayers = [];
    if (this.hasSelectedRows(start)) for (const { selected } of layers) selected.clear();
    this.layers = this.createLayers(layers, start);
    // The looks of the rows before stay as well.
    this.layers.forEach((state, index) => {
      const old = layers[index];
      if (old === undefined || old.looks.isUniform !== state.looks.isUniform) return;
      state.altitudes = old.altitudes;
      state.lookCaches = old.lookCaches;
      state.lookValues = old.lookValues;
    });
    if (start > columns.x.length) throw new RangeError('A stream can only add rows.');
  }

  /** Whether a row from `start` on is selected, for source indices that grow with the rows. An application can select rows before they arrive. */
  private hasSelectedRows(start: number): boolean {
    const { columns: { sourceIndex }, selectedRows = [] } = this.options;
    const first = sourceIndex?.[start] ?? start;
    return selectedRows instanceof RowList ? selectedRows.rowCount > first : selectedRows.some((id) => id >= first);
  }

  /** The processor does the work of the GPU. */
  useSoftware(): void {
    this.strokeShare = SOFTWARE_SHARE;
    this.maxHighlights = MAX_HIGHLIGHTS * SOFTWARE_SHARE;
    this.maxPoints = MIN_PREVIEW_POINTS / 8;
    for (const budget of [this.previewBudget, this.restBudget]) budget.min = budget.points = this.maxPoints;
  }

  /** Draws fewer rows in the next frame like the last one, since the GPU is still busy with it, or since it only has time for a `share` of them. */
  reducePreview(share = REDUCED_SHARE): void {
    const { budget, previewBudget, restBudget } = this;
    budget.reduce(share);
    // Both draw their points directly, as long as a gesture has no image.
    for (const own of [previewBudget, restBudget]) own.points = Math.min(own.points, budget.points);
  }

  /** Whether the next frame can have clearly more points than the last one. */
  get isGrowing(): boolean {
    return this.budget === this.previewBudget && this.budget.points < this.maxPoints && this.budget.isFarFromLimit;
  }

  getFrame(isPreview: boolean): MapFrame & { readonly parts: readonly MapPart[] } {
    this.budget = isPreview ? this.previewBudget : this.restBudget;
    return this.createFrame(isPreview, true);
  }

  /** The marks of an image that is drawn in steps, with more space on every side in CSS pixels, and without the hovered row. */
  getImageFrame(isPreview: boolean, room: number): MapFrame & { readonly parts: readonly MapPart[] } {
    const { budget, camera } = this;
    [this.budget, this.camera, this.maxDirectPoints] = [this.previewBudget, camera.withRoom(room), this.maxPoints];
    // It has more time than one frame.
    this.budget.limit = Infinity;
    try {
      return this.createFrame(isPreview, false);
    } finally {
      [this.budget, this.camera, this.maxDirectPoints] = [budget, camera, MAX_DIRECT_POINTS];
    }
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
    // Strokes follow the surface of a globe, and the row after a new one can come later.
    const hoverKey = [this.getScaleKey(false), ...this.getLayers().map(({ path }) => path?.shownRows)].join();
    if (hoverKey !== this.hoverKey) this.hover = null;
    this.hoverKey = hoverKey;
    return this.withOpacity(this.addCopies((this.hover ??= this.createHover()).parts));
  }

  private withOpacity(parts: readonly MapPart[]): readonly MapPart[] {
    const { opacityScale: opacity = 1 } = this.options;
    return parts.map((part) => (part.haloColor === null ? { ...part, opacity } : part));
  }

  private createFrame(isPreview: boolean, hasHover: boolean): MapFrame & { readonly parts: readonly MapPart[] } {
    this.isCoarse = false;
    const parts: MapPart[] = [];
    // The sample of a view at rest only shows until all of its points are ready.
    this.budget.grow(isPreview ? this.maxPoints : Math.min(this.maxPoints, START_PREVIEW_POINTS));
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
        this.dropOrder(key, cached);
        continue;
      }
      if (isBound && x === cached.x && y === cached.y) continue;
      if (cached.order.matches({ x, y })) this.orders.set(key, { ...cached, x, y });
      else this.dropOrder(key, cached);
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
      if (!isTurned) [state.lookBuffer, state.lookCaches, state.lookValues] = [last.lookBuffer, last.lookCaches, last.lookValues];
    });
  }

  private dropOrder(key: string, { createdAt, order }: CachedOrder): void {
    this.orders.delete(key);
    order.cancel();
    if (performance.now() - createdAt < MEMORY_MS) this.hurriedAt = performance.now();
  }

  /** Whether other data come and go so quickly that the ones of now will not stay long either. */
  private get isHurried(): boolean {
    return performance.now() - this.hurriedAt < MEMORY_MS;
  }

  private resetLayers(): void {
    this.hover = null;
    this.lastLayers = this.layers ?? this.lastLayers;
    this.layers = null;
    this.selectedMask = this.lastSelectedMask = null;
  }

  /** The rows of a path, which stay the same as long as only their looks change. */
  private getPath(layer: ResolvedMapLayer, points: PointOrder, altitude: ArrayLike<number> | undefined, others: readonly LayerState[]): PathParts {
    const { columns: { activeMask, series } } = this.options;
    const connectsGaps = layer.type === 'line' && layer.connectGaps === true;
    const columns = { altitude, points, series, seriesCount: this.seriesCount };
    const paths = others.flatMap(({ path }) => (path?.matches(columns) === true ? path : []));
    return paths.find((path) => path.mask === activeMask && path.connectsGaps === connectsGaps) ??
      new PathParts(columns, activeMask, connectsGaps, paths[0]);
  }

  /** `previous` are the layers before the rows from `start` were added. */
  private createLayers(previous: readonly LayerState[] = [], start = 0): LayerState[] {
    const { columns, spec } = this.options;
    this.seriesCount = countSeries(columns, start === 0 ? 1 : this.seriesCount, start);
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
      old?.path?.append({ altitude, points: order, series: columns.series, seriesCount: this.seriesCount }, columns.activeMask);
      const path = layer.type === 'line' ? this.getPath(layer, order, altitude, [...layers, ...old === undefined ? this.lastLayers : [old]]) : undefined;
      const last = path === undefined ? undefined : old ?? this.lastLayers.find((state) => state.path === path && state.layer.id === layer.id);
      layers.push({
        altitude,
        altitudeRange: this.getAltitudeRange([altitude, endAltitude === altitude ? undefined : endAltitude], old?.altitudeRange, old && start),
        altitudes: new WeakMap(),
        endAltitude,
        ends,
        layer,
        lookBuffer: null,
        lookCaches: new WeakMap(),
        lookValues: new WeakMap(),
        looks: new RowLooks(layer, spec, index, columns, this.seriesCount, palette, old && { looks: old.looks, start }),
        order,
        path,
        selected: old?.selected ?? new Map(),
        strokes: (path === undefined && old?.order === order ? old : last)?.strokes ?? new Map(),
      });
    });
    const orders = new Map([...this.orders.values()].map(({ order }) => [order, [] as MapPositions[]]));
    for (const { ends, order } of layers) if (ends !== undefined) orders.set(order, [...orders.get(order) ?? [], ends]);
    for (const [order, ends] of orders) order.setEnds(ends);
    return layers;
  }

  /** A layer as the rows have it that a filter hides, when a formula calculates their altitude or length. The rows with a value need the other one. */
  getPlainLayer(state: LayerData): { readonly state: LayerData; readonly valueRows: RowMask } | null {
    const { columns } = this.options;
    const { altitude, endAltitude, layer } = state;
    const length = layer.type === 'ray' && layer.lengthKey !== undefined ? columns.y[layer.lengthKey] : undefined;
    const valueRows = getValueRows(columns, [altitude, endAltitude, length]);
    if (valueRows === null) return null;
    const [low, high] = [altitude, endAltitude].map((values) => getValueRows(columns, [values]) === null ? values : undefined);
    const plain = {
      ...state, altitude: low, altitudeRange: low === undefined && high === undefined ? [0, 0] as const : state.altitudeRange, endAltitude: high,
    };
    if (layer.type !== 'ray' || getValueRows(columns, [length]) === null) return { state: plain, valueRows };
    const plainLayer = { ...layer, lengthKey: undefined };
    const starts = this.getOrder(layer.xKey, layer.yKey);
    const ends = this.getEnds(plainLayer, starts.positions);
    return { state: { ...plain, ends, layer: plainLayer, order: this.getEndOrder(starts, ends) }, valueRows };
  }

  /** With the range of the rows before `start`, and with zero. */
  private getAltitudeRange(columns: readonly (ArrayLike<number> | undefined)[], [min, max]: readonly [number, number] = [0, 0], start = 0): readonly [number, number] {
    const ranges = columns.flatMap((values) => (values === undefined ? [] : [getColumnRange(this.options.columns, values, start)]));
    return [Math.min(min, ...ranges.map((range) => range.min)), Math.max(max, ...ranges.map((range) => range.max))];
  }

  private getEnds(layer: Parameters<typeof createStrokeEnds>[0], { count, x }: MapPositions): StrokeEnds {
    const { columns, spec } = this.options;
    if (!boundColumns.has(columns as unknown as XyColumns)) return createStrokeEnds(layer, columns);
    // A client view changes the filter often, but never the positions. A layer needs up to two of them, see `getPlainLayer`.
    const maxKnown = spec.layers.length * 2;
    const keys = layer.type === 'segment' ? [layer.endXKey, layer.endYKey] : [layer.angleKey, layer.lengthKey];
    const key = JSON.stringify(layer.type === 'segment' ? keys : [...keys, layer.length]);
    // A transformation replaces a column.
    const sources = keys.map((name) => (name === undefined ? undefined : columns.y[name]));
    const known = this.endsByPositions.get(x) ?? [];
    const entry = known.find((other) => other.key === key && other.count === count && other.sources.every((source, index) => source === sources[index]));
    const next = entry ?? { count, ends: createStrokeEnds(layer, columns), key, sources };
    this.endsByPositions.set(x, [next, ...known.filter((other) => other.key !== key)].slice(0, maxKnown));
    return next.ends;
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
    const order = known ?? new PointOrder({ ...positions, valid }, null, { isBrief: this.isHurried });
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
      const order = new PointOrder(null, { x, y }, { isBrief: this.isHurried, isHashed: !boundColumns.has(columns as unknown as XyColumns) });
      order.setMask(columns.activeMask);
      cached = { createdAt: performance.now(), order, x, y };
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
    const copies = this.getCopies();
    const drawn = this.getDrawn(state, { ...this.getRoom(state), isAtRest: !isPreview, limit: Math.min(this.maxDirectPoints, this.maxPoints), mask });
    const { flags, isDraft, kept, rows, runs, values, weight } = drawn;
    if (values.length === 0) return [];
    const [altitudes, looks] = [this.getAltitudes(state, drawn), this.getLooks(state, drawn)];
    const table = drawn.source?.table ?? null;
    // Styles would change places when the order is ready.
    const isKnown = drawn.source !== null && altitudes === null && (table === null || state.looks.isUniform);
    if (isPreview ? isDraft || weight > 1 : isDraft && !isKnown) this.isCoarse = true;
    // An image can still need these rows when others have their positions already.
    const cache = this.getLookCache(state, values);
    const isKept = (drawn.allRuns ?? runs).flat().reduce((sum, count, index) => sum + (index & 1) * count, 0) <= MAX_KEPT_ROWS;
    const source = !isKnown ? null : {
      ...drawn.source,
      looksKey: 'data' in looks ? `${looks.data[0]! >>> 24} ${looks.data[1]!}` : looks,
      readLooks: (positions: Uint32Array, out: Uint32Array) => {
        if ('data' in looks) for (let index = 0; index < positions.length * 2; index += 1) out[index] = looks.data[index & 1]!;
        else if (table !== null) state.looks.writePoints(positions, out);
        else cache[isKept ? 'read' : 'readOnce'](rows, positions, out, state.looks.writePoints);
      },
      shape: state.looks.commonShape,
    };
    const allRuns = drawn.allRuns ?? (table !== null && source !== null && !isPreview ? runs : null);
    return copies.flatMap((copy, index) => (runs[index]!.length === 0 && !allRuns?.[index]?.length ? [] : [{
      allRuns: allRuns && allRuns[index]!,
      altitudes,
      contents: [order.contents, state.looks, state.altitude, mask],
      copy,
      flags,
      haloColor: null,
      haloPx: 0,
      hasTail: drawn.hasTail,
      isHighlight: mask !== undefined,
      kept: kept === null ? [] : [kept, ...[state.lookValues, state.altitudes].flatMap((known) => known.get(kept)?.values ?? [])],
      kind: 'point',
      layerId: layer.id,
      looks,
      maxRadius: state.looks.maxRadius,
      opacity: this.options.opacityScale ?? 1,
      positions: values,
      runs: runs[index]!,
      source,
      weight,
    }]));
  }

  /** With the horizon in view, every copy of the world has all marks. Without a GPU they share the ones of a frame. */
  private getCopyShare(visible: UnitArea | null): number {
    return visible === null && this.strokeShare < 1 ? 1 / this.getCopies().length : 1;
  }

  private getDrawn(state: LayerState, options: DrawOptions): DrawnRows {
    const { camera: { originX, originY } } = this;
    const area = this.getArea(this.getMargin(state));
    const budget = this.budget.points * this.getCopyShare(area);
    return state.order.getDrawn(
      this.getCopies().map((copy) => getCopyArea(area, copy)), originX, originY, options.mask === undefined ? budget : budget / 2, options,
    );
  }

  private getLooks(state: LayerState, { rows, values }: DrawnRows): MapBuffer | MapRowValues {
    const { looks } = state;
    if (looks.isUniform) {
      if (state.lookBuffer === null) looks.writePoints(Uint32Array.of(0), (state.lookBuffer = createMapBuffer(new Uint32Array(2))).data as Uint32Array);
      return state.lookBuffer;
    }
    const cache = this.getLookCache(state, values);
    return getValuesOf(state.lookValues, values, 2, (start, count, out) => cache.readRange(rows, start, count, out, looks.writePoints));
  }

  private getLookCache({ lookCaches, looks }: LayerState, values: MapRowValues): LookCache {
    let known = lookCaches.get(values);
    if (known?.version !== values.version) lookCaches.set(values, known = { cache: new LookCache(looks.rowMs), version: values.version });
    return known.cache;
  }

  /** So that a frame never waits for the looks of many rows that it is the first one to draw. */
  private getRoom(state: LayerState): DrawOptions {
    const { looks } = state;
    const { points } = this.budget;
    if (looks.isUniform) return { draftRows: points };
    const getMaxRows = (rowMs: number) => Math.max(MIN_NEW_LOOKS, NEW_LOOKS_MS / rowMs);
    return {
      draftRows: Math.min(getMaxRows(looks.rowMs), points),
      hasRoom: (values, runs) => {
        const cache = this.getLookCache(state, values);
        return runs.reduce((sum, own) => sum + cache.countMissing(own), 0) <= getMaxRows(cache.rowMs);
      },
    };
  }

  private getAltitudes({ altitude, altitudes }: LayerState, { rows, values }: DrawnRows): MapRowValues | null {
    return altitude === undefined ? null : getValuesOf(altitudes, values, 1, (start, count, out) => {
      const floats = new Float32Array(out.buffer, out.byteOffset, count);
      for (let index = 0; index < count; index += 1) floats[index] = toAltitude(altitude, rows[start + index]!);
    });
  }

  private createStrokeParts(state: LayerState, isPreview: boolean): MapPart[] {
    return this.getStrokeImages(state, isPreview).flatMap(({ image, points: { weights } }) => {
      // A sample can miss the only strokes in view.
      if (image === null || (image.count === 0 && image.all === null)) return [];
      const part = this.createStrokePart(state, image.buffer, image.count, image.weight, image.maxWay);
      const { all } = image;
      // The others follow when the gesture rests.
      if (isPreview && all !== null) this.isCoarse = true;
      // The colors have it already.
      return [{ ...part, all: all && ((getMaxPoints) => all(state, getMaxPoints)), ...(weights !== null && { opacity: 1 }) }];
    });
  }

  /** The strokes of a layer from back to front, which are in parts while a stream adds rows. */
  private getStrokeImages(state: LayerState, isPreview: boolean): readonly StrokeState[] {
    const { path, selected, strokes } = state;
    const visible = this.getArea(this.getMargin(state));
    const room = this.getStrokeRoom(state, visible);
    if (path === undefined) return this.getLooseStrokes(state, visible, room, isPreview);
    const view = this.getPathView(state, visible, isPreview);
    const before = path.parts.at(-1);
    path.update(view);
    if (!path.hasAllRows) this.isCoarse = true;
    const { parts } = path;
    const last = parts.at(-1);
    // Its memory is still of use for the same rows and a few more.
    const spare = strokes.get(before!);
    if (spare !== undefined && !parts.includes(before!) && !strokes.has(last!)) strokes.set(last!, { ...spare, image: spare.image && { ...spare.image, count: 0, key: '' } });
    for (const known of [selected, strokes]) for (const part of known.keys()) if (!parts.includes(part as PathLevels)) known.delete(part as PathLevels);
    const rows = parts.reduce((sum, { table }) => sum + table.rowCount, 0);
    return parts.map((part) => this.updateStrokes(state, part, view, visible, getShare(room, part.table.rowCount / rows), isPreview));
  }

  /** The same without paths. New rows are behind the others in the order, until it is made again. */
  private getLooseStrokes(state: LayerState, visible: UnitArea | null, room: StrokeRoom, isPreview: boolean): readonly StrokeState[] {
    const { order, strokes } = state;
    const count = order.isReady ? order.length : 0;
    const known = [...strokes].map(([start, { image }]) => ({ end: image!.end, start: start as number }));
    const last = known.at(-1)?.end ?? 0;
    // Few rows are drawn again together with the ones behind them.
    const joined = known.findIndex((part) => count > last && (count - part.start <= DIRECT_ROWS || hasManyBehind(part, count)));
    const parts = joined >= 0 ? [...known.slice(0, joined), { end: count, start: known[joined]!.start }]
      : count > last || known.length === 0 ? [...known, { end: count, start: last }] : known;
    const drawn: StrokeState[] = [];
    for (const { end, start } of parts) {
      const own = this.updateStrokes(state, start, null, visible, getShare(room, 1 - start / Math.max(1, count)), isPreview, end);
      drawn.push(own);
      // Another view needs only one part.
      if (own.image!.end === count) break;
    }
    const shown = drawn.at(-1)!.image!.end;
    for (const [start, own] of strokes) {
      if (drawn.includes(own)) continue;
      if (start as number < shown) strokes.delete(start);
      // Still without the ones before them, since a gesture had no time for that.
      else drawn.push(own);
    }
    return drawn;
  }

  private createStrokePart({ layer, looks, path }: LayerState, points: MapBuffer, count: number, weight: number, maxWay: number): MapStrokePart {
    return {
      all: null,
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

  private getStrokeRoom({ looks: { pointMs } }: LayerState, visible: UnitArea | null): StrokeRoom {
    // A GPU that is too slow for the points of a preview is so for strokes as well.
    const share = Math.min(this.strokeShare, this.budget.points / START_PREVIEW_POINTS) * this.getCopyShare(visible);
    const getMost = (budgetMs: number) => Math.max(MIN_STROKE_POINTS, budgetMs / (this.strokePointMs + pointMs));
    return { front: Math.min(MAX_FRONT_POINTS * share, getMost(FRONT_MS)), most: Math.min(MAX_STROKE_POINTS * share, getMost(STROKE_MS)) };
  }

  /** Strokes for a view, which often still has the ones of the last one. */
  private updateStrokes(
    state: LayerState, part: PathLevels | number, view: PathView | null, visible: UnitArea | null, room: StrokeRoom, isPreview: boolean, end = 0,
  ): StrokeState {
    const { camera } = this;
    const { looks } = state;
    const { opacityScale: opacity = 1 } = this.options;
    const startedAt = performance.now();
    const [path, first] = typeof part === 'number' ? [undefined, part] : [part, 0];
    let strokes = state.strokes.get(part);
    if (strokes === undefined) state.strokes.set(part, strokes = { image: null, points: new StrokePoints(), prepareMs: 0, preparedAt: 0 });
    const { points } = strokes;
    let { image: last } = strokes;
    const isGlobe = camera.globeness > 0;
    const pieceUnits = isGlobe ? getPieceUnits(camera.radiusPx) : Infinity;
    const key = `${this.getShift()} ${isGlobe} ${looks.hasDashes} ${view === null ? `${state.order.version} ${state.ends?.isCurved}` : view.layers}`;
    const isPainted = last?.looks.origin === looks.origin && (points.weights === null || last.opacity === opacity);
    let chosen: ChosenLevel | undefined;
    if (last !== null && last.key === key && last.end >= end && (isPreview || !last.isReduced) &&
        (last.view === null || last.level!.cover === null ? containsArea(last.area, last, visible, camera) : coversView(last.view, view!))) {
      if (last.isCulled && !isPreview) {
        chosen = path!.choose(view!);
        if (chosen.isReady && chosen.level === last.level) last = strokes.image = { ...last, isCulled: false };
      }
      if ((isPreview || !last.isCulled) && (isPainted || (points.count <= room.most * 2 && last.pieceUnits === pieceUnits))) {
        this.isCoarse ||= last.isReduced || last.isCulled;
        if (!isPainted) {
          looks.paintStrokes(points, path !== undefined, opacity);
          touchMapBuffer(last.buffer);
          last.looks = looks;
          last.opacity = opacity;
        }
        return strokes;
      }
    }
    if (last !== null && last.looks.origin === looks.origin && last.count > 0 && isPreview && strokes.prepareMs > FREE_PREPARE_MS &&
        startedAt - strokes.preparedAt < strokes.prepareMs / PREVIEW_SHARE) {
      this.isCoarse = true;
      return strokes;
    }
    // Room to move around before the next image.
    const area = visible === null ? null : growArea(visible, 0.5);
    chosen ??= path?.choose(view!);
    // Still the same sample.
    if (chosen?.isReady === false && last !== null && last.level === chosen.level && last.key === key && last.looks.origin === looks.origin &&
        containsArea(last.area, last, visible, camera)) {
      this.isCoarse = true;
      return strokes;
    }
    const getAll = (level: ChosenLevel): StrokeImage['all'] => (own, getMaxPoints) => this.createWays(own, level, pieceUnits, getMaxPoints);
    // Until the image has all strokes, a sample of them is as good as another one.
    if (chosen?.isReady === true && !isPreview && isPainted && last !== null && (last.isReduced || last.isCulled) && last.key === key && last.count >= MIN_STROKE_POINTS &&
        (chosen.level.readAll !== undefined || chosen.level.count > room.most) && containsArea(last.area, last, visible, camera)) {
      strokes.image = { ...last, all: getAll(chosen), isCulled: false, isReduced: false, level: chosen.level, view: chosen.view };
      return strokes;
    }
    const addsAt = performance.now();
    let all: StrokeImage['all'] = null;
    let isReduced: boolean;
    let weight = 1;
    let passed = 0;
    if (chosen === undefined) {
      const drawn = this.addStrokes(state, points, first, area, pieceUnits, room.most, isPreview);
      weight = drawn.weight;
      isReduced = drawn.isDraft || (isPreview && weight > 1);
      ({ all, passed } = drawn);
    } else {
      const { hasAll, isSample } = this.addPaths(state, points, chosen, pieceUnits, isPreview || !chosen.isReady ? { ...room, most: room.front } : room);
      isReduced = !chosen.isReady || (isPreview && isSample);
      if (!hasAll && chosen.isReady) all = getAll(chosen);
    }
    if (points.count >= MIN_STROKE_POINTS / 2) this.strokePointMs = (this.strokePointMs + (performance.now() - addsAt) / (points.count + passed)) / 2;
    looks.paintStrokes(points, path !== undefined, opacity);
    const isCulled = isPreview && chosen !== undefined && chosen.level.cover !== null;
    this.isCoarse ||= isReduced || isCulled;
    const buffer = last?.buffer ?? createMapBuffer(points.words, 0);
    buffer.data = points.words;
    buffer.length = points.count * STROKE_WORDS;
    touchMapBuffer(buffer);
    const { originX, originY } = chosen?.view.camera ?? camera;
    strokes.image = {
      all, area: chosen === undefined ? area : chosen.view.area, buffer, count: points.count, end: state.order.isReady && path === undefined ? state.order.length : 0,
      isCulled, isReduced, key, level: chosen?.level ?? null, looks,
      maxWay: points.maxWay, opacity, originX, originY, pieceUnits, view: chosen?.view ?? null, weight,
    };
    strokes.preparedAt = performance.now();
    // A view at rest has more points than the ones on the way.
    if (isPreview) strokes.prepareMs = strokes.preparedAt - startedAt;
    return strokes;
  }

  private getPathView({ altitudeRange: [low, high], looks }: LayerState, visible: UnitArea | null, isPreview: boolean, only?: RowMask): PathView {
    const { camera, pixelRatio } = this;
    const isGlobe = camera.globeness > 0;
    const { opacityScale = 1 } = this.options;
    const forms = looks.getStrokeForms(this.sizeScale * pixelRatio, opacityScale);
    const opacity = (forms?.opacity ?? looks.opacity) * opacityScale;
    // As a power of 2, so that small changes keep the strokes.
    const layers = 2 ** Math.ceil(Math.log2(Math.log(HIDDEN_OPACITY) / Math.log(1 - Math.min(0.99, Math.max(0.01, opacity)))));
    return {
      area: visible === null ? null : growArea(visible, 0.5),
      camera,
      copies: this.getCopies(),
      detail: visible === null && !isGlobe ? new PathDetail(camera, pixelRatio) : null,
      forms,
      isOnScreen: visible === null || low !== 0 || high !== 0,
      isPreview,
      layers: Math.min(MAX_LAYERS, Math.max(MIN_LAYERS, layers)),
      maxPoints: (isPreview ? MAX_FRONT_POINTS : MAX_STROKE_POINTS) * this.strokeShare * this.getCopyShare(visible),
      ...(only && { only }),
      pixelRatio,
      shift: this.getShift(),
      visible,
    };
  }

  /**
   * Draws the rows of a level. When some strokes hide others, it leaves out the
   * ones behind the most others until the rest has room. With a mask only the
   * ways that start at its rows.
   */
  private addPaths(state: LayerState, out: StrokePoints, chosen: ChosenLevel, pieceUnits: number, { front, most }: StrokeRoom, mask?: RowMask): {
    readonly hasAll: boolean; readonly isSample: boolean;
  } {
    const { view: { area, camera: { originX, originY } } } = chosen;
    const { count: rowCount, cover: whole } = chosen.level;
    const sample = whole?.sample ?? null;
    const level = sample !== null && whole!.sizes[0]! + rowCount / ROWS_PER_POINT > most ? sample : chosen.level;
    const { blocks, count, cover } = level;
    const visible = findBlocks(blocks, area, originX, originY);
    let total = 0;
    for (let index = 0; index < visible.length; index += 2) total += Math.min(count, visible[index + 1]! * BLOCK_ROWS) - visible[index]! * BLOCK_ROWS;
    /** Rows by the number of paths in front of them. A level with only the visible ones is as large as its view. */
    const sizes = cover?.sizes ?? [total];
    if (cover !== null) total = count - sizes[NO_WAY]!;
    let layers = 1;
    let size = sizes[0]!;
    // A sample only has the ones in front.
    while (level === chosen.level && layers < NO_WAY && size + sizes[layers]! <= front) size += sizes[layers++]!;
    // Every way of a sample has two points.
    const thinning = size <= most ? 1 : Math.ceil(size * 2 / most);
    out.clear();
    this.addWays(state, out, level, { layers, mask, pieceUnits, thinning }, visible, { place: 0, run: 0 }, Infinity);
    const isSample = thinning > 1 || size < (whole?.sizes[0] ?? 0) || chosen.level.readAll !== undefined;
    return { hasAll: !isSample && size === total && level === chosen.level, isSample };
  }

  /** Goes on with the ways of a level until there are `maxPoints` more or less. Null when nothing is left. */
  private addWays(
    state: LayerState, out: StrokePoints, { count, cover, rows, x, y }: PathLevel,
    { layers, mask, pieceUnits, thinning }: WayOptions, runs: readonly number[], start: WayPlace, maxPoints: number,
  ): WayPlace | null {
    const { altitude } = state;
    const distances = this.getDistances(state);
    const ranks = cover === null ? null : cover.ranks;
    const counts = cover === null ? null : cover.counts;
    /** Of the last ones, which stand for the ones behind them. An outline has none. */
    const lastRank = mask === undefined ? layers - 1 : NO_WAY + 1;
    // By row, so that another scale has the same strokes. The ones of a smaller sample are all part of a larger one.
    const maxHash = 2 ** 32 / thinning;
    for (let { run, place } = start; run < runs.length; run += 2, place = 0) {
      const end = Math.min(count, runs[run + 1]! * BLOCK_ROWS);
      // The last row goes on to the next one.
      let isOpen = false;
      for (let at = Math.max(place, runs[run]! * BLOCK_ROWS); at < end; at += 1) {
        const isInFront = ranks === null || ranks[at]! < layers;
        if (!isInFront && !isOpen) continue;
        const entry = rows[at]!;
        const row = entry & ~STROKE_START;
        const isPicked = isInFront && (thinning === 1 || mixBits(row) < maxHash) && (mask === undefined || hasPosition(mask, row));
        if (!isPicked && !isOpen) continue;
        const distance = distances === null ? 0 : distances[row]!;
        const height = altitude === undefined ? 0 : toAltitude(altitude, row);
        if (out.count >= maxPoints) {
          if (isOpen) out.add(x[at]!, y[at]!, row, false, distance, height);
          return { place: at, run };
        }
        const hasNext = at + 1 < count && rows[at + 1]! < STROKE_START;
        if (!isPicked || (!hasNext && entry < STROKE_START)) {
          if (isOpen) out.add(x[at]!, y[at]!, row, false, distance, height);
          isOpen = false;
          continue;
        }
        const weight = ranks !== null && ranks[at] === lastRank ? counts![at]! - lastRank : 1;
        out.add(x[at]!, y[at]!, row, true, distance, height, weight);
        // A path of one point is a dot.
        if (!hasNext) out.add(x[at]!, y[at]!, row, false, distance, height);
        else if (pieceUnits !== Infinity) {
          this.trace.setLine(x[at]!, y[at]!, x[at + 1]!, y[at + 1]!, pieceUnits);
          this.addTrace(out, row, x[at]!, y[at]!, height, toAltitude(altitude, rows[at + 1]!), distance, weight);
        }
        isOpen = hasNext;
      }
      if (isOpen) out.add(x[end]!, y[end]!, rows[end]!, false, distances === null ? 0 : distances[rows[end]!]!, toAltitude(altitude, rows[end]!));
    }
    return null;
  }

  /** All strokes of a level in parts with a number of points, from back to front. The next part uses the same memory. */
  private createWays(state: LayerState, chosen: ChosenLevel, pieceUnits: number, getMaxPoints: () => number, mask?: RowMask): Iterable<MapStrokePart> {
    const { level, view, view: { area, camera: { originX, originY } } } = chosen;
    const parts = (level.readAll?.(view) ?? [level])[Symbol.iterator]();
    let part = level;
    let visible: readonly number[] = [];
    let next: WayPlace | null = null;
    return this.createSteps(state, (points) => {
      for (const maxPoints = getMaxPoints(); points.count < maxPoints;) {
        if (next === null) {
          const { done, value } = parts.next();
          if (done === true) return false;
          part = value;
          visible = findBlocks(part.blocks, area, originX, originY);
          next = { place: 0, run: 0 };
        }
        next = this.addWays(state, points, part, { layers: NO_WAY, mask, pieceUnits, thinning: 1 }, visible, next, maxPoints);
      }
      return true;
    });
  }

  /** The same for strokes without a path in these runs of an order. */
  private createStrokes(
    state: LayerState, rows: Uint32Array, runs: readonly number[], pieceUnits: number, getMaxPoints: () => number, isNear: StrokeTest,
  ): Iterable<MapStrokePart> {
    let run = 0;
    let offset = 0;
    return this.createSteps(state, (points) => {
      for (const maxPoints = getMaxPoints(); run < runs.length; run += 2, offset = 0) {
        for (const [start, count] = [runs[run]!, runs[run + 1]!]; offset < count; offset += 1) {
          if (points.count >= maxPoints) return true;
          const row = rows[start + offset]!;
          if (this.isRowActive(row) && (isNear === null || isNear(row))) this.addStroke(state, points, row, pieceUnits);
        }
      }
      return false;
    });
  }

  /** `add` adds the points of a step, and tells whether more of them follow. */
  private* createSteps(state: LayerState, add: (points: StrokePoints) => boolean): Generator<MapStrokePart, void> {
    const { opacityScale: opacity = 1 } = this.options;
    const points = new StrokePoints();
    const buffer = createMapBuffer(points.words, 0);
    for (let hasNext = true; hasNext;) {
      points.clear();
      hasNext = add(points);
      if (points.count === 0) continue;
      state.looks.paintStrokes(points, state.path !== undefined);
      buffer.data = points.words;
      buffer.length = points.count * STROKE_WORDS;
      touchMapBuffer(buffer);
      yield { ...this.createStrokePart(state, buffer, points.count, 1, points.maxWay), opacity };
    }
  }

  /** @internal The rows of a path that the last frame shows, by part. */
  getDrawnLevels(state: LayerData): readonly PathLevel[] {
    return this.getStrokeImages(state as LayerState, false).map(({ image }) => image!.level!);
  }

  areOrdersSettled(): boolean {
    return this.getLayers().every(({ order, path }) => (path ?? order).isSettled);
  }

  /** Whether the paths have no time to wait for the rows that a stream adds. */
  isBehind(): boolean {
    return this.getLayers().some(({ path }) => path?.isBehind === true);
  }

  /** Whether `prepareOrders` has nothing to do before the next frame. */
  areOrdersIdle(): boolean {
    return this.getLayers().every(({ order, path }) => path?.isIdle ?? order.isSettled);
  }

  /** Puts the rows of a stream between the others, so that the map is the same as one with all rows from the start. False when they are. */
  joinRows(): boolean {
    return this.getLayers().map(({ order, path }) => path?.join() ?? order.join()).includes(true);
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
    const layers = this.getLayers();
    for (const { order, path } of layers) if (path === undefined) order.finish();
    const finishPaths = (choose: () => void) => {
      for (choose(); !this.areOrdersSettled(); choose()) for (const { path } of layers) path?.finish();
    };
    finishPaths(() => { for (const state of layers) if (state.path !== undefined) this.getStrokeImages(state, false); });
    // Many selected rows of a path have strokes of their own.
    if (getRowsCount(this.options.selectedRows) > 0) finishPaths(() => { for (const state of layers) if (state.path !== undefined) this.getSelected(state, false); });
  }

  /** Prepares the next scale of large paths before a zoom needs it, for a few milliseconds. False when there is nothing left to do. */
  prepareLevel(budgetMs: number): boolean {
    const endsAt = performance.now() + budgetMs;
    for (const { path } of this.getLayers()) for (const part of path?.parts ?? []) while (!part.prepare()) if (performance.now() >= endsAt) return true;
    return false;
  }

  /** The same for the colors and styles of the points that a gesture shows. */
  prepareLooks(budgetMs: number): boolean {
    const endsAt = performance.now() + budgetMs;
    for (const state of this.getLayers()) {
      const { layer, looks, order } = state;
      if (layer.type !== 'point' || looks.isUniform || !order.isReady) continue;
      const { rows, runs, values } = this.getDrawn(state, {});
      const cache = this.getLookCache(state, values);
      for (const start of cache.findMissing(runs.flat())) {
        const count = Math.min(CHUNK_ROWS, values.length - start);
        if (cache.countMissing([start, 1]) <= CHUNK_ROWS - count) continue;
        if (performance.now() >= endsAt) return true;
        cache.readRange(rows, start, count, getPartWords(), looks.writePoints);
      }
    }
    return false;
  }

  /** The points of a trace after its start and before its end. */
  private addTrace(
    out: StrokePoints, row: number, x: number, y: number, altitude: number, endAltitude: number, distance: number, weight = 1,
  ): void {
    const { trace } = this;
    let way = distance;
    for (let index = 1; index < trace.count - 1; index += 1) {
      way += Math.hypot(trace.x[index]! - trace.x[index - 1]!, trace.y[index]! - trace.y[index - 1]!);
      out.add(
        (x + trace.x[index]!) >>> 0, clampUnits(y + trace.y[index]!), row, true, way >>> 0,
        altitude + (endAltitude - altitude) * index / (trace.count - 1), weight,
      );
    }
  }

  /** Steps from the start of a path to every row, for patterns that continue from row to row. Null when there are none. */
  private getDistances({ looks, path }: LayerState): Uint32Array | null {
    return looks.hasDashes && path !== undefined ? path.distances : null;
  }

  /** As many of the visible strokes without a path from position `first` on as `maxPoints` has room for, which are an even sample of them. */
  private addStrokes(state: LayerState, out: StrokePoints, first: number, area: UnitArea | null, pieceUnits: number, maxPoints: number, isPreview: boolean): {
    readonly all: StrokeImage['all']; readonly isDraft: boolean; readonly passed: number; readonly weight: number;
  } {
    const { camera } = this;
    const { ends, order } = state;
    const getDrawn = (limit: number) => order.getDrawn([area], camera.originX, camera.originY, limit, { ends, first, isAtRest: !isPreview, limit });
    let drawn = getDrawn(maxPoints / 2);
    let isNear: StrokeTest = createReachTest(state, this.options.columns, area, camera);
    const share = isNear === null ? 1 : measureShare(drawn.rows, drawn.runs[0]!, isNear);
    if (share > MOST_NEAR) isNear = null;
    // One that passes by takes about as long as a point, and the others have at least two.
    else if (drawn.weight > 1) drawn = getDrawn(maxPoints / (1 + share));
    const { allRuns, isDraft, rows, runs: [runs], weight } = drawn;
    const total = runs!.reduce((sum, count, index) => sum + (index % 2 === 1 ? count : 0), 0);
    for (let step = 1; ;) {
      const { passed, seen } = this.addRuns(state, out, rows, runs!, step, pieceUnits, maxPoints, isNear);
      if (out.count <= maxPoints) {
        const missing = allRuns?.[0] ?? (step > 1 && !isPreview && !isDraft ? runs! : null);
        return {
          all: missing && ((own, getMaxPoints) => this.createStrokes(own, rows, missing, pieceUnits, getMaxPoints, isNear)), isDraft, passed, weight: weight * step,
        };
      }
      // How many points a stroke needs is only known afterwards.
      step = Math.max(step + 1, Math.ceil(step * total / seen * 1.1));
    }
  }

  /** Every `step`th row of some runs, up to a number of points. Returns how many rows it looked at, and how many of them pass by. */
  private addRuns(
    state: LayerState, out: StrokePoints, rows: Uint32Array, runs: readonly number[], step: number, pieceUnits: number, limit: number,
    isNear: StrokeTest,
  ): { readonly passed: number; readonly seen: number } {
    out.clear();
    let [passed, seen] = [0, 0];
    for (let index = 0; index < runs.length; index += 2) {
      const [start, count] = [runs[index]!, runs[index + 1]!];
      for (let offset = 0; offset < count; offset += step) {
        const row = rows[start + Math.min(count - 1, offset + pickInGroup(offset / step, step))]!;
        if (this.isRowActive(row)) {
          if (isNear === null || isNear(row)) this.addStroke(state, out, row, pieceUnits);
          else passed += 1;
        }
        if (out.count > limit) return { passed, seen: seen + offset + 1 };
      }
      seen += count;
    }
    return { passed, seen };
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
    const { columns, selectedRows = [] } = this.options;
    const { activeMask, sourceIndex: ids } = columns;
    const { rowCount } = this;
    let mask: RowMask;
    if (selectedRows instanceof RowList && selectedRows.rowCount <= rowCount && hasOwnSource(columns)) {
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
    this.selectedMask = activeMask === undefined ? mask : combineRowMasks(mask, activeMask, 'intersect');
    if (this.lastSelectedMask !== null) markAppended(this.selectedMask, this.lastSelectedMask);
    this.lastSelectedMask = null;
    return this.selectedMask;
  }

  private getSelectionParts(isPreview: boolean): readonly MapPart[] {
    const count = getRowsCount(this.options.selectedRows);
    if (count === 0) return [];
    const isLarge = count > this.maxHighlights;
    return this.getLayers().flatMap((state) => {
      if (!isLarge || state.layer.type !== 'point' || !state.order.isReady) return this.addCopies(this.getSelected(state, isPreview));
      // Every frame reads them from the rows of the layer.
      const marks = this.createPointParts(state, isPreview, this.getSelectedMask());
      return [...marks.map((part) => ({ ...part, haloColor: this.theme.selectedOverlayColor, haloPx: SELECTION_HALO_CSS_PX, opacity: 1 })), ...marks];
    });
  }

  /** The outlines of the selected rows of a layer. */
  private getSelected(state: LayerState, isPreview: boolean): readonly MapPart[] {
    const { path, selected, strokes } = state;
    const isLarge = getRowsCount(this.options.selectedRows) > this.maxHighlights;
    const scale = this.getScaleKey(isLarge);
    return (path?.parts ?? [undefined]).flatMap((part) => {
      const last = selected.get(part);
      // Paths have the same strokes as in the layer.
      const level = isLarge && part !== undefined ? strokes.get(part)?.image?.level ?? null : null;
      if (last?.level === level && last.scale === scale && (last.window === null || containsArea(last.window.area, last.window, this.getArea(0), this.camera))) {
        return last.parts;
      }
      if (last !== undefined && isPreview) {
        this.isCoarse = true;
        return last.parts;
      }
      const mask = last?.mask ?? this.getSelectedMask();
      const next = isLarge ? this.createLargeSelection(state, part, mask)
        : { isSample: false, parts: this.createHighlight(state, getMaskRows(mask, part), this.theme.selectedOverlayColor, SELECTION_HALO_CSS_PX, part), window: null };
      selected.set(part, { ...next, level, mask, scale: next.isSample ? '' : scale });
      return next.parts;
    });
  }

  /** Only the rows around the view, since there are too many of them. */
  private createLargeSelection(state: LayerState, part: PathLevels | undefined, mask: RowMask): Highlight & { readonly isSample: boolean } {
    const { camera } = this;
    const halo = this.theme.selectedOverlayColor;
    const visible = this.getArea(this.getMargin(state));
    const area = visible === null ? null : growArea(visible, 0.5);
    const window = { area, originX: camera.originX, originY: camera.originY };
    if (part !== undefined) {
      const pieceUnits = camera.globeness > 0 ? getPieceUnits(camera.radiusPx) : Infinity;
      const points = new StrokePoints();
      const chosen = part.choose(this.getPathView(state, visible, false, mask));
      const { hasAll } = this.addPaths(state, points, chosen, pieceUnits, this.getStrokeRoom(state, visible), mask);
      const all: MapStrokePart['all'] = hasAll || !chosen.isReady ? null : (getMaxPoints) => this.createWays(state, chosen, pieceUnits, getMaxPoints, mask);
      return {
        isSample: !chosen.isReady, parts: this.createStrokeHighlight(state, points, halo, SELECTION_HALO_CSS_PX, all), window,
      };
    }
    const rows: number[] = [];
    const isNear = createReachTest(state, this.options.columns, area, camera);
    const { isDraft, rows: drawn, runs: [runs = []] } = state.order.getDrawn([area], camera.originX, camera.originY, Infinity, { ends: state.ends });
    for (let index = 0; index < runs.length; index += 2) {
      for (let position = runs[index]!; position < runs[index]! + runs[index + 1]!; position += 1) {
        const row = drawn[position]!;
        if (hasPosition(mask, row) && isNear?.(row) !== false) rows.push(row);
      }
    }
    // A sample is as good as all of them when they cover the screen.
    const step = Math.ceil(rows.length / MAX_HIGHLIGHTS);
    return { isSample: isDraft, parts: this.createHighlight(state, rows.filter((_, index) => isInSample(index, step)), halo, SELECTION_HALO_CSS_PX), window };
  }

  private createHover(): Highlight {
    const { hoverSourceIndex } = this.options;
    if (hoverSourceIndex == null) return { parts: [], window: null };
    const row = this.findRow(hoverSourceIndex);
    if (!this.isRowActive(row)) return { parts: [], window: null };
    const halo = this.theme.hoverColor;
    return { parts: this.getLayers().flatMap((state) => this.createHighlight(state, [row], halo, HOVER_HALO_CSS_PX)), window: null };
  }

  /** The marks of some rows with an outline, or only the ones in a part of the paths. */
  private createHighlight(state: LayerState, rows: readonly number[], haloColor: HaloColor, haloPx: number, part?: PathLevels): MapPart[] {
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
    let point: MapPointPart;
    if (layer.type === 'point') {
      if (marks.length === 0) return [];
      const words = new Uint32Array(marks.length * 2);
      const lookWords = new Uint32Array(marks.length * 2);
      looks.writePoints(Uint32Array.from(marks), lookWords);
      const altitudes = state.altitude === undefined ? null : new Float32Array(marks.length);
      marks.forEach((row, index) => {
        words[index * 2] = x[index]!;
        words[index * 2 + 1] = y[index]!;
        if (altitudes !== null) altitudes[index] = toAltitude(state.altitude, row);
      });
      point = {
        allRuns: null,
        altitudes: altitudes && copyRowValues(1, altitudes),
        contents: [],
        copy: 0,
        flags: null,
        haloColor: null,
        haloPx: 0,
        hasTail: false,
        isHighlight: true,
        kept: [],
        kind: 'point',
        layerId: layer.id,
        looks: copyRowValues(2, lookWords),
        maxRadius: looks.maxRadius,
        opacity: this.options.opacityScale ?? 1,
        positions: copyRowValues(2, words),
        runs: [0, marks.length],
        source: null,
        weight: 1,
      };
    } else {
      const points = new StrokePoints();
      const pieceUnits = this.camera.globeness > 0 ? getPieceUnits(this.camera.radiusPx) : Infinity;
      const { path } = state;
      path?.parts[0]!.table.finish();
      const distances = this.getDistances(state);
      const add = (row: number) => {
        if (path === undefined) {
          this.addStroke(state, points, row, pieceUnits);
          return;
        }
        // Nothing follows the end of a path or a single point.
        const nextRow = path.findNext(row, part);
        // The part before has the end of the path already.
        if (nextRow < 0 && part !== undefined && row < part.table.rows.start) return;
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
    return [{ ...point, haloColor, haloPx, opacity: 1 }, point];
  }

  private createStrokeHighlight(state: LayerState, points: StrokePoints, haloColor: HaloColor, haloPx: number, all: MapStrokePart['all'] = null): MapStrokePart[] {
    if (points.count === 0 && all === null) return [];
    state.looks.paintStrokes(points, state.path !== undefined);
    const part = { ...this.createStrokePart(state, createMapBuffer(points.words, points.count * STROKE_WORDS), points.count, 1, points.maxWay), all };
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

/** The rows of a mask. For a part of the paths only its own ones and the ones that lead to them. */
function getMaskRows(mask: RowMask, part?: PathLevels): number[] {
  const { end, leads, start } = part?.table.rows ?? { end: mask.length * 32, leads: null, start: 0 };
  const rows = leads === null ? [] : [...leads.filter((row) => row >= 0 && hasPosition(mask, row))];
  for (let word = start >>> 5; word < Math.ceil(end / 32); word += 1) {
    for (let bits = mask[word]!; bits !== 0; bits &= bits - 1) {
      const row = word * 32 + 31 - Math.clz32(bits & -bits);
      if (row >= start && row < end) rows.push(row);
    }
  }
  return rows;
}

const clampUnits = (units: number) => Math.min(WORLD_UNITS - 1, Math.max(0, units));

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
