import { COVERAGE_GLSL } from '../../../plot-engine/core/webglCoverage.js';
import { createWebglProgram } from '../../../plot-engine/core/webglProgram.js';
import { scatterColumnOrigin } from '../transforms.js';
import type { FastScatterPlotRect } from '../transforms.js';
import type { FastScatterPointColumns, FastScatterRange } from '../types.js';

type Color = readonly [number, number, number, number];

/** Columns that need conversion go to the GPU in parts of this many rows. */
const CHUNK_ROWS = 262_144;
const DEFAULT_POINT_SIZE = 4;
const MASK_WIDTH = 4_096;
const MAX_HALF_FLOAT = 65_504;
const ROTATION_STEPS = 8_192;
/** Corners of a turned square. */
const TURNED_REACH = Math.SQRT2 + 1e-3;

const X = 0;
const Y = 1;
const COLOR = 2;
const FORM = 3;
const CORNER = 4;
const ACTIVE_UNIT = 0;
const SELECTED_UNIT = 1;
const COVERAGE_UNIT = 2;

export const SCATTER_MASK_GLSL = `
uniform bool u_hasActive;
uniform highp usampler2D u_active;
uniform highp usampler2D u_selected;
bool isMarked(highp usampler2D mask, int row) {
  int word = row >> 5;
  return (texelFetch(mask, ivec2(word % ${MASK_WIDTH}, word / ${MASK_WIDTH}), 0).r & (1u << uint(row & 31))) != 0u;
}
`;

// Points need one vertex per row. Squares only draw marks that are larger than the points of a GPU.
const VERTEX_SHADER = `
precision highp float;
precision highp int;
layout(location = ${X}) in float a_x;
layout(location = ${Y}) in float a_y;
layout(location = ${COLOR}) in vec4 a_color;
// Three bits of shape and 13 bits of rotation, then the size as half float.
layout(location = ${FORM}) in uint a_form;
uniform vec2 u_xRange;
uniform vec2 u_yRange;
// Bottom left corner and size of the plot in the target.
uniform vec4 u_plot;
uniform float u_padding;
// Factor and outline of the radius.
uniform vec2 u_radius;
uniform float u_alpha;
uniform vec4 u_colorMix;
uniform vec4 u_selectedColor;
uniform bool u_isSelected;
flat out vec4 v_color;
flat out int v_shape;
flat out vec2 v_turn;
#ifdef SQUARES
layout(location = ${CORNER}) in vec2 a_corner;
uniform int u_firstRow;
out vec2 v_local;
#else
flat out vec3 v_mark;
#endif
${SCATTER_MASK_GLSL}
${COVERAGE_GLSL}
void main() {
#ifdef SQUARES
  int row = u_firstRow + gl_InstanceID;
#else
  int row = gl_VertexID;
  gl_PointSize = 1.0;
#endif
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  if ((u_hasActive && !isMarked(u_active, row)) || (u_isSelected && !isMarked(u_selected, row))) return;
  vec2 position = (vec2(a_x, a_y) - vec2(u_xRange.x, u_yRange.x)) /
    max(vec2(u_xRange.y - u_xRange.x, u_yRange.y - u_yRange.x), vec2(0.000000001));
  float radius = max(unpackHalf2x16(a_form).y * u_radius.x + u_radius.y, 1.0);
  vec2 margin = radius / u_plot.zw;
  // Also false for values that are not finite.
  if (!(all(greaterThanEqual(position, -margin)) && all(lessThanEqual(position, 1.0 + margin)))) return;
  // The target can hold more than 1, so the opacity ends here.
  float alpha = u_isSelected ? u_selectedColor.a : min(a_color.a * u_alpha, 1.0);
  if (alpha <= 0.0) return;
  vec2 center = position * u_plot.zw;
  float angle = float((a_form >> 3u) & ${ROTATION_STEPS - 1}u) * ${(Math.PI * 2 / ROTATION_STEPS).toFixed(12)};
  v_shape = int(a_form & 7u);
  // A circle looks the same with every rotation.
  bool isTurned = v_shape != 0 && angle != 0.0;
  float reach = isTurned ? radius * ${TURNED_REACH.toFixed(6)} : radius;
  if (isCovered(center, reach)) return;
  v_turn = isTurned ? vec2(cos(angle), sin(angle)) : vec2(1.0, 0.0);
  v_color = vec4((u_isSelected ? u_selectedColor.rgb : mix(a_color.rgb, u_colorMix.rgb, u_colorMix.a)) * alpha, alpha);
#ifdef SQUARES
  v_local = a_corner;
  center += mat2(v_turn.x, v_turn.y, -v_turn.y, v_turn.x) * a_corner * radius;
#else
  v_mark = vec3(center + u_plot.xy, radius);
  gl_PointSize = reach * 2.0 + 2.0;
#endif
  // Points with their center outside of the view volume are not drawn at all, so it is larger than the plot.
  gl_Position = vec4((center + u_padding) / (u_plot.zw + 2.0 * u_padding) * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;
flat in vec4 v_color;
flat in int v_shape;
flat in vec2 v_turn;
#ifdef SQUARES
in vec2 v_local;
#else
flat in vec3 v_mark;
#endif
out vec4 outColor;
void main() {
#ifdef SQUARES
  vec2 local = v_local;
#else
  vec2 offset = (gl_FragCoord.xy - v_mark.xy) / v_mark.z;
  vec2 local = vec2(dot(offset, v_turn), dot(offset, vec2(-v_turn.y, v_turn.x)));
#endif
  bool visible = all(lessThanEqual(abs(local), vec2(1.0)));
  if (v_shape == 0) {
    visible = dot(local, local) <= 1.0;
  } else if (v_shape == 2) {
    visible = visible && local.y <= 1.0 - abs(local.x) * 2.0;
  } else if (v_shape == 3) {
    vec2 head = vec2(local.x, local.y - 0.22);
    visible = dot(head, head) <= 0.3844 ||
      (local.y >= -1.0 && local.y <= -0.18 && abs(local.x) <= (local.y + 1.0) * 0.39);
  } else if (v_shape == 4) {
    visible = (local.y >= -1.0 && local.y <= 0.2 && abs(local.x) <= 0.28) ||
      (local.y >= 0.0 && local.y <= 1.0 && abs(local.x) <= (1.0 - local.y) * 0.82);
  }
  if (!visible) discard;
  outColor = v_color;
}
`;

