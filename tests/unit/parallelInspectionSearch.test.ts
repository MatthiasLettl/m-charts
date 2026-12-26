import assert from 'node:assert/strict';
import { selectParallelRecordIdsByBrushes } from '../../packages/m-charts/src/m-parallel/core/brushSelection.ts';
import { createParallelFastBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import {
  inspectParallelColumns,
  resolveParallelHoverPairRange,
  resolveParallelInspectionGeometry,
} from '../../packages/m-charts/src/m-parallel/core/inspection.ts';

// The fast search rules most rows out before it measures them. Compare it with measuring every row.
let seed = 7;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const ROWS = 40_000;
const column = (missing: number) => Float32Array.from({ length: ROWS }, () => random() < missing ? Number.NaN : random() * 10 - 5);
const buffers = createParallelFastBuffers({
  axisOrder: ['a', 'b', 'c', 'd'],
  ids: Array.from({ length: ROWS }, (_, row) => String(row)),
  valuesByAxis: { a: column(0), b: column(0.1), c: column(0), d: Float32Array.from({ length: ROWS }, (_, row) => row % 5) },
});
const activeMask = Uint32Array.from({ length: Math.ceil(ROWS / 32) }, () => Math.floor(random() * 2 ** 32));
const size = { maxDistancePx: 3, plotHeightPx: 400, plotWidthPx: 900 };
let found = 0;
for (const [name, rows] of Object.entries({ all: buffers, masked: { ...buffers, activeMask } })) {
  for (const viewports of [
    {}, { b: { max: 0.5, min: 0 } }, { a: { max: 1, min: 0.9 }, b: { max: 1, min: -3 }, c: { max: -4.9, min: -5 }, d: { max: 2, min: 1 } },
  ]) {
    for (const axisPosition of [0, 0.4, 0.999, 1, 1.7, 2, 2.5, 3]) {
      // Includes the lines for missing values and for values below and above the visible range.
      for (const normalizedValue of [-0.0625, -0.03125, -0.01, 0, 0.3, 1, 1.02, 1.0625]) {
        const query = { ...size, axisPosition, normalizedValue };
        const range = resolveParallelHoverPairRange(4, axisPosition, 3, size.plotWidthPx);
        const expected: number[] = [];
        const unclear = new Set<number>();
        let best = Infinity;
        for (let row = 0; row < ROWS; row++) {
          const distance = resolveParallelInspectionGeometry(rows, row, query, viewports, range)?.distancePx ?? Infinity;
          // The search rounds places to 32 bits.
          if (Math.abs(distance - 3) < 1e-3) unclear.add(row);
          else if (distance < 3) expected.push(row);
          best = Math.min(best, distance);
        }
        const hit = await inspectParallelColumns(rows, query, viewports, () => true);
        const label = `${name} ${JSON.stringify(viewports)} at ${axisPosition}, ${normalizedValue}`;
        assert.deepEqual([...hit?.sourceIndices ?? []].filter((row) => !unclear.has(row)), expected, label);
        if (hit === null) continue;
        found++;
        assert.ok(Math.abs(hit.distancePx - best) < 1e-3, label);
        assert.ok(hit.sourceIndices!.includes(hit.recordIndex), label);
      }
    }
  }
}
assert.ok(found > 200, `most places have rows (${found})`);

// Values far from zero are found like the same values next to it.
{
  const values = Array.from({ length: 4 }, () => Float64Array.from({ length: 5_000 }, () => Math.floor(random() * 25)));
  const read = async (origin: number) => {
    const far = createParallelFastBuffers({
      axisOrder: ['a', 'b', 'c', 'd'], ids: Array.from({ length: 5_000 }, (_, row) => String(row)),
      valuesByAxis: Object.fromEntries(['a', 'b', 'c', 'd'].map((key, axis) => [key, values[axis]!.map((value) => origin + value)])),
    });
    const viewports = { b: { max: origin + 15, min: origin + 5 } };
    const hits = [0.3, 1, 1.6, 2.2].flatMap((axisPosition) => [0.2, 0.5, 0.9].map((normalizedValue) =>
      inspectParallelColumns(far, { ...size, axisPosition, normalizedValue }, viewports, () => true)));
    return (await Promise.all(hits)).map((hit) => [hit?.recordIndex, ...hit?.sourceIndices ?? []]);
  };
  const near = await read(0);
  assert.ok(near.filter(({ length }) => length > 5).length > 8);
  assert.deepEqual(await read(9_000_000_000_000_000), near);
}

// An axis with a single value that a 32-bit float does not have.
{
  const time = 1_750_000_000_000;
  const buffers = createParallelFastBuffers({
    axisOrder: ['time', 'x'], ids: ['a', 'b'], valuesByAxis: { time: Float64Array.of(time, time), x: Float64Array.of(0, 1) },
  }, { rawStorage: 'float32' });
  assert.equal(buffers.rawValuesByAxis.time![0], time);
  assert.ok(buffers.rawValuesByAxis.x instanceof Float32Array);
  assert.equal(selectParallelRecordIdsByBrushes(buffers, { time: { max: time + 1, min: time - 1 } }).selectedCount, 2);
  assert.ok(await inspectParallelColumns(buffers, { ...size, axisPosition: 0, normalizedValue: 0.5 }, {}, () => true));
}
console.log('parallel inspection search tests passed');
