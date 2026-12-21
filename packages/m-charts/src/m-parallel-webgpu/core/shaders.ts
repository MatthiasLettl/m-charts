import {
  PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_ABOVE_VIEWPORT_ROUTE_NORMALIZED_Y,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
  PARALLEL_MISSING_AXIS_ROUTE_NORMALIZED_Y,
} from '../../m-parallel/core/index.js';
import {
  PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA,
  PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION,
  PARALLEL_DENSITY_BASE_ALPHA,
  PARALLEL_DENSITY_PRESELECTED_ALPHA,
  PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA,
  PARALLEL_DENSITY_SELECTED_ALPHA,
  PARALLEL_DENSITY_VALUE_STEPS,
} from '../../m-parallel/core/density.js';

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

export const PARALLEL_WEBGPU_COMPUTE_SHADER = /* wgsl */ `
struct AxisConfig {
  view: vec4<f32>,
  brushes0: vec4<f32>,
  brushes1: vec4<f32>,
  metadata: vec4<u32>,
}

struct ComputeUniform {
  pageRecordCount: u32,
  pageStart: u32,
  axisCount: u32,
  resolution: u32,
  pairCount: u32,
  selectionFromBrushes: u32,
  pairStart: u32,
  selectedMaskActive: u32,
  preselectedMaskActive: u32,
  uniformStyle: u32,
}

struct Bin {
  count: atomic<u32>,
  red: atomic<u32>,
  green: atomic<u32>,
  blue: atomic<u32>,
  alpha: atomic<u32>,
  selected: atomic<u32>,
  preselected: atomic<u32>,
  _padding: atomic<u32>,
}

@group(0) @binding(0) var<storage, read> values: array<u32>;
@group(0) @binding(1) var<storage, read> styles: array<u32>;
@group(0) @binding(2) var<storage, read_write> bins: array<Bin>;
@group(0) @binding(3) var<storage, read_write> selectedMask: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read> preselectedMask: array<u32>;
@group(0) @binding(5) var<storage, read> axes: array<AxisConfig>;
@group(0) @binding(6) var<uniform> uniforms: ComputeUniform;

const EMPTY_BIN: u32 = 0xffffffffu;
var<workgroup> localKeys: array<atomic<u32>, 256>;
var<workgroup> localCount: array<atomic<u32>, 256>;
var<workgroup> localRed: array<atomic<u32>, 256>;
var<workgroup> localGreen: array<atomic<u32>, 256>;
var<workgroup> localBlue: array<atomic<u32>, 256>;
var<workgroup> localAlpha: array<atomic<u32>, 256>;
var<workgroup> localSelected: array<atomic<u32>, 256>;
var<workgroup> localPreselected: array<atomic<u32>, 256>;

fn isFiniteValue(value: f32) -> bool {
  return (bitcast<u32>(value) & 0x7f800000u) != 0x7f800000u;
}

fn isActiveRow(row: u32) -> bool {
  let offset = max(1u, (uniforms.pageRecordCount * uniforms.axisCount + 1u) / 2u);
  if (axes[0].metadata.w == 0u) { return true; }
  return (values[offset + (row >> 5u)] & (1u << (row & 31u))) != 0u;
}

fn readQuantizedValue(localIndex: u32, axisIndex: u32) -> u32 {
  let linearIndex = localIndex * uniforms.axisCount + axisIndex;
  let packed = values[linearIndex >> 1u];
  return (packed >> ((linearIndex & 1u) * 16u)) & 65535u;
}

fn readValue(localIndex: u32, axisIndex: u32) -> f32 {
  let quantized = readQuantizedValue(localIndex, axisIndex);
  return select(f32(quantized) / 65534.0, -1.0, quantized == 65535u);
}

fn matchesAxisBrush(value: f32, axis: AxisConfig) -> bool {
  let count = axis.metadata.x;
  if (count == 0u) { return true; }
  if (!isFiniteValue(value)) { return false; }
  if (count > 0u && value >= axis.brushes0.x && value <= axis.brushes0.y) {
    return true;
  }
  if (count > 1u && value >= axis.brushes0.z && value <= axis.brushes0.w) {
    return true;
  }
  if (count > 2u && value >= axis.brushes1.x && value <= axis.brushes1.y) {
    return true;
  }
  if (count > 3u && value >= axis.brushes1.z && value <= axis.brushes1.w) {
    return true;
  }
  return false;
}

fn axisBin(value: f32, axis: AxisConfig) -> u32 {
  if (!isFiniteValue(value) || value < 0.0) { return 0u; }
  if (value < axis.view.x - ${WGSL_VIEW_SLACK}) { return 1u; }
  if (value > axis.view.y + ${WGSL_VIEW_SLACK}) { return uniforms.resolution + 2u; }
  let span = max(0.0000001, axis.view.y - axis.view.x);
  let projected = clamp((value - axis.view.x) / span, 0.0, 0.99999994);
  return 2u + min(uniforms.resolution - 1u, u32(projected * f32(uniforms.resolution)));
}

@compute @workgroup_size(256)
fn aggregate(
  @builtin(global_invocation_id) id: vec3<u32>,
  @builtin(local_invocation_index) localId: u32,
) {
  let localIndex = id.x;
  let recordActive = localIndex < uniforms.pageRecordCount && isActiveRow(localIndex);
  let sourceIndex = uniforms.pageStart + localIndex;
  var selected = false;
  var hasBrush = false;
  if (recordActive) {
    selected = true;
    for (var axisIndex = 0u; axisIndex < uniforms.axisCount; axisIndex += 1u) {
      let axis = axes[axisIndex];
      if (axis.metadata.x > 0u) {
        hasBrush = true;
        selected = selected && matchesAxisBrush(
          readValue(localIndex, axisIndex),
          axis,
        );
      }
    }
  }
  let maskWord = sourceIndex >> 5u;
  let maskBit = 1u << (sourceIndex & 31u);
  if (recordActive && uniforms.selectionFromBrushes != 0u) {
    if (selected && hasBrush) {
      atomicOr(&selectedMask[maskWord], maskBit);
    }
  } else if (recordActive && uniforms.selectedMaskActive != 0u) {
    selected = (atomicLoad(&selectedMask[maskWord]) & maskBit) != 0u;
  } else {
    selected = false;
  }
  let preselected = recordActive && uniforms.preselectedMaskActive != 0u &&
    (preselectedMask[maskWord] & maskBit) != 0u;
  var stylePair = 0u;
  if (recordActive && uniforms.uniformStyle == 0u) {
    stylePair = styles[localIndex >> 1u];
  }
  let packed = select(
    stylePair & 65535u,
    stylePair >> 16u,
    (localIndex & 1u) != 0u,
  );
  // Fully transparent records draw nothing, so they must not weigh in either.
  let visible = select(0u, 1u, uniforms.uniformStyle != 0u || packed > 4095u);
  let red = (packed & 15u) * visible;
  let green = ((packed >> 4u) & 15u) * visible;
  let blue = ((packed >> 8u) & 15u) * visible;
  let alpha = ((packed >> 12u) & 15u) * 127u / 15u;
  let logicalResolution = uniforms.resolution + 3u;
  let binsPerPair = logicalResolution * logicalResolution;
  for (var pairOffset = 0u; pairOffset < uniforms.pairCount; pairOffset += 1u) {
    let pair = uniforms.pairStart + pairOffset;
    var binIndex = EMPTY_BIN;
    if (recordActive) {
      let startBin = axisBin(readValue(localIndex, pair), axes[pair]);
      let endBin = axisBin(readValue(localIndex, pair + 1u), axes[pair + 1u]);
      binIndex = pair * binsPerPair + startBin * logicalResolution + endBin;
    }
    let selectedIncrement = select(
      0u,
      1u,
      selected && (hasBrush || uniforms.selectionFromBrushes == 0u),
    );
    let preselectedIncrement = select(0u, 1u, preselected);
    let combineLocally = axes[pair].metadata.y != 0u && axes[pair + 1u].metadata.y != 0u;
    if (combineLocally) {
      atomicStore(&localKeys[localId], EMPTY_BIN);
      atomicStore(&localCount[localId], 0u);
      atomicStore(&localRed[localId], 0u);
      atomicStore(&localGreen[localId], 0u);
      atomicStore(&localBlue[localId], 0u);
      atomicStore(&localAlpha[localId], 0u);
      atomicStore(&localSelected[localId], 0u);
      atomicStore(&localPreselected[localId], 0u);
      workgroupBarrier();
      if (recordActive) {
        var slot = (binIndex * 2654435761u) & 255u;
        loop {
          let claimed = atomicCompareExchangeWeak(&localKeys[slot], EMPTY_BIN, binIndex);
          if (claimed.exchanged || claimed.old_value == binIndex) {
            atomicAdd(&localCount[slot], visible);
            if (uniforms.uniformStyle == 0u) {
              atomicAdd(&localRed[slot], red);
              atomicAdd(&localGreen[slot], green);
              atomicAdd(&localBlue[slot], blue);
              atomicAdd(&localAlpha[slot], alpha);
            }
            atomicAdd(&localSelected[slot], selectedIncrement);
            atomicAdd(&localPreselected[slot], preselectedIncrement);
            break;
          }
          slot = (slot + 1u) & 255u;
        }
      }
      workgroupBarrier();
      let combinedBin = atomicLoad(&localKeys[localId]);
      if (combinedBin != EMPTY_BIN) {
        atomicAdd(&bins[combinedBin].count, atomicLoad(&localCount[localId]));
        if (uniforms.uniformStyle == 0u) {
          atomicAdd(&bins[combinedBin].red, atomicLoad(&localRed[localId]));
          atomicAdd(&bins[combinedBin].green, atomicLoad(&localGreen[localId]));
          atomicAdd(&bins[combinedBin].blue, atomicLoad(&localBlue[localId]));
          atomicAdd(&bins[combinedBin].alpha, atomicLoad(&localAlpha[localId]));
        }
        let combinedSelected = atomicLoad(&localSelected[localId]);
        let combinedPreselected = atomicLoad(&localPreselected[localId]);
        if (combinedSelected > 0u) {
          atomicAdd(&bins[combinedBin].selected, combinedSelected);
        }
        if (combinedPreselected > 0u) {
          atomicAdd(&bins[combinedBin].preselected, combinedPreselected);
        }
      }
      workgroupBarrier();
    } else if (recordActive) {
      atomicAdd(&bins[binIndex].count, visible);
      if (uniforms.uniformStyle == 0u) {
        atomicAdd(&bins[binIndex].red, red);
        atomicAdd(&bins[binIndex].green, green);
        atomicAdd(&bins[binIndex].blue, blue);
        atomicAdd(&bins[binIndex].alpha, alpha);
      }
      if (selectedIncrement > 0u) {
        atomicAdd(&bins[binIndex].selected, selectedIncrement);
      }
      if (preselectedIncrement > 0u) {
        atomicAdd(&bins[binIndex].preselected, preselectedIncrement);
      }
    }
  }
}
`;

