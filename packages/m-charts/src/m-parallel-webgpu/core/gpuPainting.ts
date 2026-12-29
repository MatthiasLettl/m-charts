import { fitsInFloats } from '../../client-data-view/core/rowStyles.js';
import { findJoinedRamps } from '../../plot-engine/core/joinedRamps.js';
import type { KernelRamp, NumberKernel, PaintSteps, RowKernel, RowPainting } from '../../plot-engine/core/rowKernels.js';
import { writeData } from '../../plot-engine-webgpu/core/upload.js';
import type { ParallelGpuPage, StoredColumn } from './gpuPages.js';

const WORKGROUP_ROWS = 256;
/** Two lines of groups, see `LINE_COUNT_LINES`. */
const LINES = 2;
/** Distance between the uniforms of two parts of a page. */
const UNIFORM_STEP = 256;
/** Numbers of a painting that fit into a uniform buffer everywhere. */
const MAX_NUMBERS = 2 ** 14;
/** Shaders that stay ready for paintings that somebody may go back to. */
const MAX_SHADERS = 32;
/** A color changes by one of its 255 steps at most when a value is this part of a ramp off. */
const RAMP_ERROR = 2 ** -9;
/** Part of a number that a step in 32-bit floats can lose, with room for division and roots. */
const ROUNDING = 2 ** -22;
const LARGEST = 2 ** 120;
/** The last place of a number in 32-bit floats, as a part of it. */
const ULP = 2 ** -23;
const MAX_EXPONENT = 40;

/** Paints colors like the kernel in `paint.rs`, from columns as they are stored. The numbers of a painting come from a buffer, so that others need no new shader. */
const createShader = ({ code, numbers }: PaintPlan) => /* wgsl */ `
struct Uniforms {
  rows: u32,
  /** Columns between the values of two rows, and rows between the ones of two columns. */
  rowStep: u32,
  columnStep: u32,
  maskWords: u32,
  /** The first row to paint. */
  start: u32,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<uniform> numbers: array<vec4<u32>, ${numbers.length / 4}>;
@group(0) @binding(2) var<storage, read> values: array<u32>;
@group(0) @binding(3) var<storage, read> others: array<u32>;
@group(0) @binding(4) var<storage, read> masks: array<u32>;
@group(0) @binding(5) var<storage, read> palettes: array<u32>;
@group(0) @binding(6) var<storage, read> bases: array<u32>;
@group(0) @binding(7) var<storage, read_write> colors: array<u32>;

/** Swaps the bytes. Red goes first in memory, and last in a color of the shader. */
fn turn(color: u32) -> u32 {
  return (color >> 24u) | ((color >> 8u) & 0xff00u) | ((color << 8u) & 0xff0000u) | (color << 24u);
}

/** The value of an axis, with this many bits of other columns before it. */
fn axis(row: u32, before: u32, bits: u32) -> u32 {
  let bit = before * uniforms.columnStep + row * bits * uniforms.rowStep;
  return (values[bit >> 5u] >> (bit & 31u)) & ((1u << bits) - 1u);
}

fn other(row: u32, before: u32, bits: u32) -> u32 {
  let bit = before * uniforms.columnStep + row * bits;
  return (others[bit >> 5u] >> (bit & 31u)) & ((1u << bits) - 1u);
}

fn hasMark(row: u32, mask: u32) -> bool {
  return ((masks[mask * uniforms.maskWords + (row >> 5u)] >> (row & 31u)) & 1u) == 1u;
}

/** \`first\` and \`change\` have the parts of a color with red first. */
fn mixed(first: vec4<u32>, change: vec4<u32>, position: f32) -> u32 {
  let parts = bitcast<vec4<f32>>(first) + bitcast<vec4<f32>>(change) * position;
  let bytes = vec4<u32>(clamp(floor(parts + 0.5), vec4<f32>(0.0), vec4<f32>(255.0)));
  return (bytes.x << 24u) | (bytes.y << 16u) | (bytes.z << 8u) | bytes.w;
}

fn fade(color: u32, opacity: f32) -> u32 {
  return (color & 0xffffff00u) | u32(floor(f32(color & 255u) * clamp(opacity, 0.0, 1.0) + 0.5));
}

fn paint(row: u32) -> u32 {
  var painted = 0u;
  ${code}
  return painted;
}

@compute @workgroup_size(${WORKGROUP_ROWS})
fn paintRows(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let index = (group.x * ${LINES}u + group.y) * ${WORKGROUP_ROWS}u + local;
  if (index >= uniforms.rows) { return; }
  let row = uniforms.start + index;
  colors[row] = turn(paint(row));
}
`;

