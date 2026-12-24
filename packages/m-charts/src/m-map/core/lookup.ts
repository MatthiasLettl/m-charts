import { createXyPointRef } from '../../xy-plot/core/pointRef.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import type { MapCamera } from './camera.js';
import { getWorldCopies, toAltitude, WORLD_UNITS } from './mercator.js';
import { STROKE_START } from './pathRows.js';
import type { LayerData, MapScene } from './scene.js';
import { BLOCK_ROWS, createBlockTest } from './spatialOrder.js';
import { MAP_SHAPES } from './spec.js';
import { getClosestShare, StrokeProjection } from './strokeGeometry.js';
import type { MapColumns, MapHoverEvent, MapPointRef } from './types.js';
import { hasPole, type UnitArea } from './viewport.js';

/** `plotId` of everything on a map. */
export const MAP_PLOT_ID = 'map';
/** The nearest mark up to this distance from its edge counts as below the pointer. */
const POINT_REACH_CSS_PX = 18;
const STROKE_REACH_CSS_PX = 8;
/** Dense data almost always has a point this close, which saves looking at all the others. */
const NEAR_CSS_PX = 2;
const PIN = MAP_SHAPES.indexOf('pin');
const EDGES = [[0, 1], [1, 0], [-1, 0], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]] as const;

/** Positions of the candidates on the screen, to count the ones at the same pixel. Every lookup uses this memory again. */
let seen = new Float32Array(2048);
/** At most 8 MB. More candidates need a second look instead. */
const MAX_SEEN = 2 ** 20;

export interface MapLookup {
  readonly source: MapHoverEvent['source'];
  /** In CSS pixels. */
  readonly x: number;
  readonly y: number;
}

interface Hit {
  readonly canvasX: number;
  readonly canvasY: number;
  readonly centerDistance: number;
  readonly distance: number;
  readonly row: number;
  readonly stackCount: number;
}

/** The mark below the pointer, or the nearest one. Marks of later layers win when they overlap. */
export function lookupMapRow(scene: MapScene, columns: MapColumns, { source, x, y }: MapLookup): MapHoverEvent | null {
  const startedAt = performance.now();
  const { camera } = scene;
  let best: { hit: Hit; state: LayerData } | null = null;
  let candidateCount = 0;
  for (const state of [...scene.getLayers()].reverse()) {
    const isPoint = state.layer.type === 'point';
    // The head of a pin is above its position.
    const size = state.looks.maxRadius * scene.sizeScale * (isPoint ? 2 : 1);
    const find = (reach: number) => {
      const area = getPointerArea(camera, x, y, reach + size, state.altitudeRange);
      if (area === null) return { count: 0, hit: null };
      return isPoint ? findPoint(scene, state, area, x, y, reach) : findStroke(scene, state, columns, area, x, y);
    };
    let result = find(isPoint ? NEAR_CSS_PX : STROKE_REACH_CSS_PX);
    if (isPoint && result.hit === null) result = find(POINT_REACH_CSS_PX);
    candidateCount += result.count;
    if (result.hit !== null && (best === null || result.hit.distance < best.hit.distance)) best = { hit: result.hit, state };
  }
  if (best === null) return null;
  const { hit, state } = best;
  return {
    ...createHover(columns, state, hit.row, hit.canvasX, hit.canvasY),
    candidateCount, distancePx: hit.distance, source, stackCount: hit.stackCount, durationMs: performance.now() - startedAt,
  };
}

/** Describes a row that the application chose. Null without a position. */
export function describeMapRow(scene: MapScene, columns: MapColumns, row: number): MapHoverEvent | null {
  const startedAt = performance.now();
  if (!scene.isRowActive(row)) return null;
  const { camera } = scene;
  const states = [...scene.getLayers()].reverse().filter(({ order: { positions: { valid } } }) =>
    valid === null || (valid[row >>> 5]! >>> (row & 31) & 1) === 1);
  const state = states.find(({ layer }) => layer.type === 'point') ?? states[0];
  if (state === undefined) return null;
  const { positions } = state.order;
  camera.project(positions.x[row]!, positions.y[row]!, toAltitude(state.altitude, row));
  return {
    ...createHover(columns, state, row, camera.x, camera.y),
    candidateCount: 1, distancePx: 0, source: 'programmatic', stackCount: 1, durationMs: performance.now() - startedAt,
  };
}

