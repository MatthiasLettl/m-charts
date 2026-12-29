import { COVERAGE_CULL_WGSL } from '../../plot-engine-webgpu/core/coverage.js';
import { HIDDEN_SUM, OPAQUE_SUM, STRIP_CELLS } from '../../m-scatter/core/markCuts.js';
import { ROTATION_STEPS } from '../../m-scatter/core/pointStyles.js';
import { FAST_SCATTER_WEBGPU_UPRIGHT_ROTATION_CODE } from './decodeStyles.js';

/** Rows of a workgroup that adds up points. */
export const DENSITY_BLOCK_ROWS = 2_048;
/** Steps of a color times its opacity. Products of bytes stay as they are. */
export const DENSITY_STEPS = 255 * 255;

/** Reads the styles of `ScatterPointStyles`. */
const STYLE_WGSL = /* wgsl */ `
const HAS_COLORS = 1u;
const HAS_FORMS = 2u;
const IS_COMPACT = 4u;
const TURN = 6.283185307179586;

struct Form {
  shape: u32,
  angle: f32,
  size: f32,
};

fn unpackCompactColor(word: u32) -> vec4f {
  return vec4f(
    f32(word & 0x1fu) / 31.0,
    f32((word >> 5u) & 0x3fu) / 63.0,
    f32((word >> 11u) & 0x1fu) / 31.0,
    f32((word >> 16u) & 0xfu) / 15.0,
  );
}

fn unpackCompactForm(word: u32) -> Form {
  let code = (word >> 23u) & 0x3fu;
  let angle = select(f32(code) / 63.0 * TURN - TURN * 0.5, 0.0, code == ${FAST_SCATTER_WEBGPU_UPRIGHT_ROTATION_CODE}u);
  return Form((word >> 20u) & 0x7u, angle, f32((word >> 29u) + 1u));
}

fn unpackForm(form: u32) -> Form {
  return Form(form & 0x7u, f32((form >> 3u) & ${ROTATION_STEPS - 1}u) / ${ROTATION_STEPS}.0 * TURN, unpack2x16float(form).y);
}
`;

/**
 * Styles that follow from a code or a number of the row. A buffer with codes
 * starts with a header, see `createPaletteHeader` in `pointStyles.ts`.
 */
const createLookupWgsl = (buffer: string, name: string) => /* wgsl */ `
fn lookUp${name}(row: u32) -> u32 {
  let isWide = ${buffer}[1];
  let shift = 2u - isWide;
  let word = ${buffer}[${buffer}[0] + (row >> shift)];
  let code = word >> ((row & ((1u << shift) - 1u)) * (8u << isWide));
  return ${buffer}[2u + (code & select(0xffu, 0xffffu, isWide == 1u))];
}

`;

