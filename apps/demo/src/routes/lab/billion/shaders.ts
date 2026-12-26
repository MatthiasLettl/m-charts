/** Stars that lie next to each other. A picture reads whole chunks, so it leaves out all others. */
export const CHUNK_STARS = 16_384;
/** Positions are whole numbers, so that the closest view is as exact as the farthest: 2^28 steps per unit, from -8 to 8. */
export const FIXED_PER_UNIT = 2 ** 28;
export const FIXED_ORIGIN = 8;
/** The galaxy lies in a square from -2 to 2, with 4096 cells on each side. */
export const LEVELS = 12;
const CELLS = 2 ** LEVELS;
const CELL_BITS = 30 - LEVELS;
/** Where each level of the sums starts, from single cells to the whole square. */
export const LEVEL_OFFSETS = Array.from({ length: LEVELS + 1 }, (_, level) => {
  let offset = 0;
  for (let below = 0; below < level; below += 1) offset += 4 ** (LEVELS - below);
  return offset;
});
export const SUMS_LENGTH = LEVEL_OFFSETS[LEVELS]! + 1;
/** Half of the side of a workgroup's square of cells is 8, so 256 cells each. */
export const FIELD_GROUPS = 4 ** LEVELS / 256;

const SHARED = /* wgsl */ `
fn hash(value: u32) -> u32 {
  let state = value * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}
fn spread(value: u32) -> u32 {
  var bits = value & 0xffffu;
  bits = (bits | (bits << 8u)) & 0x00ff00ffu;
  bits = (bits | (bits << 4u)) & 0x0f0f0f0fu;
  bits = (bits | (bits << 2u)) & 0x33333333u;
  return (bits | (bits << 1u)) & 0x55555555u;
}
fn gather(value: u32) -> u32 {
  var bits = value & 0x55555555u;
  bits = (bits | (bits >> 1u)) & 0x33333333u;
  bits = (bits | (bits >> 2u)) & 0x0f0f0f0fu;
  bits = (bits | (bits >> 4u)) & 0x00ff00ffu;
  return (bits | (bits >> 8u)) & 0x0000ffffu;
}
`;

