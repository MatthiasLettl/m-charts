import type { RowWork } from '../../../plot-engine/core/rowWork.js';
import { COVERAGE_GLSL } from '../../../plot-engine/core/webglCoverage.js';
import { createWebglProgram } from '../../../plot-engine/core/webglProgram.js';
import {
  createColorPacker, DEFAULT_FORM, DEFAULT_POINT_SIZE, getCommonForm, hasOwnColors, hasOwnForms, isPackedColor, packForms, ROTATION_STEPS,
} from '../pointStyles.js';
import { findNearerOrigin, getNarrowestYRanges } from '../nearOrigin.js';
import { scatterColumnOrigin } from '../transforms.js';
import type { FastScatterPlotRect } from '../transforms.js';
import type { FastScatterPointColumns, FastScatterRange, FastScatterViewport } from '../types.js';

type Color = readonly [number, number, number, number];

/** Columns that need conversion go to the GPU in parts of this many rows. */
const CHUNK_ROWS = 262_144;
const MASK_WIDTH = 4_096;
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
// See packForm.
layout(location = ${FORM}) in uint a_form;
uniform vec2 u_xRange;
uniform vec2 u_yRange;
// Bottom left corner and size of the plot in the target.
uniform vec4 u_plot;
uniform float u_padding;
// Factor and outline of the radius.
uniform vec2 u_radius;
uniform float u_alpha;
// Color of points without own colors, otherwise white.
uniform vec4 u_tint;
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
  vec4 color = a_color * u_tint;
  float alpha = u_isSelected ? u_selectedColor.a : min(color.a * u_alpha, 1.0);
  if (alpha <= 0.0) return;
  vec2 center = position * u_plot.zw;
  float angle = float((a_form >> 3u) & ${ROTATION_STEPS - 1}u) * ${(Math.PI * 2 / ROTATION_STEPS).toFixed(12)};
  v_shape = int(a_form & 7u);
  // A circle looks the same with every rotation.
  bool isTurned = v_shape != 0 && angle != 0.0;
  float reach = isTurned ? radius * ${TURNED_REACH.toFixed(6)} : radius;
  if (isCovered(center, reach)) return;
  v_turn = isTurned ? vec2(cos(angle), sin(angle)) : vec2(1.0, 0.0);
  v_color = vec4((u_isSelected ? u_selectedColor.rgb : mix(color.rgb, u_colorMix.rgb, u_colorMix.a)) * alpha, alpha);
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
  'selectedColor', 'tint', 'xRange', 'yRange',
] as const;

interface Program {
  readonly program: WebGLProgram;
  readonly uniforms: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
}

interface Column {
  buffer: WebGLBuffer;
  /** Stored values are relative to it. Unknown before the first finite value. */
  origin: number | undefined;
}

interface PlotColumn extends Column {
  /** One vertex per row. */
  readonly points: WebGLVertexArrayObject;
  /** One instance per row, created with the first large mark. */
  squares?: WebGLVertexArrayObject;
}

interface CoarseColumn {
  readonly column: Column;
  readonly origin: number;
  readonly values: ArrayLike<number>;
}

/** How points of all plots look. */
export interface ScatterPointLook {
  readonly alpha: number;
  /** Red, green and blue from 0 to 1, and their share. */
  readonly colorMix: Color;
  /** Color of points without own colors, from 0 to 1. */
  readonly defaultColor: Color;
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
  private hasOwnColor = false;
  private hasSelected = false;
  private capacity = 0;
  private colors: WebGLBuffer | null = null;
  private corners: WebGLBuffer | null = null;
  /** The form of all rows without `forms`. */
  private form = DEFAULT_FORM;
  private forms: WebGLBuffer | null = null;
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
  setColumns(columns: FastScatterPointColumns, yKeys: readonly string[]): number {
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
    return bytes + this.setStyles(columns);
  }

  /** Adds the rows from `start` on. Returns the uploaded bytes. */
  append(columns: FastScatterPointColumns, start: number, capacity: number): number {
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
    return bytes + this.setStyles(columns, from);
  }

  /** Columns whose values are too coarse for a view of `size` pixels, and the origin that they need. */
  findCoarseColumns(
    columns: FastScatterPointColumns, viewport: FastScatterViewport, plots: Iterable<{ plotId: string; yKey: string }>,
    size: { readonly height: number; readonly width: number },
  ): CoarseColumn[] {
    const coarse: CoarseColumn[] = [];
    const add = (column: Column | undefined, values: ArrayLike<number> | undefined, range: FastScatterRange, sizePx: number) => {
      const origin = findNearerOrigin(range, column?.origin ?? 0, sizePx);
      if (column !== undefined && values !== undefined && origin !== undefined) coarse.push({ column, origin, values });
    };
    add(this.x, columns.x, viewport.x, size.width);
    for (const [yKey, range] of getNarrowestYRanges(plots, viewport)) add(this.plots.get(yKey), columns.y[yKey], range, size.height);
    return coarse;
  }

