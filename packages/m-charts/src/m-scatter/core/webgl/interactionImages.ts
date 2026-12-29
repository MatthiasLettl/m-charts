import type { RowWork } from '../../../plot-engine/core/rowWork.js';
import { locateInImage } from '../cachedView.js';
import type { FastScatterPlotRect } from '../transforms.js';
import type { FastScatterRange } from '../types.js';
import { createProgram } from './programs.js';

/** A finished image reaches this share of a subplot past each of its sides. A new one is due once a side has less than half of it left. */
const MARGIN = 0.25;
/** A new image is due once points appear larger or smaller than drawn by this factor. */
const MAX_SCALE = 1.1;
/** The GPU gets about this much of an image at once. A second part lets it go on until the page looks again. */
const PART_MS = 12;
/** The same while the last image moves, since each of its frames waits for both parts. */
const MOVING_PART_MS = 8;
const MAX_PARTS_IN_WORK = 2;
const MAX_UNITS_PER_PART = 1e9;
const MAX_SOFTWARE_MARK_UNITS = 125_000;
const MIN_UNITS_PER_PART = 62_500;
const MAX_START_UNITS_PER_PART = 2_000_000;

const VERTEX_SHADER = `#version 300 es
uniform vec4 u_window;
out vec2 v_position;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0;
  v_position = mix(u_window.xy, u_window.zw, corner);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_image;
uniform vec4 u_bounds;
uniform vec4 u_background;
uniform bool u_isLayer;
in vec2 v_position;
out vec4 outColor;
void main() {
  bool inside = all(greaterThanEqual(v_position, u_bounds.xy)) && all(lessThanEqual(v_position, u_bounds.zw));
  // Stay half a texel inside, so that filtering never reaches the next subplot.
  vec2 texel = clamp(v_position, u_bounds.xy + 0.5, u_bounds.zw - 0.5);
  vec4 color = textureLod(u_image, texel / vec2(textureSize(u_image, 0)), 0.0);
  outColor = inside ? vec4(color.rgb, u_isLayer ? color.a : 1.0) : u_background;
}
`;

/** A subplot on the canvas or in an image, in device pixels from the top left. */
export interface ScatterImagePlot {
  readonly deviceRect: FastScatterPlotRect;
  readonly plotId: string;
  readonly sharedXRange: FastScatterRange;
  readonly yRange: FastScatterRange;
}

/** Where an image or the canvas gets its points. */
export interface ScatterPointTarget {
  readonly framebuffer: WebGLFramebuffer | null;
  readonly height: number;
  /** For the selected points, which otherwise go above the others at once. */
  readonly selected?: WebGLFramebuffer;
}

/** What an image shows. */
export interface ScatterImageContent {
  /** Whether more points can go on top. */
  readonly canGrow?: boolean;
  /** Whether the selected points get a layer of their own, so that more points fit below them. */
  readonly isLayered?: boolean;
  readonly rowCount: number;
}

/** Steps of the same kind take about as long for each of their units, such as a row or some pixels. One that waits lets the page go on. */
export interface ImageStep {
  readonly kind: 'bubbles' | 'covered' | 'cut' | 'density' | 'marks' | 'waiting';
  readonly units: number;
}

/** A fast draw can make the next one large enough to hold up input when the CPU draws the marks. */
export function nextPartUnits(kind: ImageStep['kind'], units: number, factor: number, isSoftware: boolean): number {
  const limit = isSoftware && kind !== 'density' ? MAX_SOFTWARE_MARK_UNITS : MAX_UNITS_PER_PART;
  const scale = factor < 1 ? factor : Math.min(4, (1 + factor) / 2);
  return Math.round(Math.min(limit, Math.max(MIN_UNITS_PER_PART, units * scale)));
}