/** How many stars belong into each cell, and the color of the light there. */
export const FIELD = /* wgsl */ `
${SHARED}
struct Cluster { place: vec2f, size: f32, gas: f32 };
@group(0) @binding(0) var<storage, read_write> field: array<f32>;
@group(0) @binding(1) var<storage, read> clusters: array<Cluster>;
@group(0) @binding(2) var colors: texture_storage_2d<rgba8unorm, write>;
@group(0) @binding(3) var<uniform> first: vec4u;

const PI = 3.14159265;
fn cellValue(cell: vec2i) -> f32 { return f32(hash((u32(cell.x) * 73856093u) ^ (u32(cell.y) * 19349663u)) >> 8u) / 16777216.0; }
fn noise(p: vec2f) -> f32 {
  let cell = vec2i(floor(p));
  let part = fract(p);
  let share = part * part * (3.0 - 2.0 * part);
  return mix(mix(cellValue(cell), cellValue(cell + vec2i(1, 0)), share.x), mix(cellValue(cell + vec2i(0, 1)), cellValue(cell + vec2i(1, 1)), share.x), share.y);
}
fn clouds(start: vec2f, octaves: u32) -> f32 {
  var p = start;
  var sum = 0.0;
  var weight = 0.5;
  for (var octave = 0u; octave < octaves; octave += 1u) {
    sum += weight * noise(p);
    p = vec2f(0.8 * p.x - 0.6 * p.y, 0.6 * p.x + 0.8 * p.y) * 2.03 + 17.0;
    weight *= 0.5;
  }
  return sum;
}
fn turn(angle: f32) -> f32 { return angle - 2.0 * PI * round(angle / (2.0 * PI)); }
fn bell(square: f32, size: f32) -> f32 { return exp(-square / (size * size)) / (PI * size * size); }
// Dense in the middle, with a few stars far out, as in real clusters.
fn swarm(square: f32, size: f32) -> f32 {
  let share = 1.0 + square / (size * size);
  return 1.0 / (PI * size * size * share * share);
}

@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let code = (first.x + group.x) * 256u + local;
  let cell = vec2u(gather(code), gather(code >> 1u));
  let p = (vec2f(cell) + 0.5) * ${4 / CELLS} - 2.0;
  let radius = max(length(p), 0.004);
  let angle = atan2(p.y, p.x);

  // The bulge, with a bar through it.
  let bar = vec2f((0.82 * p.x + 0.57 * p.y) / 1.75, (0.82 * p.y - 0.57 * p.x) / 0.85);
  let bulge = 0.2 * (0.45 * bell(dot(bar, bar), 0.045) + 0.55 * bell(dot(bar, bar), 0.12)) / 1.48;

  // Four arms, two of them faint, with threads of dust along their inner edge.
  let bend = vec2f(clouds(p * 5.0 + 3.0, 4u), clouds(p * 5.0 + 31.0, 4u)) - 0.47;
  let along = exp(-max(radius - 0.1, 0.0) / 0.27) / 0.26 * smoothstep(0.05, 0.16, radius) * (1.0 - smoothstep(0.95, 1.35, radius));
  let width = 0.17 + 0.05 / (radius + 0.1);
  var arms = 0.0;
  var young = 0.0;
  for (var arm = 0u; arm < 4u; arm += 1u) {
    let start = array(0.0, PI, PI / 2.0 + 0.25, -PI / 2.0 + 0.25)[arm];
    let share = select(0.14, 0.36, arm < 2u);
    let away = turn(angle - start - 2.55 * log(radius / 0.09) + 0.1 + bend.x * 0.9);
    let side = width * select(0.75, 1.45, away > 0.0);
    arms += share * exp(-0.5 * away * away / (side * side)) / width / 2.75;
    let ridge = (away - 0.05) / 0.09;
    young += share * exp(-0.5 * ridge * ridge);
  }
  let fine = vec2f(clouds(p * 40.0 + 90.0, 4u), clouds(p * 40.0 + 130.0, 4u)) - 0.47;
  let threads = abs(clouds(p * 15.0 + bend * 6.0 + fine * 1.6, 7u) * 2.0 - 0.98) + 0.35 * clouds(p * 60.0 + bend * 9.0, 4u) * clouds(p * 9.0 + 70.0, 3u);
  let dust = clamp((clouds(p * 8.0 + bend * 3.0 + fine * 0.7 + 50.0, 7u) - 0.3) * 2.6, 0.03, 1.0) * mix(0.3, 1.0, smoothstep(0.03, 0.3, threads));
  arms *= 0.47 * along / radius * dust * 1.7;
  let bright = arms * young * 2.6;

  let disk = 0.19 * exp(-radius / 0.3) / 0.3 / (2.0 * PI * radius) * mix(0.45, 1.0, dust) * smoothstep(0.0, 0.06, radius);
  let beside = p - vec2f(1.14, -0.62);
  let swirl = length(beside / vec2f(1.3, 0.8));
  let companion = 0.013 * bell(dot(beside / vec2f(1.3, 0.8), beside / vec2f(1.3, 0.8)), 0.075) * (0.5 + clouds(beside * 30.0 + swirl * 20.0, 5u));

  // Young clusters in the arms and old ones far around, some with glowing gas.
  var clustered = 0.0;
  var gas = 0.0;
  for (var index = 0u; index < arrayLength(&clusters); index += 1u) {
    let cluster = clusters[index];
    let way = p - cluster.place;
    let square = dot(way, way);
    if (square > cluster.size * cluster.size * 60.0) { continue; }
    if (cluster.gas > 0.0) {
      let shape = clouds(way / cluster.size * 1.3 + cluster.place * 40.0, 6u);
      gas += 0.00016 * bell(square, cluster.size * 2.6) * clamp((shape - 0.36) * 6.0, 0.0, 2.0);
    }
    clustered += 0.00016 * swarm(square, cluster.size * 0.4) * (1.0 - smoothstep(20.0, 60.0, square / (cluster.size * cluster.size)));
  }

  let sum = bulge + arms + bright + disk + companion + clustered + gas;
  field[code] = sum;
  if ((cell.x & 1u) == 0u && (cell.y & 1u) == 0u) {
    let light = bulge * vec3f(1.0, 0.74, 0.42) + arms * mix(vec3f(0.95, 0.72, 0.62), vec3f(0.5, 0.66, 1.0), smoothstep(0.12, 0.5, radius))
      + bright * vec3f(0.36, 0.58, 1.0) + disk * vec3f(1.0, 0.78, 0.6) + companion * vec3f(0.72, 0.8, 1.0)
      + clustered * vec3f(0.55, 0.74, 1.0) + gas * vec3f(1.0, 0.16, 0.38);
    textureStore(colors, vec2i(cell / 2u), vec4f(light / max(sum, 1e-9), 1.0));
  }
}
`;

