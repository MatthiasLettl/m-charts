/** Records in one row of the texture. WebGL2 allows no less than 2048. */
const COLUMNS = 2048;

/** Reads four numbers of a `WebglRecords` in a shader. */
export const READ_RECORD_GLSL = `
vec4 readRecord(highp sampler2D records, int index) {
  return texelFetch(records, ivec2(index % ${COLUMNS}, index / ${COLUMNS}), 0);
}`;

/** Reads four numbers of a `WebglRecords` with whole numbers, from any place on. */
export const READ_WORDS_GLSL = `
uvec4 readWords(highp usampler2D records, int word) {
  int index = word >> 2;
  uvec4 first = texelFetch(records, ivec2(index % ${COLUMNS}, index / ${COLUMNS}), 0);
  int skipped = word & 3;
  if (skipped == 0) return first;
  index += 1;
  uvec4 next = texelFetch(records, ivec2(index % ${COLUMNS}, index / ${COLUMNS}), 0);
  return skipped == 1 ? uvec4(first.yzw, next.x) : skipped == 2 ? uvec4(first.zw, next.xy) : uvec4(first.w, next.xyz);
}`;

/** The corners of the rectangles from (0, 0) to (1, 1) that `gl_VertexID` counts in a draw with six vertices for each. */
export const QUAD_CORNER_GLSL = `
vec2 getQuadCorner() {
  int corner = gl_VertexID % 6;
  return vec2(corner == 1 || corner > 3, corner == 2 || corner == 3 || corner == 5);
}`;

/**
 * Records of four numbers that a vertex shader reads by their index. So one draw shows all marks without instances.
 * A computer without a graphics card runs every instance as a draw of its own, which takes about eight times as long.
 */
export class WebglRecords {
  private rowCount = 0;
  private texture: WebGLTexture | null = null;

  /** `isWhole` keeps every bit of whole numbers, see `READ_WORDS_GLSL`. */
  constructor(private readonly gl: WebGL2RenderingContext, private readonly label: string, private readonly isWhole = false) {}

  write(values: Float32Array | Uint32Array): void {
    const { gl } = this;
    const [format, type] = this.isWhole ? [gl.RGBA_INTEGER, gl.UNSIGNED_INT] : [gl.RGBA, gl.FLOAT];
    const count = Math.ceil(values.length / 4);
    const rowCount = Math.ceil(count / COLUMNS);
    if (this.texture === null || rowCount > this.rowCount) this.resize(Math.max(rowCount, this.rowCount * 2, 1));
    else gl.bindTexture(gl.TEXTURE_2D, this.texture);
    const fullRows = Math.floor(values.length / (COLUMNS * 4));
    if (fullRows > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, COLUMNS, fullRows, format, type, values, 0);
    const rest = count - fullRows * COLUMNS;
    if (rest > 0) {
      let last = values.subarray(fullRows * COLUMNS * 4);
      if (last.length < rest * 4) (last = this.isWhole ? new Uint32Array(rest * 4) : new Float32Array(rest * 4)).set(values.subarray(fullRows * COLUMNS * 4));
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, fullRows, rest, 1, format, type, last);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  bind(unit: number): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
  }

  dispose(): void {
    this.gl.deleteTexture(this.texture);
    this.texture = null;
  }

  private resize(rowCount: number): void {
    const { gl } = this;
    const maxRows = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    const texture = gl.createTexture();
    if (texture === null) throw new Error(`${this.label} could not be allocated.`);
    gl.deleteTexture(this.texture);
    this.texture = texture;
    this.rowCount = Math.min(rowCount, maxRows);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.isWhole ? gl.RGBA32UI : gl.RGBA32F, COLUMNS, this.rowCount);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }
}

/** Whole numbers below this one can be the index of a vertex in 16 bits. The last one would start a new strip. */
const MAX_VERTICES = 65_535;

/** Draws strips with the same number of corners without instances. In the shader `gl_VertexID / corners` counts the strips. */
export class WebglStrips {
  private readonly buffers = new Map<number, WebGLBuffer>();
  private readonly vertexArray: WebGLVertexArrayObject;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.vertexArray = gl.createVertexArray();
  }

  /** Calls `setFirst` before each part of the strips. Returns the number of draws. */
  draw(count: number, corners: number, setFirst: (first: number) => void): number {
    const { gl } = this;
    const size = Math.floor(MAX_VERTICES / corners);
    gl.bindVertexArray(this.vertexArray);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.getBuffer(corners, size));
    for (let first = 0; first < count; first += size) {
      setFirst(first);
      gl.drawElements(gl.TRIANGLES, Math.min(size, count - first) * (corners - 2) * 3, gl.UNSIGNED_SHORT, 0);
    }
    return Math.ceil(count / size);
  }

  dispose(): void {
    const { gl } = this;
    for (const buffer of this.buffers.values()) gl.deleteBuffer(buffer);
    this.buffers.clear();
    gl.deleteVertexArray(this.vertexArray);
  }

  /** The array of vertices has to be bound. */
  private getBuffer(corners: number, size: number): WebGLBuffer {
    const { gl } = this;
    let buffer = this.buffers.get(corners);
    if (buffer !== undefined) return buffer;
    const vertices = new Uint16Array(size * (corners - 2) * 3);
    for (let at = 0, start = 0; at < vertices.length; start += corners) {
      for (let corner = 0; corner < corners - 2; corner += 1) {
        for (let index = 0; index < 3; index += 1) vertices[at++] = start + corner + index;
      }
    }
    this.buffers.set(corners, buffer = gl.createBuffer());
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    return buffer;
  }
}
