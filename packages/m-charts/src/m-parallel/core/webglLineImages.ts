import { readWebglGpuInfo } from '../../plot-engine/core/gpuInfo.js';
import { createLineCounter, hasRowKernels, MIN_KERNEL_ROWS, type LineCounter } from '../../plot-engine/core/rowKernels.js';
import { QUAD_CORNER_GLSL, READ_RECORD_GLSL, WebglRecords } from '../../plot-engine/core/webglRecords.js';
import { AsideLineCounts, cpuCountMs, CpuLineCount, gatherLines, type AsideCounts, type LineCountRequest, type LineRows } from './lineCounting.js';
import { KeptLineCounts } from './keptLineCounts.js';
import type { LineBackend, LineCountTask, LinePicture, LineTable, LineView } from './lineField.js';
import { LINE_LAYERS } from './lineField.js';
import {
  LINE_BLOCK_1,
  LINE_BLOCK_2,
  LINE_COUNT_LIMIT,
  LINE_EDGE_LINES,
  lineCrowd,
  lineSumScale,
  type LineComposite,
} from './lineDrawing.js';
import { createLinePainter, STROKE_NUMBERS, type LinePainter, type PaintTable } from './linePainter.js';
import { LINE_TABLE_EXTRA, lineTableSize, writeEntryRows, type AxisSteps, type LineRange } from './lineTables.js';

export interface WebglLineTable extends LineTable {
  readonly channels: 1 | 4;
  /** What an opaque line adds to its cell, less for a line that stands for others too. */
  readonly unit: number;
  /** Cells that are drawn as lines, and whether the table holds others. */
  readonly heavy: Uint32Array;
  readonly light: boolean;
  /** The sums of its cells, or just their numbers where the CPU draws. */
  readonly sums: WebGLTexture | Uint32Array;
}

export interface WebglLineImage {
  readonly channels: 1 | 4;
  coarse: number;
  readonly framebuffer: WebGLFramebuffer;
  readonly height: number;
  /** Stored value of one line. */
  scale: number;
  readonly texture: WebGLTexture;
  readonly width: number;
}

/** Pixels of lines from which starting a kernel for them pays off. */
const MIN_PAINTED_PIXELS = 2 ** 16;
/** Screens show a frame every 17 ms or sooner. */
const LATE_FRAME_MS = 25;