export const PARALLEL_WEBGPU_SELECTION_SHADER = /* wgsl */ `
struct AxisConfig {
  view: vec4<f32>,
  brushes0: vec4<f32>,
  brushes1: vec4<f32>,
  metadata: vec4<u32>,
}

struct SelectionUniform {
  pageRecordCount: u32,
  pageStart: u32,
  axisCount: u32,
  resolution: u32,
  pairCount: u32,
  selectionFromBrushes: u32,
  binCount: u32,
  _padding: u32,
}

struct Bin {
  count: atomic<u32>,
  red: atomic<u32>,
  green: atomic<u32>,
  blue: atomic<u32>,
  alpha: atomic<u32>,
  selected: atomic<u32>,
  preselected: atomic<u32>,
  _padding: atomic<u32>,
}

@group(0) @binding(0) var<storage, read> values: array<u32>;
@group(0) @binding(1) var<storage, read_write> bins: array<Bin>;
@group(0) @binding(2) var<storage, read_write> selectedMask: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read> axes: array<AxisConfig>;
@group(0) @binding(4) var<uniform> uniforms: SelectionUniform;

fn isActiveRow(row: u32) -> bool {
  let offset = max(1u, (uniforms.pageRecordCount * uniforms.axisCount + 1u) / 2u);
  if (axes[0].metadata.w == 0u) { return true; }
  return (values[offset + (row >> 5u)] & (1u << (row & 31u))) != 0u;
}

fn isFiniteValue(value: f32) -> bool {
  return (bitcast<u32>(value) & 0x7f800000u) != 0x7f800000u;
}

fn readValue(localIndex: u32, axisIndex: u32) -> f32 {
  let linearIndex = localIndex * uniforms.axisCount + axisIndex;
  let packed = values[linearIndex >> 1u];
  let quantized = (packed >> ((linearIndex & 1u) * 16u)) & 65535u;
  return select(f32(quantized) / 65534.0, -1.0, quantized == 65535u);
}

fn matchesAxisBrush(value: f32, axis: AxisConfig) -> bool {
  let count = axis.metadata.x;
  if (count == 0u) { return true; }
  if (!isFiniteValue(value)) { return false; }
  // The mask is also used as a candidate set for exact CPU finalization.
  // Expand by two quantization steps so an exact boundary match is never lost
  // to packed-value or uniform rounding.
  let padding = 2.0 / 65534.0;
  if (count > 0u && value >= axis.brushes0.x - padding && value <= axis.brushes0.y + padding) {
    return true;
  }
  if (count > 1u && value >= axis.brushes0.z - padding && value <= axis.brushes0.w + padding) {
    return true;
  }
  if (count > 2u && value >= axis.brushes1.x - padding && value <= axis.brushes1.y + padding) {
    return true;
  }
  if (count > 3u && value >= axis.brushes1.z - padding && value <= axis.brushes1.w + padding) {
    return true;
  }
  return false;
}

fn axisBin(value: f32, axis: AxisConfig) -> u32 {
  if (!isFiniteValue(value) || value < 0.0) { return 0u; }
  if (value < axis.view.x - ${WGSL_VIEW_SLACK}) { return 1u; }
  if (value > axis.view.y + ${WGSL_VIEW_SLACK}) { return uniforms.resolution + 2u; }
  let span = max(0.0000001, axis.view.y - axis.view.x);
  let projected = clamp((value - axis.view.x) / span, 0.0, 0.99999994);
  return 2u + min(uniforms.resolution - 1u, u32(projected * f32(uniforms.resolution)));
}

@compute @workgroup_size(256)
fn clearSelected(@builtin(global_invocation_id) id: vec3<u32>) {
  if (id.x >= uniforms.binCount) { return; }
  atomicStore(&bins[id.x].selected, 0u);
}

@compute @workgroup_size(256)
fn selectRecords(@builtin(global_invocation_id) id: vec3<u32>) {
  let localIndex = id.x;
  if (localIndex >= uniforms.pageRecordCount || !isActiveRow(localIndex)) { return; }
  let sourceIndex = uniforms.pageStart + localIndex;
  let maskWord = sourceIndex >> 5u;
  let maskBit = 1u << (sourceIndex & 31u);
  var selected = false;
  if (uniforms.selectionFromBrushes != 0u) {
    selected = true;
    var hasBrush = false;
    for (var axisIndex = 0u; axisIndex < uniforms.axisCount; axisIndex += 1u) {
      let axis = axes[axisIndex];
      if (axis.metadata.x > 0u) {
        hasBrush = true;
        selected = selected && matchesAxisBrush(readValue(localIndex, axisIndex), axis);
      }
    }
    selected = selected && hasBrush;
    if (selected) {
      atomicOr(&selectedMask[maskWord], maskBit);
    }
  } else {
    selected = (atomicLoad(&selectedMask[maskWord]) & maskBit) != 0u;
  }
  if (!selected) { return; }
  let logicalResolution = uniforms.resolution + 3u;
  let binsPerPair = logicalResolution * logicalResolution;
  for (var pair = 0u; pair < uniforms.pairCount; pair += 1u) {
    let startBin = axisBin(readValue(localIndex, pair), axes[pair]);
    let endBin = axisBin(readValue(localIndex, pair + 1u), axes[pair + 1u]);
    let binIndex = pair * binsPerPair + startBin * logicalResolution + endBin;
    atomicAdd(&bins[binIndex].selected, 1u);
  }
}
`;