export const FAST_SCATTER_WEBGPU_SHADER = /* wgsl */ `
struct RenderUniforms {
  ranges: vec4f,
  canvasAndOrigin: vec4f,
  plotAndScales: vec4f,
  alpha: vec4f,
  // w = how much the mark of a selected point grows.
  mixColor: vec4f,
  selectedColor: vec4f,
  flags: vec4u,
  subplotColor: vec4f,
  // Color of points without own colors, otherwise white.
  tint: vec4f,
  // How to read styles, the form of points without own forms, and how to read x.
  style: vec4u,
  colorRamp: Ramp,
  sizeRamp: Ramp,
};

// Turns a number of the row into a color or a size.
struct Ramp {
  // Where it starts in two parts, a factor, and whether positions end at 0 and 1.
  place: vec4f,
  // The first and the last color, or the first, last, smallest and largest size.
  ends: vec4u,
  // The color or form of rows without a value.
  base: vec4u,
};

@group(0) @binding(0) var<uniform> uniforms: RenderUniforms;
@group(0) @binding(1) var<storage, read> xValues: array<u32>;
@group(0) @binding(2) var<storage, read> yValues: array<u32>;
@group(0) @binding(3) var<storage, read> colors: array<u32>;
@group(0) @binding(4) var<storage, read> rows: array<u32>;
@group(0) @binding(5) var<storage, read> forms: array<u32>;
@group(0) @binding(6) var<storage, read> selectedMembership: array<u32>;
@group(0) @binding(7) var<storage, read> visibleMembership: array<u32>;
${STYLE_WGSL}
const IS_INDEXED = 8u;
const HAS_COLOR_CODES = 16u;
const HAS_COLOR_RAMP = 32u;
const HAS_FORM_CODES = 64u;
const HAS_FORM_RAMP = 128u;
${createLookupWgsl('colors', 'Color')}
${createLookupWgsl('forms', 'Form')}
fn isFinite(word: u32) -> bool {
  return (word & 0x7f800000u) != 0x7f800000u;
}

fn getRampPosition(word: u32, place: vec4f) -> f32 {
  let position = (bitcast<f32>(word) - place.x - place.y) * place.z;
  return select(position, clamp(position, 0.0, 1.0), place.w != 0.0);
}

// A pipeline that goes through many rows sets these, so that it does not ask how to read each of them.
override STYLE_FLAGS: u32 = ANY;
override X_MODE: u32 = ANY;
override Y_MODE: u32 = ANY;
const ANY = 0xffffffffu;

fn getStyleFlags() -> u32 {
  return select(STYLE_FLAGS, uniforms.style.x, STYLE_FLAGS == ANY);
}

fn getColor(pointIndex: u32) -> vec4f {
  let flags = getStyleFlags();
  if ((flags & IS_INDEXED) != 0u) {
    return vec4f(
      f32(35u + (pointIndex * 17u) % 190u) / 255.0,
      f32(55u + (pointIndex * 29u) % 170u) / 255.0,
      f32(75u + (pointIndex * 43u) % 160u) / 255.0,
      235.0 / 255.0 * (0.36 + f32(pointIndex % 5u) * 0.13),
    );
  }
  if ((flags & HAS_COLOR_CODES) != 0u) { return unpack4x8unorm(lookUpColor(pointIndex)) * uniforms.tint; }
  if ((flags & HAS_COLOR_RAMP) != 0u) {
    let ramp = uniforms.colorRamp;
    let word = colors[pointIndex];
    if (!isFinite(word)) { return unpack4x8unorm(ramp.base.x) * uniforms.tint; }
    let first = unpack4x8unorm(ramp.ends.x) * 255.0;
    let last = unpack4x8unorm(ramp.ends.y) * 255.0;
    let color = floor(first + (last - first) * getRampPosition(word, ramp.place) + 0.5);
    return clamp(color, vec4f(0.0), vec4f(255.0)) / 255.0 * uniforms.tint;
  }
  if ((flags & HAS_COLORS) == 0u) { return uniforms.tint; }
  if ((flags & IS_COMPACT) != 0u) { return unpackCompactColor(colors[pointIndex]); }
  return unpack4x8unorm(colors[pointIndex]) * uniforms.tint;
}

fn getForm(pointIndex: u32) -> Form {
  let flags = getStyleFlags();
  if ((flags & IS_INDEXED) != 0u) {
    return Form(pointIndex % 5u, f32(pointIndex % 360u) / 360.0 * TURN, 2.0 + f32(pointIndex % 7u) * 0.5);
  }
  if ((flags & IS_COMPACT) != 0u) { return unpackCompactForm(colors[pointIndex]); }
  if ((flags & HAS_FORMS) != 0u) { return unpackForm(forms[pointIndex]); }
  if ((flags & HAS_FORM_CODES) != 0u) { return unpackForm(lookUpForm(pointIndex)); }
  if ((flags & HAS_FORM_RAMP) != 0u) {
    let ramp = uniforms.sizeRamp;
    let word = forms[pointIndex];
    var form = unpackForm(ramp.base.x);
    if (isFinite(word)) {
      let ends = bitcast<vec4f>(ramp.ends);
      let size = clamp(mix(ends.x, ends.y, getRampPosition(word, ramp.place)), ends.z, ends.w);
      // As precise as in packForm, so that marks look the same.
      form.size = bitcast<f32>((bitcast<u32>(size) + 0x1000u) & 0xffffe000u);
    }
    return form;
  }
  return unpackForm(uniforms.style.y);
}

fn readY(pointIndex: u32) -> f32 {
  let yStorageMode = select(Y_MODE, (uniforms.flags.z >> 28u) & 0x3u, Y_MODE == ANY);
  if (yStorageMode == 1u) {
    let packed = yValues[pointIndex >> 2u];
    return f32((packed >> ((pointIndex & 3u) * 8u)) & 0xffu);
  }
  if (yStorageMode == 2u) {
    let packed = yValues[pointIndex >> 1u];
    return f32((packed >> ((pointIndex & 1u) * 16u)) & 0xffffu);
  }
  return bitcast<f32>(yValues[pointIndex]);
}

fn readX(pointIndex: u32) -> f32 {
  let mode = select(X_MODE, uniforms.style.z, X_MODE == ANY);
  if (mode == 0u) {
    return bitcast<f32>(xValues[pointIndex]);
  }
  if (mode == 3u) {
    let packed = xValues[pointIndex >> 2u];
    return f32((packed >> ((pointIndex & 3u) * 8u)) & 0xffu);
  }
  if (mode == 4u) {
    let packed = xValues[pointIndex >> 1u];
    return f32((packed >> ((pointIndex & 1u) * 16u)) & 0xffffu);
  }
  if (mode == 1u) {
    return f32(i32(pointIndex) - i32(uniforms.flags.w));
  }
  let blockStart = (pointIndex / 24u) * 24u;
  let offset = pointIndex - blockStart;
  if (offset >= 2u && offset < 5u) {
    return f32(i32(blockStart + 2u) - i32(uniforms.flags.w));
  }
  if (offset >= 14u && offset < 16u) {
    return f32(i32(blockStart + 14u) - i32(uniforms.flags.w));
  }
  return f32(i32(pointIndex) - i32(uniforms.flags.w));
}

struct ResolvedPoint {
  // Theme color with the alpha of the point's own style.
  color: vec4f,
  // Position inside the plot, from 0 to 1.
  normalized: vec2f,
  rotationVector: vec2f,
  shape: u32,
  size: f32,
  index: u32,
  selected: bool,
  // False without a position, or when a client view hides the point.
  visible: bool,
};

fn isMarked(word: u32, pointIndex: u32) -> bool {
  return (word & (1u << (pointIndex & 31u))) != 0u;
}

// Position inside the plot, from 0 to 1.
fn getPosition(pointIndex: u32) -> vec2f {
  let xRange = uniforms.ranges.xy;
  let yRange = uniforms.ranges.zw;
  return vec2f(
    (readX(pointIndex) - xRange.x) / max(xRange.y - xRange.x, 1e-30),
    (readY(pointIndex) - yRange.x) / max(yRange.y - yRange.x, 1e-30),
  );
}

fn hasPosition(position: vec2f) -> bool {
  return !(position.x != position.x || position.y != position.y || abs(position.x) > 1e20 || abs(position.y) > 1e20);
}

fn getCenterPx(position: vec2f) -> vec2f {
  return uniforms.canvasAndOrigin.zw + vec2f(position.x, 1.0 - position.y) * uniforms.plotAndScales.xy;
}

// Half of the side of a mark.
fn getRadiusPx(size: f32, selectedPass: bool) -> f32 {
  let boost = select(1.0, 1.0 + 0.65 * uniforms.mixColor.w, selectedPass);
  let outline = select(0.0, 3.0 * uniforms.mixColor.w, selectedPass);
  return max(size * uniforms.plotAndScales.w * boost * uniforms.plotAndScales.z + outline, 1.0);
}

fn resolvePoint(pointIndex: u32, readSelection: bool) -> ResolvedPoint {
  let color = getColor(pointIndex);
  let form = getForm(pointIndex);
  let position = getPosition(pointIndex);

  var point: ResolvedPoint;
  point.color = vec4f(mix(color.rgb, uniforms.mixColor.rgb, clamp(uniforms.alpha.w, 0.0, 1.0)), color.a);
  point.normalized = position;
  point.rotationVector = vec2f(cos(form.angle), sin(form.angle));
  point.shape = form.shape;
  point.size = form.size;
  point.index = pointIndex;
  point.selected = readSelection && isMarked(selectedMembership[pointIndex >> 5u], pointIndex);
  point.visible = hasPosition(position) && isMarked(visibleMembership[pointIndex >> 5u], pointIndex);
  return point;
}

struct MarkOutput {
  @builtin(position) position: vec4f,
  @location(0) @interpolate(flat) color: vec4f,
  // Center and radius in pixels of the target.
  @location(1) @interpolate(flat) mark: vec3f,
  @location(2) @interpolate(flat) turn: vec2f,
  @location(3) @interpolate(flat) shape: u32,
};

struct Mark {
  center: vec2f,
  color: vec4f,
  isHidden: bool,
  radius: f32,
  // How far it reaches from its center.
  reach: f32,
  shape: u32,
  turn: vec2f,
};

const OUTSIDE = vec4f(2.0, 2.0, 0.0, 1.0);

fn getMark(pointIndex: u32, selectedPass: bool) -> Mark {
  let point = resolvePoint(pointIndex, selectedPass);
  let radius = getRadiusPx(point.size, selectedPass);
  let padding = vec2f(radius) / max(uniforms.plotAndScales.xy, vec2f(1.0));
  let alpha = clamp(point.color.a * uniforms.alpha.x * uniforms.alpha.z, 0.0, 1.0);
  let color = select(vec4f(point.color.rgb, alpha), uniforms.selectedColor, selectedPass);
  let isHidden = !point.visible || (selectedPass && !point.selected) || color.a <= 0.0 ||
    any(point.normalized < -padding) || any(point.normalized > 1.0 + padding);
  // A circle looks the same with every rotation.
  let isTurned = point.shape != 0u && point.rotationVector.x != 1.0;
  return Mark(
    getCenterPx(point.normalized), color, isHidden, radius, select(radius, radius * 1.4143, isTurned), point.shape,
    select(vec2f(1.0, 0.0), point.rotationVector, isTurned),
  );
}

fn toClip(place: vec2f, size: vec2f) -> vec4f {
  return vec4f(place.x / size.x * 2.0 - 1.0, 1.0 - place.y / size.y * 2.0, 0.0, 1.0);
}

@vertex
fn pointVertex(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> MarkOutput {
  var pointIndex = uniforms.flags.x + instanceIndex;
  if ((uniforms.flags.z & 0x40000000u) != 0u) { pointIndex = rows[pointIndex]; }
  let mark = getMark(pointIndex, (uniforms.flags.z & 0x80000000u) != 0u);
  // GPUs round corners to a part of a pixel. A little more room keeps all pixels of the mark.
  let corner = (vec2f(f32(vertexIndex & 1u), f32(vertexIndex >> 1u)) * 2.0 - 1.0) * (mark.radius + 0.01);
  let turned = vec2f(dot(corner, vec2f(mark.turn.x, -mark.turn.y)), dot(corner, mark.turn.yx));
  // Marks are defined with +y up, as in WebGL2 clip space; pixel rows grow downward.
  let position = toClip(mark.center + vec2f(turned.x, -turned.y), max(uniforms.canvasAndOrigin.xy, vec2f(1.0)));
  return MarkOutput(select(position, OUTSIDE, mark.isHidden), mark.color, vec3f(mark.center, mark.radius), mark.turn, mark.shape);
}

// A bit for each part of the shape around this place. Every part is convex.
fn getParts(shape: u32, local: vec2f) -> u32 {
  let side = abs(local);
  if (shape == 0u) { return select(0u, 1u, dot(local, local) <= 1.0); }
  if (shape == 3u) {
    let head = vec2f(local.x, local.y - 0.22);
    return select(0u, 1u, dot(head, head) <= 0.3844) |
      select(0u, 2u, local.y >= -1.0 && local.y <= -0.18 && side.x <= (local.y + 1.0) * 0.39);
  }
  if (shape == 4u) {
    return select(0u, 1u, local.y >= -1.0 && local.y <= 0.2 && side.x <= 0.28) |
      select(0u, 2u, local.y >= 0.0 && local.y <= 1.0 && side.x <= (1.0 - local.y) * 0.82);
  }
  return select(0u, 1u, all(side <= vec2f(1.0)) && (shape != 2u || local.y <= 1.0 - side.x * 2.0));
}

fn getPartsAt(input: MarkOutput, place: vec2f) -> u32 {
  let offset = vec2f(place.x - input.mark.x, input.mark.y - place.y) / input.mark.z;
  return getParts(input.shape, vec2f(dot(offset, input.turn), dot(offset, vec2f(-input.turn.y, input.turn.x))));
}

@fragment
fn pointFragment(input: MarkOutput) -> @location(0) vec4f {
  if (getPartsAt(input, input.position.xy) == 0u) { discard; }
  return input.color;
}

struct BackgroundOutput {
  @builtin(position) position: vec4f,
};

@vertex
fn backgroundVertex(@builtin(vertex_index) vertexIndex: u32) -> BackgroundOutput {
  let positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f( 3.0, -1.0),
    vec2f(-1.0,  3.0),
  );
  var output: BackgroundOutput;
  output.position = vec4f(positions[vertexIndex], 0.0, 1.0);
  return output;
}

@fragment
fn backgroundFragment() -> @location(0) vec4f {
  return uniforms.subplotColor;
}
`;

