import assert from 'node:assert/strict';

import {
  compile, KERNEL_ROWS, type NumberKernel, type RowKernel, type RowPainting,
} from '../../packages/m-charts/src/plot-engine/core/rowKernelProgram.ts';
import { createRowGrouper } from '../../packages/m-charts/src/plot-engine/core/rowGroups.ts';
import { createLineCounter, createRowPainter, createRowRunner } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';
import { runNow } from '../../packages/m-charts/src/plot-engine/core/rowWork.ts';

let seed = 5;
const random = () => {
  seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
  return (seed >>> 0) / 2 ** 32;
};
const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]!;

const count = KERNEL_ROWS * 3 + 77;
const values = Float64Array.from({ length: count }, () => random() < 0.02 ? NaN : random() * 20 - 10);
const codes = Uint8Array.from({ length: count }, () => random() * 5);
const rowNumbers = Uint32Array.from({ length: count }, (_, row) => row);

const finite = (value: number) => Number.isFinite(value) ? value : NaN;
const calculate = (node: NumberKernel, row: number): number => {
  switch (node.op) {
    case 'column': return Number(node.values[row]!);
    case 'number': return node.value;
    case 'abs': return Math.abs(calculate(node.number, row));
    case 'exp': return finite(Math.exp(calculate(node.number, row)));
    case 'round': return Math.round(calculate(node.number, row));
    case 'pick': return calculate(matches(node.rows, row) ? node.number : node.otherwise, row);
    case 'add':
    case 'coalesce':
    case 'multiply':
    case 'subtract': {
      const [first, second] = node.numbers.map((number) => calculate(number, row)) as [number, number];
      if (node.op === 'coalesce') return Number.isFinite(first) ? first : second;
      return finite(node.op === 'add' ? first + second : node.op === 'multiply' ? first * second : first - second);
    }
    default: throw new Error(node.op);
  }
};
const matches = (kernel: RowKernel, row: number): boolean => {
  switch (kernel.op) {
    case 'all': return true;
    case 'and': return kernel.args.every((arg) => matches(arg, row));
    case 'or': return kernel.args.some((arg) => matches(arg, row));
    case 'between': {
      const value = calculate(kernel.number, row);
      return value >= kernel.min && value <= kernel.max;
    }
    case 'range': return kernel.values[row]! >= kernel.min && kernel.values[row]! <= kernel.max;
    default: throw new Error(kernel.op);
  }
};
/** The same description in new objects. */
const copy = <T>(value: T): T => typeof value !== 'object' || value === null || ArrayBuffer.isView(value) ? value
  : Array.isArray(value) ? value.map(copy) as T : Object.fromEntries(Object.entries(value).map(([key, field]) => [key, copy(field)])) as T;

const createNumbers = (): NumberKernel[] => {
  const pool: NumberKernel[] = [{ op: 'column', values }, { op: 'column', values: codes }, { op: 'number', value: pick([-0, 0.5, 2]) }];
  for (let step = 0; step < 8; step += 1) {
    const [first, second] = [copy(pick(pool)), copy(pick(pool))];
    pool.push(pick<NumberKernel>([
      { number: first, op: pick(['abs', 'exp', 'round'] as const) },
      { numbers: [first, second], op: pick(['add', 'coalesce', 'multiply', 'subtract'] as const) },
      { numbers: [first, second], op: pick(['add', 'coalesce', 'multiply', 'subtract'] as const) },
      { number: first, op: 'pick', otherwise: second, rows: { max: 3, min: -1, number: copy(pick(pool)), op: 'between' } },
    ]));
  }
  return pool.slice(3);
};
/** Rows that whole blocks do not have, so that a program skips steps in them. */
const createRows = (numbers: readonly NumberKernel[]): RowKernel => pick<() => RowKernel>([
  () => ({ op: 'all' }),
  () => ({ max: pick([1, 2, 3]) * KERNEL_ROWS - 1, min: pick([0, 1]) * KERNEL_ROWS, op: 'range', values: rowNumbers }),
  () => ({ max: pick([0.5, 30]), min: pick([-5, 0.5]), number: copy(pick(numbers)), op: 'between' }),
  () => ({ args: [createRows(numbers), createRows(numbers)], op: pick(['and', 'or'] as const) }),
])();

