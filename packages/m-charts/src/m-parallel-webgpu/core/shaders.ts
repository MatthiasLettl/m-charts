import {
  PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y,
} from '../../m-parallel/core/index.js';
import { PARALLEL_DENSITY_VALUE_STEPS } from '../../m-parallel/core/density.js';

// Stored values round to 1/65534 steps. Half a step of slack keeps a value that
// equals a viewport bound, such as the last visible category, inside it.
const WGSL_VIEW_SLACK = (0.51 / PARALLEL_DENSITY_VALUE_STEPS).toFixed(10);
const WGSL_MISSING_DISPLAY = PARALLEL_MISSING_AXIS_DISPLAY_VALUE.toFixed(8);
const WGSL_BELOW_DISPLAY = PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE.toFixed(8);
const WGSL_AXIS_MIN_DISPLAY = PARALLEL_AXIS_MIN_DISPLAY_VALUE.toFixed(8);
const WGSL_AXIS_MAX_DISPLAY = PARALLEL_AXIS_MAX_DISPLAY_VALUE.toFixed(8);
const WGSL_ABOVE_DISPLAY = PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE.toFixed(8);
const WGSL_MISSING_ROUTE = PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y.toFixed(8);
const WGSL_ABOVE_ROUTE = PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y.toFixed(8);