/** Finds the points that later points do not cover. */
export const FAST_SCATTER_WEBGPU_CULL_SHADER = `${FAST_SCATTER_WEBGPU_SHADER}${COVERAGE_CULL_WGSL}
fn getMarkedRows(word: u32) -> u32 {
  let marked = visibleMembership[word];
  // Without a selection its buffer has one word.
  if ((uniforms.flags.z & 0x80000000u) == 0u) { return marked; }
  return marked & selectedMembership[word];
}

fn getRoughCenter(pointIndex: u32) -> vec2f {
  let ranges = uniforms.ranges;
  let scale = uniforms.plotAndScales.xy / max(ranges.yw - ranges.xz, vec2f(1e-30));
  let place = (vec2f(readX(pointIndex), readY(pointIndex)) - ranges.xz) * scale;
  return uniforms.canvasAndOrigin.zw + vec2f(place.x, uniforms.plotAndScales.y - place.y);
}

fn isVisibleMark(pointIndex: u32) -> bool {
  let position = getPosition(pointIndex);
  if (!hasPosition(position)) { return false; }
  let form = getForm(pointIndex);
  let radius = getRadiusPx(form.size, (uniforms.flags.z & 0x80000000u) != 0u);
  let padding = vec2f(radius) / max(uniforms.plotAndScales.xy, vec2f(1.0));
  if (any(position < -padding) || any(position > 1.0 + padding)) { return false; }
  // A circle looks the same with every rotation, the corners of other marks can stick out.
  let isTurned = form.shape != 0u && form.angle != 0.0;
  return !isCovered(getCenterPx(position), select(radius, radius * 1.4143, isTurned));
}
`;

