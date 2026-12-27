import { COVERAGE_BLOCK_ROWS, getCoverageLevels } from '../../plot-engine/core/coverage.js';
import { createFramePace } from '../../plot-engine/core/rowWork.js';
import { CHUNK_ROWS, createRowValues, RADIUS_STEPS_PER_PX, visitParts, type MapRowValues } from './buffers.js';
import { cullPoints, type PointView } from './pointCulling.js';
import type { MapFrame, MapImage, MapPart, MapPointPart } from './scene.js';
import type { ShownPoints } from './shownPoints.js';
import { MAP_UNIFORM_BYTES, writeMapUniforms } from './uniforms.js';

/** Marks of the first step. Later ones know which pixels they cover. */
const MAX_FIRST_ROWS = 262_144;
const MIN_FIRST_ROWS = 16_384;
/** The first step draws about this many marks over every pixel. */
const FIRST_LAYERS = 4;
const START_STEP_ROWS = 262_144;
const MIN_STEP_ROWS = 65_536;
/** Without a GPU. The next frame has to wait for the steps before it. */
const SOFTWARE_STEP_ROWS = 8_192;
const MAX_STEP_ROWS = 8_388_608;
/** Marks between two looks at what is covered. */
const MAX_LAYER_ROWS = 4_194_304;
/** The GPU works on a step for about this long, so that a gesture never has to wait for long. */
const STEP_MS = 8;
const SAME_TIME_MS = 1;
/** Steps on their way to the GPU. The second one starts while the page hears about the end of the first one. */
const MAX_PENDING_STEPS = 2;
/** Uploads and commands of one task. */
const TASK_MS = 5;
/** Rows between two looks at the clock. */
const UPLOAD_ROWS = CHUNK_ROWS * 8;
/** Views that change in every frame need no image. */
const START_DELAY_MS = 24;
/** More rows of a stream than this need a new image. Until then they are drawn above the last one. */
const MAX_NEW_ROWS = 262_144;
/** What only drawing needs is freed after this time without a new image. */
const RELEASE_DELAY_MS = 2_000;

export interface PointImageStep {
  /** From back to front. */
  readonly draws: readonly Draw[];
  /** Whether its layer is complete, and goes below the ones before it. */
  readonly isLast: boolean;
  /** Whether it goes above the step before it, in the same layer. */
  readonly isNext: boolean;
  /** Whether to look for covered pixels before this step. */
  readonly isRefreshed: boolean;
  readonly rows: number;
}

interface Draw {
  readonly part: MapPointPart;
  readonly runs: readonly number[];
}

/** What a renderer does for one image at a time. */
export interface PointImageBackend {
  /** Compiles what the first image needs, without holding up a frame. */
  prepareImage?(parts: readonly MapPointPart[]): Promise<void>;
  beginImage(frame: MapFrame, options: { readonly levelCount: number; readonly maxReachPx: number }): void;
  drawImageStep(frame: MapFrame, step: PointImageStep): void;
  endImage(): MapImage;
  /** Frees what only drawing needs. */
  releaseImageWork(): void;
  /** Everything of some rows in one part, see `PART_ROWS`. */
  uploadRows(source: MapPointPart, part: number, first: number, count: number): void;
  /** Resolves when the GPU is done with everything so far. */
  waitForGpu(): Promise<unknown>;
}

interface Group {
  /** Everything but the order of the rows, by part. */
  readonly contents: readonly (readonly unknown[])[];
  readonly from: number;
  /** For each part, without its rows. */
  readonly keys: readonly (readonly number[])[];
  /** With all rows. */
  readonly parts: readonly MapPointPart[];
  readonly to: number;
}

interface GroupImage {
  readonly group: Group;
  readonly image: MapImage;
}

interface Work {
  readonly frame: MapFrame;
  readonly group: Group;
}

/** By part. Null when others hide too few of the points. */
interface Found {
  readonly points: readonly (ShownPoints | null)[];
  readonly views: readonly (PointView | null)[];
}

const NOTHING: Found = { points: [], views: [] };

export type SceneFrame = MapFrame & { readonly parts: readonly MapPart[] };

/**
 * Images of point layers with more rows than one frame can draw. A frame shows
 * a sample of them at first, and the other rows follow below it in steps that
 * take a few milliseconds each. Most hidden rows never get to the GPU, see
 * `pointCulling.ts`, and the steps leave out marks that are covered already, see
 * `coverage.ts`. Any change stops the work.
 */
