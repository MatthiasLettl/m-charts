import type { ParallelAxisViewports, ParallelBuffers } from './buffers.js';
import { LineSource, sameSteps } from './keptLineCounts.js';
import { lineRowTotal, type AsideCounts, type LineCountRequest, type LineRows } from './lineCounting.js';
import { LINE_COUNT_LIMIT } from './lineDrawing.js';
import {
  createMotionSteps,
  createRowGrid,
  createRowSteps,
  LINE_TABLE_EXTRA,
  lineTableSize,
  resolveLineRange,
  rowSteps,
  stepsCover,
  stepsMatch,
  writeRowEdges,
  type AxisSteps,
  type LineRange,
  type RowGrid,
} from './lineTables.js';

/** Below this many pixels of lines, drawing each line costs less than a picture from a table. */
export const LINE_PIXEL_LIMIT = 2 ** 24;
/** A paused gesture gets its exact picture after this time. */
export const LINE_PAUSE_MS = 90;
/** Changes in a row after which more are likely. */
const MIN_STEPS = 2;
/** Rows that change again within this time are part of a gesture, also where each picture takes long. */
const GESTURE_MS = 300;
/** Pictures of the best quality wait for the next task after this time, as they take long without a graphics card. */
const FINE_MS = 12;
/** Bytes of tables that may wait for their pictures. */
const WAITING_BYTES = 2 ** 26;
/** Tables are kept if counting again takes longer than this. */
const QUICK_COUNT_MS = 4;
/** Most bytes for tables of earlier views, or one byte for each row. */
const EARLIER_BYTES = 2 ** 27;
/** Counts that take longer than two frames get a first picture from a sample of this many rows for all pairs together. */
const DRAFT_COUNT_MS = 32;
/** While rows change with every frame, one frame is enough for that where a sample takes next to no time. */
const GESTURE_DRAFT_COUNT_MS = 16;
const DRAFT_ROWS = 2 ** 22;
/** Painting takes several times as long as counting. */
const COLORED_DRAFT_ROWS = 2 ** 20;
const MIN_DRAFT_ROWS = 2 ** 18;
/** Share of the visible range around it that a new motion table should still have. */
const MOTION_MARGIN = 0.1;

export const LINE_LAYERS = 3;

export interface LineTable {
  readonly a: AxisSteps;
  readonly b: AxisSteps;
  version: number;
}

export interface LineCountTask<T> {
  cancel(): void;
  /** Works until `deadline`. Returns the table once it is complete. */
  run(deadline: number): T | null;
  /** The rows have changed, so that this task cannot finish. */
  readonly failed?: boolean;
  readonly started: boolean;
  /** Settles when `run` can go on. */
  readonly waiting?: Promise<void> | null;
}

/** Columns of pixels between two axes. */
export interface LinePairArea {
  /** First column. */
  left: number;
  /** Column after the last one. */
  right: number;
}

export interface LineView {
  area: LinePairArea;
  /** Pixels of the canvas per pixel of the picture, along both sides. */
  coarse: number;
  /** Best quality instead of best speed. */
  fine: boolean;
  grid: RowGrid;
  height: number;
}

/** Draws and stores the pictures of a line field. */
export interface LineBackend<T extends LineTable, I> {
  /** Most entries of a table, and along one side of it. */
  tableLimits(channels: 1 | 4): { cells: number; side: number };
  /** Whether the GPU is still busy with earlier frames. */
  isBehind(): boolean;
  /** About how long it takes to count all lines of a layer between two axes. */
  countMs(layer: LineRows): number;
  /** Whether earlier counts only need a few changes. */
  continues(request: LineCountRequest): boolean;
  count(request: LineCountRequest): LineCountTask<T>;
  /** Whether a sample takes next to no time. */
  hasQuickDraft?(request: LineCountRequest): boolean;
  /** Counts only these requests on other threads, until `count` takes those that are ready. */
  countAside?(requests: readonly LineCountRequest[]): AsideCounts;
  drawLines(image: I | null, layer: LineRows, axisA: string, axisB: string, rangeA: LineRange, rangeB: LineRange, view: LineView): I;
  /** `edges` holds the table entries below each row of the grid, for the left and then for the right axis. */
  drawTable(image: I | null, table: T, layer: LineRows, edges: Uint32Array, view: LineView): I;
  releaseImage(image: I): void;
  releaseTable(table: T): void;
  /** Frees memory that only counting and drawing need. */
  releaseWorkspace(): void;
}

