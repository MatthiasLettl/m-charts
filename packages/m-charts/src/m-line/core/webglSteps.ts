import { createWebglProgram } from '../../plot-engine/core/webglProgram.js';
import { WebglRecords, WebglStrips } from '../../plot-engine/core/webglRecords.js';
import { LINE_POINT_WORDS, type LineArea, type LinePoints } from './linePoints.js';
import { isSameLines, type DrawnFrame, type LineDrawTask } from './lineRenderer.js';
import type { LineDraw, LineView } from './lineScene.js';

/** Time for the next lines in each frame, so that the page can answer. */
const MOVING_STEP_MS = 10;
const RESTING_STEP_MS = 20;
/** Lines that change without a break still have to show something new from time to time. */
const MAX_WAIT_MS = 250;
/** A first guess for the time of a segment. */
const SEGMENT_MS = 0.005;
const MIN_SEGMENTS = 200;
/** What a draw call costs by itself, in segments. */
const DRAW_SEGMENTS = 100;

const VERTEX_SHADER = `#version 300 es
void main() {
  gl_Position = vec4(vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 4.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform float u_height;
uniform vec3 u_background;
// Of the picture for this view, and of a wider one behind it: the picture, its edges, and the scale and place of the view on it.
uniform sampler2D u_shown;
uniform sampler2D u_wide;
uniform vec4 u_shownEdges;
uniform vec4 u_wideEdges;
uniform vec4 u_shownMove;
uniform vec4 u_wideMove;
out vec4 color;

bool readPicture(sampler2D picture, vec4 edges, vec4 move) {
  vec2 place = vec2(gl_FragCoord.x, u_height - gl_FragCoord.y) * move.xy + move.zw;
  if (any(lessThan(place, edges.xy)) || any(greaterThanEqual(place, edges.zw))) return false;
  vec2 size = vec2(textureSize(picture, 0));
  place.y = size.y - place.y;
  // The same place has to give the same color.
  color = vec4(move == vec4(1.0, 1.0, 0.0, 0.0) ? texelFetch(picture, ivec2(place), 0).rgb : textureLod(picture, place / size, 0.0).rgb, 1.0);
  return true;
}

void main() {
  if (!readPicture(u_shown, u_shownEdges, u_shownMove) && !readPicture(u_wide, u_wideEdges, u_wideMove)) color = vec4(u_background, 1.0);
}`;

/** What `LineWebglRenderer` sets before a draw. */
export interface LineDrawSetup {
  /** Returns the number of corners of a segment. */
  (draw: LineDraw, look: { readonly hasDashes: boolean; readonly maxWidthPx: number }): { readonly corners: number; readonly uniform: (name: string) => WebGLUniformLocation | null };
}

/** Some lines that a picture still needs. The points can change before it gets there. */
interface Part {
  readonly draw: LineDraw;
  readonly look: { readonly hasDashes: boolean; readonly maxWidthPx: number };
  readonly records: WebglRecords;
}

/** Where the next picture grows. */
interface Target {
  readonly color: WebGLRenderbuffer;
  readonly depth: WebGLRenderbuffer;
  readonly framebuffer: WebGLFramebuffer;
  readonly height: number;
  readonly width: number;
}

interface Work {
  /** Segments of the next part that are there already. */
  done: number;
  readonly frame: DrawnFrame;
  next: number;
  readonly parts: readonly Part[];
}

interface Picture {
  readonly frame: DrawnFrame;
  readonly framebuffer: WebGLFramebuffer;
  readonly height: number;
  readonly texture: WebGLTexture;
  readonly width: number;
}

/**
 * Draws lines without a GPU, where a picture of many lines takes seconds. It grows in short steps out of sight.
 * Until it is ready, the last one moves with the view.
 */