const FULLSCREEN_VERTEX = `#version 300 es
void main() {
  gl_Position = vec4(float((gl_VertexID << 1) & 2) * 2.0 - 1.0, float(gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0);
}
`;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
out vec4 outColor;
`;

/** Lines per cell of the picture grid: four lookups in the summed-area table. */
const CELLS_FRAGMENT = `${HEADER}
uniform usampler2D u_table;
uniform usampler2D u_edges;
uniform float u_slope;
uniform float u_scale;
void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  int left = int(texelFetch(u_edges, ivec2(cell.x, 0), 0).r);
  int right = int(texelFetch(u_edges, ivec2(cell.x + 1, 0), 0).r);
  int bottom = int(texelFetch(u_edges, ivec2(cell.y, 1), 0).r);
  int top = int(texelFetch(u_edges, ivec2(cell.y + 1, 1), 0).r);
  outColor = vec4(0.0);
  if (left == right || bottom == top) return;
  uvec4 sum = texelFetch(u_table, ivec2(right, top), 0) - texelFetch(u_table, ivec2(left, top), 0) -
    texelFetch(u_table, ivec2(right, bottom), 0) + texelFetch(u_table, ivec2(left, bottom), 0);
  // A steep line covers several rows of pixels per column.
  outColor = vec4(sum) * u_scale * max(1.0, abs(float(cell.x - cell.y)) * u_slope);
}
`;

const FIRST_SUMS_FRAGMENT = `${HEADER}
uniform sampler2D u_source;
uniform int u_size;
uniform bool u_swap;
uniform int u_fine;
const int L = ${LINE_BLOCK_1};
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  int block = pixel.x / (L + 1);
  float slope = float(pixel.x - block * (L + 1)) / float(L);
  float unit = 1.0 / float(u_fine);
  float start = float(pixel.y) * unit - float(L / 2);
  vec4 sum = vec4(0.0);
  for (int i = 0; i < L; i++) {
    int along = block * L + i;
    float low = start - slope * (float(i) + 0.5 - float(L / 2));
    int cross = int(ceil(low - 0.5));
    if (along >= u_size || cross < 0 || cross >= u_size || float(cross) + 0.5 >= low + unit) continue;
    sum += texelFetch(u_source, u_swap ? ivec2(along, cross) : ivec2(cross, along), 0);
  }
  outColor = sum;
}
`;

const SECOND_SUMS_FRAGMENT = `${HEADER}
uniform sampler2D u_source;
uniform int u_size;
uniform int u_fine;
const int K = ${LINE_BLOCK_1};
const int L = ${LINE_BLOCK_2};
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  int block = pixel.x / (L + 1);
  float slope = float(pixel.x - block * (L + 1)) / float(L);
  int start = pixel.y - (L / 2) * u_fine + (K / 2) * u_fine;
  int column = int(slope * float(K) + 0.5);
  int blocks = (u_size + K - 1) / K;
  int height = (u_size + K) * u_fine;
  vec4 sum = vec4(0.0);
  for (int i = 0; i < L / K; i++) {
    int along = block * (L / K) + i;
    int cross = start + int(floor(0.5 - slope * ((float(i) + 0.5) * float(K) - float(L / 2)) * float(u_fine)));
    if (along >= blocks || cross < 0 || cross >= height) continue;
    sum += texelFetch(u_source, ivec2(along * (K + 1) + column, cross), 0);
  }
  outColor = sum;
}
`;

const PICTURE_FRAGMENT = `${HEADER}
uniform sampler2D u_source;
uniform int u_size;
uniform int u_fine;
uniform bool u_swap;
uniform int u_samples;
uniform float u_width;
uniform bool u_shares;
uniform sampler2D u_cells;
uniform float u_crowd;
uniform vec4 u_lines;
const int L = ${LINE_BLOCK_2};
/** Place of a sample between the axes, from the one that the lines spread from. */
float place(int i) {
  float t = min(1.0, (floor(gl_FragCoord.x) + (float(i) + 0.5) / float(u_samples)) / u_width);
  return u_swap ? 1.0 - t : t;
}
/** Adds up cell by cell instead of block by block. */
vec4 exactSum(float row) {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < u_samples; i++) {
    float t = place(i);
    float stretch = 1.0 / (1.0 - t);
    for (int along = 0; along < u_size; along++) {
      float low = (row - t * (float(along) + 0.5)) * stretch;
      int end = min(u_size, int(ceil(low + stretch - 0.5)));
      for (int cross = max(0, int(ceil(low - 0.5))); cross < end; cross++) {
        sum += texelFetch(u_cells, u_swap ? ivec2(along, cross) : ivec2(cross, along), 0);
      }
    }
  }
  return sum;
}
/** Adds up block by block, with the shares of blocks that reach into other rows if wanted. */
vec4 blockSum(float row) {
  int blocks = (u_size + L - 1) / L;
  int height = (u_size + L) * u_fine;
  float fine = float(u_fine);
  float reach = u_shares ? fine * 0.5 : 0.0;
  vec4 sum = vec4(0.0);
  for (int i = 0; i < u_samples; i++) {
    float t = place(i);
    float stretch = 1.0 / (1.0 - t);
    int column = int(min(1.0, t * stretch) * float(L) + 0.5);
    for (int block = 0; block < blocks; block++) {
      float low = (row - t * float(block * L + L / 2)) * stretch * fine;
      float high = low + stretch * fine;
      int from = max(0, int(ceil(low - reach - 0.5)) + (L / 2) * u_fine);
      int to = min(height, int(ceil(high + reach - 0.5)) + (L / 2) * u_fine);
      for (int cross = from; cross < to; cross++) {
        float middle = float(cross - (L / 2) * u_fine) + 0.5;
        float share = u_shares ? max(0.0, min(middle + reach, high) - max(middle - reach, low)) / fine : 1.0;
        sum += texelFetch(u_source, ivec2(block * (L + 1) + column, cross), 0) * share;
      }
    }
  }
  return sum;
}
void main() {
  float row = floor(gl_FragCoord.y);
  vec4 sum = blockSum(row);
  float here = dot(sum, u_lines);
  if (here < u_crowd) {
    // Blocks can be a row of pixels off, which shows where some lines end next to none.
    float below = dot(blockSum(row - 1.0), u_lines);
    float above = dot(blockSum(row + 1.0), u_lines);
    if (here == 0.0 ? max(below, above) >= ${LINE_EDGE_LINES.toFixed(1)} : here >= ${LINE_EDGE_LINES.toFixed(1)} && min(below, above) == 0.0) sum = exactSum(row);
  }
  outColor = min(sum / float(u_samples), vec4(${LINE_COUNT_LIMIT.toFixed(1)}));
}
`;

/** Reads one of the lines that `createHeavyStrokes` writes. */
const READ_STROKE_GLSL = `${READ_RECORD_GLSL}
uniform highp sampler2D u_records;
vec2 readEnds(int line) { return readRecord(u_records, line * 2).xy; }
vec4 readColor(int line) { return readRecord(u_records, line * 2 + 1); }
`;

/** Lines of one cell of a table at once. */
const HEAVY_VERTEX = `#version 300 es
${READ_STROKE_GLSL}
out vec4 v_sum;
void main() {
  int end = gl_VertexID & 1;
  v_sum = readColor(gl_VertexID / 2);
  gl_Position = vec4(end == 0 ? -1.0 : 1.0, readEnds(gl_VertexID / 2)[end] * 2.0 - 1.0, 0.0, 1.0);
}
`;

const HEAVY_FRAGMENT = `${HEADER}
in vec4 v_sum;
void main() {
  outColor = v_sum;
}
`;

const LINES_VERTEX = `#version 300 es
layout(location = 0) in float a_y;
layout(location = 1) in vec4 a_color;
uniform bool u_colored;
uniform vec4 u_color;
out vec4 v_color;
void main() {
  v_color = u_colored ? vec4(a_color.rgb, a_color.a) : u_color;
  gl_Position = vec4((gl_VertexID & 1) == 0 ? -1.0 : 1.0, a_y * 2.0 - 1.0, 0.0, 1.0);
}
`;

const LINES_FRAGMENT = `${HEADER}
in vec4 v_color;
uniform bool u_premultiply;
uniform float u_alpha;
void main() {
  outColor = u_premultiply ? vec4(v_color.rgb * v_color.a, v_color.a) : vec4(v_color.rgb, v_color.a * u_alpha);
}
`;

/** Shares of lines, each as a strip that reaches over all pixels it touches. */
const SHARES_VERTEX = `#version 300 es
${READ_STROKE_GLSL}
${QUAD_CORNER_GLSL}
uniform vec2 u_size;
flat out vec2 v_ends;
flat out vec4 v_sum;
void main() {
  vec2 corner = getQuadCorner();
  v_ends = readEnds(gl_VertexID / 6) * u_size.y;
  v_sum = readColor(gl_VertexID / 6);
  float reach = 1.0 + abs(v_ends.y - v_ends.x) * 0.5 / u_size.x;
  float y = mix(v_ends.x, v_ends.y, corner.x) + (corner.y * 2.0 - 1.0) * reach;
  gl_Position = vec4(corner.x * 2.0 - 1.0, y / u_size.y * 2.0 - 1.0, 0.0, 1.0);
}
`;

const SHARES_FRAGMENT = `${HEADER}
flat in vec2 v_ends;
flat in vec4 v_sum;
uniform vec2 u_size;
void main() {
  float steep = max(1.0, abs(v_ends.y - v_ends.x) / u_size.x);
  int steps = int(ceil(steep));
  float share = 0.0;
  for (int i = 0; i < steps; i++) {
    float t = (gl_FragCoord.x - 0.5 + (float(i) + 0.5) / float(steps)) / u_size.x;
    float width = max(t, 1.0 - t);
    float from = mix(v_ends.x, v_ends.y, t) - gl_FragCoord.y - width * 0.5;
    share += max(0.0, min(from + width, 0.5) - max(from, -0.5)) / width;
  }
  outColor = v_sum * share * steep / float(steps);
}
`;

const MEANS_FRAGMENT = `${HEADER}
uniform sampler2D u_lines;
uniform sampler2D u_shares;
void main() {
  outColor = texelFetch(u_lines, ivec2(gl_FragCoord.xy), 0);
  vec4 shares = texelFetch(u_shares, ivec2(gl_FragCoord.xy), 0);
  if (shares.a > 0.0) outColor.rgb = shares.rgb * (outColor.a / shares.a);
}
`;

const COMPOSITE_FRAGMENT = `${HEADER}
uniform sampler2D u_image0;
uniform sampler2D u_image1;
uniform sampler2D u_image2;
uniform ivec3 u_coarse;
uniform vec3 u_scale;
uniform int u_left;
uniform bool u_styled;
uniform vec4 u_background;
uniform vec4 u_color0;
uniform vec4 u_color1;
uniform vec4 u_color2;
uniform vec3 u_first;
uniform vec3 u_strength;
uniform float u_gray;
void over(inout vec3 below, vec3 color, float lines, float alpha, int layer) {
  if (lines <= 0.0) return;
  float clear = pow(1.0 - u_first[layer], min(lines, 1.0)) * pow(1.0 - alpha, max(lines - 1.0, 0.0));
  below = mix(below, color, (1.0 - clear) * u_strength[layer]);
}
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy) - ivec2(u_left, 0);
  vec3 color = u_background.rgb;
  if (u_coarse.x > 0) {
    vec4 sum = texelFetch(u_image0, pixel / u_coarse.x, 0);
    vec3 line = u_color0.rgb;
    float lines = sum.r;
    if (u_styled) {
      lines = sum.a;
      if (lines > 0.0) line = sum.rgb / lines;
    }
    line = mix(line, vec3(dot(line, vec3(0.2126, 0.7152, 0.0722))), u_gray);
    over(color, line, lines * u_scale.x, u_color0.a, 0);
  }
  if (u_coarse.y > 0) over(color, u_color1.rgb, texelFetch(u_image1, pixel / u_coarse.y, 0).r * u_scale.y, u_color1.a, 1);
  if (u_coarse.z > 0) over(color, u_color2.rgb, texelFetch(u_image2, pixel / u_coarse.z, 0).r * u_scale.z, u_color2.a, 2);
  outColor = vec4(color, u_background.a);
}
`;

interface Program {
  program: WebGLProgram;
  uniform(name: string): WebGLUniformLocation | null;
}

interface Target {
  framebuffer: WebGLFramebuffer;
  height: number;
  pixelBytes: number;
  texture: WebGLTexture;
  width: number;
}

/** Counts lines on the CPU and draws them with WebGL2. */
export class WebglLineImages implements LineBackend<WebglLineTable, WebglLineImage> {
  private readonly programs = new Map<string, Program>();
  private readonly vao: WebGLVertexArrayObject;
  private readonly lineVao: WebGLVertexArrayObject;
  private readonly positionBuffer: WebGLBuffer;
  private readonly colorBuffer: WebGLBuffer;
  private readonly strokeRecords: WebglRecords;
  private readonly targets = new Map<string, Target>();
  private edgeTexture: { texture: WebGLTexture; width: number } | null = null;
  private fences: WebGLSync[] = [];
  private lateFrames = 0;
  /** Draws pictures on the CPU if there is no graphics card, as shaders would run there too, only slower. */
  private painter: LinePainter | null | undefined;
  /** Time for the pictures of this frame in full size, and whether those of an earlier frame took too long. */
  private paintMs = 0;
  private paintsLate = false;
  private readonly keptCounts = new KeptLineCounts<Int32Array>(({ layer }) => cpuCountMs(layer));
  private readonly aside = new AsideLineCounts();
  /** Memory for the table that is counted at the moment. */
  private counter: LineCounter | null | undefined;
  /** Bytes of tables, pictures and working textures. */
  gpuBytes = 0;
  private readonly maxTextureSize: number;
  /** Adding up in 16 bits rounds each line, which shifts the mean of many colors. */
  private readonly blends32: boolean;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
    // In this order. The other way round, Firefox writes a warning for every draw.
    this.blends32 = WebglLineImages.unavailable(gl) === null && gl.getExtension('EXT_float_blend') !== null;
    this.vao = required(gl.createVertexArray());
    this.lineVao = required(gl.createVertexArray());
    this.positionBuffer = required(gl.createBuffer());
    this.colorBuffer = required(gl.createBuffer());
    if (readWebglGpuInfo(gl).software !== true) this.painter = null;
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindVertexArray(null);
    this.strokeRecords = new WebglRecords(gl, 'parallel lines');
  }

  /** Why this context cannot add up lines, or null. */
  static unavailable(gl: WebGL2RenderingContext): string | null {
    return gl.getExtension('EXT_color_buffer_float') === null
      ? 'The WebGL2 extension EXT_color_buffer_float is unavailable.' : null;
  }

  tableLimits(): { cells: number; side: number } {
    return { cells: Infinity, side: this.maxTextureSize };
  }

  countMs(layer: LineRows): number {
    return cpuCountMs(layer);
  }

  continues(request: LineCountRequest): boolean {
    return this.keptCounts.has(request);
  }

  countAside(requests: readonly LineCountRequest[]): AsideCounts {
    return this.aside.update(requests);
  }

  count(request: LineCountRequest): LineCountTask<WebglLineTable> {
    const { gl } = this;
    if (request.layer.buffers.recordCount >= MIN_KERNEL_ROWS) this.counter ??= createLineCounter();
    let counter: CpuLineCount | null = new CpuLineCount(request, this.counter, this.keptCounts, this.aside.take(request));
    let texture: WebGLTexture | null = null;
    let line = 0;
    return {
      get started() { return counter?.started ?? true; },
      cancel: () => {
        counter = null;
        if (texture !== null) gl.deleteTexture(texture);
      },
      run: (deadline) => {
        if (counter === null || !counter.run(deadline)) return null;
        const { channels, heavy, height, table, unit, width } = counter;
        const counts = new Uint32Array(table.buffer, table.byteOffset, table.length);
        const isPainted = request.layer.buffers.recordCount >= MIN_KERNEL_ROWS && this.openPainter() !== null;
        if (!isPainted) {
          texture ??= this.createTexture(channels === 4 ? gl.RGBA32UI : gl.R32UI, width, height);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
          const lines = Math.max(1, Math.ceil(2 ** 20 / (width * channels)));
          while (line < height) {
            const count = Math.min(lines, height - line);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, line, width, count, channels === 4 ? gl.RGBA_INTEGER : gl.RED_INTEGER,
              gl.UNSIGNED_INT, counts, line * width * channels);
            line += count;
            if (line < height && performance.now() >= deadline) return null;
          }
        }
        this.gpuBytes += counts.byteLength;
        counter = null;
        return {
          a: request.a, b: request.b, channels, heavy: heavy.cells, light: heavy.threshold > 1,
          sums: texture ?? counts.slice(), unit, version: request.layer.version,
        };
      },
    };
  }

  releaseTable(table: WebglLineTable): void {
    this.gpuBytes -= tableBytes(table);
    if (!(table.sums instanceof Uint32Array)) this.gl.deleteTexture(table.sums);
  }

  releaseImage(image: WebglLineImage): void {
    this.gpuBytes -= imageBytes(image);
    this.gl.deleteTexture(image.texture);
    this.gl.deleteFramebuffer(image.framebuffer);
  }

  releaseWorkspace(): void {
    this.keptCounts.rest();
    this.counter = undefined;
    for (const target of this.targets.values()) this.releaseTarget(target);
    this.targets.clear();
    this.painter?.rest();
  }

  isBehind(): boolean {
    const { gl } = this;
    this.fences = this.fences.filter((fence) => {
      const done = gl.getSyncParameter(fence, gl.SYNC_STATUS) === gl.SIGNALED;
      if (done) gl.deleteSync(fence);
      return !done;
    });
    return this.fences.length >= 3 || this.lateFrames >= 3 || this.paintsLate;
  }

  /** Marks the end of one frame for `isBehind`. */
  endFrame(): void {
    const { gl } = this;
    // Some browsers let the page wait for a busy GPU, so that no fence is ever open when it looks.
    const drawnAt = performance.now();
    if (this.paintMs > 0) this.paintsLate = this.paintMs > LATE_FRAME_MS;
    this.paintMs = 0;
    requestAnimationFrame(() => { this.lateFrames = performance.now() - drawnAt > LATE_FRAME_MS ? this.lateFrames + 1 : 0; });
    if (this.fences.length >= 4) return;
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence !== null) this.fences.push(fence);
  }

  drawLines(
    image: WebglLineImage | null, layer: LineRows, axisA: string, axisB: string, rangeA: LineRange, rangeB: LineRange, view: LineView,
  ): WebglLineImage {
    const { gl } = this;
    const result = this.reuseImage(image, layer.styled ? 4 : 1, view, 1);
    result.scale = 1;
    const lines = gatherLines(layer, axisA, axisB, rangeA, rangeB, view.grid);
    const painter = lines.count * result.width >= MIN_PAINTED_PIXELS ? this.openPainter() : null;
    if (painter !== null) return this.paint(painter, result, view, null, createStrokes(lines), layer.styled && lines.count > result.height);
    const target = this.lineTarget(result, layer.styled);
    this.clear(target, result);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    this.drawLineBatch(lines, { alpha: 1, color: [1, 1, 1, 1], premultiply: true });
    // Fewer lines leave most pixels to one of them.
    const shares = view.fine && target !== result.framebuffer && lines.count > result.height ? this.shareTarget(result) : null;
    if (shares !== null) {
      this.clear(shares, result);
      this.strokeRecords.write(createStrokes(lines));
      this.drawShares(shares, result, lines.count);
    }
    gl.disable(gl.BLEND);
    this.finish(target, result, shares);
    return result;
  }

  /** Draws lines across the current viewport. */
  drawLineBatch(
    { colors, count, positions }: { colors: Uint32Array | null; count: number; positions: Float32Array },
    look: { alpha: number; color: readonly number[]; premultiply: boolean },
  ): void {
    if (count === 0) return;
    const { gl } = this;
    const { program, uniform } = this.use('lines', LINES_VERTEX, LINES_FRAGMENT);
    gl.useProgram(program);
    gl.uniform1i(uniform('u_colored'), colors === null ? 0 : 1);
    gl.uniform1i(uniform('u_premultiply'), look.premultiply ? 1 : 0);
    gl.uniform1f(uniform('u_alpha'), look.alpha);
    gl.uniform4f(uniform('u_color'), look.color[0]!, look.color[1]!, look.color[2]!, look.color[3]!);
    gl.bindVertexArray(this.lineVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions.subarray(0, count * 2), gl.STREAM_DRAW);
    if (colors === null) gl.disableVertexAttribArray(1);
    else {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.colorBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, colors.subarray(0, count * 2), gl.STREAM_DRAW);
      gl.enableVertexAttribArray(1);
    }
    gl.drawArrays(gl.LINES, 0, count * 2);
    gl.bindVertexArray(null);
  }

  drawTable(image: WebglLineImage | null, table: WebglLineTable, layer: LineRows, edges: Uint32Array, view: LineView): WebglLineImage {
    const { gl } = this;
    const { channels, unit } = table;
    const { area, coarse, grid } = view;
    const result = this.reuseImage(image, channels, view, coarse);
    const size = grid.count;
    // Pixels of the picture, which are larger than those of the canvas while the GPU is behind.
    const width = (area.right - area.left) / coarse;
    const slope = 1 / width;
    const samples = Math.max(1, Math.ceil(size * slope));
    const fine = view.fine && (size + LINE_BLOCK_2) * 2 <= this.maxTextureSize ? 2 : 1;
    const scale = lineSumScale(layer.count, size * slope) / unit;
    result.scale = 1 / (scale * unit);
    const perLine = 1 / (scale * unit * samples);
    const crowd = view.fine ? lineCrowd(layer.count) : 0;
    const strokes = createHeavyStrokes(table, edges, result.height, scale);
    const { sums: source } = table;
    if (source instanceof Uint32Array) {
      return this.paint(this.painter!, result, view, table.light ? {
        crowd, edges, entries: lineTableSize(table.a), fine: view.fine ? 2 : 1, lines: perLine, samples, scale, table: source,
      } : null, strokes, channels === 4);
    }
    const target = this.lineTarget(result, view.fine && channels === 4);
    const shares = target !== result.framebuffer ? this.shareTarget(result) : null;
    if (!table.light) {
      this.clear(target, result);
      if (shares !== null) this.clear(shares, result);
      this.drawHeavyLines(target, shares, strokes, result);
      this.finish(target, result, shares);
      return result;
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(this.vao);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);

    const kind = channels === 4 ? 'colors' : 'counts';
    const cells = this.target(`cells ${kind}`, channels, size, size);
    const pass = (framebuffer: WebGLFramebuffer, columns: number, rows: number, name: string, fragment: string, source: WebGLTexture) => {
      const { program, uniform } = this.use(name, FULLSCREEN_VERTEX, fragment);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, columns, rows);
      gl.useProgram(program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, source);
      return uniform;
    };
    let uniform = pass(cells.framebuffer, size, size, 'cells', CELLS_FRAGMENT, source);
    gl.uniform1i(uniform('u_table'), 0);
    gl.activeTexture(gl.TEXTURE1);
    this.uploadEdges(edges, size + 1);
    gl.uniform1i(uniform('u_edges'), 1);
    gl.uniform1f(uniform('u_slope'), slope);
    gl.uniform1f(uniform('u_scale'), scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    const sums = (block: number) => [Math.ceil(size / block) * (block + 1), (size + block) * fine] as const;
    const firstSize = sums(LINE_BLOCK_1);
    const secondSize = sums(LINE_BLOCK_2);
    const first = this.target(`first ${kind}`, channels, ...firstSize);
    const second = this.target(`second ${kind}`, channels, ...secondSize);
    const middle = Math.ceil(width / 2 - 0.5);
    for (const swap of [0, 1]) {
      const from = swap === 0 ? 0 : middle;
      const to = swap === 0 ? middle : result.width;
      if (to <= from) continue;
      uniform = pass(first.framebuffer, ...firstSize, 'first', FIRST_SUMS_FRAGMENT, cells.texture);
      gl.uniform1i(uniform('u_size'), size);
      gl.uniform1i(uniform('u_swap'), swap);
      gl.uniform1i(uniform('u_fine'), fine);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      uniform = pass(second.framebuffer, ...secondSize, 'second', SECOND_SUMS_FRAGMENT, first.texture);
      gl.uniform1i(uniform('u_size'), size);
      gl.uniform1i(uniform('u_fine'), fine);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      for (const picture of shares === null ? [target] : [target, shares]) {
        uniform = pass(picture, result.width, result.height, 'picture', PICTURE_FRAGMENT, second.texture);
        gl.uniform1i(uniform('u_size'), size);
        gl.uniform1i(uniform('u_fine'), fine);
        gl.uniform1i(uniform('u_swap'), swap);
        gl.uniform1i(uniform('u_samples'), samples);
        gl.uniform1i(uniform('u_shares'), picture === target ? 0 : 1);
        gl.uniform1i(uniform('u_cells'), 1);
        gl.uniform1f(uniform('u_crowd'), picture === target ? crowd : 0);
        gl.uniform4f(uniform('u_lines'), channels === 1 ? perLine : 0, 0, 0, channels === 1 ? 0 : perLine);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, cells.texture);
        gl.uniform1f(uniform('u_width'), width);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(from, 0, to - from, result.height);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.disable(gl.SCISSOR_TEST);
      }
    }
    gl.bindVertexArray(null);
    this.drawHeavyLines(target, shares, strokes, result);
    this.finish(target, result, shares);
    return result;
  }

  /** Where the lines of a picture add up. */
  private lineTarget({ channels, framebuffer, height, width }: WebglLineImage, precise: boolean): WebGLFramebuffer {
    return precise && this.blends32 ? this.target('lines', channels, width, height, this.gl.RGBA32F).framebuffer : framebuffer;
  }

  /** Where the shares of colored lines add up, which tell their mean colors. */
  private shareTarget({ channels, height, width }: WebglLineImage): WebGLFramebuffer {
    return this.target('shares', channels, width, height, this.gl.RGBA32F).framebuffer;
  }

  private finish(target: WebGLFramebuffer, { framebuffer, height, width }: WebglLineImage, shares: WebGLFramebuffer | null = null): void {
    if (target === framebuffer) return;
    const { gl } = this;
    if (shares !== null) {
      const { program, uniform } = this.use('means', FULLSCREEN_VERTEX, MEANS_FRAGMENT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.viewport(0, 0, width, height);
      gl.useProgram(program);
      ['lines', 'shares'].forEach((name, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, this.targets.get(name)!.texture);
        gl.uniform1i(uniform(`u_${name}`), unit);
      });
      gl.activeTexture(gl.TEXTURE0);
      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
      return;
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  private clear(target: WebGLFramebuffer, { height, width }: WebglLineImage): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Null where shaders are the better way, or the only one. */
  private openPainter(): LinePainter | null {
    return this.painter ??= this.painter === undefined && hasRowKernels() ? createLinePainter() : null;
  }

  /** Fills a picture on the CPU. Colors only mix by the shares of the lines where the quality counts. */
  private paint(
    painter: LinePainter, image: WebglLineImage, { area, coarse, fine }: LineView, table: PaintTable | null, strokes: Float32Array, shares: boolean,
  ): WebglLineImage {
    const { gl } = this;
    const { channels, height, width } = image;
    const started = performance.now();
    const picture = painter.paint(
      { channels, columns: width, rows: height, shares: fine && shares, width: (area.right - area.left) / coarse }, table, strokes);
    gl.bindTexture(gl.TEXTURE_2D, image.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, channels === 4 ? gl.RGBA : gl.RED, gl.FLOAT, picture);
    if (coarse === 1) this.paintMs += performance.now() - started;
    return image;
  }

  /** Adds single lines to a picture that was drawn or cleared before. */
  private drawHeavyLines(target: WebGLFramebuffer, shares: WebGLFramebuffer | null, strokes: Float32Array, image: WebglLineImage): void {
    const count = strokes.length / STROKE_NUMBERS;
    if (count === 0) return;
    const { gl } = this;
    const { program, uniform } = this.use('heavy', HEAVY_VERTEX, HEAVY_FRAGMENT);
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, image.width, image.height);
    gl.uniform1i(uniform('u_records'), 0);
    this.strokeRecords.write(strokes);
    this.strokeRecords.bind(0);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.drawArrays(gl.LINES, 0, count * 2);
    if (shares !== null) this.drawShares(shares, image, count);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  /** Adds the shares of the first `count` lines of the records. */
  private drawShares(target: WebGLFramebuffer, { height, width }: WebglLineImage, count: number): void {
    const { gl } = this;
    const { program, uniform } = this.use('shares', SHARES_VERTEX, SHARES_FRAGMENT);
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, width, height);
    gl.uniform2f(uniform('u_size'), width, height);
    gl.uniform1i(uniform('u_records'), 0);
    this.strokeRecords.bind(0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, count * 6);
    gl.bindVertexArray(null);
  }

  composite(pictures: readonly LinePicture<WebglLineImage>[], look: LineComposite, width: number, height: number): number {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, width, height);
    gl.clearColor(look.background[0]!, look.background[1]!, look.background[2]!, look.background[3]!);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (pictures.length === 0) return 0;
    const { program, uniform } = this.use('composite', FULLSCREEN_VERTEX, COMPOSITE_FRAGMENT);
    gl.useProgram(program);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.uniform4f(uniform('u_background'), look.background[0]!, look.background[1]!, look.background[2]!, look.background[3]!);
    gl.uniform3f(uniform('u_first'), look.first[0]!, look.first[1]!, look.first[2]!);
    gl.uniform3f(uniform('u_strength'), look.strength[0]!, look.strength[1]!, look.strength[2]!);
    gl.uniform1f(uniform('u_gray'), look.gray);
    for (let layer = 0; layer < LINE_LAYERS; layer++) {
      const color = look.colors[layer]!;
      gl.uniform4f(uniform(`u_color${layer}`), color[0]!, color[1]!, color[2]!, color[3]!);
      gl.uniform1i(uniform(`u_image${layer}`), layer);
    }
    gl.enable(gl.SCISSOR_TEST);
    let draws = 0;
    for (const { area, images } of pictures) {
      if (area.right <= area.left || images.every((image) => image === null)) continue;
      const coarse = images.map((image) => image?.coarse ?? 0);
      const scale = images.map((image) => image?.scale ?? 1);
      images.forEach((image, layer) => {
        gl.activeTexture(gl.TEXTURE0 + layer);
        gl.bindTexture(gl.TEXTURE_2D, image?.texture ?? null);
      });
      gl.uniform3i(uniform('u_coarse'), coarse[0]!, coarse[1]!, coarse[2]!);
      gl.uniform3f(uniform('u_scale'), scale[0]!, scale[1]!, scale[2]!);
      gl.uniform1i(uniform('u_styled'), images[0]?.channels === 4 ? 1 : 0);
      gl.uniform1i(uniform('u_left'), area.left);
      gl.scissor(area.left, 0, area.right - area.left, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      draws++;
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    return draws;
  }

  dispose(): void {
    const { gl } = this;
    this.releaseWorkspace();
    this.aside.update([]);
    this.keptCounts.clear();
    if (this.edgeTexture !== null) gl.deleteTexture(this.edgeTexture.texture);
    for (const fence of this.fences) gl.deleteSync(fence);
    for (const { program } of this.programs.values()) gl.deleteProgram(program);
    gl.deleteBuffer(this.positionBuffer);
    gl.deleteBuffer(this.colorBuffer);
    this.strokeRecords.dispose();
    gl.deleteVertexArray(this.vao);
    gl.deleteVertexArray(this.lineVao);
  }

  private uploadEdges(edges: Uint32Array, width: number): void {
    const { gl } = this;
    if (this.edgeTexture?.width !== width) {
      if (this.edgeTexture !== null) gl.deleteTexture(this.edgeTexture.texture);
      this.edgeTexture = { texture: this.createTexture(gl.R32UI, width, 2), width };
    }
    gl.bindTexture(gl.TEXTURE_2D, this.edgeTexture.texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, 2, gl.RED_INTEGER, gl.UNSIGNED_INT, edges);
  }

  private reuseImage(image: WebglLineImage | null, channels: 1 | 4, { area, height }: LineView, coarse: number): WebglLineImage {
    const width = Math.ceil((area.right - area.left) / coarse);
    const rows = Math.ceil(height / coarse);
    if (image !== null && image.channels === channels && image.width === width && image.height === rows) return image;
    if (image !== null) this.releaseImage(image);
    const { gl } = this;
    const texture = this.createTexture(channels === 4 ? gl.RGBA16F : gl.R16F, width, rows);
    const result = { channels, coarse, framebuffer: this.createFramebuffer(texture), height: rows, scale: 1, texture, width };
    this.gpuBytes += imageBytes(result);
    return result;
  }

  /** A working texture of at least this size. */
  private target(
    name: string, channels: 1 | 4, width: number, height: number, format: number = channels === 4 ? this.gl.RGBA16F : this.gl.R32F,
  ): Target {
    const current = this.targets.get(name);
    if (current !== undefined && current.width >= width && current.height >= height) return current;
    if (current !== undefined) this.releaseTarget(current);
    const pixelBytes = format === this.gl.RGBA32F ? 16 : channels === 4 ? 8 : 4;
    this.gpuBytes += width * height * pixelBytes;
    const texture = this.createTexture(format, width, height);
    const target = { framebuffer: this.createFramebuffer(texture), height, pixelBytes, texture, width };
    this.targets.set(name, target);
    return target;
  }

  private releaseTarget(target: Target): void {
    this.gpuBytes -= target.width * target.height * target.pixelBytes;
    this.gl.deleteTexture(target.texture);
    this.gl.deleteFramebuffer(target.framebuffer);
  }

  private createTexture(format: number, width: number, height: number): WebGLTexture {
    const { gl } = this;
    const texture = required(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.NEAREST);
    return texture;
  }

  private createFramebuffer(texture: WebGLTexture): WebGLFramebuffer {
    const { gl } = this;
    const framebuffer = required(gl.createFramebuffer());
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return framebuffer;
  }

  private use(name: string, vertex: string, fragment: string): Program {
    const existing = this.programs.get(name);
    if (existing !== undefined) return existing;
    const { gl } = this;
    const program = required(gl.createProgram());
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = required(gl.createShader(type));
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      const info = gl.getProgramInfoLog(program) ?? 'unknown link error';
      gl.deleteProgram(program);
      throw new Error(`The parallel WebGL2 program "${name}" failed to link: ${info}`);
    }
    const locations = new Map<string, WebGLUniformLocation | null>();
    const result: Program = {
      program,
      uniform(uniformName) {
        let location = locations.get(uniformName);
        if (location === undefined) locations.set(uniformName, location = gl.getUniformLocation(program, uniformName));
        return location;
      },
    };
    this.programs.set(name, result);
    return result;
  }
}

/** Lines from `gatherLines`, with their opacity in their colors. */
function createStrokes({ colors, count, positions }: { colors: Uint32Array | null; count: number; positions: Float32Array }): Float32Array {
  const strokes = new Float32Array(count * STROKE_NUMBERS);
  const bytes = colors && new Uint8Array(colors.buffer);
  for (let line = 0; line < count; line++) {
    const at = line * STROKE_NUMBERS;
    strokes[at] = positions[line * 2]!;
    strokes[at + 1] = positions[line * 2 + 1]!;
    if (bytes === null) {
      strokes[at + 4] = 1;
      continue;
    }
    const alpha = bytes[at + 3]! / 255;
    for (let channel = 0; channel < 3; channel++) strokes[at + 4 + channel] = bytes[at + channel]! / 255 * alpha;
    strokes[at + 7] = alpha;
  }
  return strokes;
}

/** The cells of a table that are drawn as lines, see `STROKE_NUMBERS`. */
function createHeavyStrokes({ a, b, channels, heavy }: WebglLineTable, edges: Uint32Array, size: number, scale: number): Float32Array {
  const stride = channels + 1;
  const count = heavy.length / stride;
  const strokes = new Float32Array(count * STROKE_NUMBERS);
  if (count === 0) return strokes;
  const width = lineTableSize(a);
  const rowsA = new Uint32Array(width);
  const rowsB = new Uint32Array(lineTableSize(b));
  writeEntryRows(edges, size, rowsA);
  writeEntryRows(edges.subarray(size + 1), size, rowsB);
  for (let line = 0; line < count; line++) {
    const cell = heavy[line * stride]!;
    const at = line * STROKE_NUMBERS;
    strokes[at] = (rowsA[cell % width]! + 0.5) / size;
    strokes[at + 1] = (rowsB[Math.floor(cell / width)]! + 0.5) / size;
    for (let channel = 0; channel < channels; channel++) strokes[at + 4 + channel] = heavy[line * stride + 1 + channel]! * scale;
  }
  return strokes;
}

function tableBytes({ a, b, channels }: { a: AxisSteps; b: AxisSteps; channels: number }): number {
  return (a.count + LINE_TABLE_EXTRA) * (b.count + LINE_TABLE_EXTRA) * channels * 4;
}

function imageBytes({ channels, height, width }: WebglLineImage): number {
  return width * height * channels * 2;
}

function required<T>(value: T | null): T {
  if (value === null) throw new Error('WebGL2 could not allocate a parallel resource.');
  return value;
}
