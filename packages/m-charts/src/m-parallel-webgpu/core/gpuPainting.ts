import type { KernelRamp, NumberKernel, PaintSteps, RowKernel, RowPainting } from '../../plot-engine/core/rowKernels.js';
import type { ParallelGpuPage, StoredColumn } from './gpuPages.js';

const MAX_NUMBERS = 8;
const WORKGROUP_ROWS = 256;
/** Two lines of groups, see `LINE_COUNT_LINES`. */
const LINES = 2;
const STEP_WORDS = 8;
/** A color changes by one of its 255 steps at most when a value is this part of a ramp off. */
const RAMP_ERROR = 2 ** -9;
/** Part of a number that a step in 32-bit floats can lose, with room for division and roots. */
const ROUNDING = 2 ** -22;
const LARGEST = 2 ** 120;
/** The last place of a number in 32-bit floats, as a part of it. */
const ULP = 2 ** -23;
const MAX_EXPONENT = 40;

const CODES = [
  'column', 'number', 'add', 'subtract', 'multiply', 'divide', 'min', 'max', 'abs', 'negate', 'sqrt', 'exp', 'log', 'offset',
  'fill', 'base', 'constant', 'codes', 'colors', 'numbers', 'hold', 'fade',
] as const;
type StepCode = typeof CODES[number];

