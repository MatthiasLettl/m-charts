import { QUAD_CORNER_GLSL, READ_RECORD_GLSL } from '../../../plot-engine/core/webglRecords.js';

export interface FastScatterProgramMetrics {
  fragmentCompileMs: number;
  linkMs: number;
  shaderCompileMs: number;
  vertexCompileMs: number;
}

/**
 * One instance per bubble. A computer without a graphics card runs each of them as a draw of its own and gets
 * all corners in one draw instead. Graphics cards read bubbles much faster from a buffer than from a texture.
 */
const createBubbleVertexShader = (isInstanced: boolean) => `#version 300 es
precision highp float;

${isInstanced ? 'layout(location = 0) in vec4 a_bubble;' : `uniform highp sampler2D u_bubbles;${READ_RECORD_GLSL}`}
${QUAD_CORNER_GLSL}
uniform vec2 u_xRange;
uniform vec2 u_yRange;
uniform vec4 u_color;
// The radius in device pixels with one row, of every further row, and the largest one. Then whether to leave out bubbles outside of the view.
uniform vec4 u_radii;
uniform float u_opacityScale;
uniform float u_themeAlphaScaleMultiplier;
uniform float u_themeColorMixAmount;
uniform vec3 u_themeColorMixColor;
uniform vec2 u_viewportSizePx;

out vec4 v_color;
out float v_hovered;
out float v_radiusPx;
out float v_selectedFraction;
out vec2 v_local;

void main() {
  // X, Y, the rows past the first, and the selected share, plus 2 when hovered.
  vec4 bubble = ${isInstanced ? 'a_bubble' : 'readRecord(u_bubbles, gl_VertexID / 6)'};
  vec2 corner = getQuadCorner() * 2.0 - 1.0;
  float xSpan = max(u_xRange.y - u_xRange.x, 1e-9);
  float ySpan = max(u_yRange.y - u_yRange.x, 1e-9);
  float clipX = ((bubble.x - u_xRange.x) / xSpan) * 2.0 - 1.0;
  float clipY = ((bubble.y - u_yRange.x) / ySpan) * 2.0 - 1.0;
  // While the view moves, bubbles come in that were not there when the radii were chosen.
  float radiusPx = max(min(u_radii.x + u_radii.y * bubble.z, u_radii.z), 1.0);
  vec2 glyphClipSize = vec2(
    (radiusPx / max(u_viewportSizePx.x, 1.0)) * 2.0,
    (radiusPx / max(u_viewportSizePx.y, 1.0)) * 2.0
  );
  // A buffer with all bubbles also has those that the counts for this view leave out.
  bool culled = u_radii.w > 0.0 && (
    bubble.x < u_xRange.x || bubble.x > u_xRange.y ||
    bubble.y < u_yRange.x || bubble.y > u_yRange.y);

  v_color = vec4(
    mix(u_color.rgb, u_themeColorMixColor, clamp(u_themeColorMixAmount, 0.0, 1.0)),
    u_color.a * clamp(u_themeAlphaScaleMultiplier * u_opacityScale, 0.0, 4.0)
      * (culled ? 0.0 : 1.0)
  );
  v_hovered = bubble.w >= 2.0 ? 1.0 : 0.0;
  v_radiusPx = radiusPx;
  v_selectedFraction = clamp(bubble.w - 2.0 * v_hovered, 0.0, 1.0);
  v_local = corner;

  gl_Position = culled
    ? vec4(2.0, 2.0, 0.0, 1.0)
    : vec4(vec2(clipX, clipY) + corner * glyphClipSize, 0.0, 1.0);
}
`;

