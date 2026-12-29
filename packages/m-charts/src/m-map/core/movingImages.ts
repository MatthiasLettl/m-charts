import type { MapCamera } from './camera.js';
import type { MapFrame, MapImage, MapPart, MapScene } from './scene.js';

/** A frame that takes the GPU longer than this holds up the ones after it. */
const SLOW_FRAME_MS = 20;
/** The same for a view at rest, which has more marks. */
const SLOW_REST_MS = 60;
/** Below this time a whole image is as good as drawing directly. */
const FAST_IMAGE_MS = 14;
/** So many times the duration of `SLOW_FRAME_MS` within a few frames, and images are better. */
const SLOW_FRAMES = 3;
/** Frames to measure after a late one, or after one with more marks than before. */
const MEASURED_FRAMES = 8;
/** Space around the view that a gesture can reveal, as a share of its shorter side. */
const ROOM = 0.15;
/** Images take 4 bytes per pixel, and 32 while they are drawn. Larger ones than this have no space around the view. */
const MAX_ROOM_PIXELS = 4_000_000;
const MAX_IMAGE_PIXELS = 9_000_000;
const MAX_REPORT_MS = 10;
/** The GPU works on a step for about this long, so that the frames in between stay on time. */
const STEP_MS = 6;
const STEP_LIMITS = { point: { max: 4_194_304, min: 8_192 }, stroke: { max: 1_048_576, min: 1_024 } };
/** What only drawing needs is freed after this time without a new image. */
const RELEASE_DELAY_MS = 2_000;

/** Rows of a point part, or strokes of a stroke part. First one and number, one after the other, from back to front. */
export interface MovingImageDraw {
  readonly part: MapPart;
  readonly runs: readonly number[];
}

export interface MovingImageStep {
  readonly count: number;
  /** From back to front. */
  readonly draws: readonly MovingImageDraw[];
  readonly kind: MapPart['kind'];
}

/** What images are for: gestures, or all strokes of a view at rest. */
export type MovingImagePurpose = 'moving' | 'strokes';

/** What a renderer does for one image of each purpose at a time. */
export interface MovingImageBackend {
  /** False when there is no GPU to draw with. */
  beginMovingImage(frame: MapFrame, purpose: MovingImagePurpose): boolean;
  /** Draws above everything that the steps before it have drawn. */
  drawMovingImageStep(frame: MapFrame, step: MovingImageStep, purpose: MovingImagePurpose): void;
  endMovingImage(purpose: MovingImagePurpose): MapImage;
  /** Frees what only drawing needs. */
  releaseMovingImageWork(purpose: MovingImagePurpose): void;
  /** Resolves when the GPU is done with everything so far. */
  waitForGpu(): Promise<unknown>;
}

interface Moved {
  /** The view that the image shows, without the space around it. */
  readonly camera: MapCamera;
  readonly frame: MapFrame & { readonly parts: readonly MapPart[] };
  /** Of the strokes. The scene uses their memory again for another view. */
  readonly versions: readonly number[];
}

interface MovedImage extends Moved {
  readonly image: MapImage;
}

/**
 * Images for gestures on a GPU that needs longer for all marks than a frame
 * may take. A frame then shows the last image where its ground is now, while
 * the next one is drawn in steps of a few milliseconds.
 */
export class MovingImages {
  private drawnAt = 0;
  private front: MovedImage | null = null;
  private isActive = false;
  private measuredAt = 0;
  /** When `onSlow` was called. */
  private reducedAt = 0;
  /** How long the page waits to hear about the end of a step, besides the time of the step itself. */
  private reportMs = 0;
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;
  private slowFrames = 0;
  /** Marks of a step, which depend on the GPU. */
  private readonly stepCounts = { point: 131_072, stroke: 16_384 };
  private toMeasure = 0;
  private work: Moved | null = null;

  constructor(private readonly backend: MovingImageBackend, private readonly onNeeded: () => void, private readonly onSlow: (share: number) => void) {}

  /**
   * Call it after a frame that has drawn its marks itself. `onSlow` hears which share of them there would be time for.
   * Some browsers ask for no other frame before the GPU is done, so it is never behind.
   */
  measure(scene: MapScene, isPreview: boolean): void {
    const hasImages = canMove(scene);
    const startedAt = performance.now();
    // Also at the start of a gesture. Some browsers wait for the GPU before the next frame.
    if (scene.isGrowing || startedAt - this.drawnAt > SLOW_FRAME_MS) this.toMeasure = MEASURED_FRAMES;
    this.drawnAt = startedAt;
    if (this.toMeasure === 0) return;
    this.toMeasure -= 1;
    void this.backend.waitForGpu().then(() => {
      const at = performance.now();
      const durationMs = at - Math.max(startedAt, this.measuredAt);
      this.measuredAt = at;
      const isSlow = durationMs > SLOW_FRAME_MS;
      // The frames that are already on their way still have as many marks.
      if (isSlow && startedAt >= this.reducedAt) {
        this.reducedAt = at;
        this.onSlow(SLOW_FRAME_MS / durationMs);
      }
      if (!hasImages) return;
      if (isPreview) this.slowFrames = isSlow ? this.slowFrames + durationMs / SLOW_FRAME_MS : Math.max(0, this.slowFrames - 1);
      if (this.isActive || (this.slowFrames < SLOW_FRAMES && durationMs <= SLOW_REST_MS)) return;
      this.isActive = true;
      this.onNeeded();
    });
  }

