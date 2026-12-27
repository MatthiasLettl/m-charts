import { BLOCK_ROWS } from './buffers.js';
import { MAX_BOXES, NO_BOUNDS, type HiddenPoints, type HiddenView } from './hiddenPoints.js';
import { isPolar, latToRowUnits, WORLD_UNITS } from './mercator.js';
import { OpenPixels } from './openPixels.js';
import type { PointView } from './pointCulling.js';
import { encodePositions } from './positions.js';
import { createRowScan, createTableGround, measureLongitudes, scanRows, type PointTable, type RowScan, type TableGround } from './rowScan.js';
import { FoundPoints, type ShownPoints } from './shownPoints.js';
import { hasPosition, isInSample, pickInGroup } from './spatialOrder.js';
import { getUnitsInRectangle, type UnitArea } from './viewport.js';

/** An even sample of about this many rows covers most of what later rows can cover. */
const SAMPLE_ROWS = 2 ** 20;
/** One of so many rows of the sample comes before the other ones. */
const FIRST_SHARE = 16;
/** Another look at the pixels takes as long as testing this many rows. */
const CLOSE_ROWS = 2 ** 17;
/** It is only worth it when there are more visible points than at the last look, by this share of them. */
const CLOSE_SHARE = 1 / 8;
const BATCH_ROWS = MAX_BOXES * BLOCK_ROWS;
/** More marks than this are worth an order. */
const MAX_FOUND = 16_000_000;
/** Pixels from the middle of a cell to a row in it. Rows of larger cells always count as visible. */
const MAX_CELL_REACH = 32;
/** A row is at least this close to its cell, as a share of the cell. See `DegreeGrid`. */
const CELL_SHARE = 1.25 / 2;

/**
 * Finds the points of a view that others do not hide in a table without an
 * order. A sample of the rows covers most of the pixels. Then a grid over the
 * ground tells with one look for nearly every other row that nothing shows
 * there. So the time depends on how fast the processor reads the columns.
 */
export class TablePoints {
  private readonly batch = new Uint32Array(BATCH_ROWS);
  private batchCount = 0;
  private readonly found = new FoundPoints();
  /** Visible points at the last look at the pixels. */
  private closedCount = 0;
  private scan: RowScan | null = null;
  /** Rows since the last look at the pixels. */
  private testedCount = 0;

  constructor(
    private readonly view: PointView, private readonly table: PointTable, private readonly hidden: HiddenPoints, private readonly hiddenView: HiddenView,
    private readonly hasKernels: boolean,
  ) {}

  /** Null when it gave up. */
  * run(): Generator<undefined, ShownPoints | null> {
    const { found, hiddenView: { reach }, table, view } = this;
    const area = findArea(view, reach);
    if (area === null) return found;
    yield* measureLongitudes(table, this.hasKernels);
    const { mask, x: { length: rowCount } } = table;
    const ground = createTableGround(area, view.camera.originX, view.camera.originY, table);
    if (ground.turns.length === 0) return found;

    const size = Math.max(1, Math.floor(rowCount / SAMPLE_ROWS));
    const groupCount = Math.ceil(rowCount / size);
    for (let group = 0; group < groupCount; group += FIRST_SHARE) {
      const row = group * size + pickInGroup(group, size);
      if (row < rowCount && hasPosition(mask ?? null, row) && this.add(row)) yield* this.test();
    }
    yield* this.close(ground);
    for (let group = 0; group < groupCount; group += 1) {
      const row = group * size + pickInGroup(group, size);
      if (group % FIRST_SHARE !== 0 && row < rowCount && this.scan!.has(row) && this.add(row)) yield* this.test();
    }
    if (size > 1) {
      yield* this.close(ground);
      yield* this.testRows(ground, size);
    }
    yield* this.test();
    return found.count > MAX_FOUND ? null : found;
  }

  /** All rows but the ones of the sample. */
  private* testRows(ground: TableGround, size: number): Generator<undefined, void> {
    const { found, table } = this;
    for (const { from, marks, to } of scanRows(() => this.scan!, table.x.length)) {
      for (let word = 0; word * 32 < to - from; word += 1) {
        for (let bits = marks[word]!; bits !== 0; bits &= bits - 1) {
          const row = from + word * 32 + 31 - Math.clz32(bits & -bits);
          if (!isInSample(row, size) && this.add(row)) yield* this.test();
        }
      }
      if (found.count > MAX_FOUND) return;
      yield;
      if (this.testedCount > CLOSE_ROWS && found.count > this.closedCount * (1 + CLOSE_SHARE)) yield* this.close(ground);
    }
  }

  /** True when it is time for `test`. */
  private add(row: number): boolean {
    this.batch[this.batchCount] = row;
    this.batchCount += 1;
    return this.batchCount === BATCH_ROWS;
  }

