import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { isRowMarked, type RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner, KERNEL_ROWS, type RowRunner } from '../../plot-engine/core/rowKernels.js';
import { hasThreads } from '../../plot-engine/core/rowKernelThreads.js';
import { createFramePace } from '../../plot-engine/core/rowWork.js';
import {
  classifyPolygonCell, createOutlineTest, createPolygonGrid, createPolygonOutline, POLYGON_CELL_EDGE, POLYGON_CELL_INSIDE,
  POLYGON_CELL_OUTSIDE, type PolygonGrid,
} from '../../xy-plot/core/polygonGrid.js';
import { isPointInPolygon } from '../../xy-plot/core/selection.js';
import type { MapCamera } from './camera.js';
import { hasEnd } from './lookup.js';
import { getWorldCopies, latToRowUnits, lonToUnits, toAltitude, unitsToLat, unitsToLon, WORLD_UNITS } from './mercator.js';
import { STROKE_START, type PathLevels } from './pathLevels.js';
import { createRowScan, createTableGround, measureLongitudes, ROUNDING, scanRows, visitScan, type PointTable } from './rowScan.js';
import type { LayerData, MapScene } from './scene.js';
import { createScreenBounds } from './screenBounds.js';
import { BLOCK_ROWS, findBlocks, type Blocks } from './spatialOrder.js';
import { StrokeProjection } from './strokeGeometry.js';
import { createReachTest } from './strokeReach.js';
import { StrokeTrace } from './strokeTrace.js';
import { GRID_SIZE, openTouchedWays, type TouchedWays, type TouchGrid } from './touchedWays.js';
import type { MapColumns, MapPosition, MapRayLayer } from './types.js';
import { getUnitsInRectangle, type UnitArea } from './viewport.js';

/** Points per side of an outline that follows the curves of a globe. */
const CURVE_POINTS = 8;
/** Blocks of a path between two looks at the time. */
const WORK_BLOCKS = 128;
/** Blocks at once when all of their rows need a place on the screen. */
const SCREEN_BLOCKS = 32;
/** The same to find the ones that an outline touches. */
const CLASSIFIED_BLOCKS = 256;
/** Cells of a table that are often on the same side of an outline. */
const CELL_RUN = 32;
/** The fewest at once that are worth a look on the screen. */
const SCREEN_CELL_RUN = 8;
/** An asynchronous selection lets the page work after this time. */
const SLICE_MS = 5;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** An outline, either on the screen in CSS pixels or on the ground in degrees. */
export type MapSelectionShape =
  | { readonly kind: 'ground'; readonly points: readonly MapPosition[] }
  | { readonly kind: 'screen'; readonly points: readonly Point[] };

/** Whether marks are inside of a shape. Positions are steps from an origin. */
interface ShapeTest {
  /** Everything else is outside. Null without simple limits. */
  readonly area: UnitArea | null;
  /** For the ways of a path. */
  readonly grid: TouchGrid | null;
  readonly originX: number;
  readonly originY: number;
  readonly outline: Outline;
  /** Class of everything between two corners, see `polygonGrid.ts`. */
  classify(minX: number, minY: number, maxX: number, maxY: number): number;
  /** Adds the places where the shape can contain a point to the ones to test. */
  addPoint(points: Pick<PointBatch, 'add'>, row: number, x: number, y: number, altitude: number): void;
  hasStroke(state: LayerData, row: number): boolean;
  /** Marks the `open` rows of a path that are inside, or whose way to the next one touches the shape. */
  findWays(touched: TouchedWays, words: number, getAltitude: (index: number) => number): void;
}