/** A column that a shader can read. */
export interface PaintColumn {
  readonly isAxis: boolean;
  readonly range: { readonly max: number; readonly min: number };
  readonly stored: StoredColumn;
  readonly values: unknown;
}

/** A painting as code of the shader. The rows of its rules are not in there, as only their exact values can tell them. */
export interface PaintPlan {
  /** The colors that rows have before, if some of them could keep theirs. */
  readonly base: Uint32Array | null;
  readonly code: string;
  readonly masks: readonly RowKernel[];
  /** 32-bit floats and whole numbers that the code reads. */
  readonly numbers: Uint32Array<ArrayBuffer>;
  readonly palettes: Uint32Array<ArrayBuffer>;
}

/** Where all results of a calculation lie, and how far the shader can be off. */
interface Estimate {
  readonly error: number;
  readonly high: number;
  readonly low: number;
}

/** A calculation in the shader. */
interface Result extends Estimate {
  /** Its name, and a new one for each use of a number that is the same for all rows. */
  readonly name: () => string;
  /** The same for equal calculations. */
  readonly key: string;
  /** Names of the stored values that it needs. */
  readonly needs: ReadonlySet<string>;
}

/**
 * Null if stored values could give a color that is more than one step off, or a row a color that has none, or if
 * the shader does not know a step. Kernels paint these.
 */
