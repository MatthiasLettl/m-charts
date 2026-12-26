import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { createRowRunner, KERNEL_ROWS, type RowRunner } from '../../plot-engine/core/rowKernels.js';
import { yieldToPage } from '../../plot-engine/core/rowWork.js';
import {
  classifyPolygonCell, createOutlineTest, createPolygonGrid, createPolygonOutline, POLYGON_CELL_EDGE, POLYGON_CELL_INSIDE,
  POLYGON_CELL_OUTSIDE, type PolygonGrid,
} from '../../xy-plot/core/polygonGrid.js';
import { isPointInPolygon } from '../../xy-plot/core/selection.js';
import type { MapCamera } from './camera.js';
import { hasEnd } from './lookup.js';
import { getWorldCopies, latToRowUnits, lonToUnits, toAltitude, unitsToLat, unitsToLon, WORLD_UNITS } from './mercator.js';
import { STROKE_START } from './pathRows.js';
import type { LayerData, MapScene } from './scene.js';
import { BLOCK_ROWS, findBlocks, type Blocks } from './spatialOrder.js';
import { StrokeProjection } from './strokeGeometry.js';
import { StrokeTrace } from './strokeTrace.js';
import type { MapColumns, MapPosition, MapRayLayer } from './types.js';
import { getUnitsInRectangle, type UnitArea } from './viewport.js';

const GRID_SIZE = 512;
/** Points per side of an outline that follows the curves of a globe. */
const CURVE_POINTS = 8;
/** An asynchronous selection lets the page work after this time. */
const SLICE_MS = 8;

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
  readonly originX: number;
  readonly originY: number;
  readonly outline: Outline;
  /** Class of everything between two corners, see `polygonGrid.ts`. */
  classify(minX: number, minY: number, maxX: number, maxY: number): number;
  /** Adds the places where the shape can contain a point to the ones to test. */
  addPoint(points: PointBatch, row: number, x: number, y: number, altitude: number): void;
  hasStroke(state: LayerData, row: number, next: number): boolean;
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
  let deadline = performance.now() + SLICE_MS;
  for (;;) {
    const { done, value } = steps.next();
    if (done === true) return value;
    if (performance.now() < deadline) continue;
    await yieldToPage();
    if (!isCurrent()) return null;
    deadline = performance.now() + SLICE_MS;
  }
}

/** Stops from time to time, so that the caller can do something else. A gesture can move the map meanwhile, but not `camera`. */
function* visitRows(scene: MapScene, columns: MapColumns, shape: MapSelectionShape, camera: MapCamera): Generator<undefined, RowMask> {
  const rows = new Uint32Array(Math.ceil(scene.rowCount / 32));
  if (shape.points.length < 3) return rows;
  for (const state of scene.getLayers()) {
    const isFlat = camera.globeness === 0 && state.altitudeRange[0] === 0 && state.altitudeRange[1] === 0;
    const test = shape.kind === 'ground' ? createGroundTest(shape.points, columns)
      : (isFlat ? createFlatTest(shape.points, camera, columns) : null) ?? createScreenTest(shape.points, camera, columns, state.altitudeRange);
    if (state.path === undefined) yield* visitMarks(state, test, rows);
    else yield* visitPath(scene, state, test, rows);
  }
  return rows;
}

function* visitMarks(state: LayerData, test: ShapeTest, rows: RowMask, only?: (row: number) => boolean): Generator<undefined, void> {
  for (state.order.start(); !state.order.isReady; state.order.advance()) yield;
  const { altitude, order: { length, order, places } } = state;
  // The rows that a filter hides in a path have no way to another row.
  const ends = only === undefined ? state.ends : undefined;
  const points = new PointBatch(test.outline, rows, length);
  const touched = findTouchedBlocks(state.order.getBlocks(ends), test);
  for (let index = 0; index < touched.length; index += 2) {
    if (index % 32 === 30) yield;
    const block = touched[index]!;
    const isInside = touched[index + 1] === POLYGON_CELL_INSIDE;
    const end = Math.min(length, (block + 1) * BLOCK_ROWS);
    for (let position = block * BLOCK_ROWS; position < end; position += 1) {
      const row = order[position]!;
      if ((only !== undefined && !only(row)) || (ends !== undefined && !hasEnd(state, row))) continue;
      if (isInside || (ends !== undefined && test.hasStroke(state, row, -1))) mark(rows, row);
      else if (ends === undefined) {
        test.addPoint(points, row, (places[position * 2]! - test.originX) | 0, places[position * 2 + 1]! - test.originY, toAltitude(altitude, row));
      }
    }
  }
  points.test();
}