/** The outline on the ground in degrees. X is above 180 for a shape that crosses the antimeridian. */
export function getGroundOutline(shape: MapSelectionShape, camera: MapCamera): MapPosition[] {
  if (shape.kind === 'ground') return [...shape.points];
  const { points } = shape;
  const steps = camera.globeness > 0 && points.length < 16 ? CURVE_POINTS : 1;
  return points.flatMap((point, index) => {
    const next = points[(index + 1) % points.length]!;
    return Array.from({ length: steps }, (_, step) => camera.unproject(
      point.x + (next.x - point.x) * step / steps, point.y + (next.y - point.y) * step / steps,
    )).flatMap((units): MapPosition[] => units === null ? [] : [{
      x: unitsToLon(camera.originX + units.x),
      y: unitsToLat(camera.globeness > 0 ? camera.originY + units.y : Math.min(WORLD_UNITS, Math.max(0, camera.originY + units.y))),
    }]);
  });
}

/** Finds the rows with a mark that touches the shape, whether a filter shows them or not. */
export function selectMapRows(scene: MapScene, columns: MapColumns, shape: MapSelectionShape, camera = scene.camera): RowMask {
  const steps = visitRows(scene, columns, shape, camera);
  for (;;) {
    const { done, value } = steps.next();
    if (done === true) return value;
  }
}

/** The same without blocking the page. Null once `isCurrent` is false. */
export async function selectMapRowsAsync(
  scene: MapScene, columns: MapColumns, shape: MapSelectionShape, isCurrent: () => boolean, camera = scene.camera,
): Promise<RowMask | null> {
  const steps = visitRows(scene, columns, shape, camera);
  const yieldToFrame = createFramePace();
  let deadline = performance.now() + SLICE_MS;
  for (;;) {
    const { done, value } = steps.next();
    if (done === true) return value;
    if (performance.now() < deadline) continue;
    await yieldToFrame();
    if (!isCurrent()) return null;
    deadline = performance.now() + SLICE_MS;
  }
}

/** Stops from time to time, so that the caller can do something else. A gesture can move the map meanwhile, but not `camera`. */
function* visitRows(scene: MapScene, columns: MapColumns, shape: MapSelectionShape, camera: MapCamera): Generator<undefined, RowMask> {
  const rows = new Uint32Array(Math.ceil(scene.rowCount / 32));
  if (shape.points.length < 3) return rows;
  const layers = scene.getLayers();
  // `limit` has the rows that count, or with -1 as `others` the ones that do not.
  const visitLayer = function* (state: LayerData, limit: RowMask | null, others = 0): Generator<undefined, void> {
    const isFlat = camera.globeness === 0 && state.altitudeRange[0] === 0 && state.altitudeRange[1] === 0;
    const test = shape.kind === 'ground' ? createGroundTest(shape.points, columns)
      : (isFlat ? createFlatTest(shape.points, camera, columns) : null) ?? createScreenTest(shape.points, camera, columns, state.altitudeRange);
    yield;
    const found = limit === null ? rows : new Uint32Array(rows.length);
    if (state.path === undefined) yield* visitMarks(state, columns, test, found, layers.length === 1 && limit === null);
    else for (const part of yield* state.path.complete()) yield* visitPath(state, part, test, found);
    if (limit !== null) for (let word = 0; word < rows.length; word += 1) rows[word]! |= found[word]! & ((limit[word] ?? 0) ^ others);
  };
  for (const state of layers) {
    const { layer } = state;
    // The columns of formulas also have numbers for the rows that a filter hides. Marks need all of these values.
    const keys = [layer.xKey, layer.yKey, ...layer.type === 'segment' ? [layer.endXKey, layer.endYKey] : layer.type === 'ray' ? [layer.angleKey] : []];
    const shown = getValueRows(columns, keys.map((key) => key === undefined ? columns.x : columns.y[key]));
    // Without an altitude or a length, a mark is on the ground or has the length of its layer.
    const plain = shown === null ? scene.getPlainLayer(state) : null;
    yield* visitLayer(state, shown ?? plain?.valueRows ?? null);
    if (plain !== null) yield* visitLayer(plain.state, plain.valueRows, -1);
  }
  return rows;
}