export class WebglSteps {
  /** What the canvas shows. */
  private drawn: { readonly frame: DrawnFrame; readonly picture: Picture | null } | null = null;
  /** The last frame that should show. */
  private frame: DrawnFrame | null = null;
  private readonly program: WebGLProgram;
  private readonly records = new Map<LinePoints, { readonly records: WebglRecords; version: number }>();
  private segmentMs = SEGMENT_MS;
  private shown: Picture | null = null;
  private readonly strips: WebglStrips;
  private target: Target | null = null;
  private readonly vertexArray: WebGLVertexArrayObject;
  private waitingSince = 0;
  /** The last picture that shows more than this one. */
  private wide: Picture | null = null;
  private work: Work | null = null;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly setUp: LineDrawSetup) {
    this.program = createWebglProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
    this.strips = new WebglStrips(gl);
    this.vertexArray = gl.createVertexArray();
  }

  /** Whether the last frame needs more steps. */
  get isWorking(): boolean {
    return this.frame !== null && !isSameLines(this.frame, this.shown?.frame ?? null);
  }

  /** Returns the bytes that went to the GPU. */
  draw(frame: DrawnFrame, { isAll, isCoarse, isMoving }: LineDrawTask): number {
    let bytes = 0;
    this.frame = frame;
    this.clean();
    const { drawn } = this;
    const startedAt = performance.now();
    if (!this.isWorking) {
      this.endWork();
      this.waitingSince = startedAt;
    } else if (isAll || countSegments(frame.draws) * this.segmentMs < RESTING_STEP_MS) {
      return this.drawLines(frame);
    } else {
      // Another size of the canvas needs all lines again.
      if (this.work !== null && !this.fitsTarget()) this.endWork();
      const { work } = this;
      const isFirst = isCoarse && this.shown === null;
      if (work !== null && !isMoving && !isFirst && !isSameLines(frame, work.frame) &&
        (hasSameContents(frame.views, work.frame.views) || startedAt - this.waitingSince < MAX_WAIT_MS)) this.endWork();
      // At rest, the lines that are still missing come soon.
      if (this.work === null && (isMoving || !isCoarse || this.shown === null)) bytes += this.start(frame);
      const deadline = startedAt + (isMoving ? MOVING_STEP_MS : RESTING_STEP_MS);
      while (this.work !== null && performance.now() < deadline) this.takeStep(this.work, deadline);
    }
    if (isAll || drawn === null || drawn.picture !== this.shown || drawn.frame.hoverDraws !== frame.hoverDraws || drawn.frame.background !== frame.background ||
      drawn.frame.size !== frame.size || !isSamePlace(drawn.frame.views, frame.views)) {
      bytes += this.drawCanvas(frame);
      this.drawn = { frame, picture: this.shown };
    }
    return bytes;
  }

  dispose(): void {
    const { gl } = this;
    this.endWork();
    for (const { records } of this.records.values()) records.dispose();
    this.records.clear();
    for (const picture of [this.shown, this.wide]) this.deletePicture(picture);
    this.deleteTarget();
    this.strips.dispose();
    gl.deleteVertexArray(this.vertexArray);
    gl.deleteProgram(this.program);
  }

  private clean(): void {
    for (const [points, { records }] of this.records) {
      if (!points.isReleased) continue;
      this.records.delete(points);
      if (!this.isUsed(records)) records.dispose();
    }
  }

  private isUsed(records: WebglRecords): boolean {
    return this.work?.parts.some((part) => part.records === records) === true;
  }

  private upload(points: LinePoints): { readonly bytes: number; readonly records: WebglRecords } {
    const entry = this.records.get(points);
    if (entry?.version === points.version) return { bytes: 0, records: entry.records };
    // The picture on its way still needs the points of its frame.
    const records = entry !== undefined && !this.isUsed(entry.records) ? entry.records : new WebglRecords(this.gl, 'The line points', true);
    this.records.set(points, { records, version: points.version });
    const { buffer, byteOffset } = points.getUpload();
    const words = new Uint32Array(buffer, byteOffset, points.count * LINE_POINT_WORDS);
    records.write(words);
    if (points.isFinal) points.dropCopy();
    return { bytes: words.byteLength, records };
  }

  private getParts(draws: readonly LineDraw[]): { readonly bytes: number; readonly parts: readonly Part[] } {
    let bytes = 0;
    const parts = draws.filter(({ count, scissor: { height, width } }) => count > 1 && height > 0 && width > 0).map((draw) => {
      const { hasDashes, maxWidthPx } = draw.points;
      const { bytes: sent, records } = this.upload(draw.points);
      bytes += sent;
      return { draw, look: { hasDashes, maxWidthPx }, records };
    });
    return { bytes, parts };
  }

  private start(frame: DrawnFrame): number {
    const { bytes, parts } = this.getParts(frame.draws);
    this.work = { done: 0, frame, next: 0, parts };
    this.bindTarget();
    this.clear(frame);
    return bytes;
  }

  /** Few lines need no steps, which cost more than a short picture. */
  private drawLines(frame: DrawnFrame): number {
    const { gl } = this;
    const startedAt = performance.now();
    this.endWork();
    const { bytes, parts } = this.getParts(frame.draws);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.clear(frame);
    this.prepareLines();
    for (const part of parts) this.drawSegments(part, 0, part.draw.count - 1);
    this.setShown(frame);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    const hoverBytes = this.drawHover(frame);
    this.drawn = { frame, picture: this.shown };
    this.wait();
    this.learn(startedAt, countSegments(frame.draws));
    return bytes + hoverBytes;
  }

  private clear({ background: [red, green, blue] }: DrawnFrame): void {
    const { gl } = this;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.disable(gl.SCISSOR_TEST);
    gl.depthMask(true);
    gl.clearColor(red, green, blue, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  /** Draws as many of the next lines as there is time for. */
  private takeStep(work: Work, deadline: number): void {
    const startedAt = performance.now();
    const room = Math.max(MIN_SEGMENTS, (deadline - startedAt) / this.segmentMs);
    let count = 0;
    this.bindTarget();
    this.prepareLines();
    while (count < room && work.next < work.parts.length) {
      const part = work.parts[work.next]!;
      const rest = part.draw.count - 1 - work.done;
      const size = Math.min(rest, Math.ceil(room - count));
      this.drawSegments(part, work.done, size);
      count += size + DRAW_SEGMENTS;
      work.done += size;
      if (size < rest) continue;
      work.next += 1;
      work.done = 0;
    }
    if (work.next === work.parts.length) this.finish(work);
    this.wait();
    this.learn(startedAt, count);
  }

  /** How many segments fit into the next step. */
  private learn(startedAt: number, count: number): void {
    if (count > 0) this.segmentMs = (this.segmentMs + (performance.now() - startedAt) / count) / 2;
  }

  /** The picture is ready and takes the place of the one before. */
  private finish({ frame }: Work): void {
    const { gl } = this;
    const [height, width] = [gl.drawingBufferHeight, gl.drawingBufferWidth];
    this.setShown(frame);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.target!.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.shown!.framebuffer);
    gl.disable(gl.SCISSOR_TEST);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    this.endWork();
  }

  /** Makes room for the picture of a frame, in the one that is of the least use. */
  private setShown(frame: DrawnFrame): void {
    const { gl } = this;
    const [height, width] = [gl.drawingBufferHeight, gl.drawingBufferWidth];
    const getUse = (picture: Picture | null) => picture !== null && hasSameContents(picture.frame.views, frame.views) ? getReach(picture.frame.views, frame.views) : 0;
    const best = getUse(this.shown) > getUse(this.wide) ? this.shown : this.wide;
    const free = [this.shown, this.wide];
    // One that shows no more than the new one is of no use.
    this.wide = getUse(best) > 1.01 ? best : null;
    let next: Picture | null = null;
    for (const picture of free) {
      if (picture === null || picture === this.wide) continue;
      if (next === null && picture.width === width && picture.height === height) next = picture;
      else this.deletePicture(picture);
    }
    this.shown = { ...next ?? this.createPicture(frame, width, height), frame };
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shown.texture);
    this.waitingSince = performance.now();
  }

  private endWork(): void {
    const { work } = this;
    this.work = null;
    if (work === null) return;
    const kept = new Set([...this.records.values()].map(({ records }) => records));
    for (const records of new Set(work.parts.map((part) => part.records))) if (!kept.has(records)) records.dispose();
  }

  private drawCanvas(frame: DrawnFrame): number {
    const { gl, shown, wide } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.clear(frame);
    gl.enable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vertexArray);
    const uniform = (name: string) => gl.getUniformLocation(this.program, name);
    gl.uniform1f(uniform('u_height'), gl.drawingBufferHeight);
    for (const [unit, picture] of [shown, wide].entries()) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, picture?.texture ?? null);
      gl.uniform1i(uniform(unit === 0 ? 'u_shown' : 'u_wide'), unit);
    }
    for (const view of frame.views) {
      const { area, background: own, id } = view;
      gl.scissor(area.left, gl.drawingBufferHeight - area.bottom, area.right - area.left, area.bottom - area.top);
      gl.uniform3f(uniform('u_background'), ...own);
      for (const [name, picture] of [['shown', shown], ['wide', wide]] as const) {
        const previous = picture?.frame.views.find((candidate) => candidate.id === id);
        const old = previous && canMoveTogether(view, previous) ? previous.area : undefined;
        gl.uniform4f(uniform(`u_${name}Edges`), old?.left ?? 0, old?.top ?? 0, old?.right ?? 0, old?.bottom ?? 0);
        gl.uniform4f(uniform(`u_${name}Move`), ...getMove(area, old ?? area));
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    const bytes = this.drawHover(frame);
    this.wait();
    return bytes;
  }

  private drawHover({ hoverDraws }: DrawnFrame): number {
    const { bytes, parts } = this.getParts(hoverDraws);
    this.prepareLines();
    for (const part of parts) this.drawSegments(part, 0, part.draw.count - 1);
    this.gl.bindVertexArray(null);
    return bytes;
  }

  private prepareLines(): void {
    const { gl } = this;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.enable(gl.SCISSOR_TEST);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private drawSegments({ draw, look, records }: Part, from: number, count: number): void {
    const { gl } = this;
    const { corners, uniform } = this.setUp(draw, look);
    gl.uniform1i(uniform('u_corners'), corners);
    records.bind(0);
    const setFirst = (start: number) => gl.uniform1i(uniform('u_first'), draw.first + from + start);
    if (draw.kind !== 'area') {
      this.strips.draw(count, corners, setFirst);
      return;
    }
    setFirst(0);
    gl.bindVertexArray(this.vertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, corners * count);
  }

  /** The processor has no timer, and more work than it can do would hold up the page later. */
  private wait(): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shown?.framebuffer ?? null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private fitsTarget(): boolean {
    const { gl: { drawingBufferHeight, drawingBufferWidth }, target } = this;
    return target?.height === drawingBufferHeight && target.width === drawingBufferWidth;
  }

  /** Smooth edges like those of the canvas need as many samples. */
  private bindTarget(): void {
    const { gl } = this;
    if (this.fitsTarget()) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target!.framebuffer);
      return;
    }
    const [height, width] = [gl.drawingBufferHeight, gl.drawingBufferWidth];
    this.deleteTarget();
    const [color, depth, framebuffer] = [gl.createRenderbuffer(), gl.createRenderbuffer(), gl.createFramebuffer()];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const samples = gl.getParameter(gl.SAMPLES) as number;
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    for (const [buffer, format, attachment] of [[color, gl.RGB8, gl.COLOR_ATTACHMENT0], [depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]] as const) {
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
    }
    this.target = { color, depth, framebuffer, height, width };
  }

  private deleteTarget(): void {
    const { gl, target } = this;
    if (target === null) return;
    gl.deleteFramebuffer(target.framebuffer);
    gl.deleteRenderbuffer(target.color);
    gl.deleteRenderbuffer(target.depth);
    this.target = null;
  }

  private createPicture(frame: DrawnFrame, width: number, height: number): Picture {
    const { gl } = this;
    const [framebuffer, texture] = [gl.createFramebuffer(), gl.createTexture()];
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGB8, width, height);
    for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { frame, framebuffer, height, texture, width };
  }

  private deletePicture(picture: Picture | null): void {
    if (picture === null) return;
    this.gl.deleteFramebuffer(picture.framebuffer);
    this.gl.deleteTexture(picture.texture);
  }
}

