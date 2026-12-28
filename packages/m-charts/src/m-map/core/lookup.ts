import { createXyPointRef } from '../../xy-plot/core/pointRef.js';
import type { XyColumns } from '../../xy-plot/core/types.js';
import type { MapCamera } from './camera.js';
import { getWorldCopies, toAltitude, WORLD_UNITS } from './mercator.js';
import { STROKE_START } from './pathLevels.js';
import type { LayerData, MapScene } from './scene.js';
import { BLOCK_ROWS, findBlocks, hasPosition } from './spatialOrder.js';
import { MAP_SHAPES } from './spec.js';
import { getClosestShare, StrokeProjection } from './strokeGeometry.js';
import { createReachTest } from './strokeReach.js';
import type { MapColumns, MapHoverEvent, MapPointRef } from './types.js';
import { hasPole, type UnitArea } from './viewport.js';

/** `plotId` of everything on a map. */
export const MAP_PLOT_ID = 'map';
/** The nearest mark up to this distance from its edge counts as below the pointer. */
const POINT_REACH_CSS_PX = 18;
const STROKE_REACH_CSS_PX = 8;
/** Dense data almost always has a point this close, which saves looking at all the others. */
const NEAR_CSS_PX = 2;
/** Strokes on a globe are straight pieces, which can be this far away from the ground. */
const GLOBE_ROOM_CSS_PX = 1;
/** For rounding. */
const FLAT_ROOM_CSS_PX = 0.01;
const PIN = MAP_SHAPES.indexOf('pin');
const EDGES = [[0, 1], [1, 0], [-1, 0], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]] as const;

/** Positions of the candidates on the screen, to count the ones at the same pixel. Every lookup uses this memory again. */
let seen = new Float32Array(2048);
/** At most 8 MB. More candidates need a second look instead. */
const MAX_SEEN = 2 ** 20;
/** Candidates whose sizes and shapes are read together. */
const BATCH_ROWS = 4096;
const batchRows = new Uint32Array(BATCH_ROWS);
const batchPlaces = new Float64Array(BATCH_ROWS * 2);
const batchRadii = new Float64Array(BATCH_ROWS);
const batchShapes = new Float32Array(BATCH_ROWS);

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
      const room = isPoint || camera.globeness === 0 ? 0 : GLOBE_ROOM_CSS_PX;
      const area = getPointerArea(camera, x, y, reach + size + room, state.altitudeRange);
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
  const states = [...scene.getLayers()].reverse().map((state) => ({ position: state.order.readPositions([row]), state }))
    .filter(({ position: { valid } }) => hasPosition(valid, 0));
  const found = states.find(({ state: { layer } }) => layer.type === 'point') ?? states[0];
  if (found === undefined) return null;
  const { position, state } = found;
  camera.project(position.x[0]!, position.y[0]!, toAltitude(state.altitude, row));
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
  const clip = new Float64Array(4);
  // More than one where copies of the world meet, and next to the horizon.
  const drawn = camera.globeness > 0 ? null : scene.getCopies();
  const shifts = getWorldCopies(area.minX, area.maxX).filter((copy) => drawn?.includes(copy) ?? true).map((copy) => copy * WORLD_UNITS);
  const visit = (onPlace: (row: number, x: number, y: number) => void) => {
    order.visitRows(area, camera.originX, camera.originY, (row, px, py) => {
      const dy = py - camera.originY;
      if (dy < area.minY || dy > area.maxY) return;
      const closest = (px - camera.originX) | 0;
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
    });
  };
  let count = 0;
  let best = null as Omit<Hit, 'stackCount'> | null;
  let anchorX = 0;
  let anchorY = 0;
  let batched = 0;
  /** Points that are further away than this are not the closest ones. The head of a pin can be closer than its position. */
  let limit = Infinity;
  const pinReach = looks.commonShape === null || looks.commonShape === PIN ? looks.maxRadius * sizeScale : 0;
  const compare = () => {
    looks.readForms(batchRows.subarray(0, batched), batchRadii.subarray(0, batched), batchShapes.subarray(0, batched));
    for (let index = 0; index < batched; index += 1) {
      const [px, py] = [batchPlaces[index * 2]!, batchPlaces[index * 2 + 1]!];
      const radius = batchRadii[index]! * sizeScale;
      const centerY = batchShapes[index] === PIN ? py - radius : py;
      const centerDistance = Math.hypot(px - x, centerY - y);
      const distance = Math.max(0, centerDistance - radius);
      if (distance > reach || (best !== null && (distance > best.distance ||
          (distance === best.distance && centerDistance > best.centerDistance)))) continue;
      best = { canvasX: px, canvasY: centerY, centerDistance, distance, row: batchRows[index]! };
      anchorX = px;
      anchorY = py;
    }
    batched = 0;
    if (best?.distance === 0) limit = best.centerDistance + pinReach;
  };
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
    if (Math.hypot(px - x, py - y) > limit) return;
    batchRows[batched] = row;
    batchPlaces[batched * 2] = px;
    batchPlaces[batched * 2 + 1] = py;
    batched += 1;
    if (batched === BATCH_ROWS) compare();
  });
  compare();
  if (best === null) return { count, hit: null };
  let stackCount = 0;
  const addToStack = (px: number, py: number) => {
    if (Math.abs(px - anchorX) < 0.5 && Math.abs(py - anchorY) < 0.5) stackCount += 1;
  };
  if (count > MAX_SEEN) visit((_, px, py) => addToStack(px, py));
  else for (let index = 0; index < count; index += 1) addToStack(seen[index * 2]!, seen[index * 2 + 1]!);
  return { count, hit: { ...best, stackCount } };
}

