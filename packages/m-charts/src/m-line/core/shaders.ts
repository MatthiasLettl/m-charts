import { READ_WORDS_GLSL } from '../../plot-engine/core/webglRecords.js';
import { LINE_POINT_WORDS } from './linePoints.js';

/** Steps of a round end. Lines this thin show no difference to a square one. */
export const THIN_LINE_PX = 3;
export const LINE_END_STEPS = 2;
export const MARK_END_STEPS = 9;

const VERSION = '#version 300 es\n';
const HEADER = `${VERSION}precision highp float;
precision highp int;
`;

const POINT_INPUTS = `
#ifdef RECORDS
uniform highp usampler2D u_records;
// First segment of the draw.
uniform int u_first;
uniform int u_corners;
vec2 a_from;
vec4 a_color;
uint a_style;
float a_distance;
vec2 a_to;
${READ_WORDS_GLSL}

// Returns the corner of the segment.
int readSegment() {
  int word = (u_first + gl_VertexID / u_corners) * ${LINE_POINT_WORDS};
  uvec4 point = readWords(u_records, word);
  uvec4 next = readWords(u_records, word + 4);
  a_from = uintBitsToFloat(point.xy);
  a_color = vec4(uvec4(point.z, point.z >> 8u, point.z >> 16u, point.z >> 24u) & 255u) / 255.0;
  a_style = point.w;
  a_distance = uintBitsToFloat(next.x);
  a_to = uintBitsToFloat(next.yz);
  return gl_VertexID % u_corners;
}
#else
layout(location = 0) in vec2 a_from;
layout(location = 1) in vec4 a_color;
layout(location = 2) in uint a_style;
layout(location = 3) in float a_distance;
layout(location = 4) in vec2 a_to;

int readSegment() {
  return gl_VertexID;
}
#endif
uniform vec2 u_canvas;
// Scale and place of a prepared picture.
uniform vec4 u_transform;

vec2 toCanvas(vec2 point) {
  return point * u_transform.xy + u_transform.zw;
}

// Later lines are in front. A line never covers itself twice, so that
// transparent lines have the same color everywhere. Areas have the layer 0
// behind the layer -1 of the lines.
vec4 toClip(vec2 pixel, float layer) {
  float depth = 1.0 - (float(a_style >> 16u) + 1.0) / 65537.0;
  return vec4(pixel.x / u_canvas.x * 2.0 - 1.0, 1.0 - pixel.y / u_canvas.y * 2.0, layer + depth, 1.0);
}
`;

/** A strip around the segment. Ends are square, or round with u_steps corners per quarter. A thin line looks the same next to a wide one as without it. */
export const LINE_VERTEX_SHADER = `${HEADER}${POINT_INPUTS}
uniform int u_steps;
out vec4 v_color;
out vec2 v_position;
flat out float v_distance;
flat out float v_length;
flat out float v_stretch;
flat out float v_radius;
flat out uint v_dash;

void main() {
  int vertex = readSegment();
  float width = float(a_style & 8191u) / 32.0;
  uint dash = (a_style >> 13u) & 7u;
  if (width == 0.0) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 start = toCanvas(a_from);
  vec2 delta = toCanvas(a_to) - start;
  float len = length(delta);
  vec2 along = len > 0.0 ? delta / len : vec2(1.0, 0.0);
  float radius = width * 0.5;
  int station = vertex / 2;
  bool isEnd = station > u_steps;
  vec2 corner = vec2(-1.0, 1.0);
  if (width > ${THIN_LINE_PX}.0 || u_steps > ${LINE_END_STEPS}) {
    float angle = float(isEnd ? 2 * u_steps + 1 - station : station) / float(u_steps) * 1.57079633;
    corner = vec2(-cos(angle), sin(angle));
  }
  vec2 position = vec2(isEnd ? len - corner.x * radius : corner.x * radius, (vertex % 2 == 0 ? 1.0 : -1.0) * corner.y * radius);
  vec2 pixel = start + along * position.x + vec2(-along.y, along.x) * position.y;
  gl_Position = toClip(pixel, -1.0);
  v_color = a_color;
  v_position = position;
  v_distance = a_distance;
  v_length = len;
  // A pattern along X gets longer where the line is steep.
  v_stretch = dash > 4u && len > 0.0 ? abs(delta.x) / len : 1.0;
  v_radius = radius;
  v_dash = dash & 3u;
}`;

/** `discard` keeps some GPUs from skipping hidden pixels early, so solid lines do without it. */
export const SOLID_LINE_FRAGMENT_SHADER = `${HEADER}
in vec4 v_color;
uniform float u_opacity;
out vec4 color;

void main() {
  color = vec4(v_color.rgb, v_color.a * u_opacity);
}`;

export const LINE_FRAGMENT_SHADER = `${HEADER}
in vec4 v_color;
in vec2 v_position;
flat in float v_distance;
flat in float v_length;
flat in float v_stretch;
flat in float v_radius;
flat in uint v_dash;
uniform float u_opacity;
out vec4 color;

// Distance past the end of a dash that is on for "size" around "center".
float beyond(float at, float center, float size, float period) {
  return abs(mod(at - center + period * 0.5, period) - period * 0.5) - size * 0.5;
}

void main() {
  float alpha = 1.0;
  if (v_dash != 0u) {
    float unit = max(2.0, v_radius * 2.0);
    float at = v_distance + clamp(v_position.x, 0.0, v_length) * v_stretch;
    float past = v_dash == 1u ? beyond(at, unit * 1.5, unit * 3.0, unit * 6.0)
      : v_dash == 2u ? beyond(at, 0.0, 0.0, unit * 2.5)
      : min(beyond(at, unit * 1.5, unit * 3.0, unit * 9.0), beyond(at, unit * 6.0, 0.0, unit * 9.0));
    if (past > 0.0) alpha = clamp(v_radius + 0.5 - length(vec2(past, v_position.y)), 0.0, 1.0);
    if (alpha <= 0.0) discard;
  }
  color = vec4(v_color.rgb, v_color.a * alpha * u_opacity);
}`;

/** The space between a segment and the baseline, as two triangles that also work when it crosses. */
export const AREA_VERTEX_SHADER = `${HEADER}${POINT_INPUTS}
uniform float u_baseline;
out vec4 v_color;

void main() {
  int vertex = readSegment();
  if ((a_style & 8191u) == 0u) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  vec2 start = toCanvas(a_from);
  vec2 end = toCanvas(a_to);
  float from = start.y - u_baseline;
  float to = end.y - u_baseline;
  bool crosses = from * to < 0.0;
  vec2 crossing = mix(start, end, crosses ? from / (from - to) : 0.0);
  vec2 corners[6] = vec2[6](
    start, vec2(start.x, u_baseline), crosses ? crossing : end,
    crosses ? crossing : end, crosses ? vec2(end.x, u_baseline) : vec2(start.x, u_baseline), crosses ? end : vec2(end.x, u_baseline)
  );
  gl_Position = toClip(corners[vertex], 0.0);
  v_color = a_color;
}`;

export const AREA_FRAGMENT_SHADER = SOLID_LINE_FRAGMENT_SHADER;

/** Reads the segments from a texture, for draws without instances. */
export const withRecords = (vertexShader: string): string => vertexShader.replace(VERSION, `${VERSION}#define RECORDS\n`);
