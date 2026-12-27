import { startWebglProgram, type PendingWebglProgram } from '../../../plot-engine/core/webglProgram.js';
import { HIDDEN_SUM, STRIP_CELLS, type MarkCuts } from '../markCuts.js';
import type { ScatterPointLook, ScatterWebglPoints } from './pointLayer.js';

const VERTEX_SHADER = `#version 300 es
void main() { gl_Position = vec4(vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 4.0 - 1.0, 0.0, 1.0); }
`;

// A texel tells how many cells of its strip can show for marks that begin in the cell of its column.
const TABLE_SHADER = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D u_image;
uniform ivec2 u_cells;
uniform int u_margin;
// Cells per rung.
uniform vec4 u_rungs;
out uint outEnd;
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  int left = at.x - u_margin;
  int first = at.y * ${STRIP_CELLS};
  int end = min(first + ${STRIP_CELLS}, u_cells.y);
  // What is left of the beginning always shows.
  outEnd = uint(clamp(left, 0, u_cells.x));
  for (int column = min(u_cells.x - 1, left + u_margin); column >= max(left, 0); column -= 1) {
    float distance = float(column - left);
    for (int row = first; row < end; row += 1) {
      vec4 hidden = texelFetch(u_image, ivec2(column, row), 0);
      float reach = hidden.x >= ${HIDDEN_SUM.toFixed(6)} ? u_rungs.x : hidden.y >= ${HIDDEN_SUM.toFixed(6)} ? u_rungs.y
        : hidden.z >= ${HIDDEN_SUM.toFixed(6)} ? u_rungs.z : hidden.w >= ${HIDDEN_SUM.toFixed(6)} ? u_rungs.w : 1e9;
      if (distance <= reach) {
        outEnd = uint(column + 1);
        return;
      }
    }
  }
}
`;

interface Target {
  readonly framebuffer: WebGLFramebuffer;
  readonly height: number;
  readonly texture: WebGLTexture;
  readonly width: number;
}

const POLL_MS = 16;
/** Leaves the first pictures of a page alone. */
const LATER_MS = 500;
const TINY: MarkCuts = { bands: 1, cellPx: 1, columns: 4, margin: 4, radiusPx: 1, rows: 4, rungsPx: [1, 1, 1, 1], sampleStep: 1 };
const LOOK: ScatterPointLook = {
  alpha: 1, colorMix: [0, 0, 0, 0], defaultColor: [0, 0, 0, 1], pointScale: 1, selectedColor: [0, 0, 0, 0], selectedGrowth: 0,
};

interface TableProgram {
  readonly program: WebGLProgram;
  readonly uniforms: Record<'cells' | 'image' | 'margin' | 'rungs', WebGLUniformLocation | null>;
}

/** The image and the table of `markCuts.ts` for one plot at a time. Only for browsers that can draw into floats. */
export class WebglMarkCuts {
  /** Whether marks can be cut without a pause for the programs. */
  isReady = false;
  private image: Target | null = null;
  private pending: PendingWebglProgram | null = null;
  private table: Target | null = null;
  private tableProgram: TableProgram | null = null;
  private isStarted = false;
  private timer?: number;
  private readonly vertexArray: WebGLVertexArrayObject;

  constructor(private readonly gl: WebGL2RenderingContext, private readonly points: ScatterWebglPoints) {
    this.vertexArray = gl.createVertexArray();
  }

  /** Builds the programs beside the page. Steps are the ones between the sampled and between the drawn rows. */
  prepare({ isUrgent, plotId, sampleStep, step }: {
    /** Whether marks could be cut now, and not only after they get larger. */
    readonly isUrgent: boolean; readonly plotId: string; readonly sampleStep: number; readonly step: number;
  }): void {
    if (this.isStarted || (this.timer !== undefined && !isUrgent)) return;
    window.clearTimeout(this.timer);
    const { gl, points } = this;
    const row = { count: 1, isSelected: false, plotId, rect: { height: 4, width: 4, x: 0, y: 0 }, start: 0, xRange: { max: 1, min: 0 }, yRange: { max: 1, min: 0 } };
    // Browsers only finish a program when it draws for the first time, so each of them does so on its own.
    const steps = [
      () => {
        this.begin(TINY);
        points.draw({ ...row, cuts: { ...TINY, isImage: true }, step: sampleStep }, LOOK);
      },
      () => this.finish(TINY),
      () => {
        this.begin(TINY);
        this.bind();
        points.draw({ ...row, cuts: { ...TINY, isImage: false }, step }, LOOK);
      },
    ];
    const go = () => {
      this.isStarted = true;
      this.timer = window.setTimeout(go, POLL_MS);
      if (this.tableProgram === null) this.pending ??= startWebglProgram(gl, VERTEX_SHADER, TABLE_SHADER);
      if (gl.isContextLost() || !points.prepareCuts() || (this.pending !== null && !this.pending.isReady())) return;
      const draw = steps.shift();
      if (draw !== undefined) {
        draw();
        gl.disable(gl.SCISSOR_TEST);
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.flush();
        return;
      }
      window.clearTimeout(this.timer);
      this.isReady = true;
    };
    this.timer = window.setTimeout(go, isUrgent ? 0 : LATER_MS);
  }

  /** Starts with an empty image for the sampled rows. */
  begin(cuts: MarkCuts): void {
    const { gl } = this;
    this.image = this.ensureTarget(this.image, gl.RGBA16F, cuts.columns, cuts.rows);
    this.bindImage(cuts);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Binds the image for more of the sampled rows. */
  bindImage({ columns, rows }: MarkCuts): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.image!.framebuffer);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, columns, rows);
  }

  /** Works the table out from the image. */
  finish(cuts: MarkCuts): void {
    const { gl } = this;
    const { program, uniforms } = this.getTableProgram();
    const width = cuts.columns + cuts.margin;
    const height = Math.ceil(cuts.rows / STRIP_CELLS);
    this.table = this.ensureTarget(this.table, gl.R16UI, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.table.framebuffer);
    gl.disable(gl.BLEND);
    gl.scissor(0, 0, width, height);
    gl.viewport(0, 0, width, height);
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.image!.texture);
    gl.uniform1i(uniforms.image, 0);
    gl.uniform2i(uniforms.cells, cuts.columns, cuts.rows);
    gl.uniform1i(uniforms.margin, cuts.margin);
    gl.uniform4f(uniforms.rungs, ...cuts.rungsPx.map((px) => px / cuts.cellPx) as [number, number, number, number]);
    gl.bindVertexArray(this.vertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.enable(gl.BLEND);
  }

  /** Binds the table for the marks. */
  bind(): void {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + this.points.cutsUnit);
    gl.bindTexture(gl.TEXTURE_2D, this.table!.texture);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Frees the textures. The next plot creates them again. */
  release(): void {
    for (const target of [this.image, this.table]) this.deleteTarget(target);
    this.image = this.table = null;
  }

  dispose(): void {
    this.release();
    window.clearTimeout(this.timer);
    this.pending?.dispose();
    this.gl.deleteProgram(this.tableProgram?.program ?? null);
    this.gl.deleteVertexArray(this.vertexArray);
  }

  private getTableProgram(): TableProgram {
    if (this.tableProgram !== null) return this.tableProgram;
    const { gl } = this;
    const program = (this.pending ?? startWebglProgram(gl, VERTEX_SHADER, TABLE_SHADER)).finish();
    this.pending = null;
    const locate = (name: string) => gl.getUniformLocation(program, `u_${name}`);
    return this.tableProgram = { program, uniforms: { cells: locate('cells'), image: locate('image'), margin: locate('margin'), rungs: locate('rungs') } };
  }

  private ensureTarget(target: Target | null, format: number, width: number, height: number): Target {
    if (target !== null && target.width >= width && target.height >= height) return target;
    const { gl } = this;
    this.deleteTarget(target);
    const [newWidth, newHeight] = [Math.max(width, target?.width ?? 0), Math.max(height, target?.height ?? 0)];
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, newWidth, newHeight);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { framebuffer, height: newHeight, texture, width: newWidth };
  }

  private deleteTarget(target: Target | null): void {
    if (target === null) return;
    this.gl.deleteFramebuffer(target.framebuffer);
    this.gl.deleteTexture(target.texture);
  }
}