function* visitMarks(state: LayerData, columns: MapColumns, test: ShapeTest, rows: RowMask, isAlone: boolean): Generator<undefined, void> {
  const { table } = state.order;
  const setArea = (touched: readonly number[], version: number) => {
    if (version === state.order.version) state.order.setArea({ blocks: touched.filter((_, index) => index % 2 === 0), mask: rows });
  };
  if (table !== null && state.ends === undefined && (!state.order.isReady || hasThreads([table.x, table.y]))) {
    yield* visitTable(state, table, test, rows);
    const { isReady, version } = state.order;
    if (isAlone && isReady) setArea(yield* findTouchedBlocks(state.order.getBlocks(), test), version);
    return;
  }
  for (state.order.start(); !state.order.isReady; state.order.advance()) yield;
  const { altitude, ends, order: { length, order, places, version } } = state;
  const points = new PointBatch(test.outline, rows, length);
  const isNear = createReachTest(state, columns, test.area, test);
  const touched = yield* findTouchedBlocks(state.order.getBlocks(ends), test);
  for (let index = 0; index < touched.length || version !== state.order.version; index += 2) {
    if (index % 32 === 30) yield;
    // The rows of a stream found their places meanwhile, in the same arrays. Marked rows stay right.
    if (version !== state.order.version) {
      yield* visitMarks(state, columns, test, rows, isAlone);
      return;
    }
    const block = touched[index]!;
    const isInside = touched[index + 1] === POLYGON_CELL_INSIDE;
    const end = Math.min(length, (block + 1) * BLOCK_ROWS);
    for (let position = block * BLOCK_ROWS; position < end; position += 1) {
      const row = order[position]!;
      if (ends !== undefined && !hasEnd(state, row)) continue;
      if (isInside || (ends !== undefined && isNear?.(row) !== false && test.hasStroke(state, row))) mark(rows, row);
      else if (ends === undefined) {
        test.addPoint(points, row, (places[position * 2]! - test.originX) | 0, places[position * 2 + 1]! - test.originY, toAltitude(altitude, row));
      }
    }
  }
  points.test();
  if (isAlone && ends === undefined) setArea(touched, version);
}

/** Reads all rows from the columns. A grid over the shape tells for most of them on which side they are. */
function* visitTable({ altitude }: LayerData, table: PointTable, test: ShapeTest, rows: RowMask): Generator<undefined, void> {
  const { area, originX, originY } = test;
  yield* measureLongitudes(table);
  const { grid, minX, turns, width } = createTableGround(area, originX, originY, table);
  if (turns.length === 0) return;
  const finest = test.grid === null ? SCREEN_CELL_RUN : 1;
  yield* grid.fill((south, north, cells) => {
    const [minY, maxY] = [Math.min(90, north), Math.max(-90, south)].map((latitude) => Math.floor(latToRowUnits(latitude)) - originY) as [number, number];
    const step = width / cells.length;
    const classify = (first: number, count: number) => {
      const place = test.classify(Math.floor(minX + (first - ROUNDING) * step), minY, Math.floor(minX + (first + count + ROUNDING) * step), maxY);
      if (count <= finest || place !== POLYGON_CELL_EDGE) {
        cells.fill(place, first, first + count);
        return;
      }
      const size = count > CELL_RUN ? CELL_RUN : finest;
      for (let start = first; start < first + count; start += size) classify(start, Math.min(size, first + count - start));
    };
    classify(0, cells.length);
  });
  const inside = createRowScan(table, undefined, grid.pick(POLYGON_CELL_INSIDE), turns);
  for (const { from, marks, to } of scanRows(() => inside, table.x.length)) {
    for (let word = 0; word * 32 < to - from; word += 1) rows[from / 32 + word]! |= marks[word]!;
    yield;
  }
  const points = new PointBatch(test.outline, rows, table.x.length);
  yield* visitScan(table, createRowScan(table, undefined, grid.pick(POLYGON_CELL_EDGE), turns), (row, x, y) => {
    test.addPoint(points, row, (x - originX) | 0, y - originY, toAltitude(altitude, row));
  });
  points.test();
}