function findStroke(
  scene: MapScene, state: LayerData, columns: MapColumns, area: UnitArea, x: number, y: number,
): { readonly count: number; readonly hit: Hit | null } {
  const { camera, sizeScale } = scene;
  const { altitude, ends, looks, order, path } = state;
  // A stroke over the edge of the world shows on two copies of it.
  const projections = getWorldCopies(area.minX, area.maxX, 1).map((copy) => ({
    projection: new StrokeProjection(camera, columns, copy), shift: copy * WORLD_UNITS,
  }));
  let best: Hit | null = null;
  let count = 0;
  let near = area;
  let nearPx = Infinity;
  let isNear = path === undefined ? createReachTest(state, columns, near, camera) : null;
  /** Only strokes with their middle closer than this one can still win, which matters where thousands of them meet. */
  const shrink = (distancePx: number) => {
    nearPx = distancePx;
    const next = getPointerArea(camera, x, y, distancePx + (camera.globeness > 0 ? GLOBE_ROOM_CSS_PX : FLAT_ROOM_CSS_PX), state.altitudeRange);
    if (next === null) return;
    near = next;
    if (path === undefined) isNear = createReachTest(state, columns, near, camera);
  };
  const visit = (
    row: number, x0: number, y0: number, x1: number, y1: number, visitPieces: (projection: StrokeProjection, visit: () => boolean) => boolean,
  ) => {
    for (const { projection, shift } of projections) {
      const fromX = ((x0 - camera.originX) | 0) + shift;
      const fromY = y0 - camera.originY;
      const toX = fromX + ((x1 - x0) | 0);
      const toY = y1 - camera.originY;
      // Most rows of a block are far away.
      if (ends?.isCurved !== true && ((fromX < near.minX && toX < near.minX) || (fromX > near.maxX && toX > near.maxX) ||
          (fromY < near.minY && toY < near.minY) || (fromY > near.maxY && toY > near.maxY))) continue;
      count += 1;
      const radius = looks.getWidth(row) / 2 * sizeScale;
      visitPieces(projection, () => {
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
    }
    if (best?.distance === 0 && best.centerDistance < nearPx / 2) shrink(best.centerDistance);
  };
  if (path === undefined) {
    order.visitRows(area, camera.originX, camera.originY, (row, px, py) => {
      if (!scene.isRowActive(row) || !hasEnd(state, row) || isNear?.(row) === false) return;
      visit(row, px, py, ends!.x[row]!, ends!.y[row]!, (projection, onPiece) => projection.visitStroke(state, row, onPiece));
    }, ends);
    return { count, hit: best };
  }
  // The rows that are drawn at this scale.
  const levels = scene.getDrawnLevels(state).flatMap((level) => (level.readAll === undefined ? level : [...level.readAll({ area, camera })]));
  // A sample is not worth a look.
  if (!path.parts[0]!.table.isReady) return { count, hit: best };
  for (const { blocks, count: rowCount, rows, x: placesX, y: placesY } of levels) {
    const found = findBlocks(blocks, area, camera.originX, camera.originY);
    for (let at = 0; at < found.length; at += 2) {
      const end = Math.min(rowCount, found[at + 1]! * BLOCK_ROWS);
      for (let index = found[at]! * BLOCK_ROWS; index < end; index += 1) {
        const row = rows[index]! & ~STROKE_START;
        const hasNext = index + 1 < rowCount && rows[index + 1]! < STROKE_START;
        if (!hasNext && rows[index]! < STROKE_START) continue;
        const next = hasNext ? index + 1 : index;
        const [x0, y0, x1, y1] = [placesX[index]!, placesY[index]!, placesX[next]!, placesY[next]!];
        visit(row, x0, y0, x1, y1, (projection, onPiece) => projection.visitWay(
          x0, y0, toAltitude(altitude, row), x1, y1, toAltitude(altitude, rows[next]! & ~STROKE_START), onPiece,
        ));
      }
    }
  }
  return { count, hit: best };
}

export const hasEnd = ({ ends }: LayerData, row: number): boolean =>
  ends !== undefined && (ends.valid === null || (ends.valid[row >>> 5]! >>> (row & 31) & 1) === 1);