export class PointImages {
  /** The newest one first. */
  private images: readonly GroupImage[] = [];
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  /** For the last views. */
  private found = NOTHING;
  /** Steps that the GPU finished at about the same time, and the limit before them. */
  private finished = { at: 0, count: 0, rows: 0, startedAt: 0, stepRows: START_STEP_ROWS };
  private minStepRows = MIN_STEP_ROWS;
  private stepRows = START_STEP_ROWS;
  private work: Work | null = null;

  constructor(private readonly backend: PointImageBackend, private readonly onReady: () => void) {}

  get isWorking(): boolean {
    return this.work !== null;
  }

  /** The processor does the work of the GPU. */
  useSoftware(): void {
    this.minStepRows = this.stepRows = SOFTWARE_STEP_ROWS;
  }

  /** Replaces samples with images of all rows, as far as they are ready. `isComplete` draws the missing ones at once. */
  apply(frame: SceneFrame, { isComplete, isPreview }: { readonly isComplete: boolean; readonly isPreview: boolean }): {
    readonly frame: MapFrame; readonly hasSamples: boolean;
  } {
    let hasSamples = false;
    let missing: Group | undefined;
    const images: GroupImage[] = [];
    const parts: MapFrame['parts'][number][] = [...frame.parts];
    // From the last one, since the places of the others stay the same then.
    for (const group of (isPreview ? [] : findGroups(frame)).reverse()) {
      const { from, to } = group;
      // A stream adds rows in front of the ones that an image has.
      let image = this.images.find((known) => getNewRuns(known.group, group) !== null) ??
        // The same rows in another order look the same.
        this.images.find(({ group: { contents } }) => contents.length === group.contents.length && contents.every((values, index) => equalValues(values, group.contents[index]!)));
      const newRuns = (image && getNewRuns(image.group, group)) ?? [];
      let newParts = group.parts.flatMap((part, index) => (newRuns[index]?.length ? [{ ...part, runs: newRuns[index] }] : []));
      // Rows of the parts before the last one would be in front of the wrong ones.
      const isExact = image !== undefined && newRuns.slice(0, -1).every(({ length }) => length === 0);
      if (isComplete && !isExact) {
        image = { group, image: this.drawNow(frame, group) };
        newParts = [];
      } else {
        // A fast GPU can have all rows in its frame already.
        hasSamples ||= !isExact && (frame.parts as readonly MapPart[]).slice(from, to).some(({ weight }) => weight > 1);
        if (!isExact || countRows(newParts) > MAX_NEW_ROWS) missing = group;
      }
      if (image === undefined) continue;
      images.push(image);
      parts.splice(from, to - from, { image: image.image, kind: 'image', parts: image.group.parts }, ...newParts);
    }
    for (const old of this.images) if (!images.includes(old)) old.image.dispose();
    this.images = images;
    // It has the columns of a table, which can be gone.
    if (images.length === 0 && missing === undefined && !isPreview) this.found = NOTHING;
    if (missing === undefined) {
      this.work = null;
    } else if (this.work === null || getNewRuns(this.work.group, missing) === null) {
      this.work = { frame, group: missing };
      void this.run(this.work);
    }
    return { frame: { ...frame, parts }, hasSamples };
  }

  /** The view moves on, so the image would come too late. */
  stop(): void {
    this.work = null;
  }

  dispose(): void {
    this.reset();
    clearTimeout(this.releaseTimer);
  }

  /** Forgets everything, such as after the GPU was lost. */
  reset(): void {
    this.work = null;
    this.found = NOTHING;
    for (const { image } of this.images) image.dispose();
    this.images = [];
  }

  private drawNow(frame: MapFrame, { parts }: Group): MapImage {
    // The work under way uses the same textures.
    this.work = null;
    const culling = this.cull(frame, parts, Infinity);
    let next = culling.next();
    while (next.done !== true) next = culling.next();
    this.begin(frame, parts);
    for (const step of createSteps(next.value, getFirstRows(frame, parts), () => MAX_STEP_ROWS)) this.backend.drawImageStep(frame, step);
    return this.end();
  }