export function planPainting(
  { base, fade, isBaseRedFirst = false, paints }: RowPainting, findColumn: (values: unknown) => PaintColumn | null, hasGaps: (values: unknown) => boolean,
): PaintPlan | null {
  let bases: Uint32Array | null = null;
  const masks: RowKernel[] = [];
  const palettes: number[] = [];
  const words: number[] = [];
  const lines: string[] = [];
  const names = new Map<string, string>();
  const columns: unknown[] = [];
  let isPossible = true;
  /** Each calculation has its own numbers, so that the same code fits when two of them become equal. */
  const word = (value: number): string => `numbers[${words.push(value) - 1 >> 2}].${'xyzw'[words.length - 1 & 3]!}`;
  const float = (value: number): string => `bitcast<f32>(${word(toBits(value))})`;
  const four = (values: readonly number[]): string => {
    while (words.length % 4 > 0) words.push(0);
    words.push(...values.map(toBits));
    return `numbers[${words.length / 4 - 1}]`;
  };
  /** Writes equal calculations only once. */
  const define = (key: string, write: () => string): string => {
    let name = names.get(key);
    if (name === undefined) {
      name = `v${names.size}`;
      lines.push(`let ${name} = ${write()};`);
      names.set(key, name);
    }
    return name;
  };
  const load = ({ isAxis, stored: { before, bits }, values }: PaintColumn): string => {
    if (!columns.includes(values)) columns.push(values);
    return define(`stored ${columns.indexOf(values)}`, () => `${isAxis ? 'axis' : 'other'}(row, ${word(before)}, ${bits}u)`);
  };
  const result = (estimate: Estimate, args: readonly Result[], op: string, write: (...names: string[]) => string): Result => {
    const name = define(`${op} ${args.map(({ key }) => key).join(' ')}`, () => write(...args.map((arg) => arg.name())));
    return { ...withRounding(estimate), key: name, name: () => name, needs: new Set(args.flatMap(({ needs }) => [...needs])) };
  };
  const impossible = (): Result => {
    isPossible = false;
    return { error: 0, high: 0, key: '', low: 0, name: () => '0.0', needs: new Set() };
  };
  /** Writes a calculation. Only results from `least` on have to be right. */
  const calculate = (kernel: NumberKernel, least = -Infinity): Result => {
    if (kernel.op === 'column') {
      const column = findColumn(kernel.values);
      if (column === null) return impossible();
      const { range: { max, min }, stored: { exact, first, step } } = column;
      const raw = load(column);
      const name = define(`value ${raw}`, () => `f32(${raw}) * ${float(step)} + ${float(first)}`);
      return { ...withRounding({ error: exact ? 0 : step / 2, high: max, low: min }), key: name, name: () => name, needs: new Set(exact ? [] : [raw]) };
    }
    if (kernel.op === 'number') {
      const { value } = kernel;
      if (!Number.isFinite(value)) return impossible();
      return { ...withRounding({ error: 0, high: value, low: value }), key: `#${value}`, name: () => float(value), needs: new Set() };
    }
    const waving = findWaving(kernel);
    if (waving !== null) {
      const input = calculate(waving);
      // The distance to the nearest whole number has no steps, although rounding has.
      return result({ error: input.error, high: 0.5, low: 0 }, [input], 'offset', (value) => `abs(${value} - round(${value}))`);
    }
    if (kernel.op === 'abs' || kernel.op === 'negate') {
      const input = calculate(kernel.number);
      const { error, high, low } = input;
      return kernel.op === 'negate' ? result({ error, high: -low, low: -high }, [input], 'negate', (value) => `-${value}`)
        : result({ error, high: Math.max(high, -low), low: Math.max(0, low, -high) }, [input], 'abs', (value) => `abs(${value})`);
    }
    if (kernel.op === 'sqrt') {
      const input = calculate(kernel.number);
      const { error, high, low } = input;
      if (low < 0) return impossible();
      // A root is steep near zero.
      const lowest = Math.max(low, least > 0 ? least * least - error : 0);
      const found = lowest > 0 ? Math.min(Math.sqrt(error), error / (2 * Math.sqrt(lowest))) : Math.sqrt(error);
      return result({ error: found, high: Math.sqrt(high), low: Math.sqrt(low) }, [input], 'sqrt', (value) => `sqrt(max(${value}, 0.0))`);
    }
    // Shaders are exact enough here: https://www.w3.org/TR/WGSL/#concrete-float-accuracy
    if (kernel.op === 'exp') {
      const input = calculate(kernel.number);
      const { error, high, low } = input;
      if (high > MAX_EXPONENT || low < -MAX_EXPONENT) return impossible();
      const highest = Math.exp(high);
      return result({
        error: highest * (Math.expm1(error) + (3 + 2 * Math.max(high, -low)) * ULP), high: highest, low: Math.exp(low),
      }, [input], 'exp', (value) => `exp(${value})`);
    }
    if (kernel.op === 'log' || kernel.op === 'log10') {
      const input = calculate(kernel.number);
      const { error, high, low } = input;
      // Rows without a logarithm have no color.
      if (low - error <= 0) return impossible();
      const [lowest, highest] = [Math.log(low), Math.log(high)];
      const natural = result({
        error: error / (low - error) + 2 ** -21 + 3 * ULP * Math.max(-lowest, highest), high: highest, low: lowest,
      }, [input], 'log', (value) => `log(${value})`);
      const factor = Math.LOG10E;
      return kernel.op === 'log' ? natural
        : result({ error: natural.error * factor, high: natural.high * factor, low: natural.low * factor }, [natural], 'log10', (value) => `${value} * ${factor}`);
    }
    if (kernel.op !== 'add' && kernel.op !== 'subtract' && kernel.op !== 'multiply' && kernel.op !== 'divide' && kernel.op !== 'min' && kernel.op !== 'max') return impossible();
    const [first, second] = kernel.numbers;
    const [left, right] = [calculate(first), calculate(second)];
    const isSquare = first.op === 'column' && second.op === 'column' && first.values === second.values;
    const found = estimate(kernel.op, left, right, isSquare);
    if (found === null) return impossible();
    const sign = { add: '+', divide: '/', max: '', min: '', multiply: '*', subtract: '-' }[kernel.op];
    return result(found, [left, right], kernel.op, (a, b) => sign === '' ? `${kernel.op}(${a}, ${b})` : `${a} ${sign} ${b}`);
  };
  /** Writes a color or the bits of a number for the rows of a rule that have all values. */
  const write = (rows: RowKernel, needs: Iterable<string>, value: string, isIn: readonly string[] = []) => {
    const conditions = [...needs].map((name) => `${name} != 65535u`).concat(isIn);
    if (rows.op !== 'all') conditions.unshift(`hasMark(row, ${masks.includes(rows) ? masks.indexOf(rows) : masks.push(rows) - 1}u)`);
    lines.push(conditions.length === 0 ? `painted = ${value};` : `if (${conditions.join(' && ')}) { painted = ${value}; }`);
  };
  const paintRamp = (number: NumberKernel, ramp: KernelRamp, rows: RowKernel, isJoined: boolean) => {
    const { isClamped, span, start, to } = ramp;
    const input = calculate(number, isClamped && span > 0 && span < Infinity ? start : undefined);
    if (input.error + (Math.abs(start) + sizeOf(input)) * ROUNDING > Math.abs(span) * RAMP_ERROR || !fitsInFloats(ramp)) isPossible = false;
    const position = `(${input.name()} - ${float(start)}) * ${float(1 / span)}`;
    if (isJoined) rows = { op: 'all' };
    const isIn = isJoined ? [`${position} > 0.0`] : [];
    const place = isClamped ? `clamp(${position}, 0.0, 1.0)` : position;
    if ('colors' in to) {
      const [first, last] = to.colors.map((color) => [24, 16, 8, 0].map((shift) => color >>> shift & 255)) as [number[], number[]];
      write(rows, input.needs, `mixed(${four(first)}, ${four(last.map((part, index) => part - first[index]!))}, ${place})`, isIn);
      return;
    }
    // The only numbers of these paintings are opacities.
    const [first, last] = to.numbers;
    if (to.min !== 0 || to.max !== 1 || !(Math.abs(first) <= 1 && Math.abs(last - first) <= 1)) isPossible = false;
    write(rows, input.needs, `bitcast<u32>(clamp(${float(first)} + ${float(last - first)} * ${place}, 0.0, 1.0))`, isIn);
  };
  const formulas = new Set([...paints, ...fade?.paints ?? []].map((paint) => paint.op === 'formula' ? paint.number : null));
  /** Calculations have no missing results of their own here. */
  const isWhole = (kernel: NumberKernel): boolean => kernel.op === 'column' ? !hasGaps(kernel.values)
    : kernel.op === 'number' || ('number' in kernel ? isWhole(kernel.number) : 'numbers' in kernel && kernel.numbers.every(isWhole));
  /** Whether these are all rows or none, or undefined if that is not clear. */
  const hasAll = (kernel: RowKernel): boolean | undefined => {
    if (kernel.op === 'all' || kernel.op === 'none') return kernel.op === 'all';
    if (kernel.op === 'not') {
      const has = hasAll(kernel.arg);
      return has === undefined ? undefined : !has;
    }
    if (kernel.op === 'and' || kernel.op === 'or') {
      const [found, decisive] = [kernel.args.map(hasAll), kernel.op === 'or'];
      return found.includes(decisive) ? decisive : found.includes(undefined) ? undefined : !decisive;
    }
    const isFinite = (kernel.op === 'range' || kernel.op === 'between') && kernel.max === Number.MAX_VALUE && kernel.min === -Number.MAX_VALUE;
    if (!isFinite) return undefined;
    return (kernel.op === 'range' ? !hasGaps(kernel.values) : formulas.has(kernel.number) && isWhole(kernel.number)) || undefined;
  };
  const paintsAll = (paint: PaintSteps['paints'][number]): boolean => paint.op !== 'cells' && paint.op !== 'codes' && hasAll(paint.rows) === true &&
    (paint.op === 'constant' || (paint.op === 'ramp' ? !hasGaps(paint.values) : isWhole(paint.number)));
  const paintSteps = (steps: PaintSteps) => {
    const paints = steps.paints.map((paint) => paint.op !== 'cells' && hasAll(paint.rows) === true ? { ...paint, rows: { op: 'all' } as const } : paint);
    const joined = findJoinedRamps(paints);
    // Nothing is left of what comes before a paint of all rows.
    let from = paints.length - 1;
    while (from >= 0 && !paintsAll(paints[from]!)) from -= 1;
    if (from < 0 && typeof steps.base === 'number') lines.push(`painted = ${word(steps.base)};`);
    else if (from < 0) {
      bases = steps.base as Uint32Array;
      lines.push(`painted = ${isBaseRedFirst ? 'turn(bases[row])' : 'bases[row]'};`);
    }
    for (const [index, paint] of paints.entries()) {
      if (index < from) continue;
      if (paint.op === 'cells') isPossible = false;
      else if (paint.op === 'constant') write(paint.rows, [], word(paint.value));
      else if (paint.op === 'codes') {
        const column = findColumn(paint.values);
        if (column?.stored.exact !== true) isPossible = false;
        else write(paint.rows, [], `palettes[${word(palettes.length)} + ${load(column)}]`);
        for (const color of paint.palette) palettes.push(color);
      } else paintRamp(paint.op === 'ramp' ? { op: 'column', values: paint.values } : paint.number, paint.ramp, paint.rows, joined[index]!);
    }
  };
  if (fade !== undefined) {
    // Only the kernel can take back an opacity that colors have already.
    if (fade.known?.paints.some(({ rows }) => hasAll(rows) !== false)) isPossible = false;
    if (typeof fade.base !== 'number') isPossible = false;
    paintSteps(fade);
    lines.push('let opacity = bitcast<f32>(painted);');
  }
  paintSteps({ base, paints });
  if (fade !== undefined) lines.push('painted = fade(painted, opacity);');
  while (words.length === 0 || words.length % 4 > 0) words.push(0);
  return isPossible && words.length <= MAX_NUMBERS
    ? { base: bases, code: lines.join('\n  '), masks, numbers: Uint32Array.from(words), palettes: Uint32Array.from(palettes) } : null;
}

