import type { RowStyle } from '../../../client-data-view/core/rowStyles.js';
import { runNow, type RowWork } from '../../../plot-engine/core/rowWork.js';
import { writeToBuffer } from '../../../plot-engine/core/webglBuffer.js';
import { COVERAGE_GLSL } from '../../../plot-engine/core/webglCoverage.js';
import { startWebglProgram, type PendingWebglProgram } from '../../../plot-engine/core/webglProgram.js';
import {
  COLOR_COLUMNS, createColorPacker, createFormPacker, DEFAULT_FORM, FORM_COLUMNS, DEFAULT_POINT_SIZE, getColorKeys, getColorStyle, getCommonColor, getCommonForm, getFormKeys,
  getFormStyle, getLargestSize, hasColumn, hasOwnForms, hasPainting, isPackedColor, isSameColor, ROTATION_STEPS,
} from '../pointStyles.js';
import { boundScatterColumns } from '../columnCache.js';
import { OPAQUE_SUM, STRIP_CELLS, type MarkCuts } from '../markCuts.js';
import { describeColumn, findPaintColumn, getValueBytes, MAX_KEPT_BYTES, type ColumnLayer, type PaintColumn } from '../paintJob.js';
import { RampValues, writeInBlocks } from '../rampValues.js';
import { findLargestSize, planColors, planForms, type StylePlan } from '../stylePlan.js';
import { findOriginMoves, type OriginMove, type OriginUser } from '../nearOrigin.js';
import { scatterColumnOrigin } from '../transforms.js';
import type { FastScatterPlotRect } from '../transforms.js';
import type { FastScatterPointColumns, FastScatterRange, FastScatterViewport } from '../types.js';
import { WebglStylePainter, type PassingColumn } from './stylePainter.js';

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
const COLOR_VALUE = 5;
const SIZE_VALUE = 6;
const ACTIVE_UNIT = 0;
const SELECTED_UNIT = 1;
const COVERAGE_UNIT = 2;
const COLOR_CODES_UNIT = 3;
const FORM_CODES_UNIT = 4;
const CUTS_UNIT = 5;
/** A step between rows takes at most 255 bytes. */
const MAX_STRIDE_ROWS = 32;
/** Browsers build a program again for every other step, so the image has only two of them. */
const IMAGE_STRIDE_ROWS = 4;
/** Codes are in a texture, four or two in each texel. The words for them are in its first texels. */
const CODES_WIDTH = 8_192;
const PALETTE_TEXELS = 65_536;
/** Where the words of the rows come from. For codes it is how many rows share a texel, as a shift. */
const FROM_WORDS = 0;
const FROM_RAMP = 3;

export const SCATTER_MASK_GLSL = `
uniform bool u_hasActive;
uniform highp usampler2D u_active;
uniform highp usampler2D u_selected;
bool isMarked(highp usampler2D mask, int row) {
  int word = row >> 5;
  return (texelFetch(mask, ivec2(word % ${MASK_WIDTH}, word / ${MASK_WIDTH}), 0).r & (1u << uint(row & 31))) != 0u;
}
`;

/** Reads styles that follow from a code or a number of the row. */
const LOOKUP_GLSL = `
uint lookUp(highp usampler2D codes, int shift, int row) {
  int at = ${PALETTE_TEXELS} + (row >> shift);
  uint word = texelFetch(codes, ivec2(at % ${CODES_WIDTH}, at / ${CODES_WIDTH}), 0).r;
  int bits = 32 >> shift;
  int code = int((word >> uint((row & ((1 << shift) - 1)) * bits)) & ((1u << uint(bits)) - 1u));
  return texelFetch(codes, ivec2(code % ${CODES_WIDTH}, code / ${CODES_WIDTH}), 0).r;
}
bool isFinite(float value) {
  return (floatBitsToUint(value) & 0x7f800000u) != 0x7f800000u;
}
// The start of the ramp in two parts, then a factor, and whether positions end at 0 and 1.
float getPosition(float value, vec4 place) {
  float position = (value - place.x - place.y) * place.z;
  return place.w != 0.0 ? clamp(position, 0.0, 1.0) : position;
}
`;

/** \`readColor\` for programs that bind the rows with \`bindRows\`. */
export const SCATTER_COLOR_GLSL = `
layout(location = ${COLOR}) in vec4 a_color;
layout(location = ${COLOR_VALUE}) in float a_colorValue;
uniform int u_colorSource;
uniform highp usampler2D u_colorCodes;
uniform vec4 u_colorPlace;
// The first and the last color, and the one of rows without a value, from 0 to 255.
uniform vec4 u_colorEnds[3];
${LOOKUP_GLSL}
vec4 readColor(int row) {
  if (u_colorSource == ${FROM_WORDS}) return a_color;
  if (u_colorSource != ${FROM_RAMP}) {
    uint word = lookUp(u_colorCodes, u_colorSource, row);
    return vec4(uvec4(word, word >> 8, word >> 16, word >> 24) & 255u) / 255.0;
  }
  if (!isFinite(a_colorValue)) return u_colorEnds[2] / 255.0;
  float position = getPosition(a_colorValue, u_colorPlace);
  return clamp(floor(u_colorEnds[0] + (u_colorEnds[1] - u_colorEnds[0]) * position + 0.5), 0.0, 255.0) / 255.0;
}
`;

/**
 * Points need one vertex per row. Squares only draw marks that are larger than the points of a GPU.
 * For the image and the bands, see `markCuts.ts`.
 */
type MarkForm = 'BANDS' | 'IMAGE' | 'POINTS' | 'SQUARES';

