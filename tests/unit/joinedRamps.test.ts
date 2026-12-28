import assert from 'node:assert/strict';

import { findJoinedRamps } from '../../packages/m-charts/src/plot-engine/core/joinedRamps.ts';
import type { NumberKernel, RowKernel, RowPaint } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

const values = Float32Array.of(1, 2, 3);
const formula: NumberKernel = { number: { op: 'column', values }, op: 'abs' };
const all = { op: 'all' } as const;
const after = (min: number, max = Number.MAX_VALUE): RowKernel => ({ max, min, op: 'range', values });
const ramp = (start: number, end: number, first: number, last: number, rows: RowKernel, more = {}): RowPaint =>
  ({ op: 'ramp', ramp: { isClamped: true, span: end - start, start, to: { colors: [first, last] } }, rows, values, ...more });
const number = (start: number, end: number, first: number, last: number, rows: RowKernel, more = {}): RowPaint =>
  ({ op: 'ramp', ramp: { isClamped: true, span: end - start, start, to: { max: 9, min: 0, numbers: [first, last], ...more } }, rows, values });

// Rules for values greater than a number begin with the next one, and those for at least as great ones with the number.
const first = ramp(0, 0.5, 1, 2, all);
assert.deepEqual(findJoinedRamps([first, ramp(0.5, 1, 2, 3, after(0.5 + 2 ** -53)), ramp(1, 4, 3, 4, after(1))]), [false, true, true]);
assert.deepEqual(findJoinedRamps([ramp(-1, 0, 1, 2, all), ramp(0, 1, 2, 3, after(Number.MIN_VALUE))]), [false, true]);
// 0.1 + (0.7 - 0.1) is not 0.7.
assert.deepEqual(findJoinedRamps([ramp(0.1, 0.7, 1, 2, all), ramp(0.7, 1, 2, 3, after(0.7))]), [false, true]);
assert.deepEqual(findJoinedRamps([number(0, 1, 2, 5, all), number(1, 2, 5, 3, after(1))]), [false, true]);
const calculated = (start: number, colors: [number, number], rows: RowKernel): RowPaint =>
  ({ number: formula, op: 'formula', ramp: { isClamped: true, span: 1, start, to: { colors } }, rows });
assert.deepEqual(findJoinedRamps([calculated(0, [1, 2], all), calculated(1, [2, 3], { max: Number.MAX_VALUE, min: 1, number: formula, op: 'between' })]), [false, true]);

// Rows at the start would look different, or other rows come after it.
for (const [name, paints] of Object.entries<readonly RowPaint[]>({
  'another color': [first, ramp(0.5, 1, 9, 3, after(0.5))],
  'another column': [first, ramp(0.5, 1, 2, 3, after(0.5), { values: values.slice() })],
  'a row between': [ramp(0, 1.75, 1, 2, all), ramp(1.75, 3, 2, 3, after(1.75 + 2 ** -51))],
  'another end': [first, ramp(0.6, 1, 2, 3, after(0.6))],
  'another rule': [first, ramp(0.5, 1, 2, 3, after(0.4))],
  'another start': [first, ramp(0.5, 1, 2, 3, after(0.51))],
  'an end of its own': [first, ramp(0.5, 1, 2, 3, after(0.5, 1))],
  'backwards': [ramp(1, 0.5, 1, 2, all), ramp(0.5, 0, 2, 3, after(0.5))],
  'no span': [first, ramp(0.5, 0.5, 2, 3, after(0.5))],
  'only some rows before': [ramp(0, 0.5, 1, 2, after(0.2)), ramp(0.5, 1, 2, 3, after(0.5))],
  'other limits': [number(0, 1, 2, 5, all), number(1, 2, 5, 3, after(1), { max: 4 })],
  'something between': [first, { op: 'constant', rows: all, value: 5 }, ramp(0.5, 1, 2, 3, after(0.5))],
  'whole numbers': [number(0, 1, 2, 2.5, all, { isWhole: true }), number(1, 2, 2.5, 3, after(1), { isWhole: true })],
})) assert.ok(!findJoinedRamps(paints).includes(true), name);