/** Every row belongs to the way to the next one. A row that a filter hides has none. */
function* visitPath({ altitude }: LayerData, path: PathLevels, test: ShapeTest, rows: RowMask): Generator<undefined, void> {
  const { mask, table } = path;
  const { blocks, order, places: { x, y }, rowCount } = table;
  const ways = openTouchedWays(test.grid);
  yield* visitRuns(yield* findTouchedBlocks(blocks, test), rowCount, test, (first, end, isInside) => {
    const words = Math.ceil((end - first) / 32);
    for (let index = 0; index < words; index += 1) ways.points[index] = table.getActive(first / 32 + index);
    if (!isInside) {
      if (path.hasBridges) ways.ways.fill(0, 0, words);
      else table.loadWays(ways.ways, first, end - first, mask);
      ways.x.set(x.subarray(first, end + 1));
      ways.y.set(y.subarray(first, end + 1));
      findWays(ways, words, test, (index) => toAltitude(altitude, table.getRow(first + index)));
    }
    const found = isInside ? ways.points : ways.found;
    if (order === null) for (let index = 0; index < words; index += 1) rows[first / 32 + index]! |= found[index]!;
    else visitBits(found, words, (index) => { mark(rows, order[first + index]!); });
  });
  if (path.hasBridges) yield* visitBridges(altitude, path, ways, test, rows);
}

/** Ways that go past rows without a position or behind a filter. */
function* visitBridges(
  altitude: ArrayLike<number> | undefined, path: PathLevels, ways: TouchedWays, test: ShapeTest, rows: RowMask,
): Generator<undefined, void> {
  const job = path.getScale(0);
  for (; job.level === null; job.advance()) yield;
  const { level: { blocks, count, rows: entries, x, y } } = job;
  const getRow = (at: number) => entries[at]! & ~STROKE_START;
  yield* visitRuns(yield* findTouchedBlocks(blocks, test), count, test, (first, end) => {
    const words = Math.ceil((end - first) / 32);
    ways.points.fill(0, 0, words);
    for (let at = first; at < Math.min(end, count - 1); at += 1) if (entries[at + 1]! < STROKE_START) mark(ways.points, at - first);
    ways.ways.set(ways.points.subarray(0, words));
    ways.x.set(x.subarray(first, end + 1));
    ways.y.set(y.subarray(first, end + 1));
    findWays(ways, words, test, (index) => toAltitude(altitude, getRow(first + index)));
    visitBits(ways.found, words, (index) => { mark(rows, getRow(first + index)); });
  });
}

/** Blocks of the same class that follow each other, up to `KERNEL_ROWS` rows at once. */
function* visitRuns(
  touched: readonly number[], count: number, { grid }: ShapeTest, visit: (first: number, end: number, isInside: boolean) => void,
): Generator<undefined, void> {
  const maxBlocks = grid === null ? SCREEN_BLOCKS : KERNEL_ROWS / BLOCK_ROWS;
  let work = 0;
  for (let index = 0; index < touched.length;) {
    const [block, place] = [touched[index]!, touched[index + 1]];
    let blocks = 0;
    for (; blocks < maxBlocks && touched[index] === block + blocks && touched[index + 1] === place; index += 2) blocks += 1;
    visit(block * BLOCK_ROWS, Math.min(count, (block + blocks) * BLOCK_ROWS), place === POLYGON_CELL_INSIDE);
    work += blocks;
    if (work < WORK_BLOCKS) continue;
    work = 0;
    yield;
  }
}

/** The kernel decides most rows, and the ones next to the outline get the exact test. */
function findWays(touched: TouchedWays, words: number, test: ShapeTest, getAltitude: (index: number) => number): void {
  touched.find(words * 32);
  test.findWays(touched, words, getAltitude);
}

function visitBits(words: Uint32Array, count: number, visit: (index: number) => void): void {
  for (let word = 0; word < count; word += 1) {
    for (let bits = words[word]!; bits !== 0; bits &= bits - 1) visit(word * 32 + 31 - Math.clz32(bits & -bits));
  }
}