  private async run(work: Work): Promise<void> {
    const { backend } = this;
    const { frame, group } = work;
    const yieldToFrame = createFramePace();
    // The first step would seem to take longer when the GPU still has frames to draw.
    await Promise.all([new Promise((resolve) => { setTimeout(resolve, START_DELAY_MS); }), backend.waitForGpu()]);
    if (this.work !== work) return;
    const prepared = backend.prepareImage?.(group.parts);
    const culling = this.cull(frame, group.parts, TASK_MS);
    let next = culling.next();
    for (; next.done !== true; next = culling.next()) {
      await yieldToFrame();
      if (this.work !== work) return;
    }
    const parts = next.value;
    // Others hide so little of a table that the sample has to stay until there is an order.
    if (this.found.views.some((view, index) => view !== null && view.table !== null && this.found.points[index] === null)) {
      this.work = null;
      return;
    }
    await prepared;
    if (this.work !== work) return;
    this.begin(frame, parts);
    const pending: Promise<void>[] = [];
    let endsAt = performance.now() + TASK_MS;
    for (const step of createSteps(parts, getFirstRows(frame, parts), () => this.stepRows)) {
      for (const { part, runs } of step.draws) {
        for (const [index, first, count] of splitRuns(runs)) {
          backend.uploadRows(part, index, first, count);
          if (performance.now() < endsAt) continue;
          await yieldToFrame();
          if (this.work !== work) return;
          endsAt = performance.now() + TASK_MS;
        }
      }
      while (pending.length >= MAX_PENDING_STEPS) {
        await pending.shift();
        if (this.work !== work) return;
        endsAt = performance.now() + TASK_MS;
      }
      const startedAt = performance.now();
      backend.drawImageStep(frame, step);
      pending.push(backend.waitForGpu().then(() => { this.finishStep(step.rows, startedAt); }));
    }
    await Promise.all(pending);
    if (this.work !== work) return;
    this.work = null;
    this.images = [{ group, image: this.end() }, ...this.images];
    this.onReady();
  }

  /** Leaves out the rows that others hide. Stops after each `budgetMs`. */
  private* cull(frame: MapFrame, parts: readonly MapPointPart[], budgetMs: number): Generator<undefined, readonly MapPointPart[]> {
    const views = parts.map((part) => createPointView(frame, part));
    let { found } = this;
    if (views.length !== found.views.length || !views.every((view, index) => isSameView(view, found.views[index]!))) {
      found = { points: yield* cullPoints(views, budgetMs), views };
      this.found = found;
    }
    return parts.map((part, index) => {
      const points = found.points[index]!;
      return points === null ? part : {
        ...part, altitudes: null, flags: null, looks: 'data' in part.looks ? part.looks : reverse(points.looks, points.count),
        positions: reverse(points.places, points.count), runs: [0, points.count],
      };
    });
  }

  private begin(frame: MapFrame, parts: readonly MapPointPart[]): void {
    clearTimeout(this.releaseTimer);
    const maxReachPx = Math.max(...parts.map((part) => getReachPx(frame, part)));
    this.backend.beginImage(frame, { levelCount: getCoverageLevels(maxReachPx * 2), maxReachPx });
  }

  private end(): MapImage {
    this.releaseTimer = setTimeout(() => {
      if (this.work === null) this.backend.releaseImageWork();
    }, RELEASE_DELAY_MS);
    return this.backend.endImage();
  }

  /** Learns how many rows a step can have. Some GPUs report the end of two steps at once. */
  private finishStep(rows: number, startedAt: number): void {
    const at = performance.now();
    let { finished } = this;
    if (at - finished.at > SAME_TIME_MS) finished = { at, count: 0, rows: 0, startedAt: Math.max(startedAt, finished.at), stepRows: this.stepRows };
    this.finished = { ...finished, at, count: finished.count + 1, rows: finished.rows + rows };
    const durationMs = (at - finished.startedAt) / this.finished.count;
    const rowsPerStep = this.finished.rows / this.finished.count;
    if (durationMs > STEP_MS * 1.5) {
      this.stepRows = Math.max(this.minStepRows, Math.min(finished.stepRows, rowsPerStep) * Math.max(0.25, STEP_MS / durationMs));
    } else if (durationMs < STEP_MS && rowsPerStep > finished.stepRows / 2) {
      this.stepRows = Math.min(MAX_STEP_ROWS, finished.stepRows * 2);
    } else {
      this.stepRows = finished.stepRows;
    }
  }
}

