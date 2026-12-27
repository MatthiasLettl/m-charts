import { COVERED_ALPHA, MAX_COVERAGE_LEVELS } from './coverage.js';
import { createWebglProgram } from './webglProgram.js';

/**
 * Goes into a vertex shader. `isCovered` tells whether later marks cover the
 * square around a mark, with pixels from the bottom left of the image. Four
 * squares with a power of two as size cover any square.
 */
export const COVERAGE_GLSL = `
uniform highp sampler2DArray u_coveredLevels;
// 0 while nothing is covered.
uniform int u_coveredLevelCount;

bool isCovered(vec2 center, float radius) {
  if (u_coveredLevelCount == 0) return false;
  ivec2 low = ivec2(floor((center - radius) * 0.5));
  ivec2 high = ivec2(ceil((center + radius) * 0.5)) - 1;
  int side = max(1, max(high.x - low.x, high.y - low.y) + 1);
  int level = 0;
  while ((2 << level) <= side) level += 1;
  if (level >= u_coveredLevelCount) return false;
  ivec2 limit = textureSize(u_coveredLevels, 0).xy - 1;
  ivec2 start = clamp(low, ivec2(0), limit);
  ivec2 end = clamp(high - (1 << level) + 1, ivec2(0), limit);
  return texelFetch(u_coveredLevels, ivec3(start, level), 0).r > 0.5 &&
    texelFetch(u_coveredLevels, ivec3(end, level), 0).r > 0.5 &&
    texelFetch(u_coveredLevels, ivec3(end.x, start.y, level), 0).r > 0.5 &&
    texelFetch(u_coveredLevels, ivec3(start.x, end.y, level), 0).r > 0.5;
}
`;

const FULL_VERTEX_SHADER = `#version 300 es
void main() {
  gl_Position = vec4(vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 4.0 - 1.0, 0.0, 1.0);
}
`;

// Everything outside of the image counts as covered.
const FIRST_LEVEL_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_source;
uniform ivec2 u_size;
out vec4 outColor;
bool isOpaque(ivec2 pixel) {
  return any(greaterThanEqual(pixel, u_size)) || texelFetch(u_source, pixel, 0).a >= ${COVERED_ALPHA.toFixed(8)};
}
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy) * 2;
  outColor = vec4(isOpaque(pixel) && isOpaque(pixel + ivec2(1, 0)) &&
    isOpaque(pixel + ivec2(0, 1)) && isOpaque(pixel + ivec2(1, 1)) ? 1.0 : 0.0);
}
`;

const NEXT_LEVEL_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_source;
uniform ivec2 u_size;
uniform int u_reach;
out vec4 outColor;
float read(ivec2 texel) {
  return any(greaterThanEqual(texel, u_size)) ? 1.0 : texelFetch(u_source, texel, 0).r;
}
void main() {
  ivec2 texel = ivec2(gl_FragCoord.xy);
  outColor = vec4(min(min(read(texel), read(texel + ivec2(u_reach, 0))),
    min(read(texel + ivec2(0, u_reach)), read(texel + u_reach))));
}
`;