export const PARALLEL_WEBGPU_HOVER_SHADER = /* wgsl */ `
struct AxisConfig {
  /** Visible shares of the domain. */
  view: vec2<f32>,
  /** Share of the domain of a stored value: value * scale + offset. */
  scale: f32,
  offset: f32,
  /** Bits of the columns before it in the same row, and of one value. */
  before: u32,
  bits: u32,
  /** The value that stands for none. */
  missing: u32,
  _padding: u32,
}

fn isActiveRow(row: u32) -> bool {
  let source = uniforms.pageStart + row;
  return uniforms.masked == 0u || (activeRows[source >> 5u] & (1u << (source & 31u))) != 0u;
}

const MISSING_SHARE = -3e38;
/** Share of the domain, or MISSING_SHARE for no value. */
fn readValue(localIndex: u32, axisIndex: u32) -> f32 {
  let axis = axes[axisIndex];
  let bit = localIndex * uniforms.rowStep * axis.bits + axis.before * uniforms.columnStep;
  let stored = extractBits(values[bit >> 5u], bit & 31u, axis.bits);
  return select(f32(stored) * axis.scale + axis.offset, MISSING_SHARE, stored == axis.missing);
}

struct HoverUniform {
  pageRecordCount: u32,
  pageStart: u32,
  axisCount: u32,
  pairStart: u32,
  axisPosition: f32,
  normalizedValue: f32,
  plotWidth: f32,
  plotHeight: f32,
  pairCount: u32,
  groupOffset: u32,
  groupCount: u32,
  maxDistanceSquared: f32,
  overlayResolution: u32,
  rowStep: u32,
  columnStep: u32,
  /** Whether \`activeRows\` tells which rows are visible. */
  masked: u32,
}

struct HoverResult {
  distance: atomic<u32>,
  sourceIndex: atomic<u32>,
  matchCount: atomic<u32>,
  padding: u32,
  matches: array<atomic<u32>>,
}

@group(0) @binding(0) var<storage, read> values: array<u32>;
@group(0) @binding(1) var<storage, read> axes: array<AxisConfig>;
@group(0) @binding(2) var<uniform> uniforms: HoverUniform;
@group(0) @binding(3) var<storage, read_write> result: HoverResult;
@group(0) @binding(4) var<storage, read_write> groupResults: array<vec4<u32>>;
@group(0) @binding(8) var<storage, read> activeRows: array<u32>;

var<workgroup> nearestRecords: array<vec2<u32>, 256>;
var<workgroup> matchCounts: array<u32, 256>;

fn nearerRecord(left: vec2<u32>, right: vec2<u32>) -> vec2<u32> {
  if (right.x < left.x || (right.x == left.x && right.y < left.y)) { return right; }
  return left;
}

fn reduceNearest(localId: u32, candidate: vec2<u32>, count: u32) -> vec2<u32> {
  nearestRecords[localId] = candidate;
  matchCounts[localId] = count;
  workgroupBarrier();
  for (var stride = 128u; stride > 0u; stride /= 2u) {
    if (localId < stride) {
      nearestRecords[localId] = nearerRecord(nearestRecords[localId], nearestRecords[localId + stride]);
      matchCounts[localId] += matchCounts[localId + stride];
    }
    workgroupBarrier();
  }
  return nearestRecords[0];
}

fn displayValue(value: f32, axis: AxisConfig) -> f32 {
  if (value == MISSING_SHARE) { return ${WGSL_MISSING_DISPLAY}; }
  if (value < axis.view.x - ${WGSL_VIEW_SLACK}) { return ${WGSL_BELOW_DISPLAY}; }
  if (value > axis.view.y + ${WGSL_VIEW_SLACK}) { return ${WGSL_ABOVE_DISPLAY}; }
  let projected = clamp(
    (value - axis.view.x) / max(0.0000001, axis.view.y - axis.view.x),
    0.0,
    1.0,
  );
  return ${WGSL_AXIS_MIN_DISPLAY} + projected * (${WGSL_AXIS_MAX_DISPLAY} - ${WGSL_AXIS_MIN_DISPLAY});
}

fn pointerDisplayValue(value: f32) -> f32 {
  let projected = clamp(value, ${WGSL_MISSING_ROUTE}, ${WGSL_ABOVE_ROUTE});
  if (projected <= 0.0) {
    return ${WGSL_MISSING_DISPLAY} + ((projected - ${WGSL_MISSING_ROUTE}) / (0.0 - ${WGSL_MISSING_ROUTE})) * (${WGSL_AXIS_MIN_DISPLAY} - ${WGSL_MISSING_DISPLAY});
  }
  if (projected <= 1.0) {
    return ${WGSL_AXIS_MIN_DISPLAY} + projected * (${WGSL_AXIS_MAX_DISPLAY} - ${WGSL_AXIS_MIN_DISPLAY});
  }
  return ${WGSL_AXIS_MAX_DISPLAY} + ((projected - 1.0) / (${WGSL_ABOVE_ROUTE} - 1.0)) * (${WGSL_ABOVE_DISPLAY} - ${WGSL_AXIS_MAX_DISPLAY});
}

fn distanceSquared(localIndex: u32) -> f32 {
  let axisSpan = max(1.0, f32(uniforms.axisCount - 1u));
  let pointer = vec2<f32>(
    uniforms.axisPosition / axisSpan * uniforms.plotWidth,
    (1.0 - pointerDisplayValue(uniforms.normalizedValue)) * uniforms.plotHeight,
  );
  var nearest = 3.402823466e+38;
  for (var pairOffset = 0u; pairOffset < uniforms.pairCount; pairOffset += 1u) {
    let pair = uniforms.pairStart + pairOffset;
    let startValue = displayValue(
      readValue(localIndex, pair),
      axes[pair],
    );
    let endValue = displayValue(
      readValue(localIndex, pair + 1u),
      axes[pair + 1u],
    );
    let start = vec2<f32>(
      f32(pair) / axisSpan * uniforms.plotWidth,
      (1.0 - startValue) * uniforms.plotHeight,
    );
    let end = vec2<f32>(
      f32(pair + 1u) / axisSpan * uniforms.plotWidth,
      (1.0 - endValue) * uniforms.plotHeight,
    );
    let delta = end - start;
    let denominator = max(0.000001, dot(delta, delta));
    let projection = clamp(dot(pointer - start, delta) / denominator, 0.0, 1.0);
    let difference = pointer - (start + delta * projection);
    nearest = min(nearest, dot(difference, difference));
  }
  return nearest;
}

@compute @workgroup_size(256)
fn findDistance(
  @builtin(global_invocation_id) id: vec3<u32>,
  @builtin(local_invocation_index) localId: u32,
  @builtin(workgroup_id) groupId: vec3<u32>,
) {
  var candidate = vec2<u32>(0x7f800000u, 0xffffffffu);
  if (id.x < uniforms.pageRecordCount && isActiveRow(id.x)) {
    let sourceIndex = uniforms.pageStart + id.x;
    let distance = distanceSquared(id.x);
    if (distance <= uniforms.maxDistanceSquared) {
      atomicOr(&result.matches[sourceIndex >> 5u], 1u << (sourceIndex & 31u));
      candidate = vec2<u32>(bitcast<u32>(distance), sourceIndex);
    }
  }
  let nearest = reduceNearest(localId, candidate, select(0u, 1u, candidate.y != 0xffffffffu));
  if (localId == 0u) { groupResults[uniforms.groupOffset + groupId.x] = vec4<u32>(nearest, matchCounts[0], 0u); }
}

@compute @workgroup_size(256)
fn findSource(@builtin(local_invocation_index) localId: u32) {
  var candidate = vec2<u32>(0x7f800000u, 0xffffffffu);
  var count = 0u;
  for (var group = localId; group < uniforms.groupCount; group += 256u) {
    candidate = nearerRecord(candidate, groupResults[group].xy);
    count += groupResults[group].z;
  }
  let nearest = reduceNearest(localId, candidate, count);
  if (localId == 0u) {
    atomicStore(&result.distance, nearest.x);
    atomicStore(&result.sourceIndex, nearest.y);
    atomicStore(&result.matchCount, matchCounts[0]);
  }
}
`;

