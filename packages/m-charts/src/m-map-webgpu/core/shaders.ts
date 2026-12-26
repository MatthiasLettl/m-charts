import { POLAR_STEPS, POLAR_STRETCH } from '../../m-map/core/mercator.js';
import { MAP_UNIFORM_FIELDS } from '../../m-map/core/uniforms.js';
import { createCoverageTest } from '../../plot-engine-webgpu/core/coverage.js';

/** The shaders of the WebGL2 renderer in WGSL. */
export const MAP_WEBGPU_SHADER = `
struct Values {
${MAP_UNIFORM_FIELDS.map(([name, type]) => `  ${name}: vec4${type === 'uint' ? 'u' : 'f'},`).join('\n')}
}

@group(0) @binding(0) var<uniform> u: Values;
@group(1) @binding(0) var<storage, read> flags: array<u32>;
@group(2) @binding(0) var coveredLevels: texture_2d_array<f32>;

const PI = 3.14159265359;
const WORLD = 4294967296.0;
const EARTH_RADIUS = 6371008.8;
const POLAR_STEPS = ${POLAR_STEPS}u;
const POLAR_STRETCH = ${POLAR_STRETCH.toFixed(3)};
const HIDDEN = vec4f(2.0, 2.0, 2.0, 1.0);

fn difference(to: u32, start: u32) -> f32 {
  return select(-f32(start - to), f32(to - start), to >= start);
}

// What a globe adds to Y near the poles, see mercator.ts.
fn beyondMercator(y: u32) -> f32 {
  if (y < POLAR_STEPS) {
    return -f32(POLAR_STEPS - y) * POLAR_STRETCH;
  }
  let south = y + POLAR_STEPS;
  return select(0.0, f32(south) * POLAR_STRETCH, south < POLAR_STEPS);
}

// Steps from the center and what a globe adds to Y. Integers keep every digit, and X takes the shorter way around the world.
fn fromCenter(position: vec2u) -> vec3f {
  return vec3f(f32(bitcast<i32>(position.x - u.origin.x)), difference(position.y, u.origin.y), beyondMercator(position.y));
}

// Clip X, Y and W, and the distance in front of the horizon of the globe.
fn project(delta: vec3f, altitude: f32) -> vec4f {
  let globeness = u.scale.w;
  var clip = vec4f(0.0, 0.0, 0.0, 1.0);
  if (globeness < 1.0) {
    // The world ends before the poles.
    let y = select(clamp(delta.y + delta.z, -f32(u.origin.y), WORLD - f32(u.origin.y)), delta.y, delta.z == 0.0);
    let local = vec4f(vec2f(delta.x, y) * u.scale.x + vec2f(u.look.w, 0.0), altitude * u.scale.y, 1.0);
    clip = vec4f(dot(u.mercatorX, local), dot(u.mercatorY, local), dot(u.mercatorW, local), 1.0);
  }
  if (globeness > 0.0) {
    let angleX = delta.x / WORLD * 2.0 * PI;
    let angleM = -(delta.y + delta.z) / WORLD * 2.0 * PI;
    let coshM = cosh(u.center.x + angleM);
    let halfX = sin(angleX * 0.5);
    let halfM = sinh(angleM * 0.5);
    let height = altitude / EARTH_RADIUS;
    let local = vec4f(u.scale.z * vec3f(
      (1.0 + height) * sin(angleX) / coshM,
      -(1.0 + height) * (2.0 * cosh(u.center.x + angleM * 0.5) * halfM / u.center.y + u.center.z * 2.0 * halfX * halfX) / coshM,
      height - (1.0 + height) * 2.0 * (halfM * halfM + halfX * halfX) / (coshM * u.center.y),
    ), 1.0);
    let globe = vec3f(dot(u.globeX, local), dot(u.globeY, local), dot(u.globeW, local));
    clip = vec4f(mix(clip.xyz, globe, globeness), select(1.0, dot(u.horizon, local), globeness > 0.999));
  }
  return clip;
}

// Rows that stand for others are as visible as all of them together.
fn toOutput(color: vec4f) -> vec4f {
  let alpha = clamp(color.a * u.look.x, 0.0, 1.0);
  return vec4f(color.rgb, select(alpha, 1.0 - pow(1.0 - alpha, u.look.y), u.look.y > 1.0));
}

struct PointOutput {
  @builtin(position) position: vec4f,
  @location(0) local: vec2f,
  @location(1) @interpolate(flat) color: vec4f,
  @location(2) @interpolate(flat) radius: f32,
  @location(3) @interpolate(flat) shape: u32,
}

struct Mark {
  // In clip space.
  center: vec2f,
  isVisible: bool,
  radius: f32,
  shape: u32,
  up: vec2f,
}

fn placeMark(row: u32, position: vec2u, look: vec2u, altitude: f32) -> Mark {
  var mark: Mark;
  if (u.origin.z == 1u && ((flags[row >> 5u] >> (row & 31u)) & 1u) == 0u) {
    return mark;
  }
  let delta = fromCenter(position);
  let clip = project(delta, altitude);
  if (clip.z < u.center.w || clip.w < 0.0) {
    return mark;
  }
  let style = look.y;
  let radius = max(f32(style & 4095u) / 16.0 * u.view.w * u.view.z, 1.0) + u.look.z * u.view.z;
  let center = clip.xy / clip.z;
  let shape = (style >> 12u) & 7u;
  let angle = f32(style >> 16u) / 65536.0 * 2.0 * PI;
  var up = vec2f(-sin(angle), cos(angle));
  if (((style >> 15u) & 1u) == 1u) {
    // Towards the direction on the ground.
    let ahead = project(delta + vec3f(up.x, -up.y, 0.0) * 8.0 / u.scale.x, altitude);
    let way = (ahead.xy / ahead.z - center) * u.view.xy;
    if (length(way) > 0.0) {
      up = normalize(way);
    }
  }
  return Mark(center, true, radius, shape, up);
}

// The center of a pin is above its position.
fn getRaise(mark: Mark) -> f32 {
  return select(0.0, mark.radius - u.look.z * u.view.z, mark.shape == 3u);
}

fn drawMark(mark: Mark, vertex: u32, look: vec2u) -> PointOutput {
  var out: PointOutput;
  out.position = HIDDEN;
  if (!mark.isVisible) {
    return out;
  }
  let up = mark.up;
  // Room for smooth edges.
  let size = mark.radius + 1.0;
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let offset = vec2f(up.y, -up.x) * corner.x * size + up * (corner.y * size + getRaise(mark));
  out.position = vec4f(mark.center + offset * 2.0 / u.view.xy, 0.0, 1.0);
  out.local = corner * size / mark.radius;
  out.color = toOutput(select(unpack4x8unorm(look.x), u.haloColor, u.look.z > 0.0));
  out.radius = mark.radius;
  out.shape = mark.shape;
  return out;
}

@vertex fn pointVertex(
  @builtin(vertex_index) vertex: u32, @builtin(instance_index) row: u32,
  @location(0) position: vec2u, @location(1) look: vec2u, @location(2) altitude: f32,
) -> PointOutput {
  return drawMark(placeMark(row, position, look, altitude), vertex, look);
}
${createCoverageTest('u.origin.w')}
// The same for images of many rows, without the marks that others cover.
@vertex fn imageVertex(
  @builtin(vertex_index) vertex: u32, @builtin(instance_index) row: u32,
  @location(0) position: vec2u, @location(1) look: vec2u, @location(2) altitude: f32,
) -> PointOutput {
  var mark = placeMark(row, position, look, altitude);
  let up = mark.up;
  let raise = getRaise(mark);
  let center = (mark.center * vec2f(0.5, -0.5) + 0.5) * u.view.xy + vec2f(up.x, -up.y) * raise;
  // A turned square reaches further.
  let reach = (mark.radius + 1.0) * select(abs(up.x) + abs(up.y), 1.0, mark.shape == 0u);
  mark.isVisible = mark.isVisible && !isCovered(center, reach);
  return drawMark(mark, vertex, look);
}

// Distance from the edge of a shape with the size 1. Negative inside.
fn getDistance(p: vec2f, shape: u32) -> f32 {
  let side = abs(p.x);
  if (shape == 1u) {
    return max(side, abs(p.y)) - 1.0;
  }
  if (shape == 2u) {
    return max(-1.0 - p.y, (side * 2.0 + p.y - 1.0) / 2.236);
  }
  if (shape == 3u) {
    let head = length(p - vec2f(0.0, 0.22)) - 0.62;
    return min(head, max(max(-1.0 - p.y, p.y + 0.18), (side - (p.y + 1.0) * 0.39) / 1.073));
  }
  if (shape == 4u) {
    let shaft = max(max(-1.0 - p.y, p.y - 0.2), side - 0.28);
    return min(shaft, max(-p.y, (side - (1.0 - p.y) * 0.82) / 1.293));
  }
  return length(p) - 1.0;
}

@fragment fn pointFragment(in: PointOutput) -> @location(0) vec4f {
  let alpha = in.color.a * clamp(0.5 - getDistance(in.local, in.shape) * in.radius, 0.0, 1.0);
  return vec4f(in.color.rgb * alpha, alpha);
}

struct StrokeOutput {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec4f,
  @location(1) place: vec2f,
  @location(2) @interpolate(flat) length: f32,
  @location(3) @interpolate(flat) radius: f32,
  // Kind of the pattern, its size in pixels, and the part of it at the start.
  @location(4) @interpolate(flat) dash: vec3f,
}

@vertex fn strokeVertex(
  @builtin(vertex_index) vertex: u32,
  @location(0) position: vec2u, @location(1) look: vec2u, @location(2) distance: u32, @location(3) altitude: f32,
  @location(4) next: vec2u, @location(5) nextAltitude: f32,
) -> StrokeOutput {
  var out: StrokeOutput;
  out.position = HIDDEN;
  let style = look.y;
  if ((style & 8191u) == 0u) {
    return out;
  }
  var start = fromCenter(position);
  // The end follows from the start, so that both are on the same side of the world.
  let way = vec2f(f32(bitcast<i32>(next.x - position.x)), difference(next.y, position.y));
  // On a flat map the stroke is on the copy of the world that is closest to its middle.
  let middle = start.x + way.x * 0.5;
  if (u.scale.w == 0.0) {
    start.x += select(select(0.0, WORLD, middle < -WORLD * 0.5), -WORLD, middle > WORLD * 0.5);
  }
  let a = project(start, altitude);
  let b = project(vec3f(start.xy + way, beyondMercator(next.y)), nextAltitude);
  // Leaves out what is behind the camera or on the back of the globe.
  var first = 0.0;
  var last = 1.0;
  let limits = array(vec2f(a.z, b.z) - u.center.w, vec2f(a.w, b.w));
  for (var index = 0; index < 2; index += 1) {
    let limit = limits[index];
    if (limit.x < 0.0 && limit.y < 0.0) {
      return out;
    }
    if (limit.x < 0.0) {
      first = max(first, limit.x / (limit.x - limit.y));
    }
    if (limit.y < 0.0) {
      last = min(last, limit.x / (limit.x - limit.y));
    }
  }
  if (first > last) {
    return out;
  }
  let clipA = mix(a, b, first);
  let clipB = mix(a, b, last);
  let pixelA = clipA.xy / max(clipA.z, u.center.w) * 0.5 * u.view.xy;
  let pixelB = clipB.xy / max(clipB.z, u.center.w) * 0.5 * u.view.xy;
  let delta = pixelB - pixelA;
  let len = length(delta);
  let along = select(vec2f(1.0, 0.0), delta / max(len, 1e-9), len > 0.0);
  let width = max(f32(style & 8191u) / 32.0 * u.view.w * u.view.z, 1.0);
  let radius = width * 0.5 + u.look.z * u.view.z;
  let steps = i32(u.stroke.z);
  let station = i32(vertex / 2u);
  let isEnd = station > steps;
  var corner = vec2f(-1.0, 1.0);
  if (steps > 0) {
    let angle = f32(select(station, 2 * steps + 1 - station, isEnd)) / f32(steps) * 1.57079633;
    corner = vec2f(-cos(angle), sin(angle));
  }
  let place = vec2f(
    select(corner.x * radius, len - corner.x * radius, isEnd),
    select(-1.0, 1.0, vertex % 2u == 0u) * corner.y * radius,
  );
  let pixel = pixelA + along * place.x + vec2f(-along.y, along.x) * place.y;
  let depth = u.stroke.x - (f32(style >> 16u) + 1.0) * u.stroke.y;
  out.position = vec4f(pixel * 2.0 / u.view.xy, depth, 1.0);
  out.color = toOutput(select(unpack4x8unorm(look.x), u.haloColor, u.look.z > 0.0));
  out.place = place;
  out.length = len;
  out.radius = radius;
  let dash = (style >> 13u) & 3u;
  if (dash != 0u && u.look.z == 0.0) {
    // A pattern as long as a power of two starts at the same place in every part of a path.
    let size = select(select(9.0, 2.5, dash == 2u), 6.0, dash == 1u) * max(2.0, width) / u.view.z;
    let bits = u32(clamp(floor(log2(size / u.scale.x) + 0.5), 1.0, 31.0));
    let period = f32(1u << bits);
    let total = length(way);
    let phase = f32(distance & ((1u << bits) - 1u)) / period + total * first / period;
    let count = total * (last - first) / period;
    out.dash = vec3f(f32(dash), select(1.0, len / max(count, 1e-9), count > 0.0), fract(phase));
  }
  return out;
}

// Distance past the end of a dash that is on for "size" around "center".
fn beyond(at: f32, center: f32, size: f32, period: f32) -> f32 {
  let shifted = at - center + period * 0.5;
  return abs(shifted - floor(shifted / period) * period - period * 0.5) - size * 0.5;
}

@fragment fn strokeFragment(in: StrokeOutput) -> @location(0) vec4f {
  var alpha = in.color.a;
  if (in.dash.x > 0.0) {
    let period = in.dash.y;
    let at = in.dash.z * period + clamp(in.place.x, 0.0, in.length);
    var past = min(beyond(at, period * 0.2, period * 0.4 - in.radius, period), beyond(at, period * 0.7, 0.0, period));
    if (in.dash.x == 1.0) {
      past = beyond(at, period * 0.25, period * 0.5 - in.radius, period);
    } else if (in.dash.x == 2.0) {
      past = beyond(at, 0.0, 0.0, period);
    }
    if (past > 0.0) {
      alpha *= clamp(in.radius + 0.5 - length(vec2f(past, in.place.y)), 0.0, 1.0);
    }
    if (alpha <= 0.0) {
      discard;
    }
  }
  return vec4f(in.color.rgb * alpha, alpha);
}
`;
