import { LINE_END_STEPS, THIN_LINE_PX } from '../../m-line/core/shaders.js';

/** The same drawing as the WebGL2 shaders in `m-line/core/shaders.ts`. */
export const LINE_WEBGPU_SHADER = `
struct Uniforms {
  canvas: vec2f,
  opacity: f32,
  baseline: f32,
  // Scale and place of a prepared picture.
  transform: vec4f,
  steps: i32,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct Point {
  @location(0) start: vec2f,
  @location(1) color: vec4f,
  @location(2) style: u32,
  @location(3) distance: f32,
  @location(4) end: vec2f,
}

struct LineOutput {
  @builtin(position) clip: vec4f,
  @location(0) @interpolate(flat, either) color: vec4f,
  @location(1) position: vec2f,
  // Distance along the pattern, length, share along X and radius.
  @location(2) @interpolate(flat, either) line: vec4f,
  @location(3) @interpolate(flat, either) dash: u32,
}

const HIDDEN = vec4f(2.0, 2.0, 2.0, 1.0);

fn toCanvas(point: vec2f) -> vec2f {
  return point * uniforms.transform.xy + uniforms.transform.zw;
}

fn toClip(pixel: vec2f, style: u32, layer: f32) -> vec4f {
  let depth = 1.0 - (f32(style >> 16u) + 1.0) / 65537.0;
  return vec4f(
    pixel.x / uniforms.canvas.x * 2.0 - 1.0, 1.0 - pixel.y / uniforms.canvas.y * 2.0, layer + depth * 0.5, 1.0,
  );
}

@vertex fn lineVertex(@builtin(vertex_index) vertex: u32, point: Point) -> LineOutput {
  var output: LineOutput;
  let width = f32(point.style & 8191u) / 32.0;
  if (width == 0.0) {
    output.clip = HIDDEN;
    return output;
  }
  let dash = (point.style >> 13u) & 7u;
  let start = toCanvas(point.start);
  let delta = toCanvas(point.end) - start;
  let len = length(delta);
  let along = select(vec2f(1.0, 0.0), delta / max(len, 1e-20), len > 0.0);
  let radius = width * 0.5;
  let station = i32(vertex / 2u);
  let isEnd = station > uniforms.steps;
  var corner = vec2f(-1.0, 1.0);
  if (width > ${THIN_LINE_PX}.0 || uniforms.steps > ${LINE_END_STEPS}) {
    let angle = f32(select(station, 2 * uniforms.steps + 1 - station, isEnd)) / f32(uniforms.steps) * 1.57079633;
    corner = vec2f(-cos(angle), sin(angle));
  }
  let position = vec2f(
    select(corner.x * radius, len - corner.x * radius, isEnd),
    select(-1.0, 1.0, vertex % 2u == 0u) * corner.y * radius,
  );
  let pixel = start + along * position.x + vec2f(-along.y, along.x) * position.y;
  output.clip = toClip(pixel, point.style, 0.0);
  output.color = point.color;
  output.position = position;
  output.line = vec4f(point.distance, len, select(1.0, abs(along.x), dash > 4u), radius);
  output.dash = dash & 3u;
  return output;
}

fn beyond(at: f32, center: f32, size: f32, period: f32) -> f32 {
  let shifted = at - center + period * 0.5;
  return abs(shifted - period * floor(shifted / period) - period * 0.5) - size * 0.5;
}

// Solid lines do without \`discard\`, which keeps some GPUs from skipping hidden pixels early.
@fragment fn solidFragment(input: LineOutput) -> @location(0) vec4f {
  return vec4f(input.color.rgb, input.color.a * uniforms.opacity);
}

@fragment fn lineFragment(input: LineOutput) -> @location(0) vec4f {
  var alpha = 1.0;
  if (input.dash != 0u) {
    let unit = max(2.0, input.line.w * 2.0);
    let at = input.line.x + clamp(input.position.x, 0.0, input.line.y) * input.line.z;
    var past = beyond(at, 0.0, 0.0, unit * 2.5);
    if (input.dash == 1u) {
      past = beyond(at, unit * 1.5, unit * 3.0, unit * 6.0);
    } else if (input.dash == 3u) {
      past = min(beyond(at, unit * 1.5, unit * 3.0, unit * 9.0), beyond(at, unit * 6.0, 0.0, unit * 9.0));
    }
    if (past > 0.0) {
      alpha = clamp(input.line.w + 0.5 - length(vec2f(past, input.position.y)), 0.0, 1.0);
    }
    if (alpha <= 0.0) {
      discard;
    }
  }
  return vec4f(input.color.rgb, input.color.a * alpha * uniforms.opacity);
}

struct AreaOutput {
  @builtin(position) clip: vec4f,
  @location(0) @interpolate(flat, either) color: vec4f,
}

@vertex fn areaVertex(@builtin(vertex_index) vertex: u32, point: Point) -> AreaOutput {
  var output: AreaOutput;
  if ((point.style & 8191u) == 0u) {
    output.clip = HIDDEN;
    return output;
  }
  let edge = uniforms.baseline;
  let start = toCanvas(point.start);
  let end = toCanvas(point.end);
  let above = start.y - edge;
  let below = end.y - edge;
  let crosses = above * below < 0.0;
  let crossing = mix(start, end, select(0.0, above / (above - below), crosses));
  let startEdge = vec2f(start.x, edge);
  let endEdge = vec2f(end.x, edge);
  let middle = select(end, crossing, crosses);
  var corners = array<vec2f, 6>(
    start, startEdge, middle, middle, select(startEdge, endEdge, crosses), select(endEdge, end, crosses),
  );
  output.clip = toClip(corners[vertex], point.style, 0.5);
  output.color = point.color;
  return output;
}

@fragment fn areaFragment(input: AreaOutput) -> @location(0) vec4f {
  return vec4f(input.color.rgb, input.color.a * uniforms.opacity);
}
`;

/** What a frame showed before, under something new. */
export const PICTURE_WEBGPU_SHADER = `
@group(0) @binding(0) var picture: texture_2d<f32>;

@vertex fn pictureVertex(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment fn pictureFragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  return textureLoad(picture, vec2i(position.xy), 0);
}
`;