/** The image, the table and the marks of `markCuts.ts`. Pixels count from the top left corner of the target. */
export const FAST_SCATTER_WEBGPU_CUT_SHADER = `${FAST_SCATTER_WEBGPU_SHADER}
struct Cuts {
  // How far to the left of a cell marks begin that hide it, in pixels.
  rungs: vec4f,
  // Columns and rows of the image.
  cells: vec2u,
  // The table begins so many cells before the image.
  margin: u32,
  bands: u32,
  cellPx: f32,
  // How far marks begin from their center.
  beginning: f32,
  firstRow: u32,
  step: u32,
};
@group(1) @binding(0) var<uniform> cuts: Cuts;
@group(1) @binding(1) var table: texture_2d<u32>;

@vertex
fn sampleVertex(@builtin(vertex_index) corner: u32, @builtin(instance_index) index: u32) -> MarkOutput {
  let mark = getMark(cuts.firstRow + index * cuts.step, false);
  // The right part of a mark is on no rung.
  let low = mark.center - mark.reach;
  let high = vec2f(min(mark.center.x + mark.reach, mark.center.x - cuts.beginning + cuts.rungs.w), mark.center.y + mark.reach);
  let place = mix(low, high, vec2f(f32(corner & 1u), f32(corner >> 1u)));
  let isHidden = mark.isHidden || mark.color.a < 0.02 || high.x <= low.x;
  return MarkOutput(
    select(toClip(place, vec2f(cuts.cells) * cuts.cellPx), OUTSIDE, isHidden),
    vec4f(select(-log(max(1e-6, 1.0 - mark.color.a)), ${OPAQUE_SUM.toFixed(1)}, mark.color.a > 0.998)),
    vec3f(mark.center, mark.radius), mark.turn, mark.shape,
  );
}

@fragment
fn sampleFragment(input: MarkOutput) -> @location(0) vec4f {
  // The outer pixels of the cell, which are in the mark with all others if they are in the same part.
  let middle = input.position.xy * cuts.cellPx;
  let far = (cuts.cellPx - 1.0) * 0.5 + 0.01;
  let parts = getPartsAt(input, middle + vec2f(-far, -far)) & getPartsAt(input, middle + vec2f(far, -far)) &
    getPartsAt(input, middle + vec2f(-far, far)) & getPartsAt(input, middle + vec2f(far, far));
  if (parts == 0u) { discard; }
  let distance = middle.x - input.mark.x + cuts.cellPx * 0.5 + cuts.beginning;
  return select(vec4f(0.0), input.color, vec4f(distance) <= cuts.rungs);
}

@vertex
fn bandVertex(@builtin(vertex_index) vertex: u32, @builtin(instance_index) index: u32) -> MarkOutput {
  let mark = getMark(cuts.firstRow + index * cuts.step, false);
  var output = MarkOutput(OUTSIDE, mark.color, vec3f(mark.center, mark.radius), mark.turn, mark.shape);
  if (mark.isHidden) { return output; }
  // Two more vertices lead from each band to the next one.
  let isNext = vertex % 6u == 5u;
  let band = vertex / 6u + select(0u, 1u, isNext);
  let corner = select(min(vertex % 6u, 3u), 0u, isNext);
  let tall = 2.0 * (mark.reach + 1.0) / f32(cuts.bands);
  let low = mark.center.y - mark.reach - 1.0 + f32(band) * tall;
  let high = low + tall;
  // Marks at the same place must not hide each other.
  let columns = i32(cuts.cells.x + cuts.margin);
  let column = clamp(i32(floor((mark.center.x - cuts.beginning + 0.01) / cuts.cellPx)) + i32(cuts.margin), 0, columns - 1);
  let stripPx = cuts.cellPx * ${STRIP_CELLS}.0;
  let lastStrip = min(i32((cuts.cells.y + ${STRIP_CELLS - 1}u) / ${STRIP_CELLS}u) - 1, i32(floor(high / stripPx)));
  var end = 0u;
  for (var strip = max(0, i32(floor(low / stripPx))); strip <= lastStrip; strip += 1) {
    end = max(end, textureLoad(table, vec2i(column, strip), 0).r);
  }
  let away = max(0.0, max(low - mark.center.y, mark.center.y - high));
  let side = select(mark.reach, sqrt(max(0.0, mark.radius * mark.radius - away * away)), mark.shape == 0u) + 1.0;
  let right = min(mark.center.x + side, f32(end) * cuts.cellPx);
  if (end == 0u || right <= mark.center.x - side) { return output; }
  let place = vec2f(select(right, mark.center.x - side, (corner & 1u) == 0u), select(high, low, corner < 2u));
  output.position = toClip(place, uniforms.canvasAndOrigin.xy);
  return output;
}

@group(2) @binding(0) var image: texture_2d<f32>;
@group(2) @binding(1) var cells: texture_storage_2d<r32uint, write>;

// For marks that begin in the cell of its column, a texel has the cells of its strip that can show.
@compute @workgroup_size(8, 8)
fn findCuts(@builtin(global_invocation_id) place: vec3u) {
  let size = vec2i(cuts.cells);
  let margin = i32(cuts.margin);
  let left = i32(place.x) - margin;
  let first = i32(place.y) * ${STRIP_CELLS};
  if (left >= size.x || first >= size.y) { return; }
  // What is left of the beginning always shows.
  var end = clamp(left, 0, size.x);
  let rungs = cuts.rungs / cuts.cellPx;
  for (var column = min(size.x - 1, left + margin); column >= max(left, 0) && end <= column; column -= 1) {
    let distance = f32(column - left);
    for (var row = first; row < min(first + ${STRIP_CELLS}, size.y); row += 1) {
      let isHiding = textureLoad(image, vec2i(column, row), 0) >= vec4f(${HIDDEN_SUM.toFixed(6)});
      let reach = select(select(select(select(1e9, rungs.w, isHiding.w), rungs.z, isHiding.z), rungs.y, isHiding.y), rungs.x, isHiding.x);
      if (distance <= reach) { end = max(end, column + 1); }
    }
  }
  textureStore(cells, place.xy, vec4u(u32(end)));
}
`;