// Marks lie behind the covered pixels, so the graphics card leaves those out before it shades them.
const DEPTH_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_source;
out vec4 outColor;
void main() {
  if (texelFetch(u_source, ivec2(gl_FragCoord.xy), 0).a < ${COVERED_ALPHA.toFixed(8)}) discard;
  outColor = vec4(0.0);
}
`;

const COPY_SHADER = `#version 300 es
precision highp float;
uniform highp sampler2D u_source;
uniform ivec2 u_origin;
out vec4 outColor;
void main() { outColor = texelFetch(u_source, ivec2(gl_FragCoord.xy) - u_origin, 0); }
`;

interface Target {
  readonly framebuffer: WebGLFramebuffer;
  readonly texture: WebGLTexture;
}

/** A finished image that outlives the next one. */
export type WebglCoverageImage = Target;

interface Images {
  /** Nearer than the marks where pixels are covered. Belongs to the layer. */
  depth: WebGLRenderbuffer | null;
  /** Pixels of the textures. A smaller image uses their bottom left part. */
  readonly height: number;
  readonly layer: Target;
  readonly levelCount: number;
  readonly levels: WebGLTexture;
  result: Target | null;
  readonly width: number;
  readonly work: readonly [Target, Target];
}

/** See `coverage.ts`. Holds the images of one plot at a time. */
export class WebglCoverage {
  private readonly copyProgram: WebGLProgram;
  private depthProgram: WebGLProgram | null = null;
  private readonly firstLevelProgram: WebGLProgram;
  private hasDepth = false;
  private hasLevels = false;
  private images: Images | null = null;
  private isFirstPhase = true;
  /** Whether the current phase has its own layer. */
  private isLayer = false;
  private levelCount = 0;
  private readonly nextLevelProgram: WebGLProgram;
  private size: readonly [number, number] = [0, 0];
  private readonly uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private readonly vertexArray: WebGLVertexArrayObject;

  /** Null when this browser cannot draw into floats, unless bytes are good enough. */
  static create(gl: WebGL2RenderingContext): WebglCoverage | null;
  static create(gl: WebGL2RenderingContext, options: { readonly canUseBytes: true }): WebglCoverage;
  static create(gl: WebGL2RenderingContext, { canUseBytes = false } = {}): WebglCoverage | null {
    const hasFloats = gl.getExtension('EXT_color_buffer_float') !== null || gl.getExtension('EXT_color_buffer_half_float') !== null;
    return hasFloats || canUseBytes ? new WebglCoverage(gl, hasFloats ? gl.RGBA16F : gl.RGBA8) : null;
  }

  private constructor(private readonly gl: WebGL2RenderingContext, private readonly format: number) {
    this.firstLevelProgram = createWebglProgram(gl, FULL_VERTEX_SHADER, FIRST_LEVEL_SHADER);
    this.nextLevelProgram = createWebglProgram(gl, FULL_VERTEX_SHADER, NEXT_LEVEL_SHADER);
    this.copyProgram = createWebglProgram(gl, FULL_VERTEX_SHADER, COPY_SHADER);
    this.vertexArray = gl.createVertexArray();
  }

  get byteLength(): number {
    const { images } = this;
    if (images === null) return 0;
    return images.width * images.height * (images.depth === null ? 16 : 18) + Math.ceil(images.width / 2) * Math.ceil(images.height / 2) * (images.levelCount + 2);
  }

  /** Starts an image. Its phases can follow in later tasks, but nothing else may use this object in between. */
  begin(width: number, height: number, levelCount: number): void {
    const { images } = this;
    if (images === null || images.width < width || images.height < height || images.levelCount < levelCount) {
      this.release();
      this.images = this.createImages(
        Math.max(width, images?.width ?? 0), Math.max(height, images?.height ?? 0),
        Math.min(MAX_COVERAGE_LEVELS, Math.max(2, levelCount, images?.levelCount ?? 0)),
      );
    }
    const own = this.images!;
    own.result ??= this.createTarget(this.format, own.width, own.height);
    this.size = [width, height];
    this.levelCount = levelCount;
    this.hasDepth = false;
    this.hasLevels = false;
    this.isFirstPhase = true;
  }

  /**
   * Binds the target and the covered pixels. The marks need colors that are multiplied with their opacity.
   * `isNext` goes on with a phase that has no end yet.
   */
  beginPhase(
    { hidesPixels = false, isAbove = false, isNext = false, isRefreshed }: {
      /** Whether to leave out covered pixels of marks that show in others. */
      readonly hidesPixels?: boolean; readonly isAbove?: boolean; readonly isNext?: boolean; readonly isRefreshed: boolean;
    }, unit: number,
  ): { readonly levelCount: number } {
    const { gl, isFirstPhase, size: [width, height] } = this;
    const images = this.images!;
    if (isRefreshed) {
      this.drawLevels(images);
      this.hasDepth = hidesPixels;
      if (hidesPixels) this.drawDepth(images);
    }
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, images.levels);
    // The first phase has nothing above it.
    if (!isNext) this.isLayer = !isFirstPhase && !isAbove;
    gl.bindFramebuffer(gl.FRAMEBUFFER, (this.isLayer ? images.layer : images.result!).framebuffer);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, 0, width, height);
    if (!isNext && (isFirstPhase || this.isLayer)) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    this.isFirstPhase = false;
    if (this.isLayer && this.hasDepth) gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    return { levelCount: this.hasLevels ? this.levelCount : 0 };
  }

  /** Puts the marks of the phase below the marks of the phases before it. */
  endPhase(): void {
    const { gl, isLayer, size: [width, height] } = this;
    if (!isLayer) return;
    gl.disable(gl.DEPTH_TEST);
    const { layer, result } = this.images!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, result!.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
    this.drawImage(this.copyProgram, layer.texture);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Hands over the image. The next one gets a texture of its own. */
  takeImage(): WebglCoverageImage {
    const images = this.images!;
    const { result } = images;
    images.result = null;
    return result!;
  }

  deleteImage({ framebuffer, texture }: WebglCoverageImage): void {
    this.gl.deleteFramebuffer(framebuffer);
    this.gl.deleteTexture(texture);
  }

  /** Draws the image over the bound target, whose viewport starts at `x` and `y`. */
  draw(x: number, y: number, image = this.images!.result!): void {
    const { gl } = this;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.copyProgram);
    gl.uniform2i(this.uniform(this.copyProgram, 'u_origin'), x, y);
    this.drawImage(this.copyProgram, image.texture);
    gl.uniform2i(this.uniform(this.copyProgram, 'u_origin'), 0, 0);
  }

  /** Frees the images. The next `begin` creates them again. */
  release(): void {
    const { gl, images } = this;
    if (images === null) return;
    for (const target of [images.layer, images.result, ...images.work]) if (target !== null) this.deleteImage(target);
    gl.deleteTexture(images.levels);
    gl.deleteRenderbuffer(images.depth);
    this.images = null;
  }

  dispose(): void {
    const { gl } = this;
    this.release();
    for (const program of [this.copyProgram, this.depthProgram, this.firstLevelProgram, this.nextLevelProgram]) gl.deleteProgram(program);
    gl.deleteVertexArray(this.vertexArray);
  }

  private drawLevels({ levels, result, work }: Images): void {
    const { gl, levelCount, size } = this;
    const [width, height] = [Math.ceil(size[0] / 2), Math.ceil(size[1] / 2)];
    this.hasLevels = true;
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, width, height);
    for (let level = 0; level < levelCount; level += 1) {
      const program = level === 0 ? this.firstLevelProgram : this.nextLevelProgram;
      gl.useProgram(program);
      if (level === 0) {
        gl.uniform2i(this.uniform(program, 'u_size'), ...size);
      } else {
        gl.uniform2i(this.uniform(program, 'u_size'), width, height);
        gl.uniform1i(this.uniform(program, 'u_reach'), 2 ** (level - 1));
      }
      // A texture cannot be read while one of its layers is the target, so each level is copied.
      gl.bindFramebuffer(gl.FRAMEBUFFER, work[level & 1]!.framebuffer);
      this.drawImage(program, level === 0 ? result!.texture : work[(level + 1) & 1]!.texture);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, levels);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, level, 0, 0, width, height);
    }
  }

  /** Tells the graphics card which pixels are covered. A mark that shows in a few pixels then only costs those. */
  private drawDepth(images: Images): void {
    const { gl, size: [width, height] } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, images.layer.framebuffer);
    if (images.depth === null) {
      images.depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, images.depth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, images.width, images.height);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, images.depth);
    }
    gl.viewport(0, 0, width, height);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.clearDepth(1);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.depthFunc(gl.ALWAYS);
    gl.depthRange(0, 0);
    gl.colorMask(false, false, false, false);
    this.drawImage(this.depthProgram ??= createWebglProgram(gl, FULL_VERTEX_SHADER, DEPTH_SHADER), images.result!.texture);
    gl.colorMask(true, true, true, true);
    gl.depthRange(0, 1);
    gl.depthFunc(gl.LESS);
    gl.depthMask(false);
    gl.disable(gl.DEPTH_TEST);
  }

  private drawImage(program: WebGLProgram, texture: WebGLTexture): void {
    const { gl } = this;
    gl.useProgram(program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(this.uniform(program, 'u_source'), 0);
    gl.bindVertexArray(this.vertexArray);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  private uniform(program: WebGLProgram, name: string): WebGLUniformLocation | null {
    let locations = this.uniforms.get(program);
    if (locations === undefined) this.uniforms.set(program, locations = new Map());
    let location = locations.get(name);
    if (location === undefined) locations.set(name, location = this.gl.getUniformLocation(program, name));
    return location;
  }

  private createImages(width: number, height: number, levelCount: number): Images {
    const { gl } = this;
    const [levelWidth, levelHeight] = [Math.ceil(width / 2), Math.ceil(height / 2)];
    const levels = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, levels);
    this.setNearest(gl.TEXTURE_2D_ARRAY);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, levelWidth, levelHeight, levelCount);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    return {
      depth: null, height,
      layer: this.createTarget(this.format, width, height),
      levelCount, levels,
      result: null,
      width,
      work: [this.createTarget(gl.R8, levelWidth, levelHeight), this.createTarget(gl.R8, levelWidth, levelHeight)],
    };
  }

  private createTarget(format: number, width: number, height: number): Target {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    this.setNearest(gl.TEXTURE_2D);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    return { framebuffer, texture };
  }

  private setNearest(target: number): void {
    const { gl } = this;
    for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(target, name, gl.NEAREST);
  }
}