// Reuse the picking projection, including missing/overflow routes and zoom.
export const PARALLEL_WEBGPU_HOVER_OVERLAY_COMPUTE_SHADER = PARALLEL_WEBGPU_HOVER_SHADER + /* wgsl */ `
@group(0) @binding(5) var<storage, read_write> occupiedSegments: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read_write> segmentKeys: array<u32>;
@group(0) @binding(7) var<storage, read_write> drawArguments: array<atomic<u32>>;

fn projectMatchedRecord(localIndex: u32) {
  let resolution = uniforms.overlayResolution;
  var start = u32(round(clamp(displayValue(readValue(localIndex, 0u), axes[0]), 0.0, 1.0) * f32(resolution - 1u)));
  for (var pair = 0u; pair + 1u < uniforms.axisCount; pair += 1u) {
    let end = u32(round(clamp(displayValue(readValue(localIndex, pair + 1u), axes[pair + 1u]), 0.0, 1.0) * f32(resolution - 1u)));
    let key = (pair * resolution + start) * resolution + end;
    let bit = 1u << (key & 31u);
    // The read avoids serializing millions of identical categorical segments.
    if ((atomicLoad(&occupiedSegments[key >> 5u]) & bit) == 0u) {
      let previous = atomicOr(&occupiedSegments[key >> 5u], bit);
      if ((previous & bit) == 0u) {
        let output = atomicAdd(&drawArguments[1], 1u);
        segmentKeys[output] = key;
      }
    }
    start = end;
  }
}

@compute @workgroup_size(256)
fn findDistanceAndProject(
  @builtin(global_invocation_id) id: vec3<u32>,
  @builtin(local_invocation_index) localId: u32,
  @builtin(workgroup_id) groupId: vec3<u32>,
) {
  var candidate = vec2<u32>(0x7f800000u, 0xffffffffu);
  if (id.x < uniforms.pageRecordCount && isActiveRow(id.x)) {
    let sourceIndex = uniforms.pageStart + id.x;
    let distance = distanceSquared(id.x);
    if (distance <= uniforms.maxDistanceSquared) {
      atomicOr(&result.matches[sourceIndex >> 5u], 1u << (sourceIndex & 31u));
      candidate = vec2<u32>(bitcast<u32>(distance), sourceIndex);
      projectMatchedRecord(id.x);
    }
  }
  let nearest = reduceNearest(localId, candidate, select(0u, 1u, candidate.y != 0xffffffffu));
  if (localId == 0u) { groupResults[uniforms.groupOffset + groupId.x] = vec4<u32>(nearest, matchCounts[0], 0u); }
}

@compute @workgroup_size(256)
fn projectGroup(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= uniforms.pageRecordCount || !isActiveRow(id.x)) { return; }
  let sourceIndex = uniforms.pageStart + id.x;
  if ((atomicLoad(&result.matches[sourceIndex >> 5u]) & (1u << (sourceIndex & 31u))) == 0u) { return; }
  projectMatchedRecord(id.x);
}

`;

export const PARALLEL_WEBGPU_HOVER_OVERLAY_RENDER_SHADER = /* wgsl */ `
struct OverlayUniform {
  color: vec4<f32>,
  resolution: f32,
  axisCount: f32,
  width: f32,
  height: f32,
  lineWidth: f32,
}
@group(0) @binding(0) var<storage, read> segmentKeys: array<u32>;
@group(0) @binding(1) var<uniform> overlay: OverlayUniform;
@vertex
fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> @builtin(position) vec4<f32> {
  let resolution = u32(overlay.resolution);
  let key = segmentKeys[instance];
  let pair = key / (resolution * resolution);
  let start = (key / resolution) % resolution;
  let end = key % resolution;
  let scale = vec2<f32>(overlay.width, overlay.height);
  let a = vec2<f32>(f32(pair) / (overlay.axisCount - 1.0), 1.0 - f32(start) / (overlay.resolution - 1.0)) * scale;
  let b = vec2<f32>(f32(pair + 1u) / (overlay.axisCount - 1.0), 1.0 - f32(end) / (overlay.resolution - 1.0)) * scale;
  let delta = normalize(b - a);
  let normal = vec2<f32>(-delta.y, delta.x) * overlay.lineWidth * 0.5;
  let corners = array<vec2<f32>, 6>(a - normal, a + normal, b - normal, b - normal, a + normal, b + normal);
  let position = corners[vertex] / scale;
  return vec4<f32>(position.x * 2.0 - 1.0, 1.0 - position.y * 2.0, 0.0, 1.0);
}
@fragment
fn fragmentMain() -> @location(0) vec4<f32> {
  return vec4<f32>(overlay.color.rgb * overlay.color.a, overlay.color.a);
}
`;