/** The calculation whose distance to the nearest whole number this is, or null. */
function findWaving(kernel: NumberKernel): NumberKernel | null {
  if (kernel.op !== 'abs' || kernel.number.op !== 'subtract') return null;
  const [first, second] = kernel.number.numbers;
  if (second.op === 'round' && isSameNumber(first, second.number)) return first;
  return first.op === 'round' && isSameNumber(second, first.number) ? second : null;
}

/** Whether both calculate the same from the same columns. */
function isSameNumber(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null || ArrayBuffer.isView(left) || ArrayBuffer.isView(right)) return false;
  const [entries, others] = [Object.entries(left), new Map(Object.entries(right))];
  return entries.length === others.size && entries.every(([key, value]) => others.has(key) && isSameNumber(value, others.get(key)));
}

const bits = new DataView(new ArrayBuffer(4));

function toBits(value: number): number {
  bits.setFloat32(0, value);
  return bits.getUint32(0);
}

const sizeOf = ({ high, low }: Estimate): number => Math.max(Math.abs(high), Math.abs(low));

function withRounding(estimate: Estimate): Estimate {
  return { ...estimate, error: estimate.error + sizeOf(estimate) * ROUNDING };
}

/** Null if a result could be missing without a missing value. */
function estimate(op: 'add' | 'divide' | 'max' | 'min' | 'multiply' | 'subtract', left: Estimate, right: Estimate, isSquare: boolean): Estimate | null {
  if (Math.max(sizeOf(left), sizeOf(right)) > LARGEST ** 0.5) return null;
  const sum = left.error + right.error;
  if (op === 'add') return { error: sum, high: left.high + right.high, low: left.low + right.low };
  if (op === 'subtract') return { error: sum, high: left.high - right.low, low: left.low - right.high };
  const error = Math.max(left.error, right.error);
  if (op === 'max') return { error, high: Math.max(left.high, right.high), low: Math.max(left.low, right.low) };
  if (op === 'min') return { error, high: Math.min(left.high, right.high), low: Math.min(left.low, right.low) };
  if (op === 'multiply') {
    const ends = [left.low * right.low, left.low * right.high, left.high * right.low, left.high * right.high];
    return {
      error: sizeOf(left) * right.error + sizeOf(right) * left.error + left.error * right.error,
      high: Math.max(...ends), low: isSquare ? (left.low > 0 || left.high < 0 ? Math.min(ends[0]!, ends[3]!) : 0) : Math.min(...ends),
    };
  }
  const smallest = Math.min(Math.abs(right.low), Math.abs(right.high)) - right.error;
  if (right.low <= 0 && right.high >= 0 || smallest <= 0) return null;
  const ends = [left.low / right.low, left.low / right.high, left.high / right.low, left.high / right.high];
  const size = Math.max(...ends.map(Math.abs));
  return { error: (left.error + size * right.error) / smallest, high: Math.max(...ends), low: Math.min(...ends) };
}