/**
 * Adds up the points in each pixel of the counts. Going through the rows in a compute
 * shader is many times faster than drawing and blending a point for each of them, see
 * Schütz et al., "Rendering Point Clouds with Compute Shaders and Vertex Order
 * Optimization", 2021, https://arxiv.org/abs/2104.07526.
 */
export const FAST_SCATTER_WEBGPU_DENSITY_SHADER = `${FAST_SCATTER_WEBGPU_SHADER}
struct Counts {
  // The pixels of this plot: the first ones and those after the last ones.
  area: vec4u,
  size: vec2u,
  firstRow: u32,
  rowCount: u32,
  // The buffer begins with this line of pixels.
  firstLine: u32,
};
@group(1) @binding(0) var<uniform> counts: Counts;
// For each pixel, the selected points, and then either all points or the sums of their
// color and opacity: four low halves of 32 bits, and four high ones of 16 bits.
@group(1) @binding(1) var<storage, read_write> sums: array<atomic<u32>>;

override HAS_COLORS_OF_ROWS: bool = false;

fn addTo(index: u32, value: u32, high: u32, shift: u32) {
  let before = atomicAdd(&sums[index], value);
  if (before + value < before) { atomicAdd(&sums[high], 1u << shift); }
}

@compute @workgroup_size(256)
fn countPoints(@builtin(workgroup_id) block: vec3u, @builtin(local_invocation_index) local: u32) {
  let start = block.x * ${DENSITY_BLOCK_ROWS}u + local * ${DENSITY_BLOCK_ROWS / 256}u;
  for (var index = start; index < min(start + ${DENSITY_BLOCK_ROWS / 256}u, counts.rowCount); index += 1u) {
    let row = counts.firstRow + index;
    if (!isMarked(visibleMembership[row >> 5u], row)) { continue; }
    let position = getPosition(row);
    if (!(all(position >= vec2f(0.0)) && all(position <= vec2f(1.0)))) { continue; }
    let place = getCenterPx(position) / max(uniforms.canvasAndOrigin.xy, vec2f(1.0)) * vec2f(counts.size);
    // Like points that are drawn with WebGL2: at multiples of 1/256 pixel, and on an edge in the pixel before it.
    let last = ceil(floor(place * 256.0 + 0.5) / 256.0) - 1.0;
    if (any(last < vec2f(0.0))) { continue; }
    let pixel = vec2u(last);
    if (any(pixel < counts.area.xy) || any(pixel >= counts.area.zw)) { continue; }
    let first = ((pixel.y - counts.firstLine) * counts.size.x + pixel.x) * select(2u, 7u, HAS_COLORS_OF_ROWS);
    if ((uniforms.flags.z & 0x08000000u) != 0u && isMarked(selectedMembership[row >> 5u], row)) { atomicAdd(&sums[first], 1u); }
    if (!HAS_COLORS_OF_ROWS) {
      atomicAdd(&sums[first + 1u], 1u);
      continue;
    }
    let color = getColor(row);
    let parts = vec4u(clamp(vec4f(color.rgb * color.a, color.a), vec4f(0.0), vec4f(1.0)) * ${DENSITY_STEPS}.0 + 0.5);
    addTo(first + 1u, parts.r, first + 5u, 0u);
    addTo(first + 2u, parts.g, first + 5u, 16u);
    addTo(first + 3u, parts.b, first + 6u, 0u);
    addTo(first + 4u, parts.a, first + 6u, 16u);
  }
}
`;