/** @internal Null when nothing can be left out. */
export function createPointView(frame: MapFrame, { copy, flags, haloColor, haloPx, maxRadius, opacity, positions, runs, source }: MapPointPart): PointView | null {
  if (source === null) return null;
  const { camera, heightPx, pixelRatio, widthPx } = frame;
  const scale = frame.sizeScale * pixelRatio;
  return {
    ...source, camera, copy, flags, haloAlpha: haloColor && haloColor[3] * opacity, haloPx: haloPx * pixelRatio, heightPx, maxRadiusPx: maxRadius * scale,
    opacity, runs, stepPx: scale / RADIUS_STEPS_PER_PX, version: positions.version, widthPx,
  };
}

const isSameView = (left: PointView | null, right: PointView | null): boolean => left === right || (left !== null && right !== null) && equalValues(left.runs, right.runs) &&
  Object.entries(left).every(([key, value]) => key === 'readLooks' || key === 'runs' || value === right[key as keyof PointView]);

/** Pairs from the front to the back in the order of the GPU. */
const reverse = (pairs: Uint32Array, length: number): MapRowValues => createRowValues(2, length, (start, count, out) => {
  for (let index = 0, at = (length - 1 - start) * 2; index < count * 2; index += 2, at -= 2) {
    out[index] = pairs[at]!;
    out[index + 1] = pairs[at + 1]!;
  }
});

const getRadiusPx = ({ pixelRatio, sizeScale }: MapFrame, { haloPx, maxRadius }: MapPointPart): number =>
  Math.max(1, maxRadius * sizeScale * pixelRatio) + haloPx * pixelRatio;

/** @internal From the center of a mark to its farthest corner. */
export const getReachPx = (frame: MapFrame, part: MapPointPart): number => (getRadiusPx(frame, part) + 1) * Math.SQRT2;

function getFirstRows(frame: MapFrame, parts: readonly MapPointPart[]): number {
  const markPx = Math.PI * Math.min(...parts.map((part) => getRadiusPx(frame, part))) ** 2;
  return Math.floor(Math.min(MAX_FIRST_ROWS, Math.max(MIN_FIRST_ROWS, frame.widthPx * frame.heightPx * FIRST_LAYERS / markPx)));
}

const countRows = (parts: readonly MapPointPart[]): number =>
  parts.reduce((sum, { runs }) => runs.reduce((total, count, index) => total + (index & 1) * count, sum), 0);

/**
 * Point layers without lines between them share an image, from the first one
 * that needs it to the last one. Highlights change more often, so they have
 * their own.
 */
function findGroups(frame: SceneFrame): Group[] {
  const { parts } = frame;
  const groups: Group[] = [];
  for (let from = 0, to; from < parts.length; from = to) {
    to = from + 1;
    const first = parts[from]!;
    if (first.kind !== 'point') continue;
    while (to < parts.length && parts[to]!.kind === 'point' && (parts[to] as MapPointPart).isHighlight === first.isHighlight) to += 1;
    const own = parts.slice(from, to) as MapPointPart[];
    const start = own.findIndex(({ allRuns }) => allRuns !== null);
    if (start < 0) continue;
    while (own.at(-1)!.allRuns === null) own.pop();
    const complete = own.slice(start).map((part) => (part.allRuns === null ? part : { ...part, allRuns: null, runs: part.allRuns, weight: 1 }));
    groups.push({
      // A table without an order has no flags. The mask is one of the contents.
      contents: complete.map((part) => [...getPartKey(frame, { ...part, flags: null }, []), ...part.contents]),
      from: from + start, keys: complete.map((part) => getKey(frame, part)), parts: complete, to: from + own.length,
    });
  }
  return groups;
}

/** Changes with everything that changes the image, except for the rows. */
function getKey(frame: MapFrame, part: MapPointPart): number[] {
  const { altitudes, flags, looks, positions } = part;
  return getPartKey(frame, part, [
    positions.version, ...('data' in looks ? looks.data : [looks.version]), altitudes?.version ?? 0, flags?.version ?? 0,
  ]);
}