const BUBBLE_FRAGMENT_SHADER_SOURCE = `#version 300 es
precision mediump float;

uniform vec4 u_hoverOverlayColor;
uniform vec4 u_selectedOverlayColor;

in vec4 v_color;
in float v_hovered;
in float v_radiusPx;
in float v_selectedFraction;
in vec2 v_local;

out vec4 outColor;

void main() {
  float distanceFromCenter = length(v_local);
  if (distanceFromCenter > 1.0 || v_color.a <= 0.0) {
    discard;
  }

  float edgeSoftness = max(0.75 / max(v_radiusPx, 1.0), 0.0025);
  float fillMask = 1.0 - smoothstep(1.0 - edgeSoftness, 1.0, distanceFromCenter);
  vec4 color = vec4(v_color.rgb, v_color.a * fillMask);

  if (v_selectedFraction > 0.0) {
    color.rgb = mix(
      color.rgb,
      u_selectedOverlayColor.rgb,
      min(0.25, 0.08 + v_selectedFraction * 0.22)
    );
  }

  float selectedRingPx = v_selectedFraction > 0.0
    ? min(4.0, 1.25 + v_selectedFraction * 2.75)
    : 0.0;
  float hoverRingPx = v_hovered > 0.5
    ? min(5.0, max(2.0, v_radiusPx * 0.14))
    : 0.0;
  float selectedThreshold = 1.0 - (selectedRingPx / max(v_radiusPx, 1.0));
  float hoverThreshold = 1.0 - (hoverRingPx / max(v_radiusPx, 1.0));
  float selectedRingMask = v_selectedFraction > 0.0
    ? smoothstep(selectedThreshold, min(1.0, selectedThreshold + edgeSoftness * 3.0), distanceFromCenter)
    : 0.0;
  float hoverRingMask = v_hovered > 0.5
    ? smoothstep(hoverThreshold, min(1.0, hoverThreshold + edgeSoftness * 3.0), distanceFromCenter)
    : 0.0;

  if (selectedRingMask > 0.0) {
    vec4 selectedColor = vec4(
      u_selectedOverlayColor.rgb,
      u_selectedOverlayColor.a * min(1.0, 0.45 + v_selectedFraction * 0.55)
    );
    color = mix(color, selectedColor, selectedRingMask);
  }

  if (hoverRingMask > 0.0) {
    color = mix(color, u_hoverOverlayColor, hoverRingMask);
  }

  if (color.a <= 0.0) {
    discard;
  }

  outColor = color;
}
`;

/** One triangle over the whole plot. */
const HEATMAP_VERTEX_SHADER_SOURCE = `#version 300 es
void main() {
  gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
}
`;

const HEATMAP_FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform float u_borderAlpha;
uniform vec4 u_borderColor;
// Red, green and blue as one number, opacity, the selected share, and whether it is hovered.
uniform highp sampler2D u_cells;
uniform vec2 u_cellSizePx;
// The place of the first pixel of the canvas, counted in cells, and the cells per pixel.
uniform vec4 u_grid;
uniform ivec2 u_gridSize;
uniform vec4 u_hoverOverlayColor;
uniform float u_opacityScale;
uniform vec4 u_selectedOverlayColor;

out vec4 outColor;
${READ_RECORD_GLSL}

