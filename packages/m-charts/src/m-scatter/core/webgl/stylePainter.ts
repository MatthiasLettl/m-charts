import type { RowWork } from '../../../plot-engine/core/rowWork.js';
import { createWebglProgram } from '../../../plot-engine/core/webglProgram.js';
import {
  BYTES, canPaint, CODES, COLOR_RAMP, CONSTANT, createPaintJob, findPaintColumn, getValueBytes, JOINED, LAYER_WORDS, MARKED, MAX_PAINT_COLUMNS,
  MAX_PAINT_LAYERS, NUMBER_RAMP,
  type ColumnLayer, type PaintColumn,
} from '../paintJob.js';
import { ROTATION_STEPS } from '../pointStyles.js';
import { findPlannedRows, type StyleLayer, type StylePlan } from '../stylePlan.js';

const TEXTURE_WIDTH = 4_096;
/** Between two parts the page can draw. */
const PART_ROWS = 2 ** 23;

/** Does the same as `PAINT_WGSL` of the WebGPU renderer, with one vertex per row and no picture. */
const VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;
${Array.from({ length: MAX_PAINT_COLUMNS }, (_, index) => `layout(location = ${index}) in uint a_column${index};`).join('\n')}
// The palettes, then the rows of the rules.
uniform highp usampler2D u_words;
uniform int u_firstRow;
uniform int u_markStart;
uniform int u_layerCount;
uniform bool u_isColor;
uniform uvec3 u_bases;
// See PaintJob.
uniform uvec4 u_layers[${MAX_PAINT_LAYERS * LAYER_WORDS / 4}];
flat out uint v_word;

uint readWord(int at) {
  return texelFetch(u_words, ivec2(at % ${TEXTURE_WIDTH}, at / ${TEXTURE_WIDTH}), 0).r;
}

uint readColumn(uint column) {
${Array.from({ length: MAX_PAINT_COLUMNS - 1 }, (_, index) => `  if (column == ${index}u) return a_column${index};`).join('\n')}
  return a_column${MAX_PAINT_COLUMNS - 1};
}

bool isFinite(uint bits) {
  return (bits & 0x7f800000u) != 0x7f800000u;
}

uint swapBytes(uint color) {
  return (color >> 24) | ((color >> 8) & 0xff00u) | ((color << 8) & 0xff0000u) | (color << 24);
}

// Red comes first in the result.
uint fade(uint rgba, uint opacity) {
  uint color = swapBytes(rgba);
  // The product of an 8-bit and a 24-bit number fits into 32 bits, so nothing is lost before it is rounded.
  uint exponent = (opacity >> 23) & 0xffu;
  uint alpha = color >> 24;
  if (opacity >= 0x80000000u || opacity > 0x7f800000u) alpha = 0u;
  else if (exponent < 127u) {
    uint steps = 149u - exponent;
    alpha = steps < 32u ? (((alpha * ((opacity & 0x7fffffu) | 0x800000u)) >> steps) + 1u) >> 1 : 0u;
  }
  return (color & 0xffffffu) | (alpha << 24);
}

uint packForm(uint shape, uint rotation, uint size) {
  uint halfSize = size > 0x7f800000u ? 0u : size < 0x38800000u ? uint(floor(uintBitsToFloat(size) * 16777216.0 + 0.5))
    : ((min(size, 0x477fe000u) + 0x1000u) >> 13) - 0x1c000u;
  float turn = isFinite(rotation) ? floor(uintBitsToFloat(rotation) * ${ROTATION_STEPS / (Math.PI * 2)} + 0.5) : 0.0;
  return (halfSize << 16) | ((uint(int(turn)) & ${ROTATION_STEPS - 1}u) << 3) | (uint(uintBitsToFloat(shape)) & 7u);
}

vec4 toParts(uint color) {
  return vec4((uvec4(color) >> uvec4(24, 16, 8, 0)) & 255u);
}