/** The view and the settings of a part, together with the versions of its data. */
export function getPartKey(frame: MapFrame, part: MapPart, versions: readonly number[]): number[] {
  const uniforms = new ArrayBuffer(MAP_UNIFORM_BYTES);
  writeMapUniforms(frame, part, uniforms);
  return [...new Uint32Array(uniforms), ...versions];
}

export const equalValues = (left: readonly unknown[], right: readonly unknown[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/** For each part the rows in front of the ones of an earlier group. Null when anything else is different. */
function getNewRuns(old: Group, group: Group): (readonly number[])[] | null {
  if (old.keys.length !== group.keys.length || !old.keys.every((key, index) => equalValues(key, group.keys[index]!))) return null;
  const found: (readonly number[])[] = [];
  for (const [index, { runs }] of group.parts.entries()) {
    const { runs: known } = old.parts[index]!;
    const last = known.length - 1;
    // Only the last run can have become longer.
    if (!known.every((value, at) => (at === last ? runs[at]! >= value : runs[at] === value))) return null;
    const count = last < 0 ? 0 : runs[last]! - known[last]!;
    found.push([...(count > 0 ? [known[last - 1]! + known[last]!, count] : []), ...runs.slice(known.length)]);
  }
  return found;
}

/** Rows to upload one after the other: a part, the first row in it and their number. */
export function* splitRuns(runs: readonly number[]): Generator<readonly [part: number, first: number, count: number], void> {
  const pieces: [number, number, number][] = [];
  visitParts(runs, (part, first, count) => pieces.push([part, first, count]));
  for (const [part, first, count] of pieces) {
    for (let from = first; from < first + count; from += UPLOAD_ROWS) yield [part, from, Math.min(UPLOAD_ROWS, first + count - from)];
  }
}

/** Splits the rows of an image from front to back. Later rows of a run stay in front of earlier ones wherever a layer ends. */
function* createLayers(parts: readonly MapPointPart[], firstRows: number): Generator<readonly Draw[], void> {
  let size = firstRows;
  let draws: { part: MapPointPart; runs: number[] }[] = [];
  let rows = 0;
  for (const part of [...parts].reverse()) {
    for (let index = part.runs.length - 2; index >= 0; index -= 2) {
      const start = part.runs[index]!;
      for (let end = start + part.runs[index + 1]!; end > start;) {
        const room = size - rows;
        const from = end - start <= room ? start : Math.max(start, Math.floor((end - room) / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS);
        const last = draws.at(-1);
        if (last !== undefined && last.part === part) last.runs.unshift(from, end - from);
        else draws.push({ part, runs: [from, end - from] });
        rows += end - from;
        end = from;
        if (rows < size) continue;
        yield draws.reverse();
        size = Math.min(MAX_LAYER_ROWS, size * 2);
        draws = [];
        rows = 0;
      }
    }
  }
  if (rows > 0) yield draws.reverse();
}

/**
 * Splits these layers into steps, each one from back to front. The colors of a
 * layer are rounded when it goes below the others, and each layer leaves out
 * what the ones before it cover. Since only the steps depend on the speed of
 * the GPU, the image is always the same.
 */
export function* createSteps(parts: readonly MapPointPart[], firstRows: number, getMaxRows: () => number): Generator<PointImageStep, void> {
  let isRefreshed = false;
  for (const layer of createLayers(parts, firstRows)) {
    let draws: { part: MapPointPart; runs: number[] }[] = [];
    let isNext = false;
    let rows = 0;
    const finish = (isLast: boolean): PointImageStep => {
      const step = { draws, isLast, isNext, isRefreshed: isRefreshed && !isNext, rows };
      draws = [];
      isNext = true;
      rows = 0;
      return step;
    };
    for (const { part, runs } of layer) {
      for (let index = 0; index < runs.length; index += 2) {
        const end = runs[index]! + runs[index + 1]!;
        for (let from = runs[index]!; from < end;) {
          if (rows >= getMaxRows()) yield finish(false);
          const to = Math.min(end, Math.ceil((from + Math.max(1, getMaxRows() - rows)) / COVERAGE_BLOCK_ROWS) * COVERAGE_BLOCK_ROWS);
          const last = draws.at(-1);
          if (last !== undefined && last.part === part) last.runs.push(from, to - from);
          else draws.push({ part, runs: [from, to - from] });
          rows += to - from;
          from = to;
        }
      }
    }
    yield finish(true);
    isRefreshed = true;
  }
}