/** Paints colors like the kernel in `paint.rs`, from columns as they are stored. */
const PAINT_SHADER = /* wgsl */ `
${CODES.map((code, index) => `const ${code.toUpperCase()} = ${index}u;`).join('\n')}
struct Uniforms {
  rows: u32,
  steps: u32,
  /** Columns between the values of two rows, and rows between the ones of two columns. */
  rowStep: u32,
  columnStep: u32,
  maskWords: u32,
}
struct Step {
  code: u32,
  /** Zero for all rows, or the number of a mask. */
  mask: u32,
  /** Bits of the columns before this one, or a result. */
  a: u32,
  /** Bits of its values, and more above them if it is no axis (256) or has no missing values (512). */
  b: u32,
  c: vec4<f32>,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var<storage, read> values: array<u32>;
@group(0) @binding(2) var<storage, read> others: array<u32>;
@group(0) @binding(3) var<storage, read> masks: array<u32>;
@group(0) @binding(4) var<storage, read> steps: array<Step>;
@group(0) @binding(5) var<storage, read> palettes: array<u32>;
@group(0) @binding(6) var<storage, read_write> colors: array<u32>;
@group(0) @binding(7) var<storage, read> bases: array<u32>;

/** Swaps the bytes. Red goes first in memory, and last in a color of the shader. */
fn turn(color: u32) -> u32 {
  return (color >> 24u) | ((color >> 8u) & 0xff00u) | ((color << 8u) & 0xff0000u) | (color << 24u);
}

fn stored(row: u32, before: u32, kind: u32) -> u32 {
  let bits = kind & 255u;
  let mask = (1u << bits) - 1u;
  if ((kind & 256u) != 0u) {
    let bit = before * uniforms.columnStep + row * bits;
    return (others[bit >> 5u] >> (bit & 31u)) & mask;
  }
  let bit = before * uniforms.columnStep + row * bits * uniforms.rowStep;
  return (values[bit >> 5u] >> (bit & 31u)) & mask;
}

/** The parts of a color with red in the highest byte. */
fn parts(color: u32) -> vec4<f32> {
  return vec4<f32>((vec4<u32>(color) >> vec4<u32>(24u, 16u, 8u, 0u)) & vec4<u32>(255u));
}

fn paint(row: u32) -> u32 {
  var numbers: array<f32, ${MAX_NUMBERS}>;
  var depth = 0u;
  var isMissing = false;
  var painted = 0u;
  var held = 0u;
  for (var at = 0u; at < uniforms.steps; at++) {
    let step = steps[at];
    if (step.code == COLUMN) {
      let value = stored(row, step.a, step.b);
      isMissing |= value == 65535u && (step.b & 512u) == 0u;
      numbers[depth] = f32(value) * step.c.y + step.c.x;
      depth++;
      continue;
    }
    if (step.code == NUMBER) {
      numbers[depth] = step.c.x;
      depth++;
      continue;
    }
    if (step.code < ABS) {
      depth--;
      let first = numbers[depth - 1u];
      let second = numbers[depth];
      switch step.code {
        case ADD: { numbers[depth - 1u] = first + second; }
        case SUBTRACT: { numbers[depth - 1u] = first - second; }
        case MULTIPLY: { numbers[depth - 1u] = first * second; }
        case DIVIDE: { numbers[depth - 1u] = first / second; }
        case MIN: { numbers[depth - 1u] = min(first, second); }
        default: { numbers[depth - 1u] = max(first, second); }
      }
      continue;
    }
    if (step.code < FILL) {
      let value = numbers[depth - 1u];
      switch step.code {
        case ABS: { numbers[depth - 1u] = abs(value); }
        case NEGATE: { numbers[depth - 1u] = -value; }
        case EXP: { numbers[depth - 1u] = exp(value); }
        case LOG: { numbers[depth - 1u] = log(value); }
        case OFFSET: { numbers[depth - 1u] = abs(value - round(value)); }
        default: { numbers[depth - 1u] = sqrt(max(value, 0.0)); }
      }
      continue;
    }
    if (step.code == FILL) {
      painted = step.a;
      continue;
    }
    if (step.code == BASE) {
      painted = bases[row];
      if (step.a == 1u) { painted = turn(painted); }
      continue;
    }
    if (step.code == HOLD) {
      held = painted;
      continue;
    }
    if (step.code == FADE) {
      let alpha = floor(f32(painted & 255u) * clamp(bitcast<f32>(held), 0.0, 1.0) + 0.5);
      painted = (painted & 0xffffff00u) | u32(alpha);
      continue;
    }
    let isMarked = step.mask == 0u || ((masks[(step.mask - 1u) * uniforms.maskWords + (row >> 5u)] >> (row & 31u)) & 1u) == 1u;
    if (step.code == CONSTANT) {
      painted = select(painted, step.a, isMarked);
      continue;
    }
    if (step.code == CODES) {
      if (isMarked) { painted = palettes[u32(step.c.x) + stored(row, step.a, step.b)]; }
      continue;
    }
    // The end of a calculation: rows without a value keep what they have.
    depth = 0u;
    let isPainted = isMarked && !isMissing;
    isMissing = false;
    if (!isPainted) { continue; }
    let position = (numbers[0] - step.c.x) * step.c.y;
    if (step.code == COLORS) {
      let first = parts(step.a);
      let mixed = first + (parts(step.b) - first) * select(position, clamp(position, 0.0, 1.0), step.c.z == 1.0);
      let bytes = vec4<u32>(clamp(floor(mixed + 0.5), vec4<f32>(0.0), vec4<f32>(255.0)));
      painted = (bytes.x << 24u) | (bytes.y << 16u) | (bytes.z << 8u) | bytes.w;
    } else {
      painted = bitcast<u32>(clamp(step.c.z + step.c.w * clamp(position, bitcast<f32>(step.a), bitcast<f32>(step.b)), 0.0, 1.0));
    }
  }
  return painted;
}

@compute @workgroup_size(${WORKGROUP_ROWS})
fn paintRows(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let row = (group.x * ${LINES}u + group.y) * ${WORKGROUP_ROWS}u + local;
  if (row >= uniforms.rows) { return; }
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

/** A painting as steps of the shader. The rows of its rules are not in there, as only their exact values can tell them. */
export interface PaintPlan {
  /** The colors that rows have before, if some of them could keep theirs. */
  readonly base: Uint32Array | null;
  readonly masks: readonly RowKernel[];
  readonly palettes: Uint32Array<ArrayBuffer>;
  readonly steps: Uint32Array<ArrayBuffer>;
}

/** Where all results of a calculation lie, and how far the shader can be off. */
interface Estimate {
  readonly error: number;
  readonly high: number;
  readonly low: number;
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
  let isPossible = true;
  let depth = 0;
  const push = (code: StepCode, { a = 0, b = 0, c = [], rows }: { a?: number; b?: number; c?: readonly number[]; rows?: RowKernel } = {}) => {
    let mask = 0;
    if (rows !== undefined && rows.op !== 'all') mask = masks.includes(rows) ? masks.indexOf(rows) + 1 : masks.push(rows);
    words.push(CODES.indexOf(code), mask, a, b, ...Array.from({ length: STEP_WORDS - 4 }, (_, index) => toBits(c[index] ?? 0)));
  };
  const impossible = (): Estimate => {
    isPossible = false;
    return { error: 0, high: 0, low: 0 };
  };
  const enter = () => {
    depth += 1;
    if (depth > MAX_NUMBERS) isPossible = false;
  };
  const placeOf = ({ isAxis, stored: { before, bits, exact } }: PaintColumn) => ({ a: before, b: bits | (isAxis ? 0 : 256) | (exact ? 512 : 0) });
  /** Adds the steps of a calculation. Only results from `least` on have to be right. */
  const calculate = (kernel: NumberKernel, least = -Infinity): Estimate => {
    if (kernel.op === 'column') {
      const column = findColumn(kernel.values);
      if (column === null) return impossible();
      const { range: { max, min }, stored: { exact, first, step } } = column;
      enter();
      push('column', { ...placeOf(column), c: [first, step] });
      return withRounding({ error: exact ? 0 : step / 2, high: max, low: min });
    }
    if (kernel.op === 'number') {
      if (!Number.isFinite(kernel.value)) return impossible();
      enter();
      push('number', { c: [kernel.value] });
      return withRounding({ error: 0, high: kernel.value, low: kernel.value });
    }
    const waving = findWaving(kernel);
    if (waving !== null) {
      // The distance to the nearest whole number has no steps, although rounding has.
      const { error } = calculate(waving);
      push('offset');
      return withRounding({ error, high: 0.5, low: 0 });
    }
    if (kernel.op === 'abs' || kernel.op === 'negate') {
      const { error, high, low } = calculate(kernel.number);
      push(kernel.op);
      return kernel.op === 'negate' ? { error, high: -low, low: -high } : { error, high: Math.max(high, -low), low: Math.max(0, low, -high) };
    }
    if (kernel.op === 'sqrt') {
      const { error, high, low } = calculate(kernel.number);
      push('sqrt');
      if (low < 0) return impossible();
      // A root is steep near zero.
      const lowest = Math.max(low, least > 0 ? least * least - error : 0);
      return withRounding({ error: lowest > 0 ? Math.min(Math.sqrt(error), error / (2 * Math.sqrt(lowest))) : Math.sqrt(error), high: Math.sqrt(high), low: Math.sqrt(low) });
    }
    // Shaders are exact enough here: https://www.w3.org/TR/WGSL/#concrete-float-accuracy
    if (kernel.op === 'exp') {
      const { error, high, low } = calculate(kernel.number);
      push('exp');
      if (high > MAX_EXPONENT || low < -MAX_EXPONENT) return impossible();
      const highest = Math.exp(high);
      return withRounding({ error: highest * (Math.expm1(error) + (3 + 2 * Math.max(high, -low)) * ULP), high: highest, low: Math.exp(low) });
    }
    if (kernel.op === 'log' || kernel.op === 'log10') {
      const { error, high, low } = calculate(kernel.number);
      push('log');
      // Rows without a logarithm have no color.
      if (low - error <= 0) return impossible();
      const [lowest, highest] = [Math.log(low), Math.log(high)];
      const result = withRounding({ error: error / (low - error) + 2 ** -21 + 3 * ULP * Math.max(-lowest, highest), high: highest, low: lowest });
      if (kernel.op === 'log') return result;
      enter();
      depth -= 1;
      push('number', { c: [Math.LOG10E] });
      push('multiply');
      return withRounding(scale(result, Math.LOG10E));
    }
    if (kernel.op !== 'add' && kernel.op !== 'subtract' && kernel.op !== 'multiply' && kernel.op !== 'divide' && kernel.op !== 'min' && kernel.op !== 'max') return impossible();
    const [first, second] = kernel.numbers;
    const [left, right] = [calculate(first), calculate(second)];
    depth -= 1;
    push(kernel.op);
    const isSquare = first.op === 'column' && second.op === 'column' && first.values === second.values;
    return withRounding(estimate(kernel.op, left, right, isSquare) ?? impossible());
  };
  const paintRamp = (number: NumberKernel, { isClamped, span, start, to }: KernelRamp, rows: RowKernel) => {
    const { error, high, low } = calculate(number, isClamped && span > 0 && span < Infinity ? start : undefined);
    depth = 0;
    if (error + (Math.abs(start) + sizeOf({ error, high, low })) * ROUNDING > Math.abs(span) * RAMP_ERROR) isPossible = false;
    if ('colors' in to) {
      push('colors', { a: to.colors[0], b: to.colors[1], c: [start, 1 / span, Number(isClamped)], rows });
      return;
    }
    // The only numbers of these paintings are opacities.
    const [first, last] = to.numbers;
    if (to.min !== 0 || to.max !== 1 || Math.abs(last - first) > 1) isPossible = false;
    push('numbers', { a: toBits(isClamped ? 0 : -LARGEST), b: toBits(isClamped ? 1 : LARGEST), c: [start, 1 / span, first, last - first], rows });
  };
  const numbers = new Set([...paints, ...fade?.paints ?? []].map((paint) => paint.op === 'formula' ? paint.number : null));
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
    return (kernel.op === 'range' ? !hasGaps(kernel.values) : numbers.has(kernel.number) && isWhole(kernel.number)) || undefined;
  };
  const paintsAll = (paint: PaintSteps['paints'][number]): boolean => paint.op !== 'cells' && paint.op !== 'codes' && hasAll(paint.rows) === true &&
    (paint.op === 'constant' || (paint.op === 'ramp' ? !hasGaps(paint.values) : isWhole(paint.number)));
  const paintSteps = (steps: PaintSteps) => {
    // Nothing is left of what comes before a paint of all rows.
    let from = steps.paints.length - 1;
    while (from >= 0 && !paintsAll(steps.paints[from]!)) from -= 1;
    if (from < 0 && typeof steps.base === 'number') push('fill', { a: steps.base });
    else if (from < 0) {
      bases = steps.base as Uint32Array;
      push('base', { a: Number(isBaseRedFirst) });
    }
    for (const paint of steps.paints.slice(Math.max(0, from))) {
      if (paint.op === 'cells') isPossible = false;
      else if (paint.op === 'constant') push('constant', { a: paint.value, rows: paint.rows });
      else if (paint.op === 'codes') {
        const column = findColumn(paint.values);
        if (column?.stored.exact !== true) isPossible = false;
        else push('codes', { ...placeOf(column), c: [palettes.length], rows: paint.rows });
        for (const color of paint.palette) palettes.push(color);
      } else paintRamp(paint.op === 'ramp' ? { op: 'column', values: paint.values } : paint.number, paint.ramp, paint.rows);
    }
  };
  if (fade !== undefined) {
    // Only the kernel can take back an opacity that colors have already.
    if (fade.known?.paints.some(({ rows }) => hasAll(rows) !== false)) isPossible = false;
    if (typeof fade.base !== 'number') isPossible = false;
    paintSteps(fade);
    push('hold');
  }
  paintSteps({ base, paints });
  if (fade !== undefined) push('fade');
  return isPossible ? { base: bases, masks, palettes: Uint32Array.from(palettes), steps: Uint32Array.from(words) } : null;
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

const scale = ({ error, high, low }: Estimate, factor: number): Estimate => ({ error: error * factor, high: high * factor, low: low * factor });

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

/** Runs the steps of a plan over pages, one after the other. */
export class GpuPainting {
  private readonly buffers: GPUBuffer[] = [];
  private readonly masks: GPUBuffer;
  private readonly maskWords: number;
  private readonly palettes: GPUBuffer;
  private readonly pipeline: Promise<GPUComputePipeline>;
  private readonly steps: GPUBuffer;
  private readonly uniforms: GPUBuffer;

  constructor(private readonly device: GPUDevice, private readonly plan: PaintPlan, pageRows: number) {
    this.maskWords = Math.ceil(pageRows / 32);
    const { STORAGE, UNIFORM } = GPUBufferUsage;
    this.uniforms = this.createBuffer(32, UNIFORM);
    this.masks = this.createBuffer(plan.masks.length * this.maskWords * 4, STORAGE);
    this.steps = this.createBuffer(plan.steps.byteLength, STORAGE);
    this.palettes = this.createBuffer(plan.palettes.byteLength, STORAGE);
    device.queue.writeBuffer(this.steps, 0, plan.steps);
    device.queue.writeBuffer(this.palettes, 0, plan.palettes);
    let pipeline = pipelines.get(device);
    if (pipeline === undefined) {
      const label = 'parallel row colors';
      const module = device.createShaderModule({ code: PAINT_SHADER, label });
      pipelines.set(device, pipeline = device.createComputePipelineAsync({ compute: { entryPoint: 'paintRows', module }, label, layout: 'auto' }));
    }
    this.pipeline = pipeline;
  }

  /** Writes which rows of the next page a rule has. */
  setMask(index: number, rows: Uint32Array<ArrayBuffer>): void {
    this.device.queue.writeBuffer(this.masks, index * this.maskWords * 4, rows);
  }

  async paint({ base, columnStep, count, others, rowStep, values }: ParallelGpuPage, colors: GPUBuffer): Promise<void> {
    const { device, maskWords, masks, palettes, plan, steps, uniforms } = this;
    const pipeline = await this.pipeline;
    device.queue.writeBuffer(uniforms, 0, Uint32Array.of(count, plan.steps.length / STEP_WORDS, rowStep, columnStep, maskWords));
    const encoder = device.createCommandEncoder({ label: 'parallel row colors' });
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      entries: [uniforms, values, others ?? values, masks, steps, palettes, colors, base ?? values].map((buffer, binding) => ({ binding, resource: { buffer } })),
      layout: pipeline.getBindGroupLayout(0),
    }));
    pass.dispatchWorkgroups(Math.ceil(count / WORKGROUP_ROWS / LINES), LINES);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  dispose(): void {
    for (const buffer of this.buffers) buffer.destroy();
  }

  private createBuffer(size: number, usage: number): GPUBuffer {
    const buffer = this.device.createBuffer({ label: 'parallel painting', size: Math.max(32, size), usage: usage | GPUBufferUsage.COPY_DST });
    this.buffers.push(buffer);
    return buffer;
  }
}

const pipelines = new WeakMap<GPUDevice, Promise<GPUComputePipeline>>();