  /** Keeps the rows of the batch that show. */
  private* test(): Generator<undefined, void> {
    const { found, hidden, table, view: { haloAlpha, readLooks } } = this;
    const rows = this.batch.subarray(0, this.batchCount);
    const count = rows.length;
    if (count === 0) return;
    this.testedCount += count;
    this.batchCount = 0;
    const read = (values: ArrayLike<number>) => {
      const own = new Float64Array(count);
      for (let index = 0; index < count; index += 1) own[index] = values[rows[index]!]!;
      return own;
    };
    const { valid, x, y } = encodePositions(read(table.x), read(table.y));
    const boxCount = Math.ceil(count / BLOCK_ROWS);
    for (let box = 0; box < boxCount; box += 1) hidden.bounds.set(NO_BOUNDS, box * 4);
    hidden.shown.fill(1, 0, boxCount * 2);
    hidden.start(boxCount);
    for (let left = hidden.hide(0), rowCount; left > 0; left = hidden.hide(rowCount)) {
      const first = (left - 1) * BLOCK_ROWS;
      const own = new Uint32Array(BLOCK_ROWS);
      rowCount = 0;
      for (let index = first; index < Math.min(count, first + BLOCK_ROWS); index += 1) {
        if (!hasPosition(valid, index)) continue;
        hidden.places[rowCount * 2] = x[index]!;
        hidden.places[rowCount * 2 + 1] = y[index]!;
        own[rowCount++] = rows[index]!;
      }
      readLooks(own.subarray(0, rowCount), hidden.looks);
      // An outline has the same color around every mark.
      if (haloAlpha !== null) for (let index = 0; index < rowCount; index += 1) hidden.looks[index * 2] = 0xffff_ffff;
    }
    found.add(hidden);
    yield;
  }

  /** Leaves out the cells where nothing more shows. */
  private* close({ grid, minX, turns, width }: TableGround): Generator<undefined, void> {
    yield* this.test();
    const { found, hidden, hiddenView: { matrix: m, near, originY, reach }, table } = this;
    let last = new OpenPixels(hidden);
    const known = new Map<number, OpenPixels>();
    /** For marks up to `cellReach` pixels from the middle of a cell, which is up to half a pixel from the middle of a pixel. */
    const getOpen = (cellReach: number): OpenPixels | null => {
      if (cellReach > MAX_CELL_REACH) return null;
      const pixels = Math.floor(reach + cellReach + 0.5);
      let open = known.get(pixels);
      if (open === undefined) known.set(pixels, open = (pixels > last.reach ? last : new OpenPixels(hidden)).widen(pixels));
      if (open.reach > last.reach) last = open;
      return open;
    };
    grid.fill((south, north, cells) => {
      const [top, bottom] = [north, south].map((latitude) => toFlat(latToRowUnits(Math.min(90, Math.max(-90, latitude)))) - originY) as [number, number];
      const step = width / cells.length;
      const [halfX, halfY] = [step * CELL_SHARE, (bottom - top) / 2];
      const y = (top + bottom) / 2;
      // Without a pitch all cells of a line have the same size.
      const isEven = m[2] === 0 && m[5] === 0;
      const size = isEven ? cells.length : 1;
      for (let index = 0; index < cells.length; index += size) {
        const x = minX + (index + 0.5) * step;
        const w = m[2]! * x + m[5]! * y + m[8]!;
        const depth = Math.abs(m[2]!) * halfX + Math.abs(m[5]!) * halfY;
        const column = (m[0]! * x + m[3]! * y + m[6]!) / w;
        const line = (m[1]! * x + m[4]! * y + m[7]!) / w;
        const open = w - depth < near ? null : getOpen(Math.max(
          Math.abs(m[0]! - column * m[2]!) * halfX + Math.abs(m[3]! - column * m[5]!) * halfY,
          Math.abs(m[1]! - line * m[2]!) * halfX + Math.abs(m[4]! - line * m[5]!) * halfY,
        ) / (w - depth));
        if (open === null) cells.fill(Number(w + depth >= near), index, index + size);
        else open.readLine(column, line, m[0]! * step / w, m[1]! * step / w, cells.subarray(index, index + size));
      }
    });
    this.closedCount = found.count;
    this.testedCount = 0;
    this.scan = createRowScan(table, table.mask, grid, turns, this.hasKernels);
    yield;
  }
}

/** Y on a flat map, which ends before the poles. */
const toFlat = (y: number): number => (!isPolar(y) ? y : y < WORLD_UNITS / 2 ? 0 : WORLD_UNITS);

/** The ground that a view can show, from its center in steps. Null when this copy of the world is outside of it. */
function findArea({ camera, copy, widthPx }: PointView, reach: number): UnitArea | null {
  const margin = reach * camera.width / widthPx + 1;
  const area = getUnitsInRectangle(camera, { height: camera.height + 2 * margin, width: camera.width + 2 * margin, x: -margin, y: -margin }, 0, 0);
  const half = WORLD_UNITS / 2;
  if (area === null) return { maxX: half, maxY: WORLD_UNITS - camera.originY, minX: -half, minY: -camera.originY };
  const minX = Math.max(-half, area.minX - copy * WORLD_UNITS);
  const maxX = Math.min(half, area.maxX - copy * WORLD_UNITS);
  return minX >= maxX ? null : { ...area, maxX, minX };
}