export interface LinePicture<I> {
  area: LinePairArea;
  /** Pictures of the background, the preselected and the selected rows. */
  images: (I | null)[];
}

interface Slot<T, I> {
  /** Counts from some of the rows, until there are others. */
  draft: T | null;
  image: I | null;
  drawn: { a: LineRange; b: LineRange; exact: boolean; fine: boolean; source: unknown; version: number; viewKey: string } | null;
  layer: number;
  motion: T | null;
  rest: T | null;
}

interface Task<T, I> {
  a: LineRange;
  axes: readonly [string, string];
  b: LineRange;
  grid: RowGrid;
  /** Is soon done, so that it goes on when the rows change again. */
  isShort: boolean;
  kind: 'draft' | 'motion' | 'rest';
  layer: LineRows;
  slot: Slot<T, I>;
  task: LineCountTask<T>;
}

/**
 * Keeps one picture per pair of neighboring axes and layer, and decides which
 * table it comes from: the exact one, a finer one while an axis moves, or, until
 * either is counted, one from a sample of the rows or the best older one. Both
 * renderers share it.
 */
export class ParallelLineField<T extends LineTable, I> {
  private axes: { domain: LineRange; name: string; range: LineRange }[] = [];
  private coarse = 1;
  private grid: RowGrid = createRowGrid(1);
  private height = 0;
  private readonly layers: (LineRows | null)[] = [null, null, null];
  /** When the rows of each layer changed, how often in a row, and the size of its pixels meanwhile. */
  private readonly changes = this.layers.map(() => ({ at: -Infinity, coarse: 1, steps: 0 }));
  private lastChange = 0;
  private moving = false;
  /** Quick changes in a row that nobody announced as a gesture. */
  private steps = 0;
  private readonly movedAxes = new Set<string>();
  /** Whether the last pictures had the latest rows. */
  private isCurrent = false;
  private slots = new Map<string, Slot<T, I>>();
  private task: Task<T, I> | null = null;
  /** What other threads count at the moment. */
  private aside: AsideCounts | null = null;
  private width = 0;
  private readonly counted = new Set<string>();
  /** Exact tables that no picture needs right now, the latest at the end. Going back to them takes no look at the rows. */
  private readonly earlier: T[] = [];
  private readonly sources = new WeakMap<T, LineSource>();
  /** Time for counting or drawing the rows since the last change. */
  countMs = 0;
  /** How long the last good picture took. */
  private fineMs = 0;

  constructor(private readonly backend: LineBackend<T, I>, private bins?: number) {}

  /** Pairs of axes that went through the rows since the last change. */
  get countedPairs(): number {
    return this.counted.size;
  }

  /** Value steps along an axis that the picture tells apart. */
  get resolution(): number {
    return Math.round(rowSteps(this.grid));
  }

  setAxes(buffers: ParallelBuffers, viewports: ParallelAxisViewports, moving = false): void {
    const previous = new Map(this.axes.map((axis) => [axis.name, axis.range]));
    const isMoved = previous.size > 0 && buffers.axisOrder.some((name, axis) => this.axes[axis]?.name !== name);
    this.axes = buffers.axisOrder.map((name) => ({ name, ...resolveLineRange(buffers, name, viewports) }));
    let changed = false;
    for (const { name, range } of this.axes) {
      const before = previous.get(name);
      if (before === undefined || sameRange(before, range)) continue;
      changed = true;
      this.movedAxes.add(name);
    }
    if (changed) {
      const now = performance.now();
      this.steps = !moving && now - this.lastChange < LINE_PAUSE_MS ? this.steps + 1 : 0;
      this.lastChange = now;
    }
    if (changed || isMoved) {
      this.counted.clear();
      this.countMs = 0;
    }
    // An app that moves an axis step by step gets the pictures of a gesture.
    this.moving = moving || (changed && this.steps >= MIN_STEPS);
  }