/** Sums of four cells each, up to one for all of them. */
export const createSumsShader = (type: 'f32' | 'u32') => /* wgsl */ `
@group(0) @binding(0) var<storage, read_write> sums: array<${type}>;
// Where the finer level starts, where the next one goes, and how many it has.
@group(0) @binding(1) var<uniform> level: vec4u;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let node = id.x + id.y * 65536u;
  if (node >= level.z) { return; }
  let at = level.x + node * 4u;
  sums[level.y + node] = sums[at] + sums[at + 1u] + sums[at + 2u] + sums[at + 3u];
}
`;

/** Turns shares into whole stars. What is left over decides by chance. */
export const QUANTIZE = /* wgsl */ `
${SHARED}
@group(0) @binding(0) var<storage, read_write> cells: array<u32>;
@group(0) @binding(1) var<uniform> scale: vec4f;
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let cell = id.x + id.y * 65536u;
  if (cell >= ${4 ** LEVELS}u) { return; }
  let stars = bitcast<f32>(cells[cell]) * scale.x;
  cells[cell] = u32(stars) + select(0u, 1u, fract(stars) * 16777216.0 > f32(hash(cell ^ 0x5bd1e995u) >> 8u));
}
`;

const PLACE = /* wgsl */ `
${SHARED}
struct Plan {
  firstChunk: u32,
  starCount: u32,
  // From here on they are spread over the whole sky.
  skyStart: u32,
  skyColumns: u32,
  skyRows: u32,
};
@group(0) @binding(0) var<uniform> plan: Plan;
@group(0) @binding(1) var<storage, read> sums: array<u32>;

const OFFSETS = array<u32, ${LEVELS + 1}>(${LEVEL_OFFSETS.map((offset) => `${offset}u`).join(', ')});

fn unit(value: u32) -> f32 { return f32(value >> 8u) / 16777216.0; }

// Goes down to the cell of a star. Neighbors in the list are neighbors in the sky.
fn placeStar(star: u32) -> vec2u {
  let chance = hash(star ^ 0x9e3779b9u);
  let second = hash(chance);
  if (star >= plan.skyStart) {
    let chunk = (star - plan.skyStart) / ${CHUNK_STARS}u;
    let size = vec2u(${10 * FIXED_PER_UNIT}u / plan.skyColumns, ${5 * FIXED_PER_UNIT}u / plan.skyRows);
    let corner = vec2u(chunk % plan.skyColumns, chunk / plan.skyColumns) * size;
    return corner + vec2u(vec2f(unit(chance), unit(second)) * vec2f(size)) + vec2u(${3 * FIXED_PER_UNIT}u, ${5.5 * FIXED_PER_UNIT}u);
  }
  var rest = star % sums[OFFSETS[${LEVELS}]];
  var node = 0u;
  for (var level = ${LEVELS}u; level > 0u; level -= 1u) {
    node *= 4u;
    let at = OFFSETS[level - 1u] + node;
    for (var child = 0u; child < 3u; child += 1u) {
      let stars = sums[at + child];
      if (rest < stars) { break; }
      rest -= stars;
      node += 1u;
    }
  }
  // Two chances together fade from cell to cell, so that no edges show.
  let third = hash(second);
  let away = vec2f(unit(chance) + unit(second), unit(third) + unit(hash(third))) - 1.0;
  return vec2u(gather(node), gather(node >> 1u)) * ${2 ** CELL_BITS}u + ${2 ** (CELL_BITS - 1)}u + ${6 * FIXED_PER_UNIT}u + bitcast<vec2u>(vec2i(away * ${2 ** CELL_BITS}.0));
}
`;