const VERTEX_SHADER = `
precision highp float;
precision highp int;
layout(location = ${X}) in float a_x;
layout(location = ${Y}) in float a_y;
// See packForm.
layout(location = ${FORM}) in uint a_form;
layout(location = ${SIZE_VALUE}) in float a_sizeValue;
uniform int u_formSource;
uniform highp usampler2D u_formCodes;
uniform vec4 u_sizePlace;
// The first and the last size, the smallest and the largest.
uniform vec4 u_sizeEnds;
// The form of rows without a value.
uniform uint u_formBase;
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
uniform int u_firstRow;
uniform int u_step;
// Leaves out every so many rows after the first one, unless it is 0. Below 0, only these rows stay.
uniform int u_skippedStep;
uniform int u_skippedRow;
flat out vec4 v_color;
flat out int v_shape;
flat out vec2 v_turn;
#ifdef SQUARES
layout(location = ${CORNER}) in vec2 a_corner;
out vec2 v_local;
#else
flat out vec3 v_mark;
#endif
#if defined(BANDS) || defined(IMAGE)
uniform float u_cellPx;
// How far the marks begin from their center.
uniform float u_beginning;
#endif
#ifdef IMAGE
uniform vec2 u_imagePx;
uniform vec4 u_rungs;
#endif
#ifdef BANDS
uniform highp usampler2D u_cuts;
uniform int u_bands;
uniform int u_margin;
// Columns and rows of the table.
uniform ivec2 u_cutCells;
#endif
${SCATTER_MASK_GLSL}
${SCATTER_COLOR_GLSL}
${COVERAGE_GLSL}
void main() {
#ifdef POINTS
  int row = u_firstRow + gl_VertexID * u_step;
  gl_PointSize = 1.0;
#else
  int row = u_firstRow + gl_InstanceID * u_step;
#endif
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  if (u_skippedStep != 0 && ((row - u_skippedRow) % abs(u_skippedStep) == 0) == (u_skippedStep > 0)) return;
  if ((u_hasActive && !isMarked(u_active, row)) || (u_isSelected && !isMarked(u_selected, row))) return;
  vec2 position = (vec2(a_x, a_y) - vec2(u_xRange.x, u_yRange.x)) /
    max(vec2(u_xRange.y - u_xRange.x, u_yRange.y - u_yRange.x), vec2(1e-9));
  uint form = u_formSource == ${FROM_WORDS} ? a_form
    : u_formSource == ${FROM_RAMP} ? u_formBase : lookUp(u_formCodes, u_formSource, row);
  float size = unpackHalf2x16(form).y;
  if (u_formSource == ${FROM_RAMP} && isFinite(a_sizeValue)) {
    size = clamp(mix(u_sizeEnds.x, u_sizeEnds.y, getPosition(a_sizeValue, u_sizePlace)), u_sizeEnds.z, u_sizeEnds.w);
    // As precise as in packForm, so that marks look the same.
    size = uintBitsToFloat((floatBitsToUint(size) + 0x1000u) & 0xffffe000u);
  }
  float radius = max(size * u_radius.x + u_radius.y, 1.0);
  vec2 margin = radius / u_plot.zw;
  // Also false for values that are not finite.
  if (!(all(greaterThanEqual(position, -margin)) && all(lessThanEqual(position, 1.0 + margin)))) return;
  // The target can hold more than 1, so the opacity ends here.
  vec4 color = readColor(row) * u_tint;
  float alpha = u_isSelected ? u_selectedColor.a : min(color.a * u_alpha, 1.0);
  if (alpha <= 0.0) return;
  vec2 center = position * u_plot.zw;
  float angle = float((form >> 3u) & ${ROTATION_STEPS - 1}u) * ${(Math.PI * 2 / ROTATION_STEPS).toFixed(12)};
  v_shape = int(form & 7u);
  // A circle looks the same with every rotation.
  bool isTurned = v_shape != 0 && angle != 0.0;
  float reach = isTurned ? radius * ${TURNED_REACH.toFixed(6)} : radius;
#if defined(POINTS) || defined(SQUARES)
  if (isCovered(center, reach)) return;
#endif
  v_turn = isTurned ? vec2(cos(angle), sin(angle)) : vec2(1.0, 0.0);
  v_color = vec4((u_isSelected ? u_selectedColor.rgb : mix(color.rgb, u_colorMix.rgb, u_colorMix.a)) * alpha, alpha);
#ifndef SQUARES
  v_mark = vec3(center + u_plot.xy, radius);
#endif
#ifdef IMAGE
  // The right part of a mark is on no rung.
  vec2 low = center - reach;
  vec2 high = vec2(min(center.x + reach, center.x - u_beginning + u_rungs.w), center.y + reach);
  if (alpha < 0.02 || high.x <= low.x) return;
  v_color = vec4(alpha > 0.998 ? ${OPAQUE_SUM.toFixed(1)} : -log(1.0 - alpha));
  gl_Position = vec4(mix(low, high, vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1))) / u_imagePx * 2.0 - 1.0, 0.0, 1.0);
  return;
#endif
#ifdef BANDS
  int band = gl_VertexID / 6;
  int corner = min(gl_VertexID % 6, 3);
  // Two more vertices lead from each band to the next one.
  if (gl_VertexID % 6 == 5) {
    band += 1;
    corner = 0;
  }
  float tall = 2.0 * (reach + 1.0) / float(u_bands);
  float bottom = center.y - reach - 1.0 + float(band) * tall;
  float top = bottom + tall;
  // Marks at the same place must not hide each other.
  int column = clamp(int(floor((center.x - u_beginning + 0.01) / u_cellPx)) + u_margin, 0, u_cutCells.x - 1);
  float stripPx = u_cellPx * ${STRIP_CELLS.toFixed(1)};
  int lastStrip = min(u_cutCells.y - 1, int(floor(top / stripPx)));
  uint end = 0u;
  for (int strip = max(0, int(floor(bottom / stripPx))); strip <= lastStrip; strip += 1) {
    end = max(end, texelFetch(u_cuts, ivec2(column, strip), 0).r);
  }
  float away = max(0.0, max(bottom - center.y, center.y - top));
  float side = (v_shape == 0 ? sqrt(max(0.0, radius * radius - away * away)) : reach) + 1.0;
  float right = min(center.x + side, float(end) * u_cellPx);
  if (end == 0u || right <= center.x - side) return;
  center = vec2((corner & 1) == 0 ? center.x - side : right, corner < 2 ? bottom : top);
#endif
#ifdef SQUARES
  v_local = a_corner;
  center += mat2(v_turn.x, v_turn.y, -v_turn.y, v_turn.x) * a_corner * radius;
#endif
#ifdef POINTS
  gl_PointSize = reach * 2.0 + 2.0;
#endif
  // Points with their center outside of the view volume are not drawn at all, so it is larger than the plot.
  gl_Position = vec4((center + u_padding) / (u_plot.zw + 2.0 * u_padding) * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
precision highp float;
precision highp int;
flat in vec4 v_color;
flat in int v_shape;
flat in vec2 v_turn;
#ifdef SQUARES
in vec2 v_local;
#else
flat in vec3 v_mark;
#endif
#ifdef IMAGE
uniform float u_cellPx;
uniform float u_beginning;
uniform vec4 u_rungs;
#endif
out vec4 outColor;

// A bit for each part of the shape around this place. Every part is convex.
int getParts(vec2 local) {
  vec2 side = abs(local);
  if (v_shape == 0) return dot(local, local) <= 1.0 ? 1 : 0;
  if (v_shape == 3) {
    vec2 head = vec2(local.x, local.y - 0.22);
    return (dot(head, head) <= 0.3844 ? 1 : 0) + (local.y >= -1.0 && local.y <= -0.18 && side.x <= (local.y + 1.0) * 0.39 ? 2 : 0);
  }
  if (v_shape == 4) {
    return (local.y >= -1.0 && local.y <= 0.2 && side.x <= 0.28 ? 1 : 0) +
      (local.y >= 0.0 && local.y <= 1.0 && side.x <= (1.0 - local.y) * 0.82 ? 2 : 0);
  }
  return side.x <= 1.0 && side.y <= 1.0 && (v_shape != 2 || local.y <= 1.0 - side.x * 2.0) ? 1 : 0;
}

vec2 toLocal(vec2 offset) {
  return vec2(dot(offset, v_turn), dot(offset, vec2(-v_turn.y, v_turn.x)));
}

void main() {
#ifdef SQUARES
  if (getParts(v_local) == 0) discard;
  outColor = v_color;
#endif
#if defined(BANDS) || defined(POINTS)
  if (getParts(toLocal((gl_FragCoord.xy - v_mark.xy) / v_mark.z)) == 0) discard;
  outColor = v_color;
#endif
#ifdef IMAGE
  // The outer pixels of the cell, which are in the mark with all others if they are in the same part.
  vec2 middle = gl_FragCoord.xy * u_cellPx - v_mark.xy;
  float far = (u_cellPx - 1.0) * 0.5 + 0.01;
  int parts = getParts(toLocal((middle + vec2(-far, -far)) / v_mark.z)) & getParts(toLocal((middle + vec2(far, -far)) / v_mark.z)) &
    getParts(toLocal((middle + vec2(-far, far)) / v_mark.z)) & getParts(toLocal((middle + vec2(far, far)) / v_mark.z));
  if (parts == 0) discard;
  float distance = middle.x + u_cellPx * 0.5 + u_beginning;
  outColor = v_color * vec4(lessThanEqual(vec4(distance), u_rungs));
#endif
}
`;