/** Puts the styles that a client view computed over those of the source. */
export const FAST_SCATTER_WEBGPU_STYLE_COMPOSE_SHADER = /* wgsl */ `
${STYLE_WGSL}
@group(0) @binding(0) var<uniform> style: vec4u;
@group(0) @binding(1) var<storage, read> sourceColors: array<u32>;
@group(0) @binding(2) var<storage, read> sourceForms: array<u32>;
@group(0) @binding(3) var<storage, read> masks: array<u32>;
@group(0) @binding(4) var<storage, read_write> colors: array<u32>;
@group(0) @binding(5) var<storage, read_write> forms: array<u32>;

fn packForm(form: Form) -> u32 {
  let turn = u32(round((form.angle / TURN + 1.0) * ${ROTATION_STEPS}.0)) & ${ROTATION_STEPS - 1}u;
  return form.shape | (turn << 3u) | pack2x16float(vec2f(0.0, form.size));
}

@compute @workgroup_size(256)
fn composeStyle(@builtin(global_invocation_id) invocation: vec3u) {
  let index = invocation.x;
  if (index >= arrayLength(&masks)) { return; }
  var color = 0xffffffffu;
  var form = style.y;
  if ((style.x & IS_COMPACT) != 0u) {
    color = pack4x8unorm(unpackCompactColor(sourceColors[index]));
    form = packForm(unpackCompactForm(sourceColors[index]));
  } else {
    if ((style.x & HAS_COLORS) != 0u) { color = sourceColors[index]; }
    if ((style.x & HAS_FORMS) != 0u) { form = sourceForms[index]; }
  }
  let mask = masks[index];
  let colorMask = select(0u, 0x00ffffffu, (mask & 1u) != 0u) | select(0u, 0xff000000u, (mask & 2u) != 0u);
  let formMask = select(0u, 0x7u, (mask & 4u) != 0u) | select(0u, 0xfff8u, (mask & 8u) != 0u) |
    select(0u, 0xffff0000u, (mask & 16u) != 0u);
  colors[index] = (color & ~colorMask) | (colors[index] & colorMask);
  forms[index] = (form & ~formMask) | (forms[index] & formMask);
}
`;

export const FAST_SCATTER_WEBGPU_COMPOSITE_SHADER = /* wgsl */ `
struct CompositeUniforms {
  currentRanges: vec4f,
  cachedRanges: vec4f,
  canvasAndOrigin: vec4f,
  plotAndPadding: vec4f,
  subplotColor: vec4f,
  interaction: vec4f,
  cacheCanvasAndOrigin: vec4f,
  cachePlotSize: vec4f,
};

@group(0) @binding(0) var compositeSampler: sampler;
@group(0) @binding(1) var cachedFrame: texture_2d<f32>;
@group(0) @binding(2) var<uniform> uniforms: CompositeUniforms;

struct CompositeOutput {
  @builtin(position) position: vec4f,
  @location(0) sourceUv: vec2f,
  @location(1) @interpolate(flat) validMin: vec2f,
  @location(2) @interpolate(flat) validMax: vec2f,
};

@vertex
fn compositeVertex(@builtin(vertex_index) vertexIndex: u32) -> CompositeOutput {
  let corners = array<vec2f, 4>(
    vec2f(0.0, 0.0), vec2f(1.0, 0.0),
    vec2f(0.0, 1.0), vec2f(1.0, 1.0),
  );
  let corner = corners[vertexIndex];
  let canvasSize = max(uniforms.canvasAndOrigin.xy, vec2f(1.0));
  let plotOrigin = uniforms.canvasAndOrigin.zw;
  let plotSize = uniforms.plotAndPadding.xy;
  let currentX = mix(uniforms.currentRanges.x, uniforms.currentRanges.y, corner.x);
  let currentY = mix(uniforms.currentRanges.w, uniforms.currentRanges.z, corner.y);
  let cachedXSpan = max(uniforms.cachedRanges.y - uniforms.cachedRanges.x, 1e-30);
  let cachedYSpan = max(uniforms.cachedRanges.w - uniforms.cachedRanges.z, 1e-30);
  let cachedNormalized = vec2f(
    (currentX - uniforms.cachedRanges.x) / cachedXSpan,
    (currentY - uniforms.cachedRanges.z) / cachedYSpan,
  );
  let destinationPx = plotOrigin + corner * plotSize;
  let sourcePx = vec2f(
    uniforms.cacheCanvasAndOrigin.z + cachedNormalized.x * uniforms.cachePlotSize.x,
    uniforms.cacheCanvasAndOrigin.w + (1.0 - cachedNormalized.y) * uniforms.cachePlotSize.y,
  );
  var output: CompositeOutput;
  output.position = vec4f(
    destinationPx.x / canvasSize.x * 2.0 - 1.0,
    1.0 - destinationPx.y / canvasSize.y * 2.0,
    0.0,
    1.0,
  );
  let cacheCanvasSize = max(uniforms.cacheCanvasAndOrigin.xy, vec2f(1.0));
  let cachePlotOrigin = uniforms.cacheCanvasAndOrigin.zw;
  output.sourceUv = sourcePx / cacheCanvasSize;
  output.validMin = cachePlotOrigin / cacheCanvasSize;
  output.validMax = (cachePlotOrigin + uniforms.cachePlotSize.xy) / cacheCanvasSize;
  return output;
}

@fragment
fn compositeFragment(input: CompositeOutput) -> @location(0) vec4f {
  let valid = all(input.sourceUv >= input.validMin) && all(input.sourceUv <= input.validMax);
  let sourceUv = clamp(input.sourceUv, input.validMin, input.validMax);
  let sampled = textureSample(cachedFrame, compositeSampler, sourceUv);
  return select(uniforms.subplotColor, sampled, valid);
}
`;