/** Makes work over many rows a part of an image. Who cannot wait gets its result in the first step. */
export function* toImageSteps<T>(work: RowWork<T>, canWait: boolean): Generator<ImageStep, T> {
  try {
    for (;;) {
      const { done, value } = work.next();
      if (done) return value;
      if (!canWait) continue;
      let isOpen = value !== undefined;
      void value?.then(() => { isOpen = false; });
      do yield { kind: 'waiting', units: 0 }; while (isOpen);
    }
  } finally {
    work.return(undefined as never);
  }
}

interface Layer {
  readonly framebuffer: WebGLFramebuffer;
  readonly texture: WebGLTexture;
}

interface Image extends Layer {
  content: ScatterImageContent;
  readonly height: number;
  /** Empty while the image has no usable content. */
  plots: readonly ScatterImagePlot[];
  selected: Layer | null;
  /** Height of the used part, from the bottom of the texture. */
  usedHeight: number;
  readonly width: number;
}

interface Build {
  /** Whether the GPU got all steps. */
  finished: boolean;
  readonly image: Image;
  readonly plots: readonly ScatterImagePlot[];
  readonly steps: Iterator<ImageStep, void>;
}

/** Shares of what the GPU can do at once, by the kind of the steps. */
type PartShares = Map<ImageStep['kind'], number>;

/** An image that is off by less shows every point in the same pixels. */
const MAX_SHIFT_PX = 0.02;

const span = ({ max, min }: FastScatterRange) => max - min;

const getTarget = ({ content, framebuffer, selected, usedHeight }: Image): ScatterPointTarget =>
  ({ framebuffer, height: usedHeight, ...content.isLayered && { selected: selected!.framebuffer } });

const growSide = (size: number, margin = MARGIN) => margin === 0 ? size : Math.ceil(size * (1 + 2 * margin)) + 1;

function expandRange(range: FastScatterRange, share: number): FastScatterRange {
  return { max: range.max + span(range) * share, min: range.min - span(range) * share };
}

/**
 * Finished images of a plot with many points. A gesture moves and scales one
 * of them while the next one is drawn step by step, a part of the rows per frame.
 */