export const PARALLEL_WEBGPU_RENDER_SHADER = /* wgsl */ `
struct Bin {
  count: u32,
  red: u32,
  green: u32,
  blue: u32,
  alpha: u32,
  selected: u32,
  preselected: u32,
  _padding: u32,
}

struct RenderUniform {
  axisCount: u32,
  resolution: u32,
  pairCount: u32,
  binCount: u32,
  lineOpacityScale: f32,
  selectionActive: u32,
  viewportSize: vec2<f32>,
  lineColor: vec4<f32>,
  preselectedColor: vec4<f32>,
  selectedColor: vec4<f32>,
}

@group(0) @binding(0) var<storage, read> bins: array<Bin>;
@group(0) @binding(1) var<uniform> uniforms: RenderUniform;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
}

fn displayY(bin: u32) -> f32 {
  if (bin == 0u) { return ${WGSL_MISSING_DISPLAY}; }
  if (bin == 1u) { return ${WGSL_BELOW_DISPLAY}; }
  if (bin == uniforms.resolution + 2u) { return ${WGSL_ABOVE_DISPLAY}; }
  return ${WGSL_AXIS_MIN_DISPLAY} + ((f32(bin - 2u) + 0.5) / f32(uniforms.resolution)) * (${WGSL_AXIS_MAX_DISPLAY} - ${WGSL_AXIS_MIN_DISPLAY});
}

@vertex
fn vertexMain(
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) rawInstance: u32,
) -> VertexOutput {
  let mode = rawInstance / uniforms.binCount;
  let instance = rawInstance % uniforms.binCount;
  let logicalResolution = uniforms.resolution + 3u;
  let binsPerPair = logicalResolution * logicalResolution;
  let pair = instance / binsPerPair;
  let cell = instance % binsPerPair;
  let startBin = cell / logicalResolution;
  let endBin = cell % logicalResolution;
  let backgroundCount = bins[instance].count;
  let selectedCount = bins[instance].selected;
  let preselectedCount = bins[instance].preselected;
  let selectedMode = mode == 2u;
  var count = backgroundCount;
  let uniformStyle = uniforms.lineColor.a < 0.0;
  var color = uniforms.lineColor;
  if (uniformStyle) {
    color.a = -uniforms.lineColor.a - 1.0;
  }
  if (mode == 1u) {
    count = preselectedCount;
    color = uniforms.preselectedColor;
  } else if (selectedMode) {
    count = selectedCount;
    color = uniforms.selectedColor;
  } else if (backgroundCount > 0u && !uniformStyle) {
    if (uniforms.selectionActive != 0u) {
      count = backgroundCount - min(backgroundCount, selectedCount);
    }
    let divisor = max(1.0, f32(backgroundCount));
    color = vec4<f32>(
      f32(bins[instance].red) / (15.0 * divisor),
      f32(bins[instance].green) / (15.0 * divisor),
      f32(bins[instance].blue) / (15.0 * divisor),
      f32(bins[instance].alpha) / (127.0 * divisor),
    );
  }
  // Clip both vertices of empty bins before rasterization. Otherwise even an
  // empty selection layer draws full-length lines ahead of the next GPU pick.
  if (count == 0u) {
    return VertexOutput(vec4<f32>(2.0, 2.0, 0.0, 1.0), vec4<f32>(0.0));
  }
  let baseAlpha = select(
    ${PARALLEL_DENSITY_BASE_ALPHA.toFixed(8)},
    select(${PARALLEL_DENSITY_PRESELECTED_ALPHA.toFixed(8)}, ${PARALLEL_DENSITY_SELECTED_ALPHA.toFixed(8)}, selectedMode),
    mode > 0u,
  );
  var aggregateAlpha = select(
    0.0,
    1.0 - pow(
      max(0.0001, 1.0 - clamp(baseAlpha * color.a * uniforms.lineOpacityScale, 0.0, 0.98)),
      f32(count),
    ),
    count > 0u,
  );
  if (uniforms.selectionActive != 0u && !selectedMode) {
    let focusAlpha = select(${PARALLEL_DENSITY_BACKGROUND_FOCUS_ALPHA.toFixed(8)}, ${PARALLEL_DENSITY_PRESELECTED_FOCUS_ALPHA.toFixed(8)}, mode == 1u);
    aggregateAlpha *= focusAlpha;
    if (mode == 0u) {
      let luminance = dot(color.rgb, vec3<f32>(0.2126, 0.7152, 0.0722));
      color = vec4<f32>(mix(color.rgb, vec3<f32>(luminance), ${PARALLEL_DENSITY_BACKGROUND_FOCUS_DESATURATION.toFixed(8)}), color.a);
    }
  }
  let axis = pair + min(vertexIndex, 1u);
  let startX = select(0.0, f32(pair) / f32(uniforms.axisCount - 1u), uniforms.axisCount > 1u);
  let endX = select(0.0, f32(pair + 1u) / f32(uniforms.axisCount - 1u), uniforms.axisCount > 1u);
  let startPosition = vec2<f32>(startX * 2.0 - 1.0, displayY(startBin) * 2.0 - 1.0);
  let endPosition = vec2<f32>(endX * 2.0 - 1.0, displayY(endBin) * 2.0 - 1.0);
  let position = select(startPosition, endPosition, vertexIndex > 0u);
  var output: VertexOutput;
  output.position = vec4<f32>(position, 0.0, 1.0);
  output.color = vec4<f32>(color.rgb, aggregateAlpha);
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  if (input.color.a <= 0.00001) { discard; }
  return input.color;
}
`;