/** The blocks that the shape touches, each with its class. */
function* findTouchedBlocks(blocks: Blocks, test: ShapeTest): Generator<undefined, number[]> {
  const found = findBlocks(blocks, test.area, test.originX, test.originY);
  const touched: number[] = [];
  let work = 0;
  for (let index = 0; index < found.length; index += 2) {
    for (let block = found[index]!; block < found[index + 1]!; block += 1) {
      if ((work += 1) % CLASSIFIED_BLOCKS === 0) yield;
      const at = block * 4;
      const minX = blocks[at]!;
      const left = (minX - test.originX) | 0;
      const place = test.classify(left, blocks[at + 2]! - test.originY, left + (blocks[at + 1]! - minX), blocks[at + 3]! - test.originY);
      if (place !== POLYGON_CELL_OUTSIDE) touched.push(block, place);
    }
  }
  return touched;
}

/** Points that may be inside of an outline. A kernel tests many of them at once. */
class PointBatch {
  private count = 0;
  private readonly found: Uint32Array;
  private readonly places: Uint32Array;
  private runner: RowRunner | null | undefined;
  private readonly x: Float64Array;
  private readonly y: Float64Array;

  constructor(private readonly outline: Outline, readonly rows: RowMask, maxCount: number) {
    const size = Math.min(KERNEL_ROWS, maxCount);
    this.found = new Uint32Array(Math.ceil(size / 32));
    this.places = new Uint32Array(size);
    this.x = new Float64Array(size);
    this.y = new Float64Array(size);
  }

  add(row: number, x: number, y: number): void {
    const { maxX, maxY, minX, minY } = this.outline.bounds;
    if (x < minX || x > maxX || y < minY || y > maxY) return;
    this.places[this.count] = row;
    this.x[this.count] = x;
    this.y[this.count] = y;
    this.count += 1;
    if (this.count === this.places.length) this.test();
  }

  /** Marks the rows of all points so far that are inside. */
  test(): void {
    const { count, found, outline, places, rows, x, y } = this;
    if (count === 0) return;
    this.count = 0;
    if (this.runner === undefined) this.runner = outline.createRunner(x, y);
    if (this.runner === null) {
      for (let index = 0; index < count; index += 1) if (outline.contains(x[index]!, y[index]!)) mark(rows, places[index]!);
      return;
    }
    this.runner.run(0, count, found);
    for (let word = 0; word * 32 < count; word += 1) {
      for (let bits = found[word]!; bits !== 0; bits &= bits - 1) mark(rows, places[word * 32 + 31 - Math.clz32(bits & -bits)]!);
    }
  }
}

function mark(rows: RowMask, row: number): void {
  rows[row >>> 5]! |= 1 << (row & 31);
}

/** Straight lines on the screen are straight on a flat map as well, so rows need no projection. Null with a part of the sky. */
function createFlatTest(points: readonly Point[], camera: MapCamera, columns: MapColumns): ShapeTest | null {
  const units = points.map(({ x, y }) => camera.unproject(x, y));
  if (units.some((point) => point === null)) return null;
  return createUnitTest(units.map((point) => ({ x: point!.x, y: camera.toRowY(point!.y) })), camera.originX, camera.originY, columns);
}

function createGroundTest(points: readonly MapPosition[], columns: MapColumns): ShapeTest {
  const longitudes = points.map(({ x }) => x);
  const center = Math.floor(lonToUnits((Math.min(...longitudes) + Math.max(...longitudes)) / 2));
  const originX = center >>> 0;
  const originY = Math.floor(latToRowUnits(points[0]!.y));
  // Whole steps like the rows, so that a row on the edge is inside.
  const outline = points.map(({ x, y }) => ({ x: Math.floor(lonToUnits(x)) - center, y: Math.floor(latToRowUnits(y)) - originY }));
  return createUnitTest(outline, originX, originY, columns);
}