void main() {
  uvec3 style = u_bases;
  int row = u_firstRow + gl_VertexID;
  for (int index = 0; index < u_layerCount; index += 1) {
    uvec4 how = u_layers[index * 4];
    uvec4 what = u_layers[index * 4 + 1];
    if (what.x == ${MARKED}u && ((readWord(u_markStart + int(what.y) + (row >> 5)) >> uint(row & 31)) & 1u) == 0u) continue;
    uint value = what.z;
    if (how.x != ${CONSTANT}u) {
      value = readColumn(how.z);
      if (how.x == ${CODES}u) value = readWord(int(what.z + value));
      else if (how.x == ${BYTES}u) value = swapBytes(value);
      else if (how.x >= ${NUMBER_RAMP}u) {
        if (how.w == 0u && !isFinite(value)) continue;
        vec4 place = uintBitsToFloat(u_layers[index * 4 + 2]);
        uvec4 ends = u_layers[index * 4 + 3];
        float number = how.w == 0u ? uintBitsToFloat(value) : float(value);
        float position = (number - place.x - place.y) * place.z;
        if (what.x == ${JOINED}u && position <= 0.0) continue;
        if (place.w != 0.0) position = clamp(position, 0.0, 1.0);
        if (how.x == ${COLOR_RAMP}u) {
          vec4 first = toParts(ends.x);
          uvec4 color = uvec4(clamp(floor(first + (toParts(ends.y) - first) * position + 0.5), 0.0, 255.0));
          value = (color.x << 24) | (color.y << 16) | (color.z << 8) | color.w;
        } else {
          vec4 numbers = uintBitsToFloat(ends);
          float result = clamp(numbers.x + (numbers.y - numbers.x) * position, numbers.z, numbers.w);
          value = floatBitsToUint(what.w == 0u ? result : floor(result + 0.5));
        }
      }
    }
    if (how.y == 0u) style.x = value;
    else if (how.y == 1u) style.y = value;
    else style.z = value;
  }
  v_word = u_isColor ? fade(style.x, style.y) : packForm(style.x, style.y, style.z);
}
`;

const FRAGMENT_SHADER = `#version 300 es
void main() {}
`;

/** A column whose buffer has room for one part of the rows. */
export interface PassingColumn extends PaintColumn<WebGLBuffer> {
  /** Puts the values of these rows at the start of the buffer. */
  readonly write: (start: number, count: number) => RowWork<number>;
}

const isPassing = (column: PaintColumn<WebGLBuffer>): column is PassingColumn => 'write' in column;

/** Works out the words of all rows on the GPU. */
export class WebglStylePainter {
  private readonly maxTexture: number;
  private readonly program: WebGLProgram;
  private readonly rows: WebGLVertexArrayObject;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.maxTexture = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    this.program = createWebglProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER, ['v_word']);
    this.rows = gl.createVertexArray();
  }

  /**
   * Writes four bytes per row into a new buffer with room for `capacity` rows. `getColumn`
   * uploads a column that is not there yet, or gives one that passes by. Null when only the page can work them out.
   */
  *paint(
    plan: StylePlan, rowCount: number, capacity: number, getColumn: (layer: ColumnLayer) => RowWork<PaintColumn<WebGLBuffer>>,
  ): RowWork<{ readonly buffer: WebGLBuffer; readonly bytes: number } | null> {
    if (!canPaint(plan)) return null;
    const marks = yield* findPlannedRows(plan, rowCount);
    if (marks === null) return null;
    const { gl, program, rows } = this;
    const words = gl.createTexture();
    const buffer = gl.createBuffer();
    const columns = new Map<StyleLayer, PaintColumn<WebGLBuffer>>();
    const passing: PassingColumn[] = [];
    let isDone = false;
    try {
      for (const layer of plan.layers) {
        if (layer.op === 'constant') continue;
        const column = findPaintColumn(passing, layer) ?? (yield* getColumn(layer));
        columns.set(layer, column);
        if (isPassing(column) && !passing.includes(column)) passing.push(column);
      }
      const job = createPaintJob(plan, columns, Math.ceil(rowCount / 32));
      if (job === null) return null;
      const markStart = Math.ceil(job.palettes.length / TEXTURE_WIDTH) * TEXTURE_WIDTH;
      const height = Math.max(1, Math.ceil((markStart + marks.length) / TEXTURE_WIDTH));
      if (height > this.maxTexture) return null;
      let bytes = job.palettes.byteLength + marks.byteLength;
      gl.bindTexture(gl.TEXTURE_2D, words);
      for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32UI, TEXTURE_WIDTH, height);
      this.writeLines(0, job.palettes);
      this.writeLines(markStart / TEXTURE_WIDTH, marks);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, Math.max(capacity, rowCount) * 4, capacity > rowCount ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      for (let start = 0; start < rowCount; start += PART_ROWS) {
        const count = Math.min(PART_ROWS, rowCount - start);
        for (const column of passing) bytes += yield* column.write(start, count);
        gl.useProgram(program);
        const locate = (name: string) => gl.getUniformLocation(program, `u_${name}`);
        gl.uniform1i(locate('words'), 0);
        gl.uniform1i(locate('firstRow'), start);
        gl.uniform1i(locate('markStart'), markStart);
        gl.uniform1i(locate('layerCount'), plan.layers.length);
        gl.uniform1i(locate('isColor'), Number(plan.isColor));
        gl.uniform3ui(locate('bases'), plan.bases[0]!, plan.bases[1]!, plan.bases[2] ?? 0);
        gl.uniform4uiv(locate('layers'), job.layers);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, words);
        gl.bindVertexArray(rows);
        for (let index = 0; index < MAX_PAINT_COLUMNS; index += 1) {
          const column = job.columns[index];
          if (column === undefined) {
            gl.disableVertexAttribArray(index);
            gl.vertexAttribI4ui(index, 0, 0, 0, 0);
            continue;
          }
          const size = getValueBytes(column);
          gl.bindBuffer(gl.ARRAY_BUFFER, column.buffer);
          gl.enableVertexAttribArray(index);
          gl.vertexAttribIPointer(index, 1, size === 4 ? gl.UNSIGNED_INT : size === 2 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_BYTE, 0,
            isPassing(column) ? 0 : start * size);
        }
        // No other target may hold the buffer meanwhile.
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        gl.enable(gl.RASTERIZER_DISCARD);
        gl.bindBufferRange(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffer, start * 4, count * 4);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, count);
        gl.endTransformFeedback();
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
        gl.disable(gl.RASTERIZER_DISCARD);
        gl.bindVertexArray(null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        yield;
      }
      isDone = true;
      return { buffer, bytes };
    } finally {
      gl.deleteTexture(words);
      for (const column of passing) gl.deleteBuffer(column.buffer);
      if (!isDone) gl.deleteBuffer(buffer);
    }
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
    this.gl.deleteVertexArray(this.rows);
  }

  private writeLines(first: number, words: Uint32Array): void {
    const { gl } = this;
    const lines = Math.floor(words.length / TEXTURE_WIDTH);
    const rest = words.length % TEXTURE_WIDTH;
    if (lines > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, first, TEXTURE_WIDTH, lines, gl.RED_INTEGER, gl.UNSIGNED_INT, words, 0);
    if (rest > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, first + lines, rest, 1, gl.RED_INTEGER, gl.UNSIGNED_INT, words, lines * TEXTURE_WIDTH);
  }
}