  /** Rows of one layer, or null for none. Pictures of older rows stay until newer ones are ready. */
  setLayer(index: number, layer: LineRows | null): void {
    this.layers[index] = layer !== null && layer.count > 0 ? layer : null;
    this.updateGrid();
    const change = this.changes[index]!;
    const now = performance.now();
    if (now - change.at < GESTURE_MS) change.steps++;
    else Object.assign(change, { coarse: 1, steps: 0 });
    change.at = now;
    this.counted.clear();
    this.countMs = 0;
    if (this.layers[index] === null) {
      for (const [key, slot] of this.slots) if (slot.layer === index) this.releaseSlot(key, slot);
    }
  }

  /** Neighboring axes with their visible ranges and columns of pixels. */
  pairs(): { a: { name: string; range: LineRange }; area: LinePairArea; b: { name: string; range: LineRange } }[] {
    return this.axes.slice(1).map((b, pair) => ({ a: this.axes[pair]!, area: this.pairArea(pair), b }));
  }

  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.updateGrid();
  }

  /** Steps along each axis, or one per row of pixels. */
  setBins(bins: number | undefined): void {
    if (bins === this.bins) return;
    this.bins = bins;
    this.updateGrid();
  }

  /** The table of a very tall picture can need more memory than the graphics card binds at once. Its steps are a little larger than a row of pixels then. */
  private updateGrid(): void {
    if (this.height === 0) return;
    const limit = this.maxSteps(this.layers.some((layer) => layer?.styled) ? 4 : 1) - 2;
    const grid = createRowGrid(this.height, 1, Math.min(this.bins ?? Infinity, limit));
    if (grid.size !== this.grid.size || grid.bins !== this.grid.bins) this.grid = grid;
  }

  /** Most steps along one side of a table with this many along the other, or with as many there. */
  private maxSteps(channels: 1 | 4, others?: number): number {
    const { cells, side } = this.backend.tableLimits(channels);
    return Math.floor(Math.min(side, others === undefined ? Math.sqrt(cells) : cells / (others + LINE_TABLE_EXTRA))) - LINE_TABLE_EXTRA;
  }

  /** Counts until `deadline`. Returns whether a table is new. */
  work(deadline: number): boolean {
    let finished = false;
    let bytes = 0;
    while (performance.now() < deadline && bytes < WAITING_BYTES) {
      if (this.task !== null && !this.isUseful(this.task)) this.cancelTask();
      this.task ??= this.nextTask();
      const task = this.task;
      if (task === null) break;
      const started = performance.now();
      const table = task.task.run(deadline);
      this.countMs += performance.now() - started;
      if (table === null) break;
      this.task = null;
      const { axes, kind, layer, slot } = task;
      const old = slot[kind];
      slot[kind] = table;
      table.version = layer.version;
      if (kind === 'rest') this.sources.set(table, new LineSource(layer, axes, tableBytes(table, layer), this.backend.countMs(layer) >= QUICK_COUNT_MS));
      if (old !== null) this.releaseTable(old);
      if (kind !== 'draft') {
        this.releaseDraft(slot);
        this.counted.add(task.axes.join('\n'));
      }
      bytes += tableBytes(table, layer);
      finished = true;
    }
    return finished;
  }

  /**
   * Draws what changed, at most `limit` pictures of the best quality.
   * `complete` tells whether every pair shows its current ranges, maybe with
   * the rows of the last picture, `current` whether each has the latest rows,
   * maybe from a sample, and `exact` whether nothing is left to count or to draw.
   */
  update(limit = 4): { changed: boolean; complete: boolean; current: boolean; exact: boolean; pictures: LinePicture<I>[] } {
    const hurry = this.hurries();
    const started = performance.now();
    // Rows that change again and again, such as those of a dragged brush, but not those of a stream.
    const rushes = this.changes.map(({ at, steps }, index) => steps >= MIN_STEPS && started - at < LINE_PAUSE_MS && this.layers[index]?.grows !== true);
    const isBehind = (hurry || rushes.includes(true)) && this.backend.isBehind();
    if (!hurry) this.coarse = 1;
    else if (isBehind) this.coarse = 2;
    this.changes.forEach((change, index) => { if (isBehind && rushes[index]) change.coarse = 2; });
    const pictures: LinePicture<I>[] = [];
    const used = new Set<string>();
    let changed = false;
    let complete = true;
    let current = true;
    let exact = true;
    let fineDraws = 0;
    for (let pair = 0; pair + 1 < this.axes.length; pair++) {
      const area = this.pairArea(pair);
      const picture: LinePicture<I> = { area, images: [null, null, null] };
      pictures.push(picture);
      if (area.right <= area.left) continue;
      const a = this.axes[pair]!;
      const b = this.axes[pair + 1]!;
      for (let index = 0; index < LINE_LAYERS; index++) {
        const layer = this.layers[index];
        if (!layer) continue;
        const key = this.slotKey(index, pair);
        used.add(key);
        const slot = this.slot(key, index);
        if (!this.isSettled(slot, layer, pair)) {
          const lines = this.drawsLines(layer);
          const table = lines ? null : this.bestTable(slot, a, b);
          const matches = lines || (table !== null && table !== slot.draft && table.version === layer.version &&
            stepsMatch(table.a, a.range, this.grid) && stepsMatch(table.b, b.range, this.grid));
          const source = lines ? layer.version : table;
          const coarse = lines ? 1 : rushes[index] ? Math.max(this.coarse, this.changes[index]!.coarse) : this.coarse;
          const viewKey = this.viewKey(area, coarse);
          const { drawn } = slot;
          const fits = drawn !== null && drawn.viewKey === viewKey && sameRange(drawn.a, a.range) && sameRange(drawn.b, b.range);
          const same = fits && drawn.source === source;
          // Newer rows can have the table of earlier ones, whose picture is there already.
          if (same && table?.version === layer.version) Object.assign(drawn, { exact: matches && drawn.fine, version: layer.version });
          const hasTime = fineDraws === 0 || performance.now() - started + this.fineMs < FINE_MS;
          const fine = lines ? !hurry || !layer.styled : matches && !hurry && coarse === 1 && fineDraws < limit && hasTime;
          // The rows of before are still there, and the good picture of the new ones comes with the next task.
          if (source === null || (fits && !fine && !hasTime && !rushes[index])) complete &&= fits;
          else if (!same || (fine && !drawn.fine)) {
            changed = true;
            if (!lines && fine) fineDraws++;
            const grid = coarse === 1 ? this.grid : createRowGrid(this.height, coarse, this.grid.bins);
            const view = { area, coarse, fine, grid, height: this.height };
            const drawnAt = performance.now();
            slot.image = lines
              ? this.backend.drawLines(slot.image, layer, a.name, b.name, a.range, b.range, view)
              : this.backend.drawTable(slot.image, table!, layer, this.edges(table!, a.range, b.range, grid), view);
            if (lines) {
              this.counted.add(`${a.name}\n${b.name}`);
              this.countMs += performance.now() - drawnAt;
            }
            if (!lines && fine) this.fineMs = performance.now() - drawnAt;
            slot.drawn = { a: a.range, b: b.range, exact: matches && fine, fine, source, version: layer.version, viewKey };
          }
          if (slot.drawn?.version !== layer.version) current = false;
          if (!this.isSettled(slot, layer, pair)) exact = false;
        }
        if (!this.moving && this.isSettled(slot, layer, pair)) this.releaseTables(slot, !this.keepsTable(slot, layer));
        picture.images[index] = slot.image;
      }
    }
    if (exact) {
      for (const [key, slot] of this.slots) if (!used.has(key)) this.releaseSlot(key, slot);
      if (!this.moving) this.movedAxes.clear();
    }
    this.isCurrent = current;
    return { changed, complete, current, exact, pictures };
  }

  /** Settles when counting or drawing can go on, or null if it can right away. */
  waiting(): Promise<void> | null {
    if (this.task !== null) return this.task.task.waiting ?? null;
    // Once all pairs have the latest rows, the good pictures wait until a gesture pauses.
    const pause = !this.isCurrent ? 0 : Math.max(...this.changes.map(({ at, coarse }) => coarse === 1 ? 0 : at + LINE_PAUSE_MS - performance.now()));
    return this.aside?.news ?? (pause > 0 ? new Promise((resolve) => { setTimeout(resolve, pause); }) : null);
  }

  /** Whether a gesture is under way that has not paused. */
  hurries(): boolean {
    return this.moving && performance.now() - this.lastChange < LINE_PAUSE_MS;
  }

  /** Frees memory that is of no use while nothing changes. */
  rest(): void {
    if (this.steps > 0) {
      // Nobody tells when the steps of an app end.
      this.steps = 0;
      this.moving = false;
      this.update();
    }
    this.backend.releaseWorkspace();
  }

  dispose(): void {
    this.cancelTask();
    for (const [key, slot] of this.slots) this.releaseSlot(key, slot);
    for (const table of this.earlier.splice(0)) this.backend.releaseTable(table);
  }

  /** An order can have the same two axes next to each other more than once. */
  private slotKey(layer: number, pair: number): string {
    const [a, b] = [this.axes[pair]!.name, this.axes[pair + 1]!.name];
    let earlier = 0;
    for (let index = 0; index < pair; index++) {
      if (this.axes[index]!.name === a && this.axes[index + 1]!.name === b) earlier++;
    }
    return JSON.stringify([layer, a, b, earlier]);
  }

  private slot(key: string, layer: number): Slot<T, I> {
    let slot = this.slots.get(key);
    if (slot === undefined) this.slots.set(key, slot = { draft: null, drawn: null, image: null, layer, motion: null, rest: null });
    return slot;
  }

  /** Whether a pair shows its exact picture already. */
  private isSettled({ drawn }: Slot<T, I>, layer: LineRows, pair: number): boolean {
    return drawn !== null && drawn.exact && drawn.version === layer.version && drawn.viewKey === this.viewKey(this.pairArea(pair), 1) &&
      sameRange(drawn.a, this.axes[pair]!.range) && sameRange(drawn.b, this.axes[pair + 1]!.range);
  }

  private viewKey(area: LinePairArea, coarse: number): string {
    return `${area.left},${area.right},${this.height},${coarse}`;
  }

  private drawsLines(layer: LineRows): boolean {
    // Pictures cannot count more lines than that on a pixel.
    return layer.brushes === undefined && layer.count * this.width <= LINE_PIXEL_LIMIT && layer.count <= LINE_COUNT_LIMIT;
  }

  private pairArea(pair: number): LinePairArea {
    const pairs = this.axes.length - 1;
    // Lines span whole columns, so that no pixel is empty next to an axis between two columns.
    const column = (axis: number) => Math.ceil(axis * this.width / pairs - 0.5);
    return { left: column(pair), right: column(pair + 1) };
  }

  private edges(table: T, a: LineRange, b: LineRange, grid: RowGrid): Uint32Array {
    const edges = new Uint32Array((grid.count + 1) * 2);
    writeRowEdges(table.a, a, grid, edges);
    writeRowEdges(table.b, b, grid, edges, grid.count + 1);
    return edges;
  }

  private bestTable(slot: Slot<T, I>, a: { range: LineRange }, b: { range: LineRange }): T | null {
    const { draft, motion, rest } = slot;
    if (draft !== null && [motion, rest].every((table) => table === null || table.version < draft.version)) return draft;
    if (rest === null || motion === null) return rest ?? motion;
    if (motion.version !== rest.version) return motion.version > rest.version ? motion : rest;
    if (stepsMatch(rest.a, a.range, this.grid) && stepsMatch(rest.b, b.range, this.grid)) return rest;
    return motion;
  }

  /** The table a pair still needs, or null. */
  private neededSteps(slot: Slot<T, I>, layer: LineRows, pair: number): { a: AxisSteps; b: AxisSteps; motion: boolean } | null {
    if (this.drawsLines(layer) || this.isSettled(slot, layer, pair)) return null;
    const { grid } = this;
    const a = this.axes[pair]!;
    const b = this.axes[pair + 1]!;
    const { motion, rest } = slot;
    if (rest?.version === layer.version && stepsMatch(rest.a, a.range, grid) && stepsMatch(rest.b, b.range, grid)) return null;
    const moves = [a, b].map((axis) => this.movedAxes.has(axis.name));
    if (!this.hurries() || !(moves[0] || moves[1])) {
      return { a: createRowSteps(a.range, grid), b: createRowSteps(b.range, grid), motion: false };
    }
    // Large tables take time to add up and to upload, so their range is smaller.
    const both = moves[0] && moves[1];
    const small = layer.styled || both;
    const reach = small ? 0.25 : 0.5;
    const limit = Math.min(this.maxSteps(layer.styled ? 4 : 1, both ? undefined : Math.ceil(rowSteps(grid)) + 1), Math.max(small ? 2048 : 4096, Math.ceil(rowSteps(grid) * (1 + 2 * reach) * 1.25)));
    const steps = [a, b].map((axis, index) => moves[index]
      ? createMotionSteps(axis.range, axis.domain, grid, limit, reach) : createRowSteps(axis.range, grid));
    const good = motion?.version === layer.version && [a, b].every(({ domain, range }, index) => {
      const current = index === 0 ? motion.a : motion.b;
      if (!moves[index] && stepsMatch(current, range, grid)) return true;
      return stepsCover(current, range, domain, MOTION_MARGIN) &&
        current.scale >= Math.min(rowSteps(grid) * (1 + MOTION_MARGIN) / (range.max - range.min), steps[index]!.scale * 0.9);
    });
    return good ? null : { a: steps[0]!, b: steps[1]!, motion: true };
  }

  /** The share of the rows to count for a first picture of new rows, or null if they need none. */
  private draftShare({ draft, motion, rest }: Slot<T, I>, request: LineCountRequest, pair: number): number | null {
    const { layer } = request;
    const axes = [this.axes[pair]!, this.axes[pair + 1]!];
    if (rest?.version === layer.version || motion?.version === layer.version) return null;
    if (draft?.version === layer.version && axes.every(({ domain, range }, index) => stepsCover(index === 0 ? draft.a : draft.b, range, domain))) return null;
    if (this.countsSoon(request)) return null;
    const pairs = this.axes.length - 1;
    // Rows that a filter hides are quick to skip.
    const total = lineRowTotal(layer);
    const rows = Math.max(MIN_DRAFT_ROWS, (layer.styled ? COLORED_DRAFT_ROWS : DRAFT_ROWS) / pairs) * Math.min(4, total / layer.count);
    return rows * 4 <= total ? rows / total : null;
  }

  private countsSoon(request: LineCountRequest): boolean {
    const { backend } = this;
    const duration = backend.countMs(request.layer) * (this.axes.length - 1);
    if (duration > DRAFT_COUNT_MS) return backend.continues(request);
    const { at, steps } = this.changes[this.layers.indexOf(request.layer)]!;
    const isGesture = steps >= MIN_STEPS && performance.now() - at < GESTURE_MS;
    return duration <= GESTURE_DRAFT_COUNT_MS || !isGesture || backend.continues(request) || !backend.hasQuickDraft?.(request);
  }

  private nextTask(): Task<T, I> | null {
    if (this.height === 0) return null;
    // Pairs next to a moving axis first.
    const pairs = Array.from({ length: Math.max(0, this.axes.length - 1) }, (_, pair) => pair);
    const moves = (pair: number) => this.movedAxes.has(this.axes[pair]!.name) || this.movedAxes.has(this.axes[pair + 1]!.name);
    if (this.movedAxes.size > 0) pairs.sort((left, right) => Number(moves(right)) - Number(moves(left)));
    const exact = new Map<LineCountRequest, () => Task<T, I>>();
    let first: (() => Task<T, I>) | undefined;
    for (let index = 0; index < LINE_LAYERS; index++) {
      const layer = this.layers[index];
      if (!layer) continue;
      for (const pair of pairs) {
        const a = this.axes[pair]!;
        const b = this.axes[pair + 1]!;
        const slot = this.slot(this.slotKey(index, pair), index);
        const needed = this.neededSteps(slot, layer, pair);
        if (needed === null) continue;
        // An axis that moves with every frame would never get a table if each step started a new one.
        const underWay = needed.motion ? this.aside?.known.find((known) =>
          known.motion && known.layer === layer && known.axisA === a.name && known.axisB === b.name) : undefined;
        const request = underWay ?? { a: needed.a, axisA: a.name, axisB: b.name, b: needed.b, layer, motion: needed.motion };
        const create = (kind: Task<T, I>['kind'], share?: number): Task<T, I> => ({
          a: a.range, axes: [a.name, b.name], b: b.range, grid: this.grid, isShort: layer.grows === true || this.countsSoon(request),
          kind, layer, slot, task: (kind === 'rest' ? this.takeEarlier(request) : null) ?? this.backend.count({ ...request, share }),
        });
        if (!needed.motion && this.findEarlier(request) >= 0) return create('rest');
        // All pairs get their first picture before the first exact one.
        const share = this.draftShare(slot, request, pair);
        if (share !== null) first ??= () => create('draft', share);
        exact.set(request, () => create(needed.motion ? 'motion' : 'rest'));
      }
    }
    this.aside = this.backend.countAside?.([...exact.keys()].filter((request) => !this.countsSoon(request))) ?? null;
    if (this.aside?.ready) return exact.get(this.aside.ready)!();
    first ??= [...exact].find(([request]) => !this.aside?.open.has(request))?.[1];
    return first?.() ?? null;
  }

  private findEarlier({ a, axisA, axisB, b, layer }: LineCountRequest): number {
    return this.earlier.findIndex((table) => sameSteps(table.a, a) && sameSteps(table.b, b) && this.sources.get(table)!.matches(layer, [axisA, axisB]));
  }

  private takeEarlier(request: LineCountRequest): LineCountTask<T> | null {
    const at = this.findEarlier(request);
    if (at < 0) return null;
    const [table] = this.earlier.splice(at, 1) as [T];
    return { cancel: () => this.releaseTable(table), run: () => table, started: true };
  }

  private isUseful({ a, axes, b, grid, isShort, kind, layer, task }: Task<T, I>): boolean {
    const pair = this.axes.findIndex((axis, index) => axis.name === axes[0] && this.axes[index + 1]?.name === axes[1]);
    if (pair < 0 || task.failed) return false;
    // Rows that change faster than they are counted still get their pictures, a little later or from a sample.
    if (!(task.started && isShort) && !this.layers.includes(layer)) return false;
    return (kind === 'motion' && this.moving) || (grid === this.grid && sameRange(a, this.axes[pair]!.range) && sameRange(b, this.axes[pair + 1]!.range));
  }

  private cancelTask(): void {
    this.task?.task.cancel();
    this.task = null;
  }

  /** Tables of few rows take more memory than half of the counted values, and little time to count again. */
  private keepsTable({ rest }: Slot<T, I>, layer: LineRows): boolean {
    return rest !== null && tableBytes(rest, layer) <= layer.count * (layer.styled ? 6 : 4) && this.backend.countMs(layer) >= QUICK_COUNT_MS;
  }

  /** Exact tables that take long to count stay for later, as long as there is room. */
  private releaseTable(table: T): void {
    const source = this.sources.get(table);
    if (source === undefined || !source.isSlow) {
      this.backend.releaseTable(table);
      return;
    }
    this.earlier.push(table);
    let left = Math.min(EARLIER_BYTES, source.recordCount);
    for (let at = this.earlier.length - 1; at >= 0; at--) {
      left -= this.sources.get(this.earlier[at]!)!.bytes;
      if (left < 0) this.backend.releaseTable(this.earlier.splice(at, 1)[0]!);
    }
  }

  /** Frees the motion table, and the exact one too if `all`. */
  private releaseTables(slot: Slot<T, I>, all = true): void {
    this.releaseDraft(slot);
    if (slot.motion !== null) this.releaseTable(slot.motion);
    slot.motion = null;
    if (!all) return;
    if (slot.rest !== null) this.releaseTable(slot.rest);
    slot.rest = null;
  }

  private releaseDraft(slot: Slot<T, I>): void {
    if (slot.draft !== null) this.releaseTable(slot.draft);
    slot.draft = null;
  }

  private releaseSlot(key: string, slot: Slot<T, I>): void {
    if (this.task?.slot === slot) this.cancelTask();
    this.releaseTables(slot);
    if (slot.image !== null) this.backend.releaseImage(slot.image);
    this.slots.delete(key);
  }
}

function tableBytes({ a, b }: LineTable, { styled }: LineRows): number {
  return lineTableSize(a) * lineTableSize(b) * (styled ? 16 : 4);
}

function sameRange(left: LineRange, right: LineRange): boolean {
  return left.min === right.min && left.max === right.max;
}