  /**
   * A frame with the last image. Null when the GPU keeps up, or when the ground is not flat. With `parts` the view is
   * at rest, and the image only stands for these ones until they have an image of their own.
   */
  getFrame(scene: MapScene, parts?: readonly MapPart[]): MapFrame | null {
    if (!this.isActive || !canMove(scene)) return null;
    if (this.front === null && parts === undefined) this.drawNow(scene);
    const { front } = this;
    if (front === null) return null;
    const { camera } = scene;
    const ground = getImageMatrix(front.frame.camera, camera);
    if (ground === null) return null;
    if (parts === undefined && this.work === null && !isSameView(front.camera, camera)) this.start(scene, true);
    const { heightPx, pixelRatio, sizeScale, widthPx } = scene.getSize();
    const image = { ground, image: front.image, kept: [...this.work?.frame.parts ?? [], ...parts ?? []], kind: 'image' as const, parts: front.frame.parts };
    return { camera, heightPx, parts: [image, ...scene.getHoverParts()], pixelRatio, sizeScale, widthPx };
  }

  /** Draws the view at rest, so that the next gesture has an image from the start. */
  prepare(scene: MapScene): void {
    if (!this.isActive || this.work !== null || !canMove(scene) || !scene.areOrdersSettled()) return;
    if (this.front === null || !isSameView(this.front.camera, scene.camera)) this.start(scene, false);
  }

  /** The processor does the work of the GPU. */
  useSoftware(): void {
    for (const kind of ['point', 'stroke'] as const) this.stepCounts[kind] = STEP_LIMITS[kind].min;
  }

  /** Forgets the images, since the marks changed. */
  reset(): void {
    this.work = null;
    this.front?.image.dispose();
    this.front = null;
  }

  dispose(): void {
    this.reset();
    clearTimeout(this.releaseTimer);
  }

  private createWork(scene: MapScene, isPreview: boolean): Moved | null {
    const { heightPx, pixelRatio, widthPx } = scene.getSize();
    const pixels = widthPx * heightPx;
    if (pixels > MAX_IMAGE_PIXELS) return null;
    // As much on every side as the largest image allows.
    const sides = widthPx + heightPx;
    const maxRoom = (Math.sqrt(sides * sides + 4 * Math.max(0, MAX_ROOM_PIXELS - pixels)) - sides) / 4;
    const room = Math.floor(Math.min(maxRoom, Math.min(widthPx, heightPx) * ROOM));
    const frame = scene.getImageFrame(isPreview, room / pixelRatio);
    return { camera: scene.camera, frame, versions: getVersions(frame.parts) };
  }

  private drawNow(scene: MapScene): void {
    this.work = null;
    const work = this.createWork(scene, true);
    if (work === null || !this.begin(work)) return;
    for (const step of createMovingSteps(work.frame.parts, () => Infinity)) this.backend.drawMovingImageStep(work.frame, step, 'moving');
    this.finish(work);
  }

  private start(scene: MapScene, isPreview: boolean): void {
    this.work = this.createWork(scene, isPreview);
    if (this.work !== null) void this.run(this.work);
  }

  private async run(work: Moved): Promise<void> {
    const { frame } = work;
    // Another frame of the scene can have used the same memory.
    const isCurrent = () => this.work === work && getVersions(frame.parts).every((version, index) => version === work.versions[index]);
    let gpuMs = 0;
    let isBegun = false;
    for (const step of createMovingSteps(frame.parts, (kind) => this.stepCounts[kind])) {
      // One step per frame leaves enough time for the frame itself.
      await nextFrame();
      if (!isCurrent() || (!isBegun && !this.begin(work))) {
        if (this.work === work) this.work = null;
        return;
      }
      isBegun = true;
      const startedAt = performance.now();
      this.backend.drawMovingImageStep(frame, step, 'moving');
      await this.backend.waitForGpu();
      gpuMs += this.finishStep(step, performance.now() - startedAt);
    }
    if (this.work !== work) return;
    this.work = null;
    if (!isBegun && !this.begin(work)) return;
    this.finish(work);
    if (gpuMs >= FAST_IMAGE_MS) return;
    // Far fewer marks than before, such as after zooming in, or something else that took long.
    this.isActive = false;
    this.slowFrames = 0;
    this.toMeasure = 0;
    this.reset();
  }