export const FAST_SCATTER_WEBGPU_AGGREGATE_SHADER = /* wgsl */ `
struct AggregateUniforms {
  ranges: vec4f,
  canvasAndOrigin: vec4f,
  plotAndScale: vec4f,
  selectedColor: vec4f,
  hoverColor: vec4f,
  themeMix: vec4f,
  borderColor: vec4f,
  params: vec4f,
  // In CSS pixels. Cells: their size. Bubbles: the radius with one row, of every further row, and the largest one,
  // then whether to leave out bubbles outside of the view.
  cellSize: vec4f,
};

struct AggregateInstance {
  center: vec2f,
  extent: vec2f,
  packedColor: u32,
  selectedFraction: f32,
  hovered: f32,
};

@group(0) @binding(0) var<uniform> uniforms: AggregateUniforms;
// One vector for a bubble, two for a cell or a point.
@group(0) @binding(1) var<storage, read> instances: array<vec4u>;

fn readInstance(index: u32) -> AggregateInstance {
  if (uniforms.params.x < 0.5) {
    let bubble = bitcast<vec4f>(instances[index]);
    let hovered = select(0.0, 1.0, bubble.w >= 2.0);
    // While the view moves, bubbles come in that were not there when the radii were chosen.
    let radius = min(uniforms.cellSize.x + uniforms.cellSize.y * bubble.z, uniforms.cellSize.z);
    return AggregateInstance(bubble.xy, vec2f(radius), 0u, bubble.w - 2.0 * hovered, hovered);
  }
  let place = bitcast<vec4f>(instances[index * 2u]);
  let look = instances[index * 2u + 1u];
  return AggregateInstance(place.xy, place.zw, look.x, bitcast<f32>(look.y), bitcast<f32>(look.z));
}

struct AggregateVertexOutput {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
  @location(1) local: vec2f,
  @location(2) selectedFraction: f32,
  @location(3) hovered: f32,
  // In device pixels for a radius, in CSS pixels for a cell, as in the WebGL2 renderer.
  @location(4) radiusOrMinHalfSizePx: f32,
};

fn decodeRgba8(packed: u32) -> vec4f {
  return vec4f(
    f32(packed & 0xffu) / 255.0,
    f32((packed >> 8u) & 0xffu) / 255.0,
    f32((packed >> 16u) & 0xffu) / 255.0,
    f32((packed >> 24u) & 0xffu) / 255.0,
  );
}

@vertex
fn aggregateVertex(
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) instanceIndex: u32,
) -> AggregateVertexOutput {
  let instance = readInstance(instanceIndex);
  let corners = array<vec2f, 4>(
    vec2f(-1.0, -1.0),
    vec2f( 1.0, -1.0),
    vec2f(-1.0,  1.0),
    vec2f( 1.0,  1.0),
  );
  let corner = corners[vertexIndex];
  let xSpan = max(uniforms.ranges.y - uniforms.ranges.x, 1e-12);
  let ySpan = max(uniforms.ranges.w - uniforms.ranges.z, 1e-12);
  let canvasSize = max(uniforms.canvasAndOrigin.xy, vec2f(1.0));
  let plotOrigin = uniforms.canvasAndOrigin.zw;
  let plotSize = max(uniforms.plotAndScale.xy, vec2f(1.0));
  let bubbleMode = uniforms.params.x < 0.5;
  let pointMode = uniforms.params.x > 1.5;
  let roundMode = bubbleMode || pointMode;
  let centerPx = vec2f(
    plotOrigin.x + ((instance.center.x - uniforms.ranges.x) / xSpan) * plotSize.x,
    plotOrigin.y + (1.0 - (instance.center.y - uniforms.ranges.z) / ySpan) * plotSize.y,
  );
  var halfSizePx: vec2f;
  if (roundMode) {
    halfSizePx = instance.extent.xx * uniforms.plotAndScale.zw;
  } else {
    halfSizePx = vec2f(
      (instance.extent.x / xSpan) * plotSize.x,
      (instance.extent.y / ySpan) * plotSize.y,
    );
  }
  let positionPx = centerPx + corner * halfSizePx;
  let clip = vec2f(
    positionPx.x / canvasSize.x * 2.0 - 1.0,
    1.0 - positionPx.y / canvasSize.y * 2.0,
  );
  let rawColor = select(decodeRgba8(instance.packedColor), uniforms.borderColor, bubbleMode);
  let mixedRgb = select(
    rawColor.rgb,
    mix(rawColor.rgb, uniforms.themeMix.rgb, clamp(uniforms.themeMix.a, 0.0, 1.0)),
    bubbleMode,
  );
  let themeAlpha = select(1.0, uniforms.params.w, bubbleMode);
  // A buffer with all bubbles also has those that the counts for this view leave out.
  let isOutside = bubbleMode && uniforms.cellSize.w > 0.0 && (
    any(instance.center < uniforms.ranges.xz) || any(instance.center > uniforms.ranges.yw)
  );
  var output: AggregateVertexOutput;
  output.position = select(vec4f(clip, 0.0, 1.0), vec4f(2.0, 2.0, 0.0, 1.0), isOutside);
  output.color = vec4f(mixedRgb, rawColor.a * uniforms.params.z * themeAlpha);
  output.local = corner;
  output.selectedFraction = clamp(instance.selectedFraction, 0.0, 1.0);
  output.hovered = instance.hovered;
  output.radiusOrMinHalfSizePx = select(
    max(1.0, min(uniforms.cellSize.x, uniforms.cellSize.y) * 0.5),
    max(1.0, instance.extent.x * min(uniforms.plotAndScale.z, uniforms.plotAndScale.w)),
    roundMode,
  );
  return output;
}

@fragment
fn aggregateFragment(input: AggregateVertexOutput) -> @location(0) vec4f {
  let bubbleMode = uniforms.params.x < 0.5;
  let pointMode = uniforms.params.x > 1.5;
  let roundMode = bubbleMode || pointMode;
  let distanceFromCenter = select(
    max(abs(input.local.x), abs(input.local.y)),
    length(input.local),
    roundMode,
  );
  if (distanceFromCenter > 1.0 || input.color.a <= 0.0) {
    discard;
  }

  let edgeSoftness = max(0.75 / input.radiusOrMinHalfSizePx, 0.0025);
  let fillMask = select(
    1.0,
    1.0 - smoothstep(1.0 - edgeSoftness, 1.0, distanceFromCenter),
    roundMode,
  );
  var color = vec4f(input.color.rgb, clamp(input.color.a * fillMask, 0.0, 1.0));
  if (input.selectedFraction > 0.0) {
    let selectedMix = select(
      min(0.26, 0.08 + input.selectedFraction * 0.24),
      min(0.25, 0.08 + input.selectedFraction * 0.22),
      bubbleMode,
    );
    color = vec4f(mix(color.rgb, uniforms.selectedColor.rgb, selectedMix), color.a);
  }

  let selectedRingPx = select(
    min(4.0, 1.0 + input.selectedFraction * 3.0),
    min(4.0, 1.25 + input.selectedFraction * 2.75),
    bubbleMode,
  );
  let hoverRingPx = select(
    3.0,
    min(5.0, max(2.0, input.radiusOrMinHalfSizePx * 0.14)),
    bubbleMode,
  );
  let ringSoftness = select(0.06, edgeSoftness * 3.0, roundMode);
  let selectedThreshold = 1.0 - selectedRingPx / input.radiusOrMinHalfSizePx;
  let hoverThreshold = 1.0 - hoverRingPx / input.radiusOrMinHalfSizePx;
  let selectedRing = select(
    0.0,
    smoothstep(selectedThreshold, min(1.0, selectedThreshold + ringSoftness), distanceFromCenter),
    input.selectedFraction > 0.0,
  );
  let hoverRing = select(
    0.0,
    smoothstep(hoverThreshold, min(1.0, hoverThreshold + ringSoftness), distanceFromCenter),
    input.hovered > 0.5,
  );

  if (!bubbleMode && uniforms.params.y > 0.0) {
    let borderThresholdX = 1.0 - 2.0 / max(uniforms.cellSize.x, 1.0);
    let borderThresholdY = 1.0 - 2.0 / max(uniforms.cellSize.y, 1.0);
    let borderMask = max(
      smoothstep(borderThresholdX, min(1.0, borderThresholdX + 0.08), abs(input.local.x)),
      smoothstep(borderThresholdY, min(1.0, borderThresholdY + 0.08), abs(input.local.y)),
    );
    color = mix(color, vec4f(uniforms.borderColor.rgb, max(color.a, uniforms.borderColor.a)), borderMask * uniforms.params.y);
  }
  if (selectedRing > 0.0) {
    let ringAlpha = uniforms.selectedColor.a * select(1.0, min(1.0, 0.45 + 0.55 * input.selectedFraction), bubbleMode);
    color = mix(color, vec4f(uniforms.selectedColor.rgb, ringAlpha), selectedRing);
  }
  if (hoverRing > 0.0) {
    color = mix(color, uniforms.hoverColor, hoverRing);
  }
  if (color.a <= 0.0) {
    discard;
  }
  return color;
}
`;