export class ScatterInteractionImages {
  private back: Image | null = null;
  private build: Build | null = null;
  private front: Image | null = null;
  /** When the GPU last finished a part. */
  private idleAt = 0;
  /** What the GPU works on, also of an image that is given up. */
  private readonly parts: { readonly at: number; readonly shares: PartShares; readonly sync: WebGLSync }[] = [];
  private partMs = PART_MS;
  private readonly program: WebGLProgram;
  private readonly startUnits: number;
  private readonly units = new Map<ImageStep['kind'], number>();
  /** The least that parts of the image in work could ask for. */
  private readonly leastUnits = new Map<ImageStep['kind'], number>();
  private readonly uniforms: Record<'background' | 'bounds' | 'image' | 'isLayer' | 'window', WebGLUniformLocation | null>;
  private readonly vertexArray: WebGLVertexArrayObject;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly isSoftware: boolean, msPerUnit: number) {
    this.startUnits = isSoftware ? MIN_UNITS_PER_PART : Math.max(MIN_UNITS_PER_PART, Math.min(MAX_START_UNITS_PER_PART, PART_MS / msPerUnit));
    this.program = createProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER).program;
    const uniform = (name: string) => gl.getUniformLocation(this.program, `u_${name}`);
    this.uniforms = {
      background: uniform('background'), bounds: uniform('bounds'), image: uniform('image'), isLayer: uniform('isLayer'),
      window: uniform('window'),
    };
    this.vertexArray = gl.createVertexArray();
  }

  get building(): boolean {
    return this.build !== null;
  }

  /** How much a step can ask for. */
  getUnits(kind: ImageStep['kind']): number {
    return this.units.get(kind) ?? this.startUnits;
  }

  /** What the finished image shows, if there is one. */
  get content(): ScatterImageContent | null {
    return this.front?.plots.length ? this.front.content : null;
  }

  /** Whether a finished image of these subplots exists, wherever they moved since. */
  matches(plots: readonly ScatterImagePlot[]): boolean {
    return this.pairs(plots) !== null;
  }

  /** Whether the finished image shows any part of every subplot. */
  overlaps(plots: readonly ScatterImagePlot[]): boolean {
    const touches = (a: FastScatterRange, b: FastScatterRange) => a.min < b.max && a.max > b.min;
    return this.pairs(plots)?.every(([plot, image]) =>
      touches(plot.sharedXRange, image.sharedXRange) && touches(plot.yRange, image.yRange)) ?? false;
  }

  /** Whether these subplots left the finished image, come close to its sides or changed their scale. */
  isOutdated(plots: readonly ScatterImagePlot[], maxScale = MAX_SCALE, margin = MARGIN): boolean {
    const outdated = (range: FastScatterRange, size: number, image: FastScatterRange, imageSize: number) => {
      const scale = (span(image) / imageSize) / (span(range) / size);
      const left = Math.min(range.min - image.min, image.max - range.max) / span(range);
      return !(scale < maxScale && scale > 1 / maxScale && left >= margin / 2);
    };
    return this.pairs(plots)?.some(([plot, image]) =>
      outdated(plot.sharedXRange, plot.deviceRect.widthCssPx, image.sharedXRange, image.deviceRect.widthCssPx) ||
      outdated(plot.yRange, plot.deviceRect.heightCssPx, image.yRange, image.deviceRect.heightCssPx)) ?? true;
  }

  /** Whether the finished image shows the subplots as sharp as a new one would. */
  fits(plots: readonly ScatterImagePlot[]): boolean {
    const fits = (range: FastScatterRange, size: number, image: FastScatterRange, imageSize: number) => {
      const pixels = imageSize / span(image);
      const from = (range.min - image.min) * pixels;
      return Math.abs(from - Math.round(from)) < MAX_SHIFT_PX && Math.abs(span(range) * pixels - size) < MAX_SHIFT_PX &&
        from > -0.5 && from + size < imageSize + 0.5;
    };
    return this.pairs(plots)?.every(([{ deviceRect, sharedXRange, yRange }, image]) =>
      fits(sharedXRange, deviceRect.widthCssPx, image.sharedXRange, image.deviceRect.widthCssPx) &&
      fits(yRange, deviceRect.heightCssPx, image.yRange, image.deviceRect.heightCssPx)) ?? false;
  }

  /** Copies the canvas right after a complete draw. */
  capture(plots: readonly ScatterImagePlot[], width: number, height: number, content: ScatterImageContent): void {
    const { gl } = this;
    this.cancelBuild();
    this.front = this.ensureImage(this.front, width, height);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.front.framebuffer);
    gl.disable(gl.SCISSOR_TEST);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.front.plots = plots;
    this.front.content = content;
    this.front.usedHeight = height;
  }

  /** Whether this browser has textures for the images of such a canvas. */
  static isPossible(width: number, height: number, limit: number): boolean {
    return growSide(width) <= limit && growSide(height) <= limit;
  }

  /**
   * Starts the next image around these subplots. `draw` fills it and yields what every
   * step asked for. Its sides reach past the subplots by `margin` of their size.
   */
  start<T extends ScatterImagePlot>(
    plots: readonly T[], width: number, height: number,
    draw: (plots: readonly T[], target: ScatterPointTarget) => Iterator<ImageStep, void>,
    content: ScatterImageContent, margin = MARGIN,
  ): void {
    this.cancelBuild();
    const isMoving = margin > 0;
    this.partMs = isMoving ? MOVING_PART_MS : PART_MS;
    // Little covers the first marks of an image, so they take longer than the last ones of another.
    if (isMoving) for (const [kind, units] of this.leastUnits) this.units.set(kind, units);
    this.leastUnits.clear();
    const usedHeight = growSide(height, margin);
    const image = this.back = this.ensureImage(this.back, growSide(width, margin), usedHeight);
    image.content = content;
    if (content.isLayered) image.selected ??= this.createLayer(image.width, image.height);
    image.usedHeight = usedHeight;
    const expanded = plots.map((plot) => {
      const { heightCssPx, widthCssPx, xCssPx, yCssPx } = plot.deviceRect;
      // Multiples of four keep the CSS pixels of the density in place.
      const marginX = Math.floor(widthCssPx * margin / 4) * 4;
      const marginY = Math.floor(heightCssPx * margin / 4) * 4;
      return {
        ...plot,
        deviceRect: {
          ...plot.deviceRect,
          heightCssPx: heightCssPx + 2 * marginY, widthCssPx: widthCssPx + 2 * marginX,
          xCssPx: Math.ceil(xCssPx * (1 + 2 * margin)), yCssPx: Math.ceil(yCssPx * (1 + 2 * margin)),
        },
        sharedXRange: expandRange(plot.sharedXRange, marginX / Math.max(1, widthCssPx)),
        yRange: expandRange(plot.yRange, marginY / Math.max(1, heightCssPx)),
      };
    });
    this.build = {
      finished: false, image, plots: expanded,
      steps: draw(expanded, getTarget(image)),
    };
  }

  /** Puts the points of more rows on the finished image. */
  grow<T extends ScatterImagePlot>(
    plots: readonly T[], rowCount: number, draw: (plots: readonly T[], target: ScatterPointTarget) => Iterator<ImageStep, void>,
  ): void {
    const { front, gl } = this;
    if (front === null) return;
    const placed = plots.map((plot, index) => {
      const { deviceRect, sharedXRange, yRange } = front.plots[index]!;
      return { ...plot, deviceRect, sharedXRange, yRange };
    });
    const steps = draw(placed, getTarget(front));
    gl.enable(gl.SCISSOR_TEST);
    while (steps.next().done !== true);
    this.endDrawing();
    front.content = { ...front.content, rowCount };
  }

  /**
   * Gives the GPU more of the image, unless it still has enough to do, so that work
   * never piles up. True once the image is complete, which then replaces the old one.
   */
  continue(): boolean {
    this.watchParts();
    const { build, parts } = this;
    if (build === null) return false;
    while (!build.finished && parts.length < MAX_PARTS_IN_WORK && this.drawPart(build));
    // The GPU keeps the order, so the last part can still be in work.
    if (!build.finished || parts.length >= MAX_PARTS_IN_WORK) return false;
    build.image.plots = build.plots;
    this.back = this.front;
    this.front = build.image;
    this.build = null;
    return true;
  }

  /** Learns from the finished parts how much the next one can have. */
  private watchParts(): void {
    const { gl, parts } = this;
    const startedAt = Math.max(this.idleAt, parts[0]?.at ?? 0);
    const kinds = new Set<ImageStep['kind']>();
    let total = 0;
    while (parts.length > 0 && gl.getSyncParameter(parts[0]!.sync, gl.SYNC_STATUS) === gl.SIGNALED) {
      const { shares, sync } = parts.shift()!;
      gl.deleteSync(sync);
      for (const [kind, share] of shares) {
        kinds.add(kind);
        total += share;
      }
    }
    if (kinds.size === 0) return;
    this.idleAt = performance.now();
    const durationMs = Math.max(0.5, this.idleAt - startedAt);
    const factor = total * this.partMs / durationMs;
    // A small part says nothing about a large one, and one that took too long must not do so again.
    if (factor < 1 && durationMs <= this.partMs) return;
    for (const kind of kinds) {
      const units = nextPartUnits(kind, this.getUnits(kind), factor, this.isSoftware);
      this.units.set(kind, units);
      this.leastUnits.set(kind, Math.min(units, this.leastUnits.get(kind) ?? units));
    }
  }

  /** False when the image has to wait. */
  private drawPart(build: Build): boolean {
    const { gl } = this;
    const shares: PartShares = new Map();
    let total = 0;
    let isWaiting = false;
    gl.enable(gl.SCISSOR_TEST);
    do {
      const { done, value } = build.steps.next();
      build.finished = done === true;
      if (!value) continue;
      isWaiting = value.kind === 'waiting';
      if (isWaiting) break;
      const share = value.units / this.getUnits(value.kind);
      shares.set(value.kind, (shares.get(value.kind) ?? 0) + share);
      total += share;
    } while (!build.finished && total < 0.5);
    this.endDrawing();
    if (isWaiting && total === 0) return false;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (sync !== null) this.parts.push({ at: performance.now(), shares, sync });
    gl.flush();
    return !isWaiting;
  }

  private endDrawing(): void {
    const { gl } = this;
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Draws the finished image into the subplots of the canvas. */
  compose(
    plots: readonly ScatterImagePlot[],
    background: readonly [number, number, number, number],
    applyViewport: (rect: FastScatterPlotRect) => void,
  ): void {
    const { front, gl, uniforms } = this;
    if (front === null) return;
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vertexArray);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(uniforms.image, 0);
    const pairs = this.pairs(plots) ?? [];
    for (const layer of front.content.isLayered ? [front, front.selected!] : [front]) {
      const isLayer = layer !== front;
      gl.bindTexture(gl.TEXTURE_2D, layer.texture);
      gl.uniform1i(uniforms.isLayer, isLayer ? 1 : 0);
      gl.uniform4f(uniforms.background, ...isLayer ? [0, 0, 0, 0] as const : background);
      if (isLayer) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      } else gl.disable(gl.BLEND);
      for (const [plot, image] of pairs) {
        const { heightCssPx: height, widthCssPx: width, xCssPx: left, yCssPx: top } = image.deviceRect;
        const bottom = front.usedHeight - top - height;
        const [x0, x1] = locateInImage(plot.sharedXRange, image.sharedXRange, width, plot.deviceRect.widthCssPx);
        const [y0, y1] = locateInImage(plot.yRange, image.yRange, height, plot.deviceRect.heightCssPx);
        applyViewport(plot.deviceRect);
        gl.uniform4f(uniforms.bounds, left, bottom, left + width, bottom + height);
        gl.uniform4f(uniforms.window, left + x0, bottom + y0, left + x1, bottom + y1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    gl.enable(gl.BLEND);
  }

  cancelBuild(): void {
    const { build } = this;
    this.build = null;
    build?.steps.return?.();
  }

  /** Call after any change besides the viewport. The image in work can go on, though it is outdated as well. */
  invalidate(keepsWork = false): void {
    if (!keepsWork) this.cancelBuild();
    if (this.front !== null) this.front.plots = [];
  }

  /** The finished image can still move, but the next one is due. */
  expire(): void {
    if (this.front !== null) this.front.content = { ...this.front.content, canGrow: false, rowCount: -1 };
  }

  dispose(): void {
    this.cancelBuild();
    for (const { sync } of this.parts.splice(0)) this.gl.deleteSync(sync);
    this.deleteImage(this.front);
    this.deleteImage(this.back);
    this.front = this.back = null;
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.vertexArray);
  }

  private pairs(plots: readonly ScatterImagePlot[]): (readonly [ScatterImagePlot, ScatterImagePlot])[] | null {
    const images = this.front?.plots;
    if (!images?.length || images.length !== plots.length) return null;
    return plots.every(({ plotId }, index) => images[index]!.plotId === plotId)
      ? plots.map((plot, index) => [plot, images[index]!] as const)
      : null;
  }

  private ensureImage(image: Image | null, width: number, height: number): Image {
    if (image !== null && image.width >= width && image.height >= height) return image;
    this.deleteImage(image);
    return { ...this.createLayer(width, height), content: { rowCount: 0 }, height, plots: [], selected: null, usedHeight: height, width };
  }

  private createLayer(width: number, height: number): Layer {
    const { gl } = this;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.LINEAR);
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) throw new Error('The GPU has no memory for another scatter image.');
    return { framebuffer, texture };
  }

  private deleteImage(image: Image | null): void {
    for (const layer of [image, image?.selected]) {
      if (!layer) continue;
      this.gl.deleteFramebuffer(layer.framebuffer);
      this.gl.deleteTexture(layer.texture);
    }
  }
}