  /** Learns how many marks a step can have. Returns the time that the GPU needed. */
  private finishStep({ count, kind }: MovingImageStep, durationMs: number): number {
    this.reportMs = Math.min(durationMs, this.reportMs + 0.5, MAX_REPORT_MS);
    const gpuMs = durationMs - this.reportMs;
    const last = this.stepCounts[kind];
    const { max, min } = STEP_LIMITS[kind];
    const wanted = count * STEP_MS / Math.max(1, gpuMs);
    if (wanted < last) this.stepCounts[kind] = Math.max(min, last / 4, wanted);
    // The last step of an image can be too short to tell.
    else if (count > last / 2) this.stepCounts[kind] = Math.min(max, last * 1.5, wanted);
    return gpuMs;
  }

  private begin({ frame }: Moved): boolean {
    clearTimeout(this.releaseTimer);
    return this.backend.beginMovingImage(frame, 'moving');
  }

  private finish(work: Moved): void {
    const image = this.backend.endMovingImage('moving');
    this.front?.image.dispose();
    this.front = { ...work, image };
    this.releaseTimer = setTimeout(() => {
      if (this.work === null) this.backend.releaseMovingImageWork('moving');
    }, RELEASE_DELAY_MS);
  }
}

const nextFrame = (): Promise<unknown> => new Promise((resolve) => { requestAnimationFrame(resolve); });

const getVersions = (parts: readonly MapPart[]): number[] => parts.map((part) => (part.kind === 'stroke' ? part.points.version : 0));

/** Marks above the ground would be at another place. */
const canMove = (scene: MapScene): boolean => scene.camera.globeness === 0 && scene.isOnGround();

const isSameView = (a: MapCamera, b: MapCamera): boolean => a.originX === b.originX && a.originY === b.originY &&
  a.pxPerUnit === b.pxPerUnit && a.mercator.every((value, index) => value === b.mercator[index]);

/** Splits marks from back to front. A step has either points or strokes, since the GPU needs different times for them. */
export function* createMovingSteps(parts: readonly MapPart[], getMax: (kind: MapPart['kind']) => number): Generator<MovingImageStep, void> {
  let kind: MapPart['kind'] = 'point';
  let draws: { part: MapPart; runs: number[] }[] = [];
  let count = 0;
  const finish = (): MovingImageStep => {
    const step = { count, draws, kind };
    draws = [];
    count = 0;
    return step;
  };
  for (const part of parts) {
    if (count > 0 && part.kind !== kind) yield finish();
    kind = part.kind;
    const runs = part.kind === 'point' ? part.runs : [0, Math.max(0, part.count - 1)];
    for (let index = 0; index < runs.length; index += 2) {
      let from = runs[index]!;
      for (const end = from + runs[index + 1]!; from < end;) {
        const size = Math.min(end - from, Math.max(1, Math.floor(getMax(kind)) - count));
        const last = draws.at(-1);
        if (last?.part === part) last.runs.push(from, size);
        else draws.push({ part, runs: [from, size] });
        count += size;
        from += size;
        if (count >= Math.floor(getMax(kind))) yield finish();
      }
    }
  }
  if (count > 0) yield finish();
}

/**
 * Where the ground of an image is in another view, as four rows for clip X, Y
 * and 1. The first three lead to clip X, Y and W of the image, and the last one
 * is positive in front of the camera. Null when the view shows no ground.
 */
export function getImageMatrix(image: MapCamera, view: MapCamera): Float32Array | null {
  // From pixels on the ground around the center of the view to its clip X, Y and W, and back.
  const [a, b, c, d, e, f, g, h, i] = getGroundMatrix(view);
  const inverse = [
    e! * i! - f! * h!, c! * h! - b! * i!, b! * f! - c! * e!,
    f! * g! - d! * i!, a! * i! - c! * g!, c! * d! - a! * f!,
    d! * h! - e! * g!, b! * g! - a! * h!, a! * e! - b! * d!,
  ];
  const determinant = a! * inverse[0]! + b! * inverse[3]! + c! * inverse[6]!;
  if (!(Math.abs(determinant) > 0)) return null;
  // The image has other pixels around another center. X takes the shorter way around the world.
  const scale = image.pxPerUnit / view.pxPerUnit;
  const shiftX = ((view.originX - image.originX) | 0) * image.pxPerUnit;
  const shiftY = (view.originY - image.originY) * image.pxPerUnit;
  const rows = new Float32Array(16);
  const own = getGroundMatrix(image);
  for (let column = 0; column < 3; column += 1) {
    const w = inverse[6 + column]! / determinant;
    const x = inverse[column]! / determinant * scale + shiftX * w;
    const y = inverse[3 + column]! / determinant * scale + shiftY * w;
    for (let row = 0; row < 3; row += 1) rows[row * 4 + column] = own[row * 3]! * x + own[row * 3 + 1]! * y + own[row * 3 + 2]! * w;
    rows[12 + column] = w;
  }
  return rows;
}

const getGroundMatrix = ({ mercator: m }: MapCamera): number[] => [0, 1, 3].flatMap((row) => [m[row]!, m[row + 4]!, m[row + 12]!]);
