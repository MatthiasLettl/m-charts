/** Records in one row of the texture. WebGL2 allows no less than 2048. */
const COLUMNS = 2048;

/** Reads four numbers of a `WebglRecords` in a shader. */
export const READ_RECORD_GLSL = `
vec4 readRecord(highp sampler2D records, int index) {
  return texelFetch(records, ivec2(index % ${COLUMNS}, index / ${COLUMNS}), 0);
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

  constructor(private readonly gl: WebGL2RenderingContext, private readonly label: string) {}

  write(values: Float32Array): void {
    const { gl } = this;
    const count = values.length / 4;
    const rowCount = Math.ceil(count / COLUMNS);
    if (this.texture === null || rowCount > this.rowCount) this.resize(Math.max(rowCount, this.rowCount * 2, 1));
    else gl.bindTexture(gl.TEXTURE_2D, this.texture);
    const fullRows = Math.floor(count / COLUMNS);
    if (fullRows > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, COLUMNS, fullRows, gl.RGBA, gl.FLOAT, values, 0);
    const rest = count - fullRows * COLUMNS;
    if (rest > 0) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, fullRows, rest, 1, gl.RGBA, gl.FLOAT, values, fullRows * COLUMNS * 4);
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
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, COLUMNS, this.rowCount);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  }
}