const UNIFORMS = [
  'alpha', 'colorMix', 'coveredLevelCount', 'firstRow', 'hasActive', 'isSelected', 'padding', 'plot', 'radius',
  'selectedColor', 'xRange', 'yRange',
] as const;

interface Program {
  readonly program: WebGLProgram;
  readonly uniforms: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
}

interface Column {
  readonly buffer: WebGLBuffer;
  /** Stored values are relative to it. Unknown before the first finite value. */
  origin: number | undefined;
}

interface PlotColumn extends Column {
  /** One vertex per row. */
  readonly points: WebGLVertexArrayObject;
  /** One instance per row, created with the first large mark. */
  squares?: WebGLVertexArrayObject;
}

/** How points of all plots look. */
export interface ScatterPointLook {
  readonly alpha: number;
  /** Red, green and blue from 0 to 1, and their share. */
  readonly colorMix: Color;
  /** Pixels per unit of the size column. */
  readonly pointScale: number;
  readonly selectedColor: Color;
  /** 0 to 1. Lets marks of selected points grow. */
  readonly selectedGrowth: number;
}

export interface ScatterPointRows {
  /** From `WebglCoverage.beginPhase`, 0 to draw all rows. */
  readonly coveredLevelCount?: number;
  readonly end: number;
  readonly isSelected: boolean;
  /** The plot in the target, from its bottom left corner. */
  readonly rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number };
  readonly start: number;
  readonly xRange: FastScatterRange;
  readonly yKey: string;
  readonly yRange: FastScatterRange;
}

/** Places of a plot in an image that counts pixels from the bottom left. */
export function toGlRect({ heightCssPx, widthCssPx, xCssPx, yCssPx }: FastScatterPlotRect, targetHeight: number) {
  return { height: heightCssPx, width: widthCssPx, x: xCssPx, y: Math.max(0, targetHeight - yCssPx - heightCssPx) };
}

/**
 * The columns of the points on the GPU and how to draw them. A row takes 8 bytes,
 * and 4 bytes more each with own colors and with own sizes, shapes or rotations.
 */
