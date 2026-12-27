import { COVERAGE_GLSL } from '../../plot-engine/core/webglCoverage.js';
import { READ_WORDS_GLSL } from '../../plot-engine/core/webglRecords.js';
import { STROKE_WORDS } from './buffers.js';
import { POLAR_STEPS, POLAR_STRETCH } from './mercator.js';
import { MAP_UNIFORM_FIELDS } from './uniforms.js';

const VERSION = '#version 300 es\n';
const HEADER = `
precision highp float;
precision highp int;
layout(std140) uniform Values {
${MAP_UNIFORM_FIELDS.map(([name, type]) => `  ${type === 'uint' ? 'uvec4' : 'vec4'} ${name};`).join('\n')}
} u;
`;

const PROJECTION = `
const float PI = 3.14159265359;
const float WORLD = 4294967296.0;
const float EARTH_RADIUS = 6371008.8;
const uint POLAR_STEPS = ${POLAR_STEPS}u;
const float POLAR_STRETCH = ${POLAR_STRETCH.toFixed(3)};

// What a globe adds to Y near the poles, see mercator.ts.
float beyondMercator(uint y) {
  return y < POLAR_STEPS ? -float(POLAR_STEPS - y) * POLAR_STRETCH
    : y > 0u - POLAR_STEPS ? float(y + POLAR_STEPS) * POLAR_STRETCH : 0.0;
}

// Steps from the center and what a globe adds to Y. Integers keep every digit, and X takes the shorter way around the world.
vec3 fromCenter(uvec2 position) {
  float y = position.y >= u.origin.y ? float(position.y - u.origin.y) : -float(u.origin.y - position.y);
  return vec3(float(int(position.x - u.origin.x)), y, beyondMercator(position.y));
}

// Clip X, Y and W, and the distance in front of the horizon of the globe.
vec4 project(vec3 delta, float altitude) {
  float globeness = u.scale.w;
  vec4 clip = vec4(0.0, 0.0, 0.0, 1.0);
  if (globeness < 1.0) {
    // The world ends before the poles.
    float y = delta.z == 0.0 ? delta.y : clamp(delta.y + delta.z, -float(u.origin.y), WORLD - float(u.origin.y));
    vec4 local = vec4(vec2(delta.x, y) * u.scale.x + vec2(u.look.w, 0.0), altitude * u.scale.y, 1.0);
    clip.xyz = vec3(dot(u.mercatorX, local), dot(u.mercatorY, local), dot(u.mercatorW, local));
  }
  if (globeness > 0.0) {
    float angleX = delta.x / WORLD * 2.0 * PI;
    float angleM = -(delta.y + delta.z) / WORLD * 2.0 * PI;
    float coshM = cosh(u.center.x + angleM);
    float halfX = sin(angleX * 0.5);
    float halfM = sinh(angleM * 0.5);
    float height = altitude / EARTH_RADIUS;
    vec4 local = vec4(
      (1.0 + height) * sin(angleX) / coshM,
      -(1.0 + height) * (2.0 * cosh(u.center.x + angleM * 0.5) * halfM / u.center.y + u.center.z * 2.0 * halfX * halfX) / coshM,
      height - (1.0 + height) * 2.0 * (halfM * halfM + halfX * halfX) / (coshM * u.center.y),
      1.0
    );
    local.xyz *= u.scale.z;
    clip.xyz = mix(clip.xyz, vec3(dot(u.globeX, local), dot(u.globeY, local), dot(u.globeW, local)), globeness);
    if (globeness > 0.999) clip.w = dot(u.horizon, local);
  }
  return clip;
}

vec4 unpackColor(uint color) {
  return vec4(uvec4(color, color >> 8u, color >> 16u, color >> 24u) & 255u) / 255.0;
}

// Rows that stand for others are as visible as all of them together.
vec4 toOutput(vec4 color) {
  float alpha = clamp(color.a * u.look.x, 0.0, 1.0);
  return vec4(color.rgb, u.look.y > 1.0 ? 1.0 - pow(1.0 - alpha, u.look.y) : alpha);
}
`;