function createUnitTest(outline: readonly Point[], originX: number, originY: number, columns: MapColumns): ShapeTest {
  const sides = createOutline(outline);
  const { bounds, grid, touches: touchesOutline } = sides;
  const trace = new StrokeTrace();
  // The outline can lie on several copies of the world, and each of them shows every mark.
  const getShifts = (reach: number) => getWorldCopies(bounds.minX, bounds.maxX, reach).map((copy) => copy * WORLD_UNITS);
  const [pointShifts, strokeShifts] = [getShifts(0.5), getShifts(1)];
  // A block can reach around the world to the other side of the shape.
  const blockShifts = getShifts(1.5);
  const touches = (ax: number, ay: number, bx: number, by: number): boolean => {
    for (const shift of strokeShifts) if (touchesOutline(ax + shift, ay, bx + shift, by)) return true;
    return false;
  };
  return {
    addPoint(points, row, x, y) {
      for (const shift of pointShifts) points.add(row, x + shift, y);
    },
    area: bounds,
    classify(minX, minY, maxX, maxY) {
      let found = POLYGON_CELL_OUTSIDE;
      for (const shift of blockShifts) {
        const place = classifyBox(grid, outline, minX + shift, minY, maxX + shift, maxY);
        if (place === POLYGON_CELL_INSIDE) return place;
        if (place === POLYGON_CELL_EDGE) found = place;
      }
      return found;
    },
    findWays({ found, open, ways, x, y }, words) {
      visitBits(open, words, (index) => {
        const ax = (x[index]! - originX) | 0;
        const ay = y[index]! - originY;
        const isFound = isRowMarked(ways, index) ? touches(ax, ay, ax + ((x[index + 1]! - x[index]!) | 0), y[index + 1]! - originY)
          : pointShifts.some((shift) => sides.contains(ax + shift, ay));
        if (isFound) mark(found, index);
      });
    },
    grid: grid && { grid, originX, originY },
    hasStroke({ ends, layer, order: { positions } }, row) {
      const ax = (positions.x[row]! - originX) | 0;
      const ay = positions.y[row]! - originY;
      if (ends!.isCurved === true) {
        trace.setRay(layer as MapRayLayer, columns, row, positions, ends!, Infinity);
        for (let index = 1; index < trace.count; index += 1) {
          if (touches(ax + trace.x[index - 1]!, ay + trace.y[index - 1]!, ax + trace.x[index]!, ay + trace.y[index]!)) return true;
        }
        return false;
      }
      return touches(ax, ay, ax + ((ends!.x[row]! - positions.x[row]!) | 0), ends!.y[row]! - originY);
    },
    originX,
    originY,
    outline: sides,
  };
}