const lineCounter = createLineCounter()!;
/** What a chart counts for each color, with the painting itself or with the colors that it gives. */
function countColors(colors: RowPainting | Uint32Array, rows: RowKernel): unknown {
  const entries = (values: Float64Array | Uint8Array) => ({ above: 11, high: 10, low: 0, offset: 0, origin: values === codes ? 0 : -10, scale: 0.5, values });
  const lines = lineCounter.clear(12 * 12, 4);
  lineCounter.prepare({ a: entries(values), b: entries(codes), colors: { shift: 0, values: colors }, rows, width: 12 })!(0, count);
  lineCounter.finish();
  const cells = { starts: Float64Array.of(-10, -3, 4, 10), values };
  const [groups] = runNow(createRowGrouper({ colors: colors instanceof Uint32Array ? { base: colors, paints: [] } : colors, rows }, [{ cells, lists: [[1], [2], [3]] }])!.group([[0, count]]));
  return [[...lines], ...groups!.lists.map((list) => [...list])];
}

// Programs that keep numbers which they need again calculate the same as a plain loop, also behind steps that some blocks skip.
let keptCount = 0;
for (let round = 0; round < 60; round += 1) {
  const numbers = createNumbers();
  const paints = Array.from({ length: 4 }, () => ({
    number: copy(pick(numbers)), op: 'formula' as const,
    ramp: { isClamped: false, span: 1, start: 0, to: { max: 1e30, min: -1e30, numbers: [0, 1] as const } }, rows: createRows(numbers),
  }));
  const painting: RowPainting = { base: 7, paints };
  const painter = createRowPainter(painting);
  if (painter === null) continue;
  const painted = new Uint32Array(count);
  painter.paint(0, count, painted);
  const expected = new Float32Array(count);
  new Uint32Array(expected.buffer).fill(7);
  for (let row = 0; row < count; row += 1) {
    for (const { number, rows } of paints) {
      const value = matches(rows, row) ? calculate(number, row) : NaN;
      if (Number.isFinite(value)) expected[row] = Math.min(1e30, Math.max(-1e30, value));
    }
  }
  const actual = new Float32Array(painted.buffer);
  const wrong = expected.findIndex((value, row) => value !== actual[row] && !(Number.isNaN(value) && Number.isNaN(actual[row])));
  assert.equal(wrong, -1, `round ${round}, row ${wrong}: ${actual[wrong]} instead of ${expected[wrong]}`);

  if (round < 20) {
    const some = createRows(numbers);
    assert.ok(JSON.stringify(countColors(painting, some)) === JSON.stringify(countColors(painted, some)), `round ${round}: colors of lines or bars`);
  }

  const rows = createRows(numbers);
  const marked = new Uint32Array(Math.ceil(count / 32));
  createRowRunner(rows)?.run(0, count, marked);
  const missing = Array.from({ length: count }, (_, row) => row).findIndex((row) => (marked[row >>> 5]! >>> (row & 31) & 1) !== Number(matches(rows, row)));
  assert.equal(missing, -1, `round ${round}: row ${missing} of a test`);
  const program = compile(painting, 0)!;
  keptCount += Array.from({ length: program.opCount }, (_, step) => new DataView(program.bytes.buffer).getUint32(step * 32, true)).filter((code) => code === 51).length;
}
assert.ok(keptCount > 50, `kept ${keptCount} numbers`);

// A wave needs the same number three times, for two parts of a ramp and for the rows of the second one.
{
  const place: NumberKernel = { numbers: [{ numbers: [{ op: 'column', values }, { op: 'number', value: 0.3 }], op: 'multiply' }, { op: 'number', value: 0.1 }], op: 'add' };
  const wave = (): NumberKernel => ({ number: { numbers: [copy(place), { number: copy(place), op: 'round' }], op: 'subtract' }, op: 'abs' });
  const ramp = { isClamped: true, span: 0.25, start: 0, to: { colors: [0x112233ff, 0x445566ff] as const } };
  const program = compile({
    base: 0,
    paints: [
      { number: wave(), op: 'formula', ramp, rows: { op: 'all' } },
      { number: wave(), op: 'formula', ramp, rows: { max: 1, min: 0.25, number: wave(), op: 'between' } },
    ],
  }, 0)!;
  assert.equal(program.opCount, 17);
}

console.log('shared number tests passed');