/** Runs a plan over pages, one after the other. */
export class GpuPainting {
  private readonly buffers: GPUBuffer[] = [];
  private readonly masks: GPUBuffer;
  private readonly maskWords: number;
  private readonly numbers: GPUBuffer;
  private readonly palettes: GPUBuffer;
  private readonly shader: Shader;
  private readonly uniforms: GPUBuffer;

  /** Paints up to `parts` parts of a page at once. */
  constructor(private readonly device: GPUDevice, plan: PaintPlan, pageRows: number, parts = 1) {
    this.maskWords = Math.ceil(pageRows / 32);
    const { STORAGE, UNIFORM } = GPUBufferUsage;
    this.uniforms = this.createBuffer(parts * UNIFORM_STEP, UNIFORM);
    this.masks = this.createBuffer(plan.masks.length * this.maskWords * 4, STORAGE);
    this.numbers = this.createBuffer(plan.numbers.byteLength, UNIFORM);
    this.palettes = this.createBuffer(plan.palettes.byteLength, STORAGE);
    device.queue.writeBuffer(this.numbers, 0, plan.numbers);
    device.queue.writeBuffer(this.palettes, 0, plan.palettes);
    this.shader = openShader(device, plan);
  }

  /** Whether this can paint already. A browser that cannot build the shader never gets there. */
  get isReady(): boolean {
    return this.shader.pipeline !== null;
  }