function createHover(columns: MapColumns, { altitude, layer }: LayerData, row: number, canvasX: number, canvasY: number) {
  return {
    canvasPoint: { canvasX, canvasY },
    layerId: layer.id,
    layerType: layer.type,
    pinned: false,
    point: createMapPointRef(columns, layer, row, altitude),
    sourcePointIndex: row,
  };
}

export function createMapPointRef(
  columns: MapColumns, { xKey, yKey }: Pick<LayerData['layer'], 'xKey' | 'yKey'>, row: number, altitude?: ArrayLike<number>,
): MapPointRef {
  return {
    ...createXyPointRef({
      columns: columns as unknown as XyColumns, fallbackId: columns.ids[row], plotId: MAP_PLOT_ID,
      sourceIndex: columns.sourceIndex?.[row] ?? row, x: (xKey === undefined ? columns.x : columns.y[xKey]!)[row]!,
      y: columns.y[yKey]![row]!, yKey,
    }),
    ...(altitude !== undefined && { altitude: altitude[row]! }),
  };
}

/** The ground below everything around the pointer as steps from the center. Null when nothing at these altitudes can be there. */
function getPointerArea(
  camera: MapCamera, x: number, y: number, margin: number, [lowest, highest]: readonly [number, number], isMoved = false,
): UnitArea | null {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (place: { readonly x: number; readonly y: number }) => {
    const placeY = camera.toRowY(place.y);
    minX = Math.min(minX, place.x);
    maxX = Math.max(maxX, place.x);
    minY = Math.min(minY, placeY);
    maxY = Math.max(maxY, placeY);
  };
  for (const [end, other] of lowest === highest ? [[lowest, lowest]] as const : [[lowest, highest], [highest, lowest]] as const) {
    let altitude = end;
    let middle = camera.unproject(x, y, altitude);
    if (middle === null) {
      const far = middle = camera.unproject(x, y, altitude = other);
      if (far === null || middle === null) {
        // Next to the horizon marks can still be close enough.
        const step = EDGES.find(([dx, dy]) => camera.unproject(x + dx * margin, y + dy * margin, highest) !== null);
        return step === undefined || isMoved ? null
          : getPointerArea(camera, x + step[0] * margin, y + step[1] * margin, margin * 2, [lowest, highest], true);
      }
      // The line of sight ends at the camera or above the horizon, somewhere between both altitudes.
      for (let step = 0, hidden = end; step < 24; step += 1) {
        const between = (altitude + hidden) / 2;
        const position = camera.unproject(x, y, between);
        if (position === null) hidden = between;
        else [altitude, middle] = [between, position];
      }
      // Over the horizon of a globe it goes down and up again.
      if (end === lowest && camera.globeness > 0) add({ x: 2 * middle.x - far.x, y: 2 * middle.y - far.y });
    }
    for (const [dx, dy] of [[-margin, -margin], [margin, -margin], [margin, margin], [-margin, margin]] as const) {
      let corner = camera.unproject(x + dx, y + dy, altitude);
      if (corner === null) {
        // Next to the horizon the ground is stretched a lot in one direction only.
        const opposite = camera.unproject(x - dx, y - dy, altitude);
        corner = opposite === null ? middle : { x: middle.x + (middle.x - opposite.x) * 16, y: middle.y + (middle.y - opposite.y) * 16 };
      }
      add(corner);
    }
  }
  if (camera.globeness > 0 && maxX - minX > WORLD_UNITS / 2) [minX, maxX] = [-WORLD_UNITS / 2, WORLD_UNITS / 2];
  // The ground around a pole has every longitude, and next to it the corners say little about the ground between them.
  if (hasPole(camera, { height: 2 * margin, width: 2 * margin, x: x - margin, y: y - margin }, 8 * margin)) {
    [minX, maxX] = [-WORLD_UNITS / 2, WORLD_UNITS / 2];
    if (camera.originY < WORLD_UNITS / 2) minY = -camera.originY;
    else maxY = WORLD_UNITS - camera.originY;
  }
  return { maxX, maxY, minX, minY };
}