export class ScatterWebglPoints {
  /** The largest value of the size column. */
  maxPointSize = DEFAULT_POINT_SIZE;
  private hasActive = false;
  private hasSelected = false;
  private capacity = 0;
  private color: WebGLBuffer | null = null;
  private corners: WebGLBuffer | null = null;
  private defaultColor: Color = [0, 0, 0, 255];
  private form: WebGLBuffer | null = null;
  private readonly masks: { height: number; readonly texture: WebGLTexture }[];
  private readonly maxMarkPx: number;
  private readonly plots = new Map<string, PlotColumn>();
  private readonly points: Program;
  private squares: Program | null = null;
  private readonly x: Column;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.maxMarkPx = Number((gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1]);
    this.points = this.createProgram(false);
    this.x = { buffer: gl.createBuffer(), origin: undefined };
    this.masks = [0, 1].map(() => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
      return { height: 0, texture };
    });
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Replaces all rows. Returns the uploaded bytes. */
  setColumns(columns: FastScatterPointColumns, yKeys: readonly string[], defaultColor: Color): number {
    this.deletePlots();
    this.capacity = 0;
    const count = columns.x.length;
    this.x.origin = scatterColumnOrigin(columns.x);
    let bytes = this.writeValues(this.x, columns.x, 0, count);
    for (const yKey of new Set(yKeys)) {
      const values = columns.y[yKey];
      if (values === undefined) throw new Error(`Fast scatter y column "${yKey}" is missing.`);
      const column = this.createPlotColumn(scatterColumnOrigin(values));
      this.plots.set(yKey, column);
      bytes += this.writeValues(column, values, 0, count);
    }
    return bytes + this.setStyles(columns, defaultColor);
  }

  /** Adds the rows from `start` on. Returns the uploaded bytes. */
  append(columns: FastScatterPointColumns, start: number, capacity: number, defaultColor: Color): number {
    const isGrown = capacity > this.capacity;
    this.capacity = Math.max(capacity, this.capacity);
    // A larger buffer has to be filled again.
    const from = isGrown ? 0 : start;
    const write = (column: Column, values: FastScatterPointColumns['x']) => {
      column.origin ??= scatterColumnOrigin(values.subarray(start));
      return this.writeValues(column, values, from, values.length);
    };
    let bytes = write(this.x, columns.x);
    for (const [yKey, column] of this.plots) bytes += write(column, columns.y[yKey]!);
    return bytes + this.setStyles(columns, defaultColor, from);
  }

  setStyles(columns: FastScatterPointColumns, defaultColor: Color, from = 0): number {
    const { color, colorFormat, opacity, rotation, shape, size } = columns;
    const { gl } = this;
    const count = columns.x.length;
    let bytes = 0;
    this.defaultColor = defaultColor;
    const hasColor = color !== undefined || opacity !== undefined;
    if (hasColor) {
      const isNew = this.color === null;
      this.color ??= gl.createBuffer();
      const start = isNew ? 0 : from;
      if (color instanceof Uint8Array && opacity === undefined && (colorFormat === undefined || colorFormat === 'rgba8')) {
        bytes += this.write(this.color, color.subarray(start * 4, count * 4), start, count);
      } else {
        const chunk = new Uint32Array(Math.min(CHUNK_ROWS, count - start));
        const pack = createColorPacker(columns, defaultColor);
        bytes += this.writeChunks(this.color, chunk, start, count, pack);
      }
    } else {
      this.color = this.deleteBuffer(this.color);
    }
    if (rotation !== undefined || shape !== undefined || size !== undefined) {
      const isNew = this.form === null;
      this.form ??= gl.createBuffer();
      const start = isNew ? 0 : from;
      if (start === 0) this.maxPointSize = size === undefined ? DEFAULT_POINT_SIZE : 0;
      const chunk = new Uint32Array(Math.min(CHUNK_ROWS, count - start));
      bytes += this.writeChunks(this.form, chunk, start, count, (words, row, rows) => {
        this.maxPointSize = Math.max(this.maxPointSize, packForms(words, columns, row, rows));
      });
    } else {
      this.form = this.deleteBuffer(this.form);
      this.maxPointSize = DEFAULT_POINT_SIZE;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (const [, plot] of this.plots) this.bindPlot(plot);
    return bytes;
  }

  /** One bit per row, or undefined when all rows are visible. */
  setActive(words: Uint32Array | undefined): void {
    this.hasActive = words !== undefined;
    if (words !== undefined) this.writeMask(ACTIVE_UNIT, words);
  }

  setSelected(words: Uint32Array | undefined): void {
    this.hasSelected = words !== undefined;
    if (words !== undefined) this.writeMask(SELECTED_UNIT, words);
  }

  /** Radius of the largest mark, in pixels of the target. */
  getMaxRadiusPx(look: ScatterPointLook, isSelected: boolean): number {
    const [scale, outline] = getRadius(look, isSelected);
    return Math.max(1, this.maxPointSize * scale + outline) * TURNED_REACH;
  }

  /** Draws rows into the bound framebuffer. The caller sets the scissor box to the plot. */
  draw(
    { coveredLevelCount = 0, end, isSelected, rect, start, xRange, yKey, yRange }: ScatterPointRows, look: ScatterPointLook,
  ): void {
    const { gl } = this;
    const plot = this.plots.get(yKey);
    if (plot === undefined || end <= start) return;
    const maxRadius = this.getMaxRadiusPx(look, isSelected);
    const isPoint = maxRadius * 2 + 2 <= this.maxMarkPx;
    const { program, uniforms } = isPoint ? this.points : this.squares ??= this.createProgram(true);
    const padding = Math.ceil(maxRadius) + 1;
    const { origin: xOrigin = 0 } = this.x;
    const { origin: yOrigin = 0 } = plot;
    gl.useProgram(program);
    gl.viewport(rect.x - padding, rect.y - padding, rect.width + 2 * padding, rect.height + 2 * padding);
    gl.uniform1f(uniforms.padding, padding);
    gl.uniform4f(uniforms.plot, rect.x, rect.y, rect.width, rect.height);
    gl.uniform2f(uniforms.xRange, xRange.min - xOrigin, xRange.max - xOrigin);
    gl.uniform2f(uniforms.yRange, yRange.min - yOrigin, yRange.max - yOrigin);
    gl.uniform2f(uniforms.radius, ...getRadius(look, isSelected));
    gl.uniform1f(uniforms.alpha, look.alpha);
    gl.uniform4f(uniforms.colorMix, ...look.colorMix);
    gl.uniform4f(uniforms.selectedColor, ...look.selectedColor);
    gl.uniform1i(uniforms.isSelected, isSelected ? 1 : 0);
    gl.uniform1i(uniforms.hasActive, this.hasActive ? 1 : 0);
    gl.uniform1i(uniforms.coveredLevelCount, coveredLevelCount);
    this.bindMasks();
    this.setConstants();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (isPoint) {
      gl.bindVertexArray(plot.points);
      gl.drawArrays(gl.POINTS, start, end - start);
      return;
    }
    gl.uniform1i(uniforms.firstRow, start);
    this.bindSquares(plot.squares ??= gl.createVertexArray(), plot, start);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, end - start);
  }

  /** Texture unit of the covered pixels for `WebglCoverage.beginPhase`. */
  get coverageUnit(): number {
    return COVERAGE_UNIT;
  }

  /** Binds the columns with one vertex per row, for other programs that use `SCATTER_MASK_GLSL`. */
  bindRows(yKey: string) {
    const plot = this.plots.get(yKey)!;
    this.bindMasks();
    this.setConstants();
    this.gl.bindVertexArray(plot.points);
    return { hasActive: this.hasActive, hasSelected: this.hasSelected, xOrigin: this.x.origin ?? 0, yOrigin: plot.origin ?? 0 };
  }

  dispose(): void {
    const { gl } = this;
    this.deletePlots();
    for (const buffer of [this.x.buffer, this.color, this.form, this.corners]) gl.deleteBuffer(buffer);
    for (const { texture } of this.masks) gl.deleteTexture(texture);
    gl.deleteProgram(this.points.program);
    gl.deleteProgram(this.squares?.program ?? null);
  }

  private bindMasks(): void {
    const { gl } = this;
    this.masks.forEach(({ texture }, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    });
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Columns that are missing have the same value for all rows. It belongs to the context, not to a vertex array. */
  private setConstants(): void {
    const { gl } = this;
    if (this.color === null) gl.vertexAttrib4f(COLOR, ...(this.defaultColor.map((value) => value / 255) as [number, number, number, number]));
    if (this.form === null) gl.vertexAttribI4ui(FORM, packForm(0, 0, DEFAULT_POINT_SIZE), 0, 0, 0);
  }

  private createProgram(hasSquares: boolean): Program {
    const { gl } = this;
    const head = `#version 300 es\n${hasSquares ? '#define SQUARES\n' : ''}`;
    const program = createWebglProgram(gl, head + VERTEX_SHADER, head + FRAGMENT_SHADER);
    gl.useProgram(program);
    for (const [name, unit] of [['active', ACTIVE_UNIT], ['selected', SELECTED_UNIT], ['coveredLevels', COVERAGE_UNIT]] as const) {
      gl.uniform1i(gl.getUniformLocation(program, `u_${name}`), unit);
    }
    return {
      program,
      uniforms: Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(program, `u_${name}`)])) as Program['uniforms'],
    };
  }

  private createPlotColumn(origin: number | undefined): PlotColumn {
    const { gl } = this;
    return { buffer: gl.createBuffer(), origin, points: gl.createVertexArray() };
  }

  private bindPlot({ buffer, points }: PlotColumn): void {
    const { gl } = this;
    gl.bindVertexArray(points);
    this.bindColumns(buffer, 0);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private bindSquares(vertexArray: WebGLVertexArrayObject, { buffer }: PlotColumn, firstRow: number): void {
    const { gl } = this;
    gl.bindVertexArray(vertexArray);
    this.bindColumns(buffer, firstRow);
    for (const location of [X, Y, COLOR, FORM]) gl.vertexAttribDivisor(location, 1);
    if (this.corners === null) {
      this.corners = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(CORNER);
    gl.vertexAttribPointer(CORNER, 2, gl.FLOAT, false, 0, 0);
  }

  private bindColumns(y: WebGLBuffer, firstRow: number): void {
    const { gl } = this;
    const offset = firstRow * 4;
    const bind = (location: number, buffer: WebGLBuffer | null) => {
      if (buffer === null) {
        gl.disableVertexAttribArray(location);
        return false;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(location);
      return true;
    };
    if (bind(X, this.x.buffer)) gl.vertexAttribPointer(X, 1, gl.FLOAT, false, 0, offset);
    if (bind(Y, y)) gl.vertexAttribPointer(Y, 1, gl.FLOAT, false, 0, offset);
    if (bind(COLOR, this.color)) gl.vertexAttribPointer(COLOR, 4, gl.UNSIGNED_BYTE, true, 0, offset);
    if (bind(FORM, this.form)) gl.vertexAttribIPointer(FORM, 1, gl.UNSIGNED_INT, 0, offset);
  }

  private writeValues({ buffer, origin = 0 }: Column, values: ArrayLike<number>, start: number, end: number): number {
    if (origin === 0 && values instanceof Float32Array) return this.write(buffer, values.subarray(start, end), start, end);
    const chunk = new Float32Array(Math.min(CHUNK_ROWS, end - start));
    return this.writeChunks(buffer, chunk, start, end, (target, row, rows) => {
      for (let index = 0; index < rows; index += 1) target[index] = values[row + index]! - origin;
    });
  }

  /** Every column has four bytes per row. */
  private write(buffer: WebGLBuffer, values: Float32Array | Uint8Array, start: number, end: number): number {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (start === 0 && this.capacity <= end) {
      gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
    } else {
      if (start === 0) gl.bufferData(gl.ARRAY_BUFFER, this.capacity * 4, gl.DYNAMIC_DRAW);
      gl.bufferSubData(gl.ARRAY_BUFFER, start * 4, values);
    }
    return values.byteLength;
  }

  private writeChunks<T extends Float32Array | Uint32Array>(
    buffer: WebGLBuffer, chunk: T, start: number, end: number, fill: (target: T, row: number, rows: number) => void,
  ): number {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (start === 0) {
      const isGrowing = this.capacity > end;
      gl.bufferData(gl.ARRAY_BUFFER, Math.max(this.capacity, end) * 4, isGrowing ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    }
    for (let row = start; row < end; row += chunk.length) {
      const rows = Math.min(chunk.length, end - row);
      fill(chunk, row, rows);
      gl.bufferSubData(gl.ARRAY_BUFFER, row * 4, chunk, 0, rows);
    }
    return Math.max(0, end - start) * 4;
  }

  private writeMask(unit: number, words: Uint32Array): void {
    const { gl } = this;
    const mask = this.masks[unit]!;
    const height = Math.max(1, Math.ceil(words.length / MASK_WIDTH));
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, mask.texture);
    if (mask.height < height) {
      mask.height = height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, MASK_WIDTH, height, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, null);
    }
    const fullRows = Math.floor(words.length / MASK_WIDTH);
    const rest = words.length % MASK_WIDTH;
    if (fullRows > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MASK_WIDTH, fullRows, gl.RED_INTEGER, gl.UNSIGNED_INT, words, 0);
    if (rest > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, fullRows, rest, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, words, fullRows * MASK_WIDTH);
    gl.activeTexture(gl.TEXTURE0);
  }

  private deleteBuffer(buffer: WebGLBuffer | null): null {
    this.gl.deleteBuffer(buffer);
    return null;
  }

  private deletePlots(): void {
    const { gl } = this;
    for (const [, { buffer, points, squares }] of this.plots) {
      gl.deleteBuffer(buffer);
      gl.deleteVertexArray(points);
      gl.deleteVertexArray(squares ?? null);
    }
    this.plots.clear();
  }
}

function getRadius({ pointScale, selectedGrowth }: ScatterPointLook, isSelected: boolean): [number, number] {
  return isSelected ? [pointScale * (1 + 0.65 * selectedGrowth), 3 * selectedGrowth] : [pointScale, 0];
}

const FLOAT = new Float32Array(1);
const FLOAT_BITS = new Uint32Array(FLOAT.buffer);

/** Packs a mark. Sizes keep 11 significant bits and rotations about 0.04 degrees. */
export function packForm(shape: number, rotation: number, size: number): number {
  // Moves the exponent to the one of a half float, whose bits then follow from the rounded upper bits.
  FLOAT[0] = (size > 0 ? Math.min(MAX_HALF_FLOAT, size) : 0) * 2 ** -112;
  const half = (FLOAT_BITS[0]! + 0x1000) >>> 13;
  const turn = Math.round(rotation * (ROTATION_STEPS / (Math.PI * 2))) & (ROTATION_STEPS - 1);
  return ((half << 16) | (turn << 3) | (shape & 7)) >>> 0;
}

/** Returns the largest size. */
function packForms(words: Uint32Array, { rotation, shape, size }: FastScatterPointColumns, start: number, count: number): number {
  let max = size === undefined ? DEFAULT_POINT_SIZE : 0;
  for (let index = 0; index < count; index += 1) {
    const row = start + index;
    const value = size === undefined ? DEFAULT_POINT_SIZE : size[row]!;
    if (value > max) max = value;
    words[index] = packForm(shape === undefined ? 0 : shape[row]!, rotation === undefined ? 0 : rotation[row]!, value);
  }
  return max;
}

/** Fills words whose bytes are red, green, blue and alpha. The opacity is part of alpha. */
function createColorPacker(
  { color, colorFormat, opacity }: FastScatterPointColumns, defaultColor: Color,
): (words: Uint32Array, start: number, count: number) => void {
  if (color instanceof Uint8Array && colorFormat !== undefined && colorFormat !== 'rgba8') {
    throw new Error('Fast scatter Uint8 color columns must use rgba8 format.');
  }
  if (color instanceof Uint32Array && colorFormat !== 'rgba32') {
    throw new Error('Fast scatter Uint32 color columns must use rgba32 format.');
  }
  return (words, start, count) => {
    const bytes = new Uint8Array(words.buffer, words.byteOffset, count * 4);
    if (color === undefined) {
      for (let offset = 0; offset < bytes.length; offset += 1) bytes[offset] = defaultColor[offset & 3]!;
    } else if (color instanceof Uint8Array) {
      bytes.set(color.subarray(start * 4, (start + count) * 4));
    } else {
      for (let index = 0; index < count; index += 1) {
        const packed = color[start + index] ?? 0x000000ff;
        bytes[index * 4] = packed >>> 24;
        bytes[index * 4 + 1] = packed >>> 16;
        bytes[index * 4 + 2] = packed >>> 8;
        bytes[index * 4 + 3] = packed;
      }
    }
    if (opacity === undefined) return;
    for (let index = 0; index < count; index += 1) {
      const value = opacity[start + index]!;
      bytes[index * 4 + 3] = Math.round(bytes[index * 4 + 3]! * (value > 0 ? Math.min(1, value) : 0));
    }
  };
}