// Images of many rows leave out covered marks. They have one vertex per row when the GPU has points of that size, or else squares as well.
const POINT_VERTEX_SHADER = `${HEADER}${PROJECTION}
layout(location = 0) in uvec2 a_position;
layout(location = 1) in uvec2 a_look;
layout(location = 2) in float a_altitude;
uniform highp usampler2D u_flags;
uniform highp uint u_first;
out vec2 v_local;
flat out vec4 v_color;
flat out float v_radius;
flat out uint v_shape;
#ifdef COVERAGE
// Room around the image, since a point with its center outside of it does not show at all.
uniform float u_padding;
flat out vec2 v_center;
flat out vec2 v_up;
${COVERAGE_GLSL}
#endif

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
#ifdef COVERAGE
  gl_PointSize = 1.0;
#endif
  if (u.origin.z == 1u) {
#ifdef POINTS
    uint row = u_first + uint(gl_VertexID);
#else
    uint row = u_first + uint(gl_InstanceID);
#endif
    uint word = row >> 5u;
    if ((texelFetch(u_flags, ivec2(word & 2047u, word >> 11u), 0).r >> (row & 31u) & 1u) == 0u) return;
  }
  vec3 delta = fromCenter(a_position);
  vec4 clip = project(delta, a_altitude);
  if (clip.z < u.center.w || clip.w < 0.0) return;
  uint style = a_look.y;
  float radius = max(float(style & 4095u) / 16.0 * u.view.w * u.view.z, 1.0) + u.look.z * u.view.z;
  vec2 center = clip.xy / clip.z;
  uint shape = style >> 12u & 7u;
  float angle = float(style >> 16u) / 65536.0 * 2.0 * PI;
  vec2 up = vec2(-sin(angle), cos(angle));
  if ((style >> 15u & 1u) == 1u) {
    // Towards the direction on the ground.
    vec4 ahead = project(delta + vec3(up.x, -up.y, 0.0) * 8.0 / u.scale.x, a_altitude);
    vec2 way = (ahead.xy / ahead.z - center) * u.view.xy;
    up = length(way) > 0.0 ? normalize(way) : up;
  }
  // Room for smooth edges.
  float size = radius + 1.0;
  float raise = shape == 3u ? radius - u.look.z * u.view.z : 0.0;
#ifdef COVERAGE
  v_center = (center * 0.5 + 0.5) * u.view.xy + up * raise;
  // A turned square reaches further.
  float reach = size * (shape == 0u ? 1.0 : abs(up.x) + abs(up.y));
  if (isCovered(v_center, reach)) return;
  v_up = up;
  vec2 place = v_center;
#ifdef POINTS
  gl_PointSize = reach * 2.0;
#else
  place += (vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0) * reach;
#endif
  gl_Position = vec4((place + u_padding) / (u.view.xy + 2.0 * u_padding) * 2.0 - 1.0, 0.0, 1.0);
#else
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec2 offset = vec2(up.y, -up.x) * corner.x * size + up * (corner.y * size + raise);
  gl_Position = vec4(center + offset * 2.0 / u.view.xy, 0.0, 1.0);
  v_local = corner * size / radius;
#endif
  v_color = toOutput(u.look.z > 0.0 ? u.haloColor : unpackColor(a_look.x));
  v_radius = radius;
  v_shape = shape;
}`;

const POINT_FRAGMENT_SHADER = `
precision highp float;
precision highp int;
#ifdef COVERAGE
flat in vec2 v_center;
flat in vec2 v_up;
#else
in vec2 v_local;
#endif
flat in vec4 v_color;
flat in float v_radius;
flat in uint v_shape;
out vec4 color;

// Distance from the edge of a shape with the size 1. Negative inside.
float getDistance(vec2 p) {
  float side = abs(p.x);
  if (v_shape == 1u) return max(side, abs(p.y)) - 1.0;
  if (v_shape == 2u) return max(-1.0 - p.y, (side * 2.0 + p.y - 1.0) / 2.236);
  if (v_shape == 3u) {
    float head = length(p - vec2(0.0, 0.22)) - 0.62;
    return min(head, max(max(-1.0 - p.y, p.y + 0.18), (side - (p.y + 1.0) * 0.39) / 1.073));
  }
  if (v_shape == 4u) {
    float shaft = max(max(-1.0 - p.y, p.y - 0.2), side - 0.28);
    return min(shaft, max(-p.y, (side - (1.0 - p.y) * 0.82) / 1.293));
  }
  return length(p) - 1.0;
}

void main() {
#ifdef COVERAGE
  vec2 offset = (gl_FragCoord.xy - v_center) / v_radius;
  vec2 local = vec2(dot(offset, vec2(v_up.y, -v_up.x)), dot(offset, v_up));
#else
  vec2 local = v_local;
#endif
  float alpha = v_color.a * clamp(0.5 - getDistance(local) * v_radius, 0.0, 1.0);
  color = vec4(v_color.rgb * alpha, alpha);
}`;