function findPoint(
  scene: MapScene, { altitude, looks, order }: LayerData, area: UnitArea, x: number, y: number, reach: number,
): { readonly count: number; readonly hit: Hit | null } {
  const { camera, sizeScale } = scene;
  const { length, order: rows, positions } = order;
  const isVisible = createBlockTest(order.getBlocks(), area, camera.originX, camera.originY);
  const clip = new Float64Array(4);
  // More than one where copies of the world meet, and next to the horizon.
  const drawn = camera.globeness > 0 ? null : scene.getCopies();
  const shifts = getWorldCopies(area.minX, area.maxX).filter((copy) => drawn?.includes(copy) ?? true).map((copy) => copy * WORLD_UNITS);
  const visit = (onPlace: (row: number, x: number, y: number) => void) => {
    for (let block = 0; block * BLOCK_ROWS < length; block += 1) {
      if (!isVisible(block)) continue;
      const end = Math.min(length, (block + 1) * BLOCK_ROWS);
      for (let position = block * BLOCK_ROWS; position < end; position += 1) {
        const row = rows[position]!;
        const dy = positions.y[row]! - camera.originY;
        if (dy < area.minY || dy > area.maxY) continue;
        const closest = (positions.x[row]! - camera.originX) | 0;
        for (const shift of shifts) {
          const dx = closest + shift;
          if (dx < area.minX || dx > area.maxX || !scene.isRowActive(row)) continue;
          camera.toClip(dx, dy, toAltitude(altitude, row), clip);
          if (clip[2]! >= camera.near && clip[3]! >= 0) {
            onPlace(row, (clip[0]! / clip[2]! + 1) * camera.width / 2, (1 - clip[1]! / clip[2]!) * camera.height / 2);
          }
          // A globe has one place for all copies.
          if (camera.globeness > 0) break;
        }
      }
    }
  };
  let count = 0;
  let best: Omit<Hit, 'stackCount'> | null = null;
  let anchorX = 0;
  let anchorY = 0;
  visit((row, px, py) => {
    if (count < MAX_SEEN) {
      if (count * 2 === seen.length) {
        const grown = new Float32Array(count * 4);
        grown.set(seen);
        seen = grown;
      }
      seen[count * 2] = px;
      seen[count * 2 + 1] = py;
    }
    count += 1;
    const radius = looks.getRadius(row) * sizeScale;
    const centerY = looks.getShape(row) === PIN ? py - radius : py;
    const centerDistance = Math.hypot(px - x, centerY - y);
    const distance = Math.max(0, centerDistance - radius);
    if (distance > reach || (best !== null && (distance > best.distance ||
        (distance === best.distance && centerDistance > best.centerDistance)))) return;
    best = { canvasX: px, canvasY: centerY, centerDistance, distance, row };
    anchorX = px;
    anchorY = py;
  });
  if (best === null) return { count, hit: null };
  let stackCount = 0;
  const addToStack = (px: number, py: number) => {
    if (Math.abs(px - anchorX) < 0.5 && Math.abs(py - anchorY) < 0.5) stackCount += 1;
  };
  if (count > MAX_SEEN) visit((_, px, py) => addToStack(px, py));
  else for (let index = 0; index < count; index += 1) addToStack(seen[index * 2]!, seen[index * 2 + 1]!);
  return { count, hit: { ...best as Omit<Hit, 'stackCount'>, stackCount } };
}