const countSegments = (draws: readonly LineDraw[]): number => draws.reduce((sum, { count }) => sum + count + DRAW_SEGMENTS, 0);

const hasSameContents = (views: readonly LineView[], others: readonly LineView[]): boolean =>
  views.length === others.length && views.every(({ contents, id }, index) => id === others[index]!.id &&
    contents.length === others[index]!.contents.length && contents.every((content, part) => content === others[index]!.contents[part]));

const AREA_KEYS = ['bottom', 'left', 'right', 'top', 'xMin', 'xScale', 'yMax', 'yScale'] as const;
const isSamePlace = (views: readonly LineView[], others: readonly LineView[]): boolean =>
  views.length === others.length && views.every(({ area, background, id, otherAreas }, index) => id === others[index]!.id &&
    AREA_KEYS.every((key) => area[key] === others[index]!.area[key]) && background.every((value, channel) => value === others[index]!.background[channel]) &&
    otherAreas.length === others[index]!.otherAreas.length && otherAreas.every((other, at) =>
      other.yMax === others[index]!.otherAreas[at]!.yMax && other.yScale === others[index]!.otherAreas[at]!.yScale));

/** A single cached texture can only follow a joint gesture. Changing one scale alone needs a new picture. */
function canMoveTogether(view: LineView, old: LineView): boolean {
  if (view.otherAreas.length !== old.otherAreas.length) return false;
  if (!view.otherAreas.length) return true;
  const move = getMove(view.area, old.area);
  return view.otherAreas.every((area, index) => {
    const own = getMove(area, old.otherAreas[index]!);
    return Math.abs(own[1] - move[1]) < 1e-6 && Math.abs(own[3] - move[3]) < 0.01;
  });
}

/** How much more data the subplots show than others, on average. */
function getReach(views: readonly LineView[], others: readonly LineView[]): number {
  const getSize = ({ area: { bottom, left, right, top, xScale, yScale } }: LineView) => (right - left) / xScale * (bottom - top) / yScale;
  return views.reduce((sum, view, index) => sum + getSize(view) / getSize(others[index]!), 0) / views.length;
}

/** Turns a pixel of an area into the one of another area with the same data, with a scale and an offset for each direction. */
function getMove(area: LineArea, old: LineArea): [scaleX: number, scaleY: number, x: number, y: number] {
  const [scaleX, scaleY] = [old.xScale / area.xScale, old.yScale / area.yScale];
  return [
    scaleX, scaleY, old.left + (area.xMin - old.xMin) * old.xScale - area.left * scaleX, old.top + (old.yMax - area.yMax) * old.yScale - area.top * scaleY,
  ];
}