/** The smallest box around each chunk. */
export const BOUNDS = /* wgsl */ `
${PLACE}
@group(0) @binding(2) var<storage, read_write> bounds: array<atomic<u32>>;
var<workgroup> low: array<atomic<u32>, 2>;
var<workgroup> high: array<atomic<u32>, 2>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  if (local < 2u) { atomicStore(&low[local], 0xffffffffu); }
  workgroupBarrier();
  let chunk = plan.firstChunk + group.y;
  let star = chunk * ${CHUNK_STARS}u + group.x * 256u + local;
  if (star < plan.starCount) {
    let place = placeStar(star);
    atomicMin(&low[0], place.x);
    atomicMin(&low[1], place.y);
    atomicMax(&high[0], place.x);
    atomicMax(&high[1], place.y);
  }
  workgroupBarrier();
  if (local < 2u) {
    atomicMin(&bounds[chunk * 4u + local], atomicLoad(&low[local]));
    atomicMax(&bounds[chunk * 4u + 2u + local], atomicLoad(&high[local]));
  }
}
`;

/** Writes each star as its place in the box of its chunk, in four bytes. */
export const WRITE = /* wgsl */ `
${PLACE}
@group(0) @binding(2) var<storage, read> bounds: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> stars: array<u32>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let chunk = plan.firstChunk + group.y;
  let index = group.x * 256u + local;
  let star = chunk * ${CHUNK_STARS}u + index;
  if (star >= plan.starCount) { return; }
  let box = bounds[chunk];
  let share = vec2f(placeStar(star) - box.xy) / max(vec2f(box.zw - box.xy), vec2f(1.0));
  let place = vec2u(share * 65535.0 + 0.5);
  stars[group.y * ${CHUNK_STARS}u + index] = min(place.x, 65535u) | (min(place.y, 65535u) << 16u);
}
`;

const READ = /* wgsl */ `
struct Pass {
  // The middle of the picture as a whole number, and pixels per step.
  middle: vec2i,
  scale: vec2f,
  size: vec2f,
  firstVisible: u32,
  // The first chunk of this buffer, and the number of all stars.
  firstChunk: u32,
  starCount: u32,
  cornerCount: u32,
};
@group(0) @binding(0) var<storage, read> stars: array<u32>;
@group(0) @binding(1) var<storage, read> bounds: array<vec4u>;
@group(0) @binding(2) var<storage, read> visible: array<u32>;
@group(0) @binding(3) var<uniform> view: Pass;
`;

/** Stars that each invocation of a pass goes through, one after the other. */
const RUN = 16;
/** Workgroups that go through one chunk. */
export const CHUNK_GROUPS = CHUNK_STARS / 256 / RUN;

/**
 * Adds up the light of the stars in every pixel. From far away, thousands of neighbors
 * fall into the same few pixels, and the graphics card would wait for each of them.
 * So a workgroup adds up a small tile on its own first.
 */