export const PARALLEL_WEBGPU_DIRECT_SHADER = /* wgsl */ `
struct AxisConfig {
  view: vec4<f32>,
  brushes0: vec4<f32>,
  brushes1: vec4<f32>,
  metadata: vec4<u32>,
}

struct DirectUniform {
  pageRecordCount: u32,
  axisCount: u32,
  pairCount: u32,
  stride: u32,
  representativeCount: u32,
  alphaScale: f32,
  focusScale: f32,
  valueEncoding: u32,
  uniformStyle: u32,
  uniformColor: u32,
  activeMask: u32,
  packedDensityStyles: u32,
}

@group(0) @binding(0) var<storage, read> values: array<u32>;
@group(0) @binding(1) var<storage, read> styles: array<u32>;
@group(0) @binding(2) var<storage, read> axes: array<AxisConfig>;
@group(0) @binding(3) var<uniform> uniforms: DirectUniform;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
}

fn isActiveRow(row: u32) -> bool {
  let offset = max(1u, (uniforms.pageRecordCount * uniforms.axisCount + 1u) / 2u);
  if (uniforms.activeMask == 0u) { return true; }
  return (values[offset + (row >> 5u)] & (1u << (row & 31u))) != 0u;
}

fn isFiniteValue(value: f32) -> bool {
  return (bitcast<u32>(value) & 0x7f800000u) != 0x7f800000u;
}

fn readValue(record: u32, axisIndex: u32) -> f32 {
  let linearIndex = record * uniforms.axisCount + axisIndex;
  if (uniforms.valueEncoding == 2u) {
    return bitcast<f32>(values[linearIndex]);
  }
  var quantized = values[linearIndex] & 65535u;
  if (uniforms.valueEncoding == 1u) {
    let packed = values[linearIndex >> 1u];
    quantized = (packed >> ((linearIndex & 1u) * 16u)) & 65535u;
  }
  return select(f32(quantized) / 65534.0, -1.0, quantized == 65535u);
}

fn displayY(value: f32, axis: AxisConfig) -> f32 {
  if (!isFiniteValue(value)) { return ${WGSL_MISSING_DISPLAY}; }
  if (uniforms.valueEncoding == 2u) {
    if (value < 0.0) { return ${WGSL_BELOW_DISPLAY}; }
    if (value > 1.0) { return ${WGSL_ABOVE_DISPLAY}; }
    return ${WGSL_AXIS_MIN_DISPLAY} + value * (${WGSL_AXIS_MAX_DISPLAY} - ${WGSL_AXIS_MIN_DISPLAY});
  }
  if (value < 0.0) { return ${WGSL_MISSING_DISPLAY}; }
  if (value < axis.view.x - ${WGSL_VIEW_SLACK}) { return ${WGSL_BELOW_DISPLAY}; }
  if (value > axis.view.y + ${WGSL_VIEW_SLACK}) { return ${WGSL_ABOVE_DISPLAY}; }
  let projected = clamp((value - axis.view.x) / max(0.0000001, axis.view.y - axis.view.x), 0.0, 1.0);
  return ${WGSL_AXIS_MIN_DISPLAY} + projected * (${WGSL_AXIS_MAX_DISPLAY} - ${WGSL_AXIS_MIN_DISPLAY});
}

@vertex
fn vertexMain(
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) instance: u32,
) -> VertexOutput {
  let pair = instance % uniforms.pairCount;
  let representative = instance / uniforms.pairCount;
  let record = min(uniforms.pageRecordCount - 1u, representative * uniforms.stride);
  let axisIndex = pair + min(vertexIndex, 1u);
  let value = readValue(record, axisIndex);
  var packed = uniforms.uniformColor;
  if (uniforms.uniformStyle == 0u) {
    if (uniforms.packedDensityStyles != 0u) {
      let rgba = (styles[record >> 1u] >> ((record & 1u) * 16u)) & 65535u;
      packed = ((rgba & 15u) * 17u) | ((((rgba >> 4u) & 15u) * 17u) << 8u) |
        ((((rgba >> 8u) & 15u) * 17u) << 16u) | ((((rgba >> 12u) & 15u) * 17u) << 24u);
    } else { packed = styles[record]; }
  }
  let color = vec4<f32>(
    f32(packed & 255u) / 255.0,
    f32((packed >> 8u) & 255u) / 255.0,
    f32((packed >> 16u) & 255u) / 255.0,
    f32((packed >> 24u) & 255u) / 255.0 * uniforms.alphaScale * uniforms.focusScale,
  );
  let x = select(0.0, f32(axisIndex) / f32(uniforms.axisCount - 1u), uniforms.axisCount > 1u);
  var output: VertexOutput;
  output.position = vec4<f32>(
    x * 2.0 - 1.0,
    displayY(value, axes[axisIndex]) * 2.0 - 1.0,
    0.0,
    1.0,
  );
  output.color = select(vec4<f32>(0.0), color, isActiveRow(record));
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return input.color;
}
`;