const UNIFORMS = [
  'alpha', 'bands', 'beginning', 'cellPx', 'colorEnds', 'colorMix', 'colorPlace', 'colorSource', 'coveredLevelCount', 'cutCells', 'firstRow', 'formBase', 'formSource',
  'hasActive', 'imagePx', 'isSelected', 'margin', 'padding', 'plot', 'radius', 'rungs', 'selectedColor', 'sizeEnds', 'sizePlace', 'skippedRow', 'skippedStep', 'step', 'tint', 'xRange', 'yRange',
] as const;

type StyleLookup = Extract<RowStyle, { op: 'codes' | 'ramp' }>;

/** The colors or the forms of the rows on the GPU. */
interface StyleRows {
  /** Words of the rows, or the numbers of a ramp. */
  readonly buffer: WebGLBuffer | null;
  readonly codes?: WebGLTexture;
  readonly keys: readonly unknown[];
  readonly lookup?: { readonly numbers?: RampValues; readonly style: StyleLookup };
}

/** What `setStyles` changes at once when everything is on the GPU. */
interface NextStyles {
  bytes: number;
  color: Color;
  colors: StyleRows | null;
  /** The columns that rules read. */
  readonly columns: PaintColumn<WebGLBuffer>[];
  form: number;
  forms: StyleRows | null;
  maxPointSize: number;
}

interface Program {
  readonly program: WebGLProgram;
  readonly uniforms: Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
}

interface Column {
  buffer: WebGLBuffer;
  /** Stored values are relative to it. Unknown before the first finite value. */
  origin: number | undefined;
  /** What the buffer holds. */
  values?: ArrayLike<number>;
}

interface PlotColumn extends Column {
  readonly yKey: string;
  /** One vertex per row. */
  readonly points: WebGLVertexArrayObject;
  /** One instance per row, created with the first large mark. */
  squares?: WebGLVertexArrayObject;
  /** One vertex per row, for rows that are not next to each other. */
  stepped?: WebGLVertexArrayObject;
}

interface ColumnUser extends OriginUser<Column | PlotColumn> {
  /** Unset for X. */
  readonly plotId?: string;
}

type ColumnMove = OriginMove<Column | PlotColumn, ColumnUser> & { readonly values: ArrayLike<number> };

/** A plot and its Y column. */
export interface ScatterPlotColumn {
  readonly plotId: string;
  readonly yKey: string;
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
  readonly count: number;
  /** From `WebglCoverage.beginPhase`, 0 to draw all rows. */
  readonly coveredLevelCount?: number;
  /** Draws the marks into the image of `WebglMarkCuts`, or only the parts of them that can show. */
  readonly cuts?: MarkCuts & { readonly isImage: boolean };
  readonly isSelected: boolean;
  readonly plotId: string;
  /** The plot in the target, from its bottom left corner. */
  readonly rect: { readonly height: number; readonly width: number; readonly x: number; readonly y: number };
  /** See `CoveragePhase`. */
  readonly skippedStep?: number;
  readonly start: number;
  /** Draws `start`, `start + step`, and so on. */
  readonly step?: number;
  readonly xRange: FastScatterRange;
  readonly yRange: FastScatterRange;
}

export function checkYColumn(values: ArrayLike<number> | undefined, yKey: string): asserts values is ArrayLike<number> {
  if (values === undefined) throw new Error(`Fast scatter y column "${yKey}" is missing.`);
}

/** Places of a plot in an image that counts pixels from the bottom left. */
export function toGlRect({ heightCssPx, widthCssPx, xCssPx, yCssPx }: FastScatterPlotRect, targetHeight: number) {
  return { height: heightCssPx, width: widthCssPx, x: xCssPx, y: Math.max(0, targetHeight - yCssPx - heightCssPx) };
}

/**
 * The columns of the points on the GPU and how to draw them. A row takes 8 bytes,
 * and 4 bytes more each with own colors and with own sizes, shapes or rotations.
 * What all rows share takes nothing.
 */