/** For globes and heights, where the shape on the ground says little about what is inside of it. */
function createScreenTest(
  outline: readonly Point[], camera: MapCamera, columns: MapColumns, altitudes: readonly [number, number],
): ShapeTest {
  const sides = createOutline(outline);
  const { bounds, touches } = sides;
  // Strokes on a globe are straight pieces, which are up to half a pixel away from the ground.
  const room = camera.globeness > 0 ? 1 : 0;
  const area = getUnitsInRectangle(camera, {
    height: bounds.maxY - bounds.minY + 2 * room, width: bounds.maxX - bounds.minX + 2 * room, x: bounds.minX - room, y: bounds.minY - room,
  }, ...altitudes);
  // Up to the horizon a view shows as many copies of the world as the renderer draws.
  const [minX, maxX] = area === null ? [-1.5 * WORLD_UNITS, 1.5 * WORLD_UNITS] : [area.minX, area.maxX];
  const isGlobe = camera.globeness > 0;
  const pointShifts = isGlobe ? [0] : getWorldCopies(minX, maxX, 0.5).map((copy) => copy * WORLD_UNITS);
  const projections = (isGlobe ? [0] : getWorldCopies(minX, maxX, 1)).map((copy) => ({
    hasPoints: pointShifts.includes(copy * WORLD_UNITS), projection: new StrokeProjection(camera, columns, copy), shift: copy * WORLD_UNITS,
  }));
  /** Copies that are far away need no projection. */
  const isNear = (x: number, endX: number, shift: number): boolean => {
    const ax = (x - camera.originX) | 0;
    const bx = ax + ((endX - x) | 0);
    return isGlobe || area === null || (Math.max(ax, bx) + shift >= minX && Math.min(ax, bx) + shift <= maxX);
  };
  const getScreenBounds = createScreenBounds(camera, altitudes);
  const clip = new Float64Array(4);
  /** Of the rows that `findWays` looks at: steps from the origin, CSS pixels, and bits for the ones behind the camera or the horizon. */
  const seen = Array.from({ length: SCREEN_BLOCKS * BLOCK_ROWS + 1 }, () => ({ delta: 0, hidden: 0, x: 0, y: 0 }));
  return {
    addPoint(points, row, x, y, altitude) {
      for (const shift of pointShifts) {
        camera.toClip(x + shift, y, altitude, clip);
        const w = clip[2]!;
        if (w >= camera.near && clip[3]! >= 0) {
          points.add(row, (clip[0]! / w + 1) * camera.width / 2, (1 - clip[1]! / w) * camera.height / 2);
        }
      }
    },
    area,
    classify(minX, minY, maxX, maxY) {
      // A row on the other side of the world can be in another copy than the rest of its box.
      if (!isGlobe && maxX >= WORLD_UNITS / 2) return POLYGON_CELL_EDGE;
      let found = POLYGON_CELL_OUTSIDE;
      for (const { hasPoints, shift } of projections) {
        const box = getScreenBounds(minX + shift, minY, maxX + shift, maxY);
        if (box === 'outside') continue;
        const place = box === 'unknown' ? POLYGON_CELL_EDGE : classifyBox(sides.grid, outline, box.minX, box.minY, box.maxX, box.maxY);
        if (place === POLYGON_CELL_INSIDE && hasPoints) return place;
        if (place !== POLYGON_CELL_OUTSIDE) found = POLYGON_CELL_EDGE;
      }
      return found;
    },
    findWays({ found, open, ways, x, y }, words, getAltitude) {
      for (const { hasPoints, projection, shift } of projections) {
        // Rows come one after the other, and most of them are the end of the way before.
        let known = -1;
        const project = (index: number) => {
          const place = seen[index]!;
          if (index <= known) return place;
          known = index;
          place.delta = (x[index]! - camera.originX) | 0;
          camera.toClip(place.delta + shift, y[index]! - camera.originY, getAltitude(index), clip);
          const w = clip[2]!;
          place.hidden = Number(w < camera.near) | Number(clip[3]! < 0) << 1;
          place.x = (clip[0]! / w + 1) * camera.width / 2;
          place.y = (1 - clip[1]! / w) * camera.height / 2;
          return place;
        };
        const touchesWay = (from: typeof seen[number], index: number): boolean => {
          const [startX, startY, endX, endY] = [x[index]!, y[index]!, x[index + 1]!, y[index + 1]!];
          const to = project(index + 1);
          if (projection.isStraight(startX, startY, endX, endY) && to.delta - from.delta === ((endX - startX) | 0)) {
            if ((from.hidden & to.hidden) !== 0) return false;
            if ((from.hidden | to.hidden) === 0) return touches(from.x, from.y, to.x, to.y);
          }
          return isNear(startX, endX, shift) && projection.visitWay(
            startX, startY, getAltitude(index), endX, endY, getAltitude(index + 1), () => touches(projection.ax, projection.ay, projection.bx, projection.by),
          );
        };
        visitBits(open, words, (index) => {
          if (isRowMarked(found, index)) return;
          const from = project(index);
          if ((hasPoints && from.hidden === 0 && sides.contains(from.x, from.y)) || (isRowMarked(ways, index) && touchesWay(from, index))) mark(found, index);
        });
      }
    },
    grid: null,
    hasStroke(state, row) {
      const { ends, order: { positions } } = state;
      return projections.some(({ projection, shift }) => (ends!.isCurved === true || isNear(positions.x[row]!, ends!.x[row]!, shift)) &&
        projection.visitStroke(state, row, () => touches(projection.ax, projection.ay, projection.bx, projection.by)));
    },
    originX: camera.originX,
    originY: camera.originY,
    outline: sides,
  };
}

type Outline = ReturnType<typeof createOutline>;