export const PARALLEL_WEBGPU_HOVER_SHADER = /* wgsl */ `
struct AxisConfig {
  view: vec4<f32>,
  brushes0: vec4<f32>,
  brushes1: vec4<f32>,
  metadata: vec4<u32>,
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
  valueEncoding: u32,
  sourceIndicesMapped: u32,
  pairCount: u32,
  activeMask: u32,
  groupOffset: u32,
  groupCount: u32,
  maxDistanceSquared: f32,
  overlayResolution: u32,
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
@group(0) @binding(4) var<storage, read> sourceIndices: array<u32>;
@group(0) @binding(5) var<storage, read_write> groupResults: array<vec4<u32>>;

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

fn isActiveRow(row: u32) -> bool {
  let offset = max(1u, (uniforms.pageRecordCount * uniforms.axisCount + 1u) / 2u);
  if (uniforms.activeMask == 0u) { return true; }
  return (values[offset + (row >> 5u)] & (1u << (row & 31u))) != 0u;
}

fn isFiniteValue(value: f32) -> bool {
  return (bitcast<u32>(value) & 0x7f800000u) != 0x7f800000u;
}

fn readValue(localIndex: u32, axisIndex: u32) -> f32 {
  let linearIndex = localIndex * uniforms.axisCount + axisIndex;
  if (uniforms.valueEncoding == 2u) {
    return bitcast<f32>(values[linearIndex]);
  }
  var quantized = values[linearIndex] & 65535u;
  if (uniforms.valueEncoding == 1u) {
    let packed = values[linearIndex >> 1u];
    quantized = (packed >> ((linearIndex & 1u) * 16u)) & 65535u;
  }
  return select(f32(quantized) / 65534.0, -1.0, quantized == 65535u);
}

fn displayValue(value: f32, axis: AxisConfig) -> f32 {
  if (!isFiniteValue(value)) { return ${WGSL_MISSING_DISPLAY}; }
  if (uniforms.valueEncoding == 2u) {
    if (value < 0.0) { return ${WGSL_BELOW_DISPLAY}; }
    if (value > 1.0) { return ${WGSL_ABOVE_DISPLAY}; }
    return ${WGSL_AXIS_MIN_DISPLAY} + value * (${WGSL_AXIS_MAX_DISPLAY} - ${WGSL_AXIS_MIN_DISPLAY});
  }
  if (value < 0.0) { return ${WGSL_MISSING_DISPLAY}; }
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
    var sourceIndex = uniforms.pageStart + id.x;
    if (uniforms.sourceIndicesMapped != 0u) { sourceIndex = sourceIndices[id.x]; }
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
@group(0) @binding(6) var<storage, read_write> occupiedSegments: array<atomic<u32>>;
@group(0) @binding(7) var<storage, read_write> segmentKeys: array<u32>;
@group(0) @binding(8) var<storage, read_write> drawArguments: array<atomic<u32>>;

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
    var sourceIndex = uniforms.pageStart + id.x;
    if (uniforms.sourceIndicesMapped != 0u) { sourceIndex = sourceIndices[id.x]; }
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
  var sourceIndex = uniforms.pageStart + id.x;
  if (uniforms.sourceIndicesMapped != 0u) { sourceIndex = sourceIndices[id.x]; }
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
