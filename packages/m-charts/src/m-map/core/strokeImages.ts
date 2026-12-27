import { createFramePace } from '../../plot-engine/core/rowWork.js';
import type { MovingImageBackend } from './movingImages.js';
import { equalValues, getPartKey } from './pointImages.js';
import type { MapFrame, MapImage, MapStrokePart } from './scene.js';

const START_STEP_POINTS = 16_384;
const MIN_STEP_POINTS = 4096;
/** Without a GPU. The next frame has to wait for the steps before it. */
const SOFTWARE_STEP_POINTS = 2048;
const MAX_STEP_POINTS = 262_144;
/** The GPU works on a step for about this long, so that a gesture never has to wait for long. */
const STEP_MS = 8;
/** The page itself needs about this long for a step. */
const PAGE_MS = 6;
/** Steps on their way to the GPU. */
const MAX_PENDING_STEPS = 2;
/** Views that change in every frame need no image. */
const START_DELAY_MS = 24;
/** What only drawing needs is freed after this time without a new image. */
const RELEASE_DELAY_MS = 2_000;

interface Group {
  readonly keys: readonly (readonly number[])[];
  /** The strokes of one layer, once for each copy of the world. */
  readonly parts: readonly MapStrokePart[];
}

interface Work {
  readonly frame: MapFrame;
  readonly group: Group;
}

/**
 * Images of paths with more visible strokes than one frame can draw. A frame
 * shows the strokes in front at first, and an image with all of them follows
 * in steps that take a few milliseconds each. Any change stops the work.
 */
export class StrokeImages {
  private images: readonly { readonly group: Group; readonly image: MapImage }[] = [];
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private minStepPoints = MIN_STEP_POINTS;
  private stepPoints = START_STEP_POINTS;
  private work: Work | null = null;

  constructor(private readonly backend: MovingImageBackend, private readonly onReady: () => void) {}

  /** Replaces the strokes in front with images of all strokes, as far as they are ready. `isComplete` draws the missing ones at once. */
  apply(frame: MapFrame, { isComplete, isPreview }: { readonly isComplete: boolean; readonly isPreview: boolean }): {
    readonly frame: MapFrame; readonly hasSamples: boolean;
  } {
    const parts: MapFrame['parts'][number][] = [];
    const images: typeof this.images[number][] = [];
    let missing: Group | undefined;
    for (let from = 0, to; from < frame.parts.length; from = to) {
      const first = frame.parts[from]!;
      to = from + 1;
      if (isPreview || first.kind !== 'stroke' || first.all === null) {
        parts.push(first);
        continue;
      }
      const isSame = (part: MapFrame['parts'][number] | undefined): part is MapStrokePart =>
        part?.kind === 'stroke' && part.points === first.points && part.haloColor === first.haloColor;
      while (isSame(frame.parts[to])) to += 1;
      const own = frame.parts.slice(from, to).filter(isSame);
      // More parts in front of these strokes change nothing about them.
      const group: Group = { keys: own.map((part) => getPartKey({ ...frame, parts: own }, part, [part.points.version])), parts: own };
      let known = this.images.find((image) => isSameGroup(image.group, group));
      if (known === undefined && isComplete) known = { group, image: this.drawNow(frame, group) };
      if (known === undefined) {
        missing ??= group;
        parts.push(...own);
      } else {
        images.push(known);
        parts.push({ ground: SAME_PLACE, image: known.image, kind: 'image', parts: own });
      }
    }
    for (const old of this.images) if (!images.includes(old)) old.image.dispose();
    this.images = images;
    if (missing === undefined) this.work = null;
    else if (this.work === null || !isSameGroup(this.work.group, missing)) {
      this.work = { frame, group: missing };
      void this.run(this.work);
    }
    return { frame: { ...frame, parts }, hasSamples: missing !== undefined };
  }

  /** The processor does the work of the GPU. */
  useSoftware(): void {
    this.minStepPoints = this.stepPoints = SOFTWARE_STEP_POINTS;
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
    for (const { image } of this.images) image.dispose();
    this.images = [];
  }

  private drawNow(frame: MapFrame, group: Group): MapImage {
    // The work under way uses the same textures.
    this.work = null;
    this.begin({ frame, group });
    for (const strokes of group.parts[0]!.all!(() => MAX_STEP_POINTS)) this.drawStep({ frame, group }, strokes);
    return this.end();
  }

  private async run(work: Work): Promise<void> {
    const { backend } = this;
    await Promise.all([new Promise((resolve) => { setTimeout(resolve, START_DELAY_MS); }), backend.waitForGpu()]);
    if (this.work !== work || !this.begin(work)) return;
    const pending: Promise<void>[] = [];
    const yieldToFrame = createFramePace();
    let finishedAt = performance.now();
    let startedAt = finishedAt;
    for (const strokes of work.group.parts[0]!.all!(() => this.stepPoints)) {
      this.drawStep(work, strokes);
      const pageShare = (performance.now() - startedAt) / PAGE_MS;
      // The next step starts before the GPU is done with this one.
      if (pageShare > 1.5) this.stepPoints = Math.max(this.minStepPoints, Math.min(this.stepPoints, strokes.count / Math.min(4, pageShare)));
      pending.push(backend.waitForGpu().then(() => {
        const at = performance.now();
        const share = (at - finishedAt) / STEP_MS;
        finishedAt = at;
        // The last step can be too short to tell.
        if (share > 1.5) this.stepPoints = Math.max(this.minStepPoints, this.stepPoints * 0.6);
        else if (Math.max(pageShare, share) < 1 && strokes.count > this.stepPoints / 2) this.stepPoints = Math.min(MAX_STEP_POINTS, this.stepPoints * 1.5);
      }));
      await (pending.length >= MAX_PENDING_STEPS ? pending.shift() : yieldToFrame());
      if (this.work !== work) return;
      startedAt = performance.now();
    }
    await Promise.all(pending);
    if (this.work !== work) return;
    this.work = null;
    this.images = [{ group: work.group, image: this.end() }, ...this.images];
    this.onReady();
  }

  private drawStep({ frame, group }: Work, strokes: MapStrokePart): void {
    const runs = [0, strokes.count - 1];
    const draws = group.parts.map(({ copy, haloColor, haloPx }) => (
      { part: { ...strokes, copy, haloColor, haloPx, ...(haloColor !== null && { opacity: 1 }) }, runs }
    ));
    // The place in the frame tells which part is in front.
    this.backend.drawMovingImageStep({ ...frame, parts: draws.map(({ part }) => part) }, { count: strokes.count, draws, kind: 'stroke' }, 'strokes');
  }

  private begin({ frame, group }: Work): boolean {
    clearTimeout(this.releaseTimer);
    return this.backend.beginMovingImage({ ...frame, parts: group.parts }, 'strokes');
  }

  private end(): MapImage {
    this.releaseTimer = setTimeout(() => {
      if (this.work === null) this.backend.releaseMovingImageWork('strokes');
    }, RELEASE_DELAY_MS);
    return this.backend.endMovingImage('strokes');
  }
}

const isSameGroup = (left: Group, right: Group): boolean =>
  left.keys.length === right.keys.length && left.keys.every((key, index) => equalValues(key, right.keys[index]!));

/** See `getImageMatrix`. */
const SAME_PLACE = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0);