function* visitPath(scene: MapScene, state: LayerData, test: ShapeTest, rows: RowMask): Generator<undefined, void> {
  let level = scene.prepareFullLevel(state);
  for (; level === null; level = scene.prepareFullLevel(state)) yield;
  const touched = findTouchedBlocks(level.blocks, test);
  for (let index = 0; index < touched.length; index += 2) {
    if (index % 32 === 30) yield;
    const block = touched[index]!;
    const isInside = touched[index + 1] === POLYGON_CELL_INSIDE;
    const end = Math.min(level.count, (block + 1) * BLOCK_ROWS);
    for (let position = block * BLOCK_ROWS; position < end; position += 1) {
      const row = level.rows[position]! & ~STROKE_START;
      const next = position + 1 < level.count ? level.rows[position + 1]! : STROKE_START;
      if (isInside || test.hasStroke(state, row, next < STROKE_START ? next : row)) mark(rows, row);
    }
  }
  if (state.path!.mask !== undefined) yield* visitMarks(state, test, rows, (row) => !scene.isRowActive(row));
}

/** The blocks that the shape touches, each with its class. */
function findTouchedBlocks(blocks: Blocks, test: ShapeTest): number[] {
  const found = findBlocks(blocks, test.area, test.originX, test.originY);
  const touched: number[] = [];
  for (let index = 0; index < found.length; index += 2) {
    for (let block = found[index]!; block < found[index + 1]!; block += 1) {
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

  constructor(private readonly outline: Outline, private readonly rows: RowMask, maxCount: number) {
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
    hasStroke({ ends, layer, order: { positions } }, row, next) {
      const ax = (positions.x[row]! - originX) | 0;
      const ay = positions.y[row]! - originY;
      if (ends?.isCurved === true) {
        trace.setRay(layer as MapRayLayer, columns, row, positions, ends, Infinity);
        for (let index = 1; index < trace.count; index += 1) {
          if (touches(ax + trace.x[index - 1]!, ay + trace.y[index - 1]!, ax + trace.x[index]!, ay + trace.y[index]!)) return true;
        }
        return false;
      }
      const bx = ax + (((ends === undefined ? positions.x[next]! : ends.x[row]!) - positions.x[row]!) | 0);
      const by = (ends === undefined ? positions.y[next]! : ends.y[row]!) - originY;
      return touches(ax, ay, bx, by);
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
  const area = getUnitsInRectangle(
    camera, { height: bounds.maxY - bounds.minY, width: bounds.maxX - bounds.minX, x: bounds.minX, y: bounds.minY }, ...altitudes,
  );
  // Up to the horizon a view shows as many copies of the world as the renderer draws.
  const [minX, maxX] = area === null ? [-1.5 * WORLD_UNITS, 1.5 * WORLD_UNITS] : [area.minX, area.maxX];
  const isGlobe = camera.globeness > 0;
  const pointShifts = isGlobe ? [0] : getWorldCopies(minX, maxX, 0.5).map((copy) => copy * WORLD_UNITS);
  const projections = (isGlobe ? [0] : getWorldCopies(minX, maxX, 1)).map((copy) => ({
    projection: new StrokeProjection(camera, columns, copy), shift: copy * WORLD_UNITS,
  }));
  const clip = new Float64Array(4);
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
    // Heights and the curves of a globe can bring everything in the area out of the shape.
    classify: () => POLYGON_CELL_EDGE,
    hasStroke(state, row, next) {
      const { ends, order: { positions } } = state;
      const ax = (positions.x[row]! - camera.originX) | 0;
      const bx = ax + (((ends === undefined ? positions.x[next]! : ends.x[row]!) - positions.x[row]!) | 0);
      return projections.some(({ projection, shift }) =>
        // Copies that are far away need no projection.
        (isGlobe || ends?.isCurved === true || (Math.max(ax, bx) + shift >= minX && Math.min(ax, bx) + shift <= maxX)) &&
        projection.visitPieces(state, row, next, () => touches(projection.ax, projection.ay, projection.bx, projection.by)));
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
  const contains = (x: number, y: number): boolean => {
    if (x < minX || x > maxX || y < minY || y > maxY) return false;
    const place = grid === null ? POLYGON_CELL_EDGE : classifyPolygonCell(grid, x, y);
    return place === POLYGON_CELL_EDGE ? isInside(x, y) : place === POLYGON_CELL_INSIDE;
  };
  const touches = (ax: number, ay: number, bx: number, by: number): boolean => {
    if (Math.max(ax, bx) < minX || Math.min(ax, bx) > maxX || Math.max(ay, by) < minY || Math.min(ay, by) > maxY) return false;
    if (contains(ax, ay) || contains(bx, by)) return true;
    for (let index = 0; index < outline.length; index += 1) {
      const from = outline[index]!;
      const to = outline[index + 1 === outline.length ? 0 : index + 1]!;
      const side = (x: number, y: number) => (to.x - from.x) * (y - from.y) - (to.y - from.y) * (x - from.x);
      const across = (x: number, y: number) => (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (side(ax, ay) * side(bx, by) <= 0 && across(from.x, from.y) * across(to.x, to.y) <= 0) return true;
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