export const COUNT = /* wgsl */ `
${READ}
@group(0) @binding(4) var<storage, read_write> pixels: array<atomic<u32>>;
var<workgroup> tile: array<atomic<u32>, 256>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let chunk = visible[view.firstVisible + group.y];
  let box = bounds[chunk];
  let start = vec2f(bitcast<vec2i>(box.xy) - view.middle) * view.scale + view.size * 0.5;
  let step = vec2f(box.zw - box.xy) / 65535.0 * view.scale;
  let end = start + step * 65535.0;
  let corner = vec2i(floor(min(start, end)));
  let usesTile = all(vec2i(floor(max(start, end))) - corner < vec2i(16));
  let width = u32(view.size.x);
  let first = (group.x * 256u + local) * ${RUN}u;
  for (var index = first; index < first + ${RUN}u; index += 1u) {
    let star = chunk * ${CHUNK_STARS}u + index;
    if (star >= view.starCount) { break; }
    let word = stars[(chunk - view.firstChunk) * ${CHUNK_STARS}u + index];
    let place = start + vec2f(f32(word & 0xffffu), f32(word >> 16u)) * step;
    // Most stars are faint and few are bright, 16 on average.
    let chance = f32(((star * 2654435769u) >> 12u) & 0xfffffu) / 1048576.0;
    let light = u32(8.2 / sqrt(chance + 0.0012));
    if (usesTile) {
      let at = vec2u(clamp(vec2i(floor(place)) - corner, vec2i(0), vec2i(15)));
      atomicAdd(&tile[at.y * 16u + at.x], light);
    } else if (all(place >= vec2f(0.0)) && all(place < view.size)) {
      atomicAdd(&pixels[u32(place.y) * width + u32(place.x)], light);
    }
  }
  workgroupBarrier();
  if (!usesTile) { return; }
  let light = atomicLoad(&tile[local]);
  let at = corner + vec2i(i32(local & 15u), i32(local >> 4u));
  if (light > 0u && all(at >= vec2i(0)) && all(vec2f(at) < view.size)) { atomicAdd(&pixels[u32(at.y) * width + u32(at.x)], light); }
}
`;

/** Counts the stars inside of a shape, for the chunks that its edge crosses. */
export const SELECT = /* wgsl */ `
${READ}
// Around the middle, in steps.
@group(0) @binding(4) var<storage, read> corners: array<vec2f>;
@group(0) @binding(5) var<storage, read_write> found: atomic<u32>;
var<workgroup> inside: atomic<u32>;
@compute @workgroup_size(256)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  let chunk = visible[view.firstVisible + group.y];
  let box = bounds[chunk];
  let first = (group.x * 256u + local) * ${RUN}u;
  for (var index = first; index < first + ${RUN}u; index += 1u) {
    if (chunk * ${CHUNK_STARS}u + index >= view.starCount) { break; }
    let word = stars[(chunk - view.firstChunk) * ${CHUNK_STARS}u + index];
    let share = vec2f(f32(word & 0xffffu), f32(word >> 16u)) / 65535.0;
    let place = vec2f(bitcast<vec2i>(box.xy) - view.middle) + share * vec2f(box.zw - box.xy);
    var isInside = false;
    var last = corners[view.cornerCount - 1u];
    for (var corner = 0u; corner < view.cornerCount; corner += 1u) {
      let next = corners[corner];
      if ((next.y > place.y) != (last.y > place.y) && place.x < (last.x - next.x) * (place.y - next.y) / (last.y - next.y) + next.x) { isInside = !isInside; }
      last = next;
    }
    if (isInside) { atomicAdd(&inside, 1u); }
  }
  workgroupBarrier();
  if (local == 0u) { atomicAdd(&found, atomicLoad(&inside)); }
}
`;