/** `POINTS` needs one vertex per row instead of four, and `COVERAGE` leaves out marks that others hide. */
export const createPointShaders = (...names: readonly ('COVERAGE' | 'POINTS')[]): readonly [vertex: string, fragment: string] => {
  const head = VERSION + names.map((name) => `#define ${name}\n`).join('');
  return [head + POINT_VERTEX_SHADER, head + POINT_FRAGMENT_SHADER];
};

/** A strip around the way from one point to the next one, with square or round ends. */
const STROKE_VERTEX_SHADER = `${HEADER}${PROJECTION}
#ifdef RECORDS
uniform highp usampler2D u_records;
// First stroke of the draw.
uniform highp uint u_first;
${READ_WORDS_GLSL}
#else
layout(location = 0) in uvec2 a_from;
layout(location = 1) in uvec2 a_look;
layout(location = 2) in uint a_distance;
layout(location = 3) in float a_altitude;
layout(location = 4) in uvec2 a_to;
layout(location = 5) in float a_toAltitude;
#endif
flat out vec4 v_color;
out vec2 v_position;
flat out float v_length;
flat out float v_radius;
// Kind of the pattern, its size in pixels, and the part of it at the start.
flat out vec3 v_dash;

// The part of the way from a to b where a value changes its sign.
float cut(float a, float b) {
  return a / (a - b);
}

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  int steps = int(u.stroke.z);
  int corners = 4 * (steps + 1);
  int vertex = gl_VertexID % corners;
#ifdef RECORDS
  int word = (int(u_first) + gl_VertexID / corners) * ${STROKE_WORDS};
  uvec4 record = readWords(u_records, word);
  uvec4 next = readWords(u_records, word + 4);
  uvec2 a_from = record.xy;
  uvec2 a_look = record.zw;
  uint a_distance = next.x;
  float a_altitude = uintBitsToFloat(next.y);
  uvec2 a_to = next.zw;
  float a_toAltitude = uintBitsToFloat(readWords(u_records, word + 2 * ${STROKE_WORDS} - 1).x);
#endif
  uint style = a_look.y;
  if ((style & 8191u) == 0u) return;
  vec3 from = fromCenter(a_from);
  // The end follows from the start, so that both are on the same side of the world.
  vec2 way = vec2(float(int(a_to.x - a_from.x)), a_to.y >= a_from.y ? float(a_to.y - a_from.y) : -float(a_from.y - a_to.y));
  // On a flat map the stroke is on the copy of the world that is closest to its middle.
  float middle = from.x + way.x * 0.5;
  if (u.scale.w == 0.0) from.x += middle > WORLD * 0.5 ? -WORLD : middle < -WORLD * 0.5 ? WORLD : 0.0;
  vec4 a = project(from, a_altitude);
  vec4 b = project(vec3(from.xy + way, beyondMercator(a_to.y)), a_toAltitude);
  // Leaves out what is behind the camera or on the back of the globe.
  float start = 0.0;
  float end = 1.0;
  vec2 limits[2] = vec2[2](vec2(a.z, b.z) - u.center.w, vec2(a.w, b.w));
  for (int index = 0; index < 2; index += 1) {
    vec2 limit = limits[index];
    if (limit.x < 0.0 && limit.y < 0.0) return;
    if (limit.x < 0.0) start = max(start, cut(limit.x, limit.y));
    if (limit.y < 0.0) end = min(end, cut(limit.x, limit.y));
  }
  if (start > end) return;
  vec4 clipA = mix(a, b, start);
  vec4 clipB = mix(a, b, end);
  vec2 pixelA = clipA.xy / max(clipA.z, u.center.w) * 0.5 * u.view.xy;
  vec2 pixelB = clipB.xy / max(clipB.z, u.center.w) * 0.5 * u.view.xy;
  vec2 delta = pixelB - pixelA;
  float len = length(delta);
  vec2 along = len > 0.0 ? delta / len : vec2(1.0, 0.0);
  float width = max(float(style & 8191u) / 32.0 * u.view.w * u.view.z, 1.0);
  float radius = width * 0.5 + u.look.z * u.view.z;
  int station = vertex / 2;
  bool isEnd = station > steps;
  vec2 corner = vec2(-1.0, 1.0);
  if (steps > 0) {
    float angle = float(isEnd ? 2 * steps + 1 - station : station) / float(steps) * 1.57079633;
    corner = vec2(-cos(angle), sin(angle));
  }
  vec2 position = vec2(isEnd ? len - corner.x * radius : corner.x * radius, (vertex % 2 == 0 ? 1.0 : -1.0) * corner.y * radius);
  vec2 pixel = pixelA + along * position.x + vec2(-along.y, along.x) * position.y;
  float depth = u.stroke.x - (float(style >> 16u) + 1.0) * u.stroke.y;
  gl_Position = vec4(pixel * 2.0 / u.view.xy, depth * 2.0 - 1.0, 1.0);
  v_color = toOutput(u.look.z > 0.0 ? u.haloColor : unpackColor(a_look.x));
  v_position = position;
  v_length = len;
  v_radius = radius;
  uint dash = style >> 13u & 3u;
  v_dash = vec3(0.0);
  if (dash != 0u && u.look.z == 0.0) {
    // A pattern as long as a power of two starts at the same place in every part of a path.
    float size = (dash == 1u ? 6.0 : dash == 2u ? 2.5 : 9.0) * max(2.0, width) / u.view.z;
    uint bits = uint(clamp(floor(log2(size / u.scale.x) + 0.5), 1.0, 31.0));
    float period = float(1u << bits);
    float total = length(way);
    float phase = float(a_distance & ((1u << bits) - 1u)) / period + total * start / period;
    float count = total * (end - start) / period;
    v_dash = vec3(float(dash), count > 0.0 ? len / count : 1.0, fract(phase));
  }
}`;