function findStroke(
  scene: MapScene, state: LayerData, columns: MapColumns, area: UnitArea, x: number, y: number,
): { readonly count: number; readonly hit: Hit | null } {
  const { camera, sizeScale } = scene;
  const { ends, looks, order, path } = state;
  const { positions } = order;
  // A stroke over the edge of the world shows on two copies of it.
  const projections = getWorldCopies(area.minX, area.maxX, 1).map((copy) => ({
    projection: new StrokeProjection(camera, columns, copy), shift: copy * WORLD_UNITS,
  }));
  let best: Hit | null = null;
  let count = 0;
  const visit = (row: number, next: number) => {
    for (const { projection, shift } of projections) visitCopy(row, next, projection, shift);
  };
  const visitCopy = (row: number, next: number, projection: StrokeProjection, shift: number) => {
    const fromX = ((positions.x[row]! - camera.originX) | 0) + shift;
    const fromY = positions.y[row]! - camera.originY;
    const toX = fromX + (((ends === undefined ? positions.x[next]! : ends.x[row]!) - positions.x[row]!) | 0);
    const toY = (ends === undefined ? positions.y[next]! : ends.y[row]!) - camera.originY;
    // Most rows of a block are far away.
    if (ends?.isCurved !== true && ((fromX < area.minX && toX < area.minX) || (fromX > area.maxX && toX > area.maxX) ||
        (fromY < area.minY && toY < area.minY) || (fromY > area.maxY && toY > area.maxY))) return;
    count += 1;
    const radius = looks.getWidth(row) / 2 * sizeScale;
    projection.visitPieces(state, row, next, () => {
      const { ax, ay, bx, by } = projection;
      const share = getClosestShare(x, y, ax, ay, bx, by);
      const canvasX = ax + (bx - ax) * share;
      const canvasY = ay + (by - ay) * share;
      const centerDistance = Math.hypot(canvasX - x, canvasY - y);
      const distance = Math.max(0, centerDistance - radius);
      if (distance <= STROKE_REACH_CSS_PX && (best === null || distance < best.distance ||
          (distance === best.distance && centerDistance <= best.centerDistance))) {
        best = { canvasX, canvasY, centerDistance, distance, row, stackCount: 1 };
      }
      return false;
    });
  };
  if (path === undefined) {
    const isVisible = createBlockTest(order.getBlocks(ends), area, camera.originX, camera.originY);
    for (let block = 0; block * BLOCK_ROWS < order.length; block += 1) {
      if (!isVisible(block)) continue;
      const end = Math.min(order.length, (block + 1) * BLOCK_ROWS);
      for (let position = block * BLOCK_ROWS; position < end; position += 1) {
        const row = order.order[position]!;
        if (scene.isRowActive(row) && hasEnd(state, row)) visit(row, -1);
      }
    }
    return { count, hit: best };
  }
  // The rows that are drawn at this scale.
  const level = scene.getDrawnLevel(state);
  const isVisible = createBlockTest(level.blocks, area, camera.originX, camera.originY);
  for (let block = 0; block * BLOCK_ROWS < level.count; block += 1) {
    if (!isVisible(block)) continue;
    const end = Math.min(level.count, (block + 1) * BLOCK_ROWS);
    for (let index = block * BLOCK_ROWS; index < end; index += 1) {
      const row = level.rows[index]! & ~STROKE_START;
      const next = index + 1 < level.count ? level.rows[index + 1]! : STROKE_START;
      if (next < STROKE_START) visit(row, next);
      else if (level.rows[index]! >= STROKE_START) visit(row, row);
    }
  }
  return { count, hit: best };
}

export const hasEnd = ({ ends }: LayerData, row: number): boolean =>
  ends !== undefined && (ends.valid === null || (ends.valid[row >>> 5]! >>> (row & 31) & 1) === 1);