  *moveOrigins(columns: readonly CoarseColumn[]): RowWork<object> {
    for (const column of columns) yield* this.moveOrigin(column);
    return columns;
  }

  /** Writes a column on the side, and draws it once it is complete. */
  private *moveOrigin({ column, origin, values }: CoarseColumn): RowWork<void> {
    const { gl } = this;
    const buffer = gl.createBuffer();
    const previous = column.buffer;
    try {
      const chunk = new Float32Array(Math.min(CHUNK_ROWS, values.length));
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, Math.max(this.capacity, values.length) * 4, gl.STATIC_DRAW);
      for (let row = 0; row < values.length; row += chunk.length) {
        const rows = Math.min(chunk.length, values.length - row);
        subtract(chunk, values, row, rows, origin);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, row * 4, chunk, 0, rows);
        yield;
      }
      column.buffer = buffer;
      column.origin = origin;
      for (const [, plot] of this.plots) this.bindPlot(plot);
    } finally {
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.deleteBuffer(column.buffer === buffer ? previous : buffer);
    }
  }

  setStyles(columns: FastScatterPointColumns, from = 0): number {
    const { gl } = this;
    const count = columns.x.length;
    let bytes = 0;
    this.hasOwnColor = columns.color !== undefined;
    if (hasOwnColors(columns)) {
      const start = this.colors === null ? 0 : from;
      this.colors ??= gl.createBuffer();
      if (isPackedColor(columns)) {
        bytes += this.write(this.colors, (columns.color as Uint8Array).subarray(start * 4, count * 4), start, count);
      } else {
        const chunk = new Uint32Array(Math.min(CHUNK_ROWS, count - start));
        bytes += this.writeChunks(this.colors, chunk, start, count, createColorPacker(columns));
      }
    } else {
      this.colors = this.deleteBuffer(this.colors);
    }
    bytes += this.setForms(columns, from);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    for (const [, plot] of this.plots) this.bindPlot(plot);
    return bytes;
  }

  private setForms(columns: FastScatterPointColumns, from: number): number {
    if (from === 0 || this.forms === null) {
      const common = hasOwnForms(columns) ? getCommonForm(columns, from) : { form: DEFAULT_FORM, size: DEFAULT_POINT_SIZE };
      if (common !== null && (from === 0 || common.form === this.form)) {
        this.forms = this.deleteBuffer(this.forms);
        this.form = common.form;
        this.maxPointSize = common.size;
        return 0;
      }
    }
    const count = columns.x.length;
    const start = this.forms === null ? 0 : from;
    this.forms ??= this.gl.createBuffer();
    if (start === 0) this.maxPointSize = 0;
    const chunk = new Uint32Array(Math.min(CHUNK_ROWS, count - start));
    return this.writeChunks(this.forms, chunk, start, count, (words, row, rows) => {
      this.maxPointSize = Math.max(this.maxPointSize, packForms(words, columns, row, rows));
    });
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

  /** Radius of a mark without an own size, in pixels of the target. */
  getUsualRadiusPx(look: ScatterPointLook): number {
    const [scale, outline] = getRadius(look, false);
    return Math.max(1, (this.forms === null ? this.maxPointSize : DEFAULT_POINT_SIZE) * scale + outline);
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
    gl.uniform4f(uniforms.tint, ...this.getTint(look));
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

  /** What the colors of the rows are multiplied with. */
  getTint({ defaultColor }: Pick<ScatterPointLook, 'defaultColor'>): Color {
    return this.hasOwnColor ? [1, 1, 1, 1] : defaultColor;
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
    for (const buffer of [this.x.buffer, this.colors, this.forms, this.corners]) gl.deleteBuffer(buffer);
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
    if (this.colors === null) gl.vertexAttrib4f(COLOR, 1, 1, 1, 1);
    if (this.forms === null) gl.vertexAttribI4ui(FORM, this.form, 0, 0, 0);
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
    if (bind(COLOR, this.colors)) gl.vertexAttribPointer(COLOR, 4, gl.UNSIGNED_BYTE, true, 0, offset);
    if (bind(FORM, this.forms)) gl.vertexAttribIPointer(FORM, 1, gl.UNSIGNED_INT, 0, offset);
  }

  private writeValues({ buffer, origin = 0 }: Column, values: ArrayLike<number>, start: number, end: number): number {
    if (origin === 0 && values instanceof Float32Array) return this.write(buffer, values.subarray(start, end), start, end);
    const chunk = new Float32Array(Math.min(CHUNK_ROWS, end - start));
    return this.writeChunks(buffer, chunk, start, end, (target, row, rows) => subtract(target, values, row, rows, origin));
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

function subtract(target: Float32Array, values: ArrayLike<number>, start: number, rows: number, origin: number): void {
  for (let index = 0; index < rows; index += 1) target[index] = values[start + index]! - origin;
}

function getRadius({ pointScale, selectedGrowth }: ScatterPointLook, isSelected: boolean): [number, number] {
  return isSelected ? [pointScale * (1 + 0.65 * selectedGrowth), 3 * selectedGrowth] : [pointScale, 0];
}