void main() {
  vec2 place = u_grid.xy + gl_FragCoord.xy * u_grid.zw;
  vec2 cell = floor(place);
  if (any(lessThan(cell, vec2(0.0))) || any(greaterThanEqual(cell, vec2(u_gridSize)))) discard;
  vec4 record = readRecord(u_cells, int(cell.y) * u_gridSize.x + int(cell.x));
  if (record.y <= 0.0) discard;

  int rgb = int(record.x);
  vec4 color = vec4(vec3(rgb >> 16, rgb >> 8 & 255, rgb & 255) / 255.0, clamp(record.y * u_opacityScale, 0.0, 1.0));
  float selectedFraction = record.z;
  bool isHovered = record.w > 0.0;
  // From the middle of the cell to its edges.
  vec2 edge = abs((place - cell) * 2.0 - 1.0);
  float farEdge = max(edge.x, edge.y);

  if (selectedFraction > 0.0) {
    color.rgb = mix(
      color.rgb,
      u_selectedOverlayColor.rgb,
      min(0.26, 0.08 + selectedFraction * 0.24)
    );
  }

  float minHalfSizePx = max(1.0, min(u_cellSizePx.x, u_cellSizePx.y) * 0.5);
  float selectedRingPx = selectedFraction > 0.0
    ? min(4.0, 1.0 + selectedFraction * 3.0)
    : 0.0;
  float hoverRingPx = isHovered ? 3.0 : 0.0;
  float selectedThreshold = 1.0 - (selectedRingPx / minHalfSizePx);
  float hoverThreshold = 1.0 - (hoverRingPx / minHalfSizePx);
  float selectedRingMask = selectedFraction > 0.0
    ? smoothstep(selectedThreshold, min(1.0, selectedThreshold + 0.06), farEdge)
    : 0.0;
  float hoverRingMask = isHovered
    ? smoothstep(hoverThreshold, min(1.0, hoverThreshold + 0.06), farEdge)
    : 0.0;

  if (u_borderAlpha > 0.0) {
    float borderThresholdX = 1.0 - (2.0 / max(u_cellSizePx.x, 1.0));
    float borderThresholdY = 1.0 - (2.0 / max(u_cellSizePx.y, 1.0));
    float borderMask = max(
      smoothstep(borderThresholdX, min(1.0, borderThresholdX + 0.08), edge.x),
      smoothstep(borderThresholdY, min(1.0, borderThresholdY + 0.08), edge.y)
    );
    color = mix(color, vec4(u_borderColor.rgb, max(color.a, u_borderColor.a)), borderMask * u_borderAlpha);
  }

  if (selectedRingMask > 0.0) {
    color = mix(color, u_selectedOverlayColor, selectedRingMask);
  }

  if (hoverRingMask > 0.0) {
    color = mix(color, u_hoverOverlayColor, hoverRingMask);
  }

  if (color.a <= 0.0) {
    discard;
  }

  outColor = color;
}
`;

const BUBBLE_UNIFORMS = [
  'bubbles', 'color', 'hoverOverlayColor', 'opacityScale', 'radii', 'selectedOverlayColor', 'themeAlphaScaleMultiplier', 'themeColorMixAmount',
  'themeColorMixColor', 'viewportSizePx', 'xRange', 'yRange',
] as const;
const HEATMAP_UNIFORMS = [
  'borderAlpha', 'borderColor', 'cells', 'cellSizePx', 'grid', 'gridSize', 'hoverOverlayColor', 'opacityScale', 'selectedOverlayColor',
] as const;

export type ScatterBubbleProgram = ReturnType<typeof createScatterBubbleProgram>;
export type ScatterHeatmapProgram = ReturnType<typeof createScatterHeatmapProgram>;

export function createScatterBubbleProgram(gl: WebGL2RenderingContext, isInstanced: boolean) {
  return createProgramWithUniforms(gl, createBubbleVertexShader(isInstanced), BUBBLE_FRAGMENT_SHADER_SOURCE, BUBBLE_UNIFORMS);
}

export function createScatterHeatmapProgram(gl: WebGL2RenderingContext) {
  return createProgramWithUniforms(gl, HEATMAP_VERTEX_SHADER_SOURCE, HEATMAP_FRAGMENT_SHADER_SOURCE, HEATMAP_UNIFORMS);
}

function createProgramWithUniforms<Name extends string>(
  gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string, names: readonly Name[],
) {
  const created = createProgram(gl, vertexSource, fragmentSource);
  return {
    ...created,
    uniforms: Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(created.program, `u_${name}`)])) as Record<Name, WebGLUniformLocation | null>,
  };
}

export function createProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
): { metrics: FastScatterProgramMetrics; program: WebGLProgram } {
  const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();

  if (program === null) {
    gl.deleteShader(vertexShader.shader);
    gl.deleteShader(fragmentShader.shader);
    throw new Error('Fast scatter WebGL2 point program could not be allocated.');
  }

  gl.attachShader(program, vertexShader.shader);
  gl.attachShader(program, fragmentShader.shader);
  const linkStartedAt = performance.now();
  gl.linkProgram(program);
  const linkMs = performance.now() - linkStartedAt;
  gl.deleteShader(vertexShader.shader);
  gl.deleteShader(fragmentShader.shader);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) ?? 'no linker log available';
    gl.deleteProgram(program);
    throw new Error(`Fast scatter WebGL2 point program failed to link: ${info}`);
  }

  return {
    metrics: {
      fragmentCompileMs: fragmentShader.compileMs,
      linkMs,
      shaderCompileMs: vertexShader.compileMs + fragmentShader.compileMs,
      vertexCompileMs: vertexShader.compileMs,
    },
    program,
  };
}

function createShader(
  gl: WebGL2RenderingContext,
  shaderType: number,
  source: string,
): { compileMs: number; shader: WebGLShader } {
  const shader = gl.createShader(shaderType);

  if (shader === null) {
    throw new Error('Fast scatter WebGL2 point shader could not be allocated.');
  }

  gl.shaderSource(shader, source);
  const compileStartedAt = performance.now();
  gl.compileShader(shader);
  const compileMs = performance.now() - compileStartedAt;

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? 'no compiler log available';
    gl.deleteShader(shader);
    throw new Error(`Fast scatter WebGL2 point shader failed to compile: ${info}`);
  }

  return { compileMs, shader };
}