  /** Writes which rows of the next page a rule has, from one of them on. */
  setMask(index: number, rows: Uint32Array, from = 0): void {
    writeData(this.device.queue, this.masks, (index * this.maskWords + from / 32) * 4, rows);
  }

  paint({ base, columnStep, count, others, rowStep, values }: ParallelGpuPage, colors: GPUBuffer, parts: readonly { count: number; start: number }[] = [{ count, start: 0 }]): void {
    const { device, maskWords, masks, numbers, palettes, shader, uniforms } = this;
    const pipeline = shader.pipeline!;
    const data = new Uint32Array(parts.length * UNIFORM_STEP / 4);
    parts.forEach((part, index) => data.set([part.count, rowStep, columnStep, maskWords, part.start], index * UNIFORM_STEP / 4));
    device.queue.writeBuffer(uniforms, 0, data);
    const encoder = device.createCommandEncoder({ label: 'parallel row colors' });
    const pass = encoder.beginComputePass({ label: 'parallel row colors' });
    pass.setPipeline(pipeline);
    parts.forEach((part, index) => {
      pass.setBindGroup(0, device.createBindGroup({
        entries: [
          { binding: 0, resource: { buffer: uniforms, offset: index * UNIFORM_STEP, size: 32 } },
          ...[numbers, values, others ?? values, masks, palettes, base ?? values, colors].map((buffer, at) => ({ binding: at + 1, resource: { buffer } })),
        ],
        layout: pipeline.getBindGroupLayout(0),
      }));
      pass.dispatchWorkgroups(Math.ceil(part.count / WORKGROUP_ROWS / LINES), LINES);
    });
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    for (const buffer of this.buffers) buffer.destroy();
  }

  private createBuffer(size: number, usage: number): GPUBuffer {
    const buffer = this.device.createBuffer({ label: 'parallel painting', size: Math.max(16, size), usage: usage | GPUBufferUsage.COPY_DST });
    this.buffers.push(buffer);
    return buffer;
  }
}

interface Shader {
  pipeline: GPUComputePipeline | null;
}

/** The latest shaders of each graphics card, by their code. */
const shaders = new WeakMap<GPUDevice, { readonly known: Map<string, Shader>; readonly layout: GPUPipelineLayout }>();

function openShader(device: GPUDevice, plan: PaintPlan): Shader {
  const label = 'parallel row colors';
  let all = shaders.get(device);
  if (all === undefined) {
    // Not every painting needs all of these buffers.
    const types = ['uniform', 'uniform', ...Array.from({ length: 5 }, () => 'read-only-storage' as const), 'storage'] as const;
    const group = device.createBindGroupLayout({
      entries: types.map((type, binding) => ({ binding, buffer: { type }, visibility: GPUShaderStage.COMPUTE })), label,
    });
    shaders.set(device, all = { known: new Map(), layout: device.createPipelineLayout({ bindGroupLayouts: [group], label }) });
  }
  const code = createShader(plan);
  let shader = all.known.get(code);
  if (shader === undefined) {
    const module = device.createShaderModule({ code, label });
    const created: Shader = shader = { pipeline: null };
    device.createComputePipelineAsync({ compute: { entryPoint: 'paintRows', module }, label, layout: all.layout })
      .then((pipeline) => { created.pipeline = pipeline; }, () => {});
  }
  all.known.delete(code);
  all.known.set(code, shader);
  if (all.known.size > MAX_SHADERS) all.known.delete(all.known.keys().next().value!);
  return shader;
}