export class ScatterWebglPoints {
  /** The largest value of the size column. */
  maxPointSize = DEFAULT_POINT_SIZE;
  hasOwnColor = false;
  private hasActive = false;
  /** Rows get their words, as tables of colors and numbers cannot take more rows. */
  private isGrowing = false;
  private hasSelected = false;
  private capacity = 0;
  /** The color of all rows without `colors`. */
  private color: Color = [1, 1, 1, 1];
  private colors: StyleRows | null = null;
  /** For the next change of a style. */
  private columns: readonly PaintColumn<WebGLBuffer>[] = [];
  private readonly maxKeptBytes: number = MAX_KEPT_BYTES;
  private corners: WebGLBuffer | null = null;
  /** The form of all rows without `forms`. */
  private form = DEFAULT_FORM;
  private forms: StyleRows | null = null;
  private readonly masks: { height: number; length: number; readonly texture: WebGLTexture }[];
  private readonly maxMarkPx: number;
  private readonly maxTexture: number;
  /** By plot. Those with the same Y column share it, unless they need different origins. */
  private readonly plots = new Map<string, PlotColumn>();
  private painter: WebglStylePainter | null = null;
  private readonly pending = new Map<MarkForm, PendingWebglProgram>();
  private readonly programs = new Map<MarkForm, Program>();
  private readonly x: Column;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly isSoftware = false) {
    this.maxMarkPx = Number((gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array)[1]);
    this.maxTexture = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    this.getProgram('POINTS');
    this.x = { buffer: gl.createBuffer(), origin: undefined };
    this.masks = [0, 1].map(() => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
      return { height: 0, length: 0, texture };
    });
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Replaces all rows. Returns the uploaded bytes. */
  setColumns(columns: FastScatterPointColumns, plots: readonly ScatterPlotColumn[]): number {
    return runNow(this.writeColumns(columns, plots)).bytes;
  }

  /** The same with pauses. Nothing can be drawn before the end, or without styles before `writeStyles`. */
  *writeColumns(columns: FastScatterPointColumns, plots: readonly ScatterPlotColumn[], hasStyles = true): RowWork<{ readonly bytes: number }> {
    this.deletePlots();
    // Only the columns of a client view never change. An application can have filled its arrays again.
    if (!boundScatterColumns.has(columns)) this.deleteStyles();
    this.capacity = 0;
    const count = columns.x.length;
    this.x.origin = scatterColumnOrigin(columns.x);
    this.x.values = columns.x;
    let bytes = yield* this.writeValues(this.x, columns.x, 0, count);
    for (const { plotId, yKey } of plots) {
      const values = columns.y[yKey];
      checkYColumn(values, yKey);
      let column = this.getPlotColumns().find((other) => other.yKey === yKey);
      if (column === undefined) {
        column = this.createPlotColumn(yKey, scatterColumnOrigin(values));
        column.values = values;
        bytes += yield* this.writeValues(column, values, 0, count);
      }
      this.plots.set(plotId, column);
    }
    if (hasStyles) bytes += (yield* this.writeStyles(columns)).bytes;
    else this.deleteStyles();
    return { bytes };
  }

  /** Names the same values in other arrays. */
  renameValues(find: <V>(values: V) => V): void {
    for (const column of [this.x, ...this.getPlotColumns()]) column.values = find(column.values);
    for (const name of ['colors', 'forms'] as const) {
      const rows = this[name];
      if (rows !== null) this[name] = { ...rows, keys: rows.keys.map(find) };
    }
  }

  /** Adds the rows from `start` on. Returns the uploaded bytes. */
  append(columns: FastScatterPointColumns, start: number, capacity: number, hasStyles = true): number {
    this.isGrowing = true;
    if (capacity > this.capacity) this.grow(start, capacity);
    const write = (column: Column, values: FastScatterPointColumns['x']) => {
      column.origin ??= scatterColumnOrigin(values.subarray(start));
      column.values = values;
      return runNow(this.writeValues(column, values, start, values.length));
    };
    if (columns.activeMask !== undefined) this.setActive(columns.activeMask, this.hasActive ? start >>> 5 : 0, capacity);
    let bytes = write(this.x, columns.x);
    for (const column of this.getPlotColumns()) bytes += write(column, columns.y[column.yKey]!);
    return bytes + (hasStyles ? this.setStyles(columns, start) : 0);
  }

  /** Makes room for more rows. The first `count` ones move within the graphics memory. */
  private grow(count: number, capacity: number): void {
    const { gl } = this;
    this.capacity = capacity;
    const enlarge = (previous: WebGLBuffer): WebGLBuffer => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.COPY_READ_BUFFER, previous);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, capacity * 4, gl.DYNAMIC_DRAW);
      gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.ARRAY_BUFFER, 0, 0, count * 4);
      gl.deleteBuffer(previous);
      return buffer;
    };
    for (const column of [this.x, ...this.getPlotColumns()]) column.buffer = enlarge(column.buffer);
    for (const name of ['colors', 'forms'] as const) {
      const rows = this[name];
      if (rows?.buffer && rows.lookup === undefined) this[name] = { ...rows, buffer: enlarge(rows.buffer) };
    }
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
  }

  /** Columns whose values are too coarse for a view of `size` pixels, and the origins that they need. */
  findOriginMoves(
    columns: FastScatterPointColumns, viewport: FastScatterViewport, size: { readonly height: number; readonly width: number },
  ): ColumnMove[] {
    const users: ColumnUser[] = [{ column: this.x, origin: this.x.origin ?? 0, range: viewport.x, sizePx: size.width }];
    for (const [plotId, column] of this.plots) {
      const range = viewport.yByPlot[plotId];
      if (range !== undefined) users.push({ column, origin: column.origin ?? 0, plotId, range, sizePx: size.height });
    }
    return findOriginMoves<Column | PlotColumn, ColumnUser>(users)
      .map((move) => ({ ...move, values: 'yKey' in move.column ? columns.y[move.column.yKey]! : columns.x }));
  }

  *moveOrigins(moves: readonly ColumnMove[]): RowWork<object> {
    for (const move of moves) yield* this.moveOrigin(move);
    return moves;
  }

  /** Writes a column on the side, and draws it once it is complete. */
  private *moveOrigin({ column, isReplaced, origin, users, values }: ColumnMove): RowWork<void> {
    const { gl } = this;
    let buffer: WebGLBuffer | null = gl.createBuffer();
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
      const next = isReplaced || !('yKey' in column) ? column : this.createPlotColumn(column.yKey, origin);
      [next.buffer, buffer] = [buffer!, next.buffer];
      next.origin = origin;
      next.values = values;
      if (next !== column) this.replacePlotColumn(users, next as PlotColumn);
      for (const plot of this.getPlotColumns()) this.bindPlot(plot);
    } finally {
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.deleteBuffer(buffer);
    }
  }

  private replacePlotColumn(users: readonly ColumnUser[], next: PlotColumn): void {
    const previous = this.getPlotColumns();
    for (const { plotId } of users) this.plots.set(plotId!, next);
    const kept = this.getPlotColumns();
    for (const column of previous) if (!kept.includes(column)) this.deletePlotColumn(column);
  }

  private getPlotColumns(): PlotColumn[] {
    return [...new Set(this.plots.values())];
  }

  setStyles(columns: FastScatterPointColumns, from = 0): number {
    return runNow(this.writeStyles(columns, from)).bytes;
  }

  /** The points keep their look until everything is on the GPU. Rows before `from` stay as they are. */
  *writeStyles(columns: FastScatterPointColumns, from = 0): RowWork<{ readonly bytes: number }> {
    const next: NextStyles = { bytes: 0, color: this.color, colors: null, columns: [], form: this.form, forms: null, maxPointSize: this.maxPointSize };
    let isDone = false;
    try {
      yield* this.writeColors(columns, from, next);
      yield* this.writeForms(columns, from, next);
      isDone = true;
    } finally {
      if (!isDone) {
        for (const name of ['colors', 'forms'] as const) this.deleteStyleRows(next[name], this[name]);
        this.deleteColumns(next.columns, this.columns);
      }
    }
    this.hasOwnColor = hasColumn(columns, 'color');
    for (const name of ['colors', 'forms'] as const) {
      this.deleteStyleRows(this[name], next[name]);
      this[name] = next[name];
    }
    let keptBytes = 0;
    const kept = next.columns.filter((column) => (keptBytes += getValueBytes(column) * columns.x.length) <= this.maxKeptBytes);
    this.deleteColumns(new Set([...this.columns, ...next.columns]), kept);
    this.columns = kept;
    const { bytes, color, form, maxPointSize } = next;
    Object.assign(this, { color, form, maxPointSize });
    for (const plot of this.getPlotColumns()) this.bindPlot(plot);
    return { bytes };
  }

  private *writeColors(columns: FastScatterPointColumns, from: number, next: NextStyles): RowWork<void> {
    const keys = getColorKeys(columns);
    const style = getColorStyle(columns);
    if (from === 0 || this.colors === null) {
      const common = style === null ? hasPainting(columns, COLOR_COLUMNS) ? null : getCommonColor(columns, from) : style.op === 'constant' ? unpackColor(style.value) : null;
      if (common !== null && (from === 0 || isSameColor(common, this.color))) {
        next.color = common;
        return;
      }
    }
    if (!this.isGrowing && style !== null && style.op !== 'constant' && (yield* this.writeLookup('colors', style, keys, next))) return;
    const count = columns.x.length;
    next.colors = this.getKnownRows('colors', keys, from);
    const plan = from === 0 && hasPainting(columns, COLOR_COLUMNS) ? planColors(columns) : null;
    if (next.colors !== null && from === 0) {
      this.keepColumns(plan, next);
      return;
    }
    if (plan !== null) {
      const buffer = yield* this.paint(plan, columns, next);
      if (buffer !== null) {
        next.colors = { buffer, keys };
        return;
      }
    }
    const start = next.colors === null ? 0 : from;
    next.colors = { buffer: next.colors?.buffer ?? this.gl.createBuffer(), keys };
    if (isPackedColor(columns)) {
      next.bytes += yield* this.writeParts(next.colors.buffer!, columns.color as Uint8Array, 4, start, count);
      return;
    }
    const chunk = new Uint32Array(Math.min(CHUNK_ROWS, count - start));
    next.bytes += yield* this.writeChunks(next.colors.buffer!, chunk, start, count, createColorPacker(columns));
  }

  private *writeForms(columns: FastScatterPointColumns, from: number, next: NextStyles): RowWork<void> {
    const keys = getFormKeys(columns);
    const style = getFormStyle(columns);
    if (from === 0 || this.forms === null) {
      const common = !hasOwnForms(columns) ? { form: DEFAULT_FORM, size: DEFAULT_POINT_SIZE }
        : style === null ? hasPainting(columns, FORM_COLUMNS) ? null : getCommonForm(columns, from)
          : style.op === 'constant' ? { form: style.value, size: getLargestSize(style) } : null;
      if (common !== null && (from === 0 || common.form === this.form)) {
        next.form = common.form;
        next.maxPointSize = common.size;
        return;
      }
    }
    if (!this.isGrowing && style !== null && style.op !== 'constant' && (yield* this.writeLookup('forms', style, keys, next))) {
      next.maxPointSize = getLargestSize(style);
      return;
    }
    const count = columns.x.length;
    next.forms = this.getKnownRows('forms', keys, from);
    const plan = from === 0 && hasPainting(columns, FORM_COLUMNS) ? planForms(columns) : null;
    if (next.forms !== null && from === 0) {
      this.keepColumns(plan, next);
      return;
    }
    if (plan !== null) {
      const buffer = yield* this.paint(plan, columns, next);
      if (buffer !== null) {
        next.forms = { buffer, keys };
        next.maxPointSize = yield* findLargestSize(plan, count);
        return;
      }
    }
    const start = next.forms === null ? 0 : from;
    next.forms = { buffer: next.forms?.buffer ?? this.gl.createBuffer(), keys };
    if (start === 0) next.maxPointSize = 0;
    const chunk = new Uint32Array(Math.min(CHUNK_ROWS, count - start));
    const pack = createFormPacker(columns);
    next.bytes += yield* this.writeChunks(next.forms.buffer!, chunk, start, count, (words, row, rows) => {
      next.maxPointSize = Math.max(next.maxPointSize, pack(words, row, rows));
    });
  }

  /** The words of all rows, worked out on the GPU. Null when only the page can do it, or does it faster. */
  private *paint(plan: StylePlan, columns: FastScatterPointColumns, next: NextStyles): RowWork<WebGLBuffer | null> {
    if (this.isSoftware) return null;
    this.painter ??= new WebglStylePainter(this.gl);
    const count = columns.x.length;
    const painted = yield* this.painter.paint(plan, count, this.capacity, (layer) => this.getColumn(layer, count, next));
    next.bytes += painted?.bytes ?? 0;
    return painted?.buffer ?? null;
  }

  /** Words that stay will need their columns when their rules change. */
  private keepColumns(plan: StylePlan | null, next: NextStyles): void {
    for (const layer of plan?.layers ?? []) {
      const column = layer.op === 'constant' ? undefined : findPaintColumn(this.columns, layer);
      if (column !== undefined && !next.columns.includes(column)) next.columns.push(column);
    }
  }

  /** A column of a rule, which is on the GPU already unless its values are new. */
  private *getColumn(layer: ColumnLayer, rowCount: number, next: NextStyles): RowWork<PaintColumn<WebGLBuffer>> {
    const { values } = layer;
    const known = findPaintColumn([...next.columns, ...this.columns], layer);
    if (known !== undefined) {
      if (!next.columns.includes(known)) next.columns.push(known);
      return known;
    }
    const shared = values instanceof Float32Array && this.findColumn(values);
    if (shared) return { buffer: shared.buffer, values };
    const { numbers, wordCount, write } = describeColumn(layer, rowCount);
    const column = { buffer: this.gl.createBuffer(), numbers, values };
    const words = new Uint32Array(Math.min(CHUNK_ROWS, wordCount));
    const writeWords = (first: number, count: number) =>
      this.writeChunks(column.buffer, words, 0, count, (target, word, length) => { write(target, first + word, length); }, count);
    // It would not stay anyway, see `writeStyles`.
    if ([...next.columns, column].reduce((bytes, kept) => bytes + getValueBytes(kept) * rowCount, 0) > this.maxKeptBytes) {
      const perWord = 4 / getValueBytes(column);
      const passing: PassingColumn = { ...column, write: (start, count) => writeWords(start / perWord, Math.ceil(count / perWord)) };
      return passing;
    }
    next.columns.push(column);
    next.bytes += yield* writeWords(0, wordCount);
    return column;
  }

  /** X or Y, when the GPU has it as it is. */
  private findColumn(values: Float32Array): Column | undefined {
    return [this.x, ...this.getPlotColumns()].find(({ origin = 0, values: known }) => known === values && origin === 0);
  }

  private deleteColumns(columns: Iterable<PaintColumn<WebGLBuffer>>, kept: readonly PaintColumn<WebGLBuffer>[]): void {
    for (const column of columns) if (!kept.includes(column)) this.gl.deleteBuffer(column.buffer);
  }

  /** The words that are on the GPU, if they stay the same up to `from`, or for all rows without it. */
  private getKnownRows(name: 'colors' | 'forms', keys: readonly unknown[], from: number): StyleRows | null {
    const known = this[name];
    return known !== null && known.lookup === undefined && (from > 0 || known.keys.every((key, index) => key === keys[index]))
      ? known : null;
  }

  /** Puts the codes or numbers of the rows on the GPU, unless they are there. False when they do not fit into a texture. */
  private *writeLookup(name: 'colors' | 'forms', style: StyleLookup, keys: readonly unknown[], next: NextStyles): RowWork<boolean> {
    const { gl } = this;
    const known = this[name];
    const isKnown = known?.lookup?.style.op === style.op && known.lookup.style.values === style.values;
    if (style.op === 'ramp') {
      if (isKnown && known.lookup!.numbers!.isPreciseFor(style.ramp)) {
        next[name] = { ...known, keys, lookup: { ...known.lookup, style } };
        return true;
      }
      const numbers = new RampValues(style.values, style.ramp);
      const rows = next[name] = { buffer: gl.createBuffer(), keys, lookup: { numbers, style } };
      const count = style.values.length;
      const column = numbers.isDirect && style.values instanceof Float32Array && this.findColumn(style.values);
      if (column) {
        gl.bindBuffer(gl.COPY_READ_BUFFER, column.buffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, rows.buffer);
        gl.bufferData(gl.ARRAY_BUFFER, count * 4, gl.STATIC_DRAW);
        gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.ARRAY_BUFFER, 0, 0, count * 4);
        gl.bindBuffer(gl.COPY_READ_BUFFER, null);
        return true;
      }
      next.bytes += yield* this.writeChunks(rows.buffer, new Uint32Array(Math.min(CHUNK_ROWS, count)), 0, count,
        writeInBlocks(count, (words, row, length) => { numbers.write(words, row, length); }));
      return true;
    }
    const { palette, values } = style;
    const perTexel = 4 / values.BYTES_PER_ELEMENT;
    const height = Math.ceil((PALETTE_TEXELS + Math.ceil(values.length / perTexel)) / CODES_WIDTH);
    if (height > this.maxTexture || CODES_WIDTH > this.maxTexture) return false;
    const codes = isKnown ? known.codes! : gl.createTexture();
    next[name] = { buffer: null, codes, keys, lookup: { style } };
    if (!isKnown) {
      gl.bindTexture(gl.TEXTURE_2D, codes);
      for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, CODES_WIDTH, height);
      gl.bindTexture(gl.TEXTURE_2D, null);
      const lines = CHUNK_ROWS / CODES_WIDTH;
      const words = new Uint32Array(CHUNK_ROWS);
      const bytes = new Uint8Array(words.buffer);
      for (let line = PALETTE_TEXELS / CODES_WIDTH; line < height; line += lines) {
        const first = (line * CODES_WIDTH - PALETTE_TEXELS) * perTexel;
        const part = values.subarray(first, first + CHUNK_ROWS * perTexel);
        bytes.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
        this.writeCodes(codes, line, Math.min(lines, height - line), words);
        next.bytes += part.byteLength;
        yield;
      }
    }
    const words = new Uint32Array(PALETTE_TEXELS);
    words.set(palette);
    this.writeCodes(codes, 0, Math.ceil(palette.length / CODES_WIDTH), words);
    next.bytes += palette.byteLength;
    return true;
  }

  private writeCodes(codes: WebGLTexture, firstLine: number, lines: number, words: Uint32Array): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, codes);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, firstLine, CODES_WIDTH, lines, gl.RED_INTEGER, gl.UNSIGNED_INT, words);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private deleteStyles(): void {
    for (const rows of [this.colors, this.forms]) this.deleteStyleRows(rows);
    this.colors = this.forms = null;
    this.deleteColumns(this.columns, []);
    this.columns = [];
  }

  /** Deletes what `kept` does not use. */
  private deleteStyleRows(rows: StyleRows | null, kept: StyleRows | null = null): void {
    if (rows === null) return;
    if (rows.buffer !== kept?.buffer) this.gl.deleteBuffer(rows.buffer);
    if (rows.codes !== kept?.codes) this.gl.deleteTexture(rows.codes ?? null);
  }

  /** One bit per row, or undefined when all rows are visible. The words before `from` are there already. */
  setActive(words: Uint32Array | undefined, from = 0, capacity = 0): void {
    this.hasActive = words !== undefined;
    if (words !== undefined) this.writeMask(ACTIVE_UNIT, words, from, capacity);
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

  /** The same without the corners of turned marks. */
  getLargestMarkPx(look: ScatterPointLook): number {
    return Math.max(1, this.maxPointSize * getRadius(look, false)[0]);
  }

  /** Radius of a mark without an own size, in pixels of the target. */
  getUsualRadiusPx(look: ScatterPointLook): number {
    const [scale, outline] = getRadius(look, false);
    return Math.max(1, (this.forms === null ? this.maxPointSize : DEFAULT_POINT_SIZE) * scale + outline);
  }

  /** Draws rows into the bound framebuffer. The caller sets the scissor box to the plot. */
  draw(
    { count, coveredLevelCount = 0, cuts, isSelected, plotId, rect, skippedStep = 0, start, step = 1, xRange, yRange }: ScatterPointRows, look: ScatterPointLook,
  ): void {
    const { gl } = this;
    const plot = this.plots.get(plotId);
    if (plot === undefined || count <= 0) return;
    const maxRadius = this.getMaxRadiusPx(look, isSelected);
    const form: MarkForm = cuts ? cuts.isImage ? 'IMAGE' : 'BANDS' : maxRadius * 2 + 2 <= this.maxMarkPx ? 'POINTS' : 'SQUARES';
    const isPoint = form === 'POINTS';
    const { program, uniforms } = this.getProgram(form);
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
    this.setColorSource((name) => uniforms[name]);
    this.setFormSource(uniforms);
    this.setConstants();
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, cuts?.isImage ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    if (cuts) this.setCuts(uniforms, cuts);
    // Rows next to each other need no other vertex array.
    const isPlain = isPoint && step === 1;
    const stride = cuts?.isImage ? step < IMAGE_STRIDE_ROWS ? 1 : IMAGE_STRIDE_ROWS : Math.min(step, MAX_STRIDE_ROWS);
    const readCount = (count - 1) * (step / stride) + 1;
    gl.uniform1i(uniforms.firstRow, isPlain ? 0 : start);
    gl.uniform1i(uniforms.step, stride);
    gl.uniform1i(uniforms.skippedRow, start);
    gl.uniform1i(uniforms.skippedStep, step > stride ? -step : skippedStep);
    if (isPlain) {
      gl.bindVertexArray(plot.points);
      gl.drawArrays(gl.POINTS, start, count);
    } else if (isPoint) {
      gl.bindVertexArray(plot.stepped ??= gl.createVertexArray());
      this.bindColumns(plot.buffer, start, stride);
      gl.drawArrays(gl.POINTS, 0, readCount);
    } else {
      this.bindSquares(plot.squares ??= gl.createVertexArray(), plot, start, stride);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, form === 'BANDS' ? cuts!.bands * 6 - 2 : 4, readCount);
    }
  }

  private setCuts(uniforms: Program['uniforms'], { bands, cellPx, columns, isImage, margin, radiusPx, rows, rungsPx }: MarkCuts & { readonly isImage: boolean }): void {
    const { gl } = this;
    gl.uniform1f(uniforms.cellPx, cellPx);
    gl.uniform1f(uniforms.beginning, radiusPx);
    if (isImage) {
      gl.uniform4f(uniforms.rungs, ...rungsPx);
      gl.uniform2f(uniforms.imagePx, columns * cellPx, rows * cellPx);
      gl.viewport(0, 0, columns, rows);
    } else {
      gl.uniform1i(uniforms.bands, bands);
      gl.uniform1i(uniforms.margin, margin);
      gl.uniform2i(uniforms.cutCells, columns + margin, Math.ceil(rows / STRIP_CELLS));
    }
  }

  /** Whether all rows have the same color, so that their order does not change the image. */
  get hasOneColor(): boolean {
    return this.colors === null;
  }

  /** The color of all rows, or null when each of them has its own. */
  get commonColor(): Color | null {
    return this.colors === null ? this.color : null;
  }

  /** Texture unit of the covered pixels for `WebglCoverage.beginPhase`. */
  get coverageUnit(): number {
    return COVERAGE_UNIT;
  }

  /** Texture unit of the table for `WebglMarkCuts`. */
  get cutsUnit(): number {
    return CUTS_UNIT;
  }

  /** What the colors of the rows are multiplied with. */
  getTint({ defaultColor }: Pick<ScatterPointLook, 'defaultColor'>): Color {
    return this.hasOwnColor ? [1, 1, 1, 1] : defaultColor;
  }

  /** Binds the columns with one vertex per row, for other programs that use `SCATTER_MASK_GLSL` and `SCATTER_COLOR_GLSL`. */
  bindRows(plotId: string, locate: (name: string) => WebGLUniformLocation | null) {
    const plot = this.plots.get(plotId)!;
    this.bindMasks();
    this.gl.uniform1i(locate('colorCodes'), COLOR_CODES_UNIT);
    this.setColorSource(locate);
    this.setConstants();
    this.gl.bindVertexArray(plot.points);
    return { hasActive: this.hasActive, hasSelected: this.hasSelected, xOrigin: this.x.origin ?? 0, yOrigin: plot.origin ?? 0 };
  }

  dispose(): void {
    const { gl } = this;
    this.deletePlots();
    for (const buffer of [this.x.buffer, this.corners]) gl.deleteBuffer(buffer);
    this.deleteStyles();
    this.painter?.dispose();
    for (const { texture } of this.masks) gl.deleteTexture(texture);
    for (const { program } of this.programs.values()) gl.deleteProgram(program);
    for (const program of this.pending.values()) program.dispose();
  }

  /** Also binds the codes of the styles. */
  private bindMasks(): void {
    const { gl } = this;
    for (const [unit, texture] of [
      [ACTIVE_UNIT, this.masks[ACTIVE_UNIT]!.texture], [SELECTED_UNIT, this.masks[SELECTED_UNIT]!.texture],
      [COLOR_CODES_UNIT, this.colors?.codes ?? null], [FORM_CODES_UNIT, this.forms?.codes ?? null],
    ] as const) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
    gl.activeTexture(gl.TEXTURE0);
  }

  private setColorSource(locate: (name: 'colorEnds' | 'colorPlace' | 'colorSource') => WebGLUniformLocation | null): void {
    const { gl } = this;
    const lookup = this.colors?.lookup;
    gl.uniform1i(locate('colorSource'), getSource(lookup?.style));
    if (lookup?.style.op !== 'ramp' || !('colors' in lookup.style.ramp.to)) return;
    const { base, ramp, ramp: { to: { colors } } } = lookup.style as typeof lookup.style & { ramp: { to: { colors: readonly number[] } } };
    gl.uniform4f(locate('colorPlace'), ...lookup.numbers!.getPlace(ramp));
    gl.uniform4fv(locate('colorEnds'), [...colors, base].flatMap((word) => unpackColor(word).map((part) => Math.round(part * 255))));
  }

  private setFormSource(uniforms: Program['uniforms']): void {
    const { gl } = this;
    const lookup = this.forms?.lookup;
    gl.uniform1i(uniforms.formSource, getSource(lookup?.style));
    if (lookup?.style.op !== 'ramp' || !('numbers' in lookup.style.ramp.to)) return;
    const { base, ramp, ramp: { to } } = lookup.style;
    gl.uniform1ui(uniforms.formBase, base);
    gl.uniform4f(uniforms.sizePlace, ...lookup.numbers!.getPlace(ramp));
    if ('numbers' in to) gl.uniform4f(uniforms.sizeEnds, ...to.numbers, to.min, Math.min(to.max, 3e38));
  }

  /** Columns that are missing have the same value for all rows. It belongs to the context, not to a vertex array. */
  private setConstants(): void {
    const { gl } = this;
    // Without a buffer, only this tells whether the column has integers, and painted styles leave some in every column.
    if (this.colors === null || this.colors.lookup !== undefined) gl.vertexAttrib4f(COLOR, ...this.color);
    if (this.forms === null || this.forms.lookup !== undefined) gl.vertexAttribI4ui(FORM, this.form, 0, 0, 0);
  }

  /** Builds the programs for `cuts` beside the page. True once both are there. */
  prepareCuts(): boolean {
    const forms = (['BANDS', 'IMAGE'] as const).filter((form) => !this.programs.has(form)).map((form) => this.startProgram(form));
    return forms.every((program) => program.isReady());
  }

  private startProgram(form: MarkForm): PendingWebglProgram {
    let program = this.pending.get(form);
    if (program === undefined) {
      const head = `#version 300 es\n#define ${form}\n`;
      this.pending.set(form, program = startWebglProgram(this.gl, head + VERTEX_SHADER, head + FRAGMENT_SHADER));
    }
    return program;
  }

  private getProgram(form: MarkForm): Program {
    const { gl } = this;
    const known = this.programs.get(form);
    if (known !== undefined) return known;
    const program = this.startProgram(form).finish();
    this.pending.delete(form);
    gl.useProgram(program);
    for (const [name, unit] of [
      ['active', ACTIVE_UNIT], ['selected', SELECTED_UNIT], ['coveredLevels', COVERAGE_UNIT], ['colorCodes', COLOR_CODES_UNIT],
      ['cuts', CUTS_UNIT], ['formCodes', FORM_CODES_UNIT],
    ] as const) {
      gl.uniform1i(gl.getUniformLocation(program, `u_${name}`), unit);
    }
    const created = {
      program,
      uniforms: Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(program, `u_${name}`)])) as Program['uniforms'],
    };
    this.programs.set(form, created);
    return created;
  }

  private createPlotColumn(yKey: string, origin: number | undefined): PlotColumn {
    const { gl } = this;
    return { buffer: gl.createBuffer(), origin, points: gl.createVertexArray(), yKey };
  }

  private bindPlot({ buffer, points }: PlotColumn): void {
    const { gl } = this;
    gl.bindVertexArray(points);
    this.bindColumns(buffer, 0, 1);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  private bindSquares(vertexArray: WebGLVertexArrayObject, { buffer }: PlotColumn, firstRow: number, step: number): void {
    const { gl } = this;
    gl.bindVertexArray(vertexArray);
    this.bindColumns(buffer, firstRow, step);
    for (const location of [X, Y, COLOR, FORM, COLOR_VALUE, SIZE_VALUE]) gl.vertexAttribDivisor(location, 1);
    if (this.corners === null) {
      this.corners = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.enableVertexAttribArray(CORNER);
    gl.vertexAttribPointer(CORNER, 2, gl.FLOAT, false, 0, 0);
  }

  private bindColumns(y: WebGLBuffer, firstRow: number, step: number): void {
    const { gl } = this;
    const offset = firstRow * 4;
    const stride = step * 4;
    const bind = (location: number, buffer: WebGLBuffer | null) => {
      if (buffer === null) {
        gl.disableVertexAttribArray(location);
        return false;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(location);
      return true;
    };
    if (bind(X, this.x.buffer)) gl.vertexAttribPointer(X, 1, gl.FLOAT, false, stride, offset);
    if (bind(Y, y)) gl.vertexAttribPointer(Y, 1, gl.FLOAT, false, stride, offset);
    const [colors, forms] = [this.colors, this.forms];
    if (bind(COLOR, colors?.lookup ? null : colors?.buffer ?? null)) gl.vertexAttribPointer(COLOR, 4, gl.UNSIGNED_BYTE, true, stride, offset);
    if (bind(FORM, forms?.lookup ? null : forms?.buffer ?? null)) gl.vertexAttribIPointer(FORM, 1, gl.UNSIGNED_INT, stride, offset);
    if (bind(COLOR_VALUE, colors?.lookup ? colors.buffer : null)) gl.vertexAttribPointer(COLOR_VALUE, 1, gl.FLOAT, false, stride, offset);
    if (bind(SIZE_VALUE, forms?.lookup ? forms.buffer : null)) gl.vertexAttribPointer(SIZE_VALUE, 1, gl.FLOAT, false, stride, offset);
  }

  private *writeValues({ buffer, origin = 0 }: Column, values: ArrayLike<number>, start: number, end: number): RowWork<number> {
    if (origin === 0 && values instanceof Float32Array) return yield* this.writeParts(buffer, values, 1, start, end);
    const chunk = new Float32Array(Math.min(CHUNK_ROWS, end - start));
    return yield* this.writeChunks(buffer, chunk, start, end, (target, row, rows) => {
      if (origin === 0 && ArrayBuffer.isView(values)) target.set((values as Float32Array).subarray(row, row + rows));
      else subtract(target, values, row, rows, origin);
    });
  }

  /** Values as they are, four bytes per row. */
  private *writeParts(buffer: WebGLBuffer, values: Float32Array | Uint8Array, perRow: number, start: number, end: number): RowWork<number> {
    const { gl } = this;
    const byteLength = this.allocate(buffer, start, end);
    for (let row = start; row < end; row += CHUNK_ROWS) {
      const rows = Math.min(CHUNK_ROWS, end - row);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      writeToBuffer(gl, byteLength, row * 4, values, row * perRow, rows * perRow);
      yield;
    }
    return Math.max(0, end - start) * 4;
  }

  /** Keeps the rows before `start`, if there are any. Returns the bytes of the buffer. */
  private allocate(buffer: WebGLBuffer, start: number, end: number, capacity = this.capacity): number {
    const { gl } = this;
    const byteLength = Math.max(capacity, end) * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    if (start === 0) gl.bufferData(gl.ARRAY_BUFFER, byteLength, capacity > end ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return byteLength;
  }

  private *writeChunks<T extends Float32Array | Uint32Array>(
    buffer: WebGLBuffer, chunk: T, start: number, end: number, fill: (target: T, row: number, rows: number) => void,
    capacity = this.capacity,
  ): RowWork<number> {
    const { gl } = this;
    const byteLength = this.allocate(buffer, start, end, capacity);
    for (let row = start; row < end; row += chunk.length) {
      const rows = Math.min(chunk.length, end - row);
      fill(chunk, row, rows);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      writeToBuffer(gl, byteLength, row * 4, chunk, 0, rows);
      yield;
    }
    return Math.max(0, end - start) * 4;
  }

  /** `capacity` makes room for more rows. */
  private writeMask(unit: number, words: Uint32Array, from = 0, capacity = 0): void {
    const { gl } = this;
    const mask = this.masks[unit]!;
    // Rows behind the end of a mask are not marked, whatever another one left there.
    if (words.length < mask.length) {
      const rows = new Uint32Array(mask.length);
      rows.set(words);
      mask.length = 0;
      this.writeMask(unit, rows, from, capacity);
      mask.length = words.length;
      return;
    }
    mask.length = words.length;
    const height = Math.max(1, Math.ceil(words.length / MASK_WIDTH), Math.ceil(capacity / 32 / MASK_WIDTH));
    const firstRow = mask.height < height ? 0 : Math.floor(from / MASK_WIDTH);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, mask.texture);
    if (mask.height < height) {
      mask.height = height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, MASK_WIDTH, height, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, null);
    }
    const fullRows = Math.floor(words.length / MASK_WIDTH);
    const rest = words.length % MASK_WIDTH;
    if (fullRows > firstRow) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, firstRow, MASK_WIDTH, fullRows - firstRow, gl.RED_INTEGER, gl.UNSIGNED_INT, words, firstRow * MASK_WIDTH);
    }
    if (rest > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, fullRows, rest, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, words, fullRows * MASK_WIDTH);
    gl.activeTexture(gl.TEXTURE0);
  }

  private deletePlots(): void {
    for (const column of this.getPlotColumns()) this.deletePlotColumn(column);
    this.plots.clear();
  }

  private deletePlotColumn({ buffer, points, squares, stepped }: PlotColumn): void {
    const { gl } = this;
    gl.deleteBuffer(buffer);
    for (const vertexArray of [points, squares, stepped]) gl.deleteVertexArray(vertexArray ?? null);
  }
}

function unpackColor(word: number): Color {
  return [0, 8, 16, 24].map((shift) => (word >>> shift & 255) / 255) as unknown as Color;
}

/** See `FROM_WORDS`. */
function getSource(style: StyleLookup | undefined): number {
  if (style === undefined) return FROM_WORDS;
  return style.op === 'ramp' ? FROM_RAMP : 3 - style.values.BYTES_PER_ELEMENT;
}

function subtract(target: Float32Array, values: ArrayLike<number>, start: number, rows: number, origin: number): void {
  for (let index = 0; index < rows; index += 1) target[index] = values[start + index]! - origin;
}

function getRadius({ pointScale, selectedGrowth }: ScatterPointLook, isSelected: boolean): [number, number] {
  return isSelected ? [pointScale * (1 + 0.65 * selectedGrowth), 3 * selectedGrowth] : [pointScale, 0];
}