const STROKE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
flat in vec4 v_color;
in vec2 v_position;
flat in float v_length;
flat in float v_radius;
flat in vec3 v_dash;
out vec4 color;

// Distance past the end of a dash that is on for "size" around "center".
float beyond(float at, float center, float size, float period) {
  return abs(mod(at - center + period * 0.5, period) - period * 0.5) - size * 0.5;
}

void main() {
  float alpha = v_color.a;
  if (v_dash.x > 0.0) {
    float period = v_dash.y;
    float at = v_dash.z * period + clamp(v_position.x, 0.0, v_length);
    float past = v_dash.x == 1.0 ? beyond(at, period * 0.25, period * 0.5 - v_radius, period)
      : v_dash.x == 2.0 ? beyond(at, 0.0, 0.0, period)
      : min(beyond(at, period * 0.2, period * 0.4 - v_radius, period), beyond(at, period * 0.7, 0.0, period));
    if (past > 0.0) alpha *= clamp(v_radius + 0.5 - length(vec2(past, v_position.y)), 0.0, 1.0);
    if (alpha <= 0.0) discard;
  }
  color = vec4(v_color.rgb * alpha, alpha);
}`;

/** `RECORDS` reads the strokes from a texture, for one draw without instances. */
export const createStrokeShaders = (...names: readonly 'RECORDS'[]): readonly [vertex: string, fragment: string] =>
  [VERSION + names.map((name) => `#define ${name}\n`).join('') + STROKE_VERTEX_SHADER, STROKE_FRAGMENT_SHADER];
