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
const MAX_PARTS_IN_WORK = 2;
const MAX_ROWS_PER_PART = 64_000_000;
const MIN_ROWS_PER_PART = 62_500;
const START_ROWS_PER_PART = 250_000;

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
in vec2 v_position;
out vec4 outColor;
void main() {
  bool inside = all(greaterThanEqual(v_position, u_bounds.xy)) && all(lessThanEqual(v_position, u_bounds.zw));
  // Stay half a texel inside, so that filtering never reaches the next subplot.
  vec2 texel = clamp(v_position, u_bounds.xy + 0.5, u_bounds.zw - 0.5);
  vec4 color = textureLod(u_image, texel / vec2(textureSize(u_image, 0)), 0.0);
  outColor = inside ? vec4(color.rgb, 1.0) : u_background;
}
`;

/** A subplot on the canvas or in an image, in device pixels from the top left. */
export interface ScatterImagePlot {
  readonly deviceRect: FastScatterPlotRect;
  readonly plotId: string;
  readonly sharedXRange: FastScatterRange;
  readonly yRange: FastScatterRange;
}

interface Image {
  readonly framebuffer: WebGLFramebuffer;
  readonly height: number;
  /** Empty while the image has no usable content. */
  plots: readonly ScatterImagePlot[];
  /** See `markStale`. */
  revision: number;
  /** Height of the used part, from the bottom of the texture. */
  usedHeight: number;
  readonly texture: WebGLTexture;
  readonly width: number;
}

interface Build {
  /** Whether the GPU got all steps. */
  finished: boolean;
  readonly image: Image;
  readonly plots: readonly ScatterImagePlot[];
  readonly steps: Iterator<number, void>;
}

const span = ({ max, min }: FastScatterRange) => max - min;

const growSide = (size: number, margin = MARGIN) => margin === 0 ? size : Math.ceil(size * (1 + 2 * margin)) + 1;

function expandRange(range: FastScatterRange, share: number): FastScatterRange {
  return { max: range.max + span(range) * share, min: range.min - span(range) * share };
}

/**
 * Finished images of a plot with many points. A gesture moves and scales one
 * of them while the next one is drawn step by step, a part of the rows per frame.
 */
export class ScatterInteractionImages {
  rowsPerPart: number;
  private back: Image | null = null;
  private build: Build | null = null;
  private front: Image | null = null;
  /** When the GPU last finished a part. */
  private idleAt = 0;
  private revision = 0;
  /** What the GPU works on, also of an image that is given up. */
  private readonly parts: { readonly at: number; readonly rows: number; readonly sync: WebGLSync }[] = [];
  private readonly program: WebGLProgram;
  private readonly uniforms: Record<'background' | 'bounds' | 'image' | 'window', WebGLUniformLocation | null>;
  private readonly vertexArray: WebGLVertexArrayObject;

  constructor(private readonly gl: WebGL2RenderingContext, isSoftware = false) {
    this.rowsPerPart = isSoftware ? MIN_ROWS_PER_PART : START_ROWS_PER_PART;
    this.program = createProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER).program;
    const uniform = (name: string) => gl.getUniformLocation(this.program, `u_${name}`);
    this.uniforms = {
      background: uniform('background'), bounds: uniform('bounds'), image: uniform('image'), window: uniform('window'),
    };
    this.vertexArray = gl.createVertexArray();
  }

  get building(): boolean {
    return this.build !== null;
  }

  /** Whether rows were added since the finished image began. */
  get isStale(): boolean {
    return this.front?.revision !== this.revision;
  }

  /** Call after adding rows. The images can still move, but new ones are due. */
  markStale(): void {
    this.revision += 1;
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

  /** Copies the canvas right after a complete draw. */
  capture(plots: readonly ScatterImagePlot[], width: number, height: number): void {
    const { gl } = this;
    this.cancelBuild();
    this.front = this.ensureImage(this.front, width, height);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.front.framebuffer);
    gl.disable(gl.SCISSOR_TEST);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.front.plots = plots;
    this.front.revision = this.revision;
    this.front.usedHeight = height;
  }

  /** Whether this browser has textures for the images of such a canvas. */
  static fits(width: number, height: number, limit: number): boolean {
    return growSide(width) <= limit && growSide(height) <= limit;
  }

  /**
   * Starts the next image around these subplots. `draw` fills it and yields the rows
   * of every step. Its sides reach past the subplots by `margin` of their size.
   */
  start<T extends ScatterImagePlot>(
    plots: readonly T[], width: number, height: number,
    draw: (plots: readonly T[], target: { readonly framebuffer: WebGLFramebuffer; readonly height: number }) => Iterator<number, void>,
    margin = MARGIN,
  ): void {
    this.cancelBuild();
    const usedHeight = growSide(height, margin);
    const image = this.back = this.ensureImage(this.back, growSide(width, margin), usedHeight);
    image.revision = this.revision;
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
      steps: draw(expanded, { framebuffer: image.framebuffer, height: usedHeight }),
    };
  }

  /**
   * Gives the GPU more of the image, unless it still has enough to do, so that work
   * never piles up. True once the image is complete, which then replaces the old one.
   */
  continue(): boolean {
    this.watchParts();
    const { build, parts } = this;
    if (build === null) return false;
    while (!build.finished && parts.length < MAX_PARTS_IN_WORK) this.drawPart(build);
    // The GPU keeps the order, so the last part can still be in work.
    if (!build.finished || parts.length >= MAX_PARTS_IN_WORK) return false;
    build.image.plots = build.plots;
    this.back = this.front;
    this.front = build.image;
    this.build = null;
    return true;
  }

  /** Learns from the finished parts how many rows the next one can have. */
  private watchParts(): void {
    const { gl, parts } = this;
    const startedAt = Math.max(this.idleAt, parts[0]?.at ?? 0);
    let rows = 0;
    while (parts.length > 0 && gl.getSyncParameter(parts[0]!.sync, gl.SYNC_STATUS) === gl.SIGNALED) {
      rows += parts[0]!.rows;
      gl.deleteSync(parts.shift()!.sync);
    }
    if (rows === 0) return;
    this.idleAt = performance.now();
    const fitting = rows * PART_MS / Math.max(0.5, this.idleAt - startedAt);
    this.rowsPerPart = Math.round(Math.min(
      MAX_ROWS_PER_PART, this.rowsPerPart * 4, Math.max(MIN_ROWS_PER_PART, (this.rowsPerPart + fitting) / 2),
    ));
  }

  private drawPart(build: Build): void {
    const { gl } = this;
    let rows = 0;
    gl.enable(gl.SCISSOR_TEST);
    do {
      const { done, value } = build.steps.next();
      build.finished = done === true;
      rows += value ?? 0;
    } while (!build.finished && rows < this.rowsPerPart / 2);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (sync !== null) this.parts.push({ at: performance.now(), rows, sync });
    gl.flush();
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
    gl.bindTexture(gl.TEXTURE_2D, front.texture);
    gl.uniform1i(uniforms.image, 0);
    gl.uniform4f(uniforms.background, ...background);
    gl.disable(gl.BLEND);
    for (const [plot, image] of this.pairs(plots) ?? []) {
      const { heightCssPx: height, widthCssPx: width, xCssPx: left, yCssPx: top } = image.deviceRect;
      const bottom = front.usedHeight - top - height;
      const [x0, x1] = locateInImage(plot.sharedXRange, image.sharedXRange, width, plot.deviceRect.widthCssPx);
      const [y0, y1] = locateInImage(plot.yRange, image.yRange, height, plot.deviceRect.heightCssPx);
      applyViewport(plot.deviceRect);
      gl.uniform4f(uniforms.bounds, left, bottom, left + width, bottom + height);
      gl.uniform4f(uniforms.window, left + x0, bottom + y0, left + x1, bottom + y1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindVertexArray(null);
    gl.enable(gl.BLEND);
  }

  cancelBuild(): void {
    this.build = null;
  }

  /** Call after any change besides the viewport. */
  invalidate(): void {
    this.cancelBuild();
    if (this.front !== null) this.front.plots = [];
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
    const { gl } = this;
    this.deleteImage(image);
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
    return { framebuffer, height, plots: [], revision: this.revision, texture, usedHeight: height, width };
  }

  private deleteImage(image: Image | null): void {
    if (image === null) return;
    this.gl.deleteFramebuffer(image.framebuffer);
    this.gl.deleteTexture(image.texture);
  }
}