function createOutline(outline: readonly Point[]) {
  const grid = createPolygonGrid(outline, GRID_SIZE);
  const sides = grid && createPolygonOutline(outline, true);
  const isInside = sides ? createOutlineTest(sides) : (x: number, y: number) => isPointInPolygon({ x, y }, outline);
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of outline) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  /** Where the sides start, and where the last one ends. */
  const corners = Float64Array.from([...outline, ...outline.slice(0, 1)].flatMap(({ x, y }) => [x, y]));
  const contains = (x: number, y: number): boolean => {
    if (x < minX || x > maxX || y < minY || y > maxY) return false;
    const place = grid === null ? POLYGON_CELL_EDGE : classifyPolygonCell(grid, x, y);
    return place === POLYGON_CELL_EDGE ? isInside(x, y) : place === POLYGON_CELL_INSIDE;
  };
  const touches = (ax: number, ay: number, bx: number, by: number): boolean => {
    if (Math.max(ax, bx) < minX || Math.min(ax, bx) > maxX || Math.max(ay, by) < minY || Math.min(ay, by) > maxY) return false;
    if (contains(ax, ay) || contains(bx, by)) return true;
    const [left, right, top, bottom] = [Math.min(ax, bx), Math.max(ax, bx), Math.min(ay, by), Math.max(ay, by)];
    for (let at = 0; at < corners.length - 2; at += 2) {
      const fromX = corners[at]!;
      const fromY = corners[at + 1]!;
      const toX = corners[at + 2]!;
      const toY = corners[at + 3]!;
      if ((fromX < left && toX < left) || (fromX > right && toX > right) || (fromY < top && toY < top) || (fromY > bottom && toY > bottom)) continue;
      const sideX = toX - fromX;
      const sideY = toY - fromY;
      // Both ends of each of them are on different sides of the other one.
      if ((sideX * (ay - fromY) - sideY * (ax - fromX)) * (sideX * (by - fromY) - sideY * (bx - fromX)) <= 0 &&
          ((bx - ax) * (fromY - ay) - (by - ay) * (fromX - ax)) * ((bx - ax) * (toY - ay) - (by - ay) * (toX - ax)) <= 0) return true;
    }
    return false;
  };
  /** The same as `contains` for some points at once. */
  const createRunner = (x: Float64Array, y: Float64Array): RowRunner | null => grid && sides && createRowRunner({
    arg: { args: [{ max: maxX, min: minX, op: 'range', values: x }, { max: maxY, min: minY, op: 'range', values: y }], op: 'and' },
    op: 'polygon', polygon: { ...grid, outline: sides }, x, y,
  });
  return { bounds: { maxX, maxY, minX, minY }, contains, createRunner, grid, touches };
}

/** The class of all cells in a box, or `POLYGON_CELL_EDGE` when they differ. */
function classifyBox(grid: PolygonGrid | null, outline: readonly Point[], minX: number, minY: number, maxX: number, maxY: number): number {
  if (grid === null) {
    return outline.every(({ x }) => x < minX) || outline.every(({ x }) => x > maxX) ||
      outline.every(({ y }) => y < minY) || outline.every(({ y }) => y > maxY) ? POLYGON_CELL_OUTSIDE : POLYGON_CELL_EDGE;
  }
  const { cellHeight, cells, cellWidth, size } = grid;
  const left = Math.floor((minX - grid.minX) / cellWidth);
  const right = Math.floor((maxX - grid.minX) / cellWidth);
  const top = Math.floor((minY - grid.minY) / cellHeight);
  const bottom = Math.floor((maxY - grid.minY) / cellHeight);
  if (right < 0 || left >= size || bottom < 0 || top >= size) return POLYGON_CELL_OUTSIDE;
  // Outside of the grid is outside of the outline.
  if (left < 0 || right >= size || top < 0 || bottom >= size || (right - left + 1) * (bottom - top + 1) > 1024) return POLYGON_CELL_EDGE;
  const place = cells[top * size + left]!;
  for (let row = top; row <= bottom; row += 1) {
    for (let column = left; column <= right; column += 1) if (cells[row * size + column] !== place) return POLYGON_CELL_EDGE;
  }
  return place;
}