/** Turns counts into light, or into ink on paper. */
export const SHOW = /* wgsl */ `
struct View {
  // From a pixel of the screen to a pixel of the counted picture: a factor and an offset.
  toPicture: vec4f,
  // From a pixel of the screen to the square of the galaxy, from 0 to 1.
  toField: vec4f,
  size: vec2f,
  // Light of one star in the counted picture, and of one star per cell of the coarse one.
  light: f32,
  coarseLight: f32,
  // How far a star shines when few are left, in pixels.
  glow: f32,
  isLight: f32,
  pictureSize: vec2f,
  // From 0 to 1 while stars become single ones.
  single: f32,
};
@group(0) @binding(0) var<storage, read> pixels: array<u32>;
@group(0) @binding(1) var<uniform> view: View;
@group(0) @binding(2) var<storage, read> coarse: array<u32>;
@group(0) @binding(3) var colors: texture_2d<f32>;
@group(0) @binding(4) var smooth_: sampler;

@vertex fn cover(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  return vec4f(f32((index << 1u) & 2u) * 2.0 - 1.0, f32(index & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
fn readPixel(at: vec2i) -> f32 {
  if (any(at < vec2i(0)) || any(vec2f(at) >= view.pictureSize)) { return 0.0; }
  return f32(pixels[u32(at.y) * u32(view.pictureSize.x) + u32(at.x)]) / 16.0;
}
fn spread(value: u32) -> u32 {
  var bits = value & 0xffffu;
  bits = (bits | (bits << 8u)) & 0x00ff00ffu;
  bits = (bits | (bits << 4u)) & 0x0f0f0f0fu;
  bits = (bits | (bits << 2u)) & 0x33333333u;
  return (bits | (bits << 1u)) & 0x55555555u;
}
fn readCoarse(place: vec2f) -> f32 {
  let at = place * 1024.0 - 0.5;
  let cell = vec2i(floor(at));
  let part = fract(at);
  var sum = 0.0;
  for (var corner = 0; corner < 4; corner += 1) {
    let next = cell + vec2i(corner & 1, corner >> 1u);
    if (any(next < vec2i(0)) || any(next > vec2i(1023))) { continue; }
    let weight = mix(1.0 - part.x, part.x, f32(corner & 1)) * mix(1.0 - part.y, part.y, f32(corner >> 1u));
    sum += weight * f32(coarse[spread(u32(next.x)) | (spread(u32(next.y)) << 1u)]);
  }
  return sum;
}
@fragment fn show(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let at = position.xy * view.toPicture.xy + view.toPicture.zw;
  let field = position.xy * view.toField.xy + view.toField.zw;
  var light = 0.0;
  var tint = vec3f(0.0);
  if (all(at >= vec2f(0.0)) && all(at < view.pictureSize)) {
    let moved = abs(view.toPicture.x - 1.0) > 1e-5 || any(abs(fract(view.toPicture.zw + 0.5) - 0.5) > vec2f(1e-3));
    if (view.glow > 0.0) {
      let reach = i32(ceil(view.glow));
      let middle = vec2i(floor(at));
      for (var y = -reach; y <= reach; y += 1) {
        for (var x = -reach; x <= reach; x += 1) {
          let pixel = middle + vec2i(x, y);
          let way = vec2f(pixel) + 0.5 - select(floor(at) + 0.5, at, moved);
          let star = readPixel(pixel);
          if (star == 0.0) { continue; }
          // Bright ones look larger, and each has a color of its own.
          let size = view.glow * clamp(0.5 + 0.12 * star, 0.5, 1.0);
          let fade = max(0.0, 1.0 - dot(way, way) / (size * size));
          let shine = min(star, 2.5) * fade * fade;
          let warmth = fract(star * 16.0 * 0.618034);
          light += shine;
          tint += shine * mix(vec3f(0.62, 0.78, 1.0), vec3f(1.0, 0.7, 0.42), warmth * warmth);
        }
      }
    } else if (moved) {
      let corner = at - 0.5;
      let cell = vec2i(floor(corner));
      let part = fract(corner);
      light = mix(mix(readPixel(cell), readPixel(cell + vec2i(1, 0)), part.x), mix(readPixel(cell + vec2i(0, 1)), readPixel(cell + vec2i(1, 1)), part.x), part.y);
    } else {
      light = readPixel(vec2i(floor(at)));
    }
    light *= view.light;
  } else {
    light = readCoarse(field) * view.coarseLight;
  }
  let tone = 1.0 - exp(-1.15 * pow(light, 0.62));
  let isInField = all(field > vec2f(0.0)) && all(field < vec2f(1.0));
  var hue = select(vec3f(0.86, 0.9, 1.0), textureSampleLevel(colors, smooth_, field, 0.0).rgb, isInField);
  if (tint.r > 0.0) { hue = mix(hue / max(hue.r, max(hue.g, hue.b)), tint / max(tint.r, max(tint.g, tint.b)), view.single); }
  if (view.isLight > 0.5) {
    // Few stars leave little ink, and the color of the light becomes the color of the ink.
    let ink = mix(vec3f(0.12, 0.13, 0.2), hue * vec3f(0.62, 0.5, 0.62), 0.55);
    return vec4f(mix(vec3f(1.0), ink, tone), 1.0);
  }
  let strong = max(hue.r, max(hue.g, hue.b));
  let color = pow(hue / max(strong, 1e-3), vec3f(1.25));
  // Where most stars are, the light turns white.
  return vec4f(mix(color * tone, vec3f(1.0), pow(tone, 5.0) * 0.75), 1.0);
}
`;
