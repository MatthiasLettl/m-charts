import assert from 'node:assert/strict';
import { selectParallelRecordIdsByBrushes } from '../../packages/m-charts/src/m-parallel/core/brushSelection.ts';
import { createParallelFastBuffers, type ParallelBuffers } from '../../packages/m-charts/src/m-parallel/core/buffers.ts';
import {
  extendInspection,
  getInspectedRows,
  getListedRows,
  inspectParallelColumns,
  resolveParallelHoverPairRange,
  resolveParallelInspectionGeometry,
} from '../../packages/m-charts/src/m-parallel/core/inspection.ts';
import { KERNEL_ROWS } from '../../packages/m-charts/src/plot-engine/core/rowKernels.ts';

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

// Values far from zero are found like the same values next to it, and so are extremely large and small ones.
{
  const values = Array.from({ length: 4 }, () => Float64Array.from({ length: 5_000 }, () => Math.floor(random() * 25)));
  const read = async (move: (value: number) => number, Type: Float32ArrayConstructor | Float64ArrayConstructor = Float64Array) => {
    const far = createParallelFastBuffers({
      axisOrder: ['a', 'b', 'c', 'd'], ids: Array.from({ length: 5_000 }, (_, row) => String(row)),
      valuesByAxis: Object.fromEntries(['a', 'b', 'c', 'd'].map((key, axis) => [key, Type.from(values[axis]!, move)])),
    }, { compactTypedColumns: true, rawStorage: 'float32' });
    const viewports = { b: { max: move(15), min: move(5) } };
    const hits = [0.3, 1, 1.6, 2.2].flatMap((axisPosition) => [0.2, 0.5, 0.9].map((normalizedValue) =>
      inspectParallelColumns(far, { ...size, axisPosition, normalizedValue }, viewports, () => true)));
    return (await Promise.all(hits)).map((hit) => [hit?.recordIndex, ...hit?.sourceIndices ?? []]);
  };
  const near = await read((value) => value);
  assert.ok(near.filter(({ length }) => length > 5).length > 8);
  assert.deepEqual(await read((value) => 9_000_000_000_000_000 + value), near);
  for (const [Type, exponents] of [[Float32Array, [123, 124, -130, -140, -149]], [Float64Array, [124, 1019, -140, -1020, -1070]]] as const) {
    for (const exponent of exponents) assert.deepEqual(await read((value) => (value - 12) * 2 ** exponent, Type), near, `${Type.name} ${exponent}`);
  }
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
// A kernel finds exactly the rows of the loop, also for values outside of a domain, infinite ones and axes with a single value.
{
  const ROWS = KERNEL_ROWS + 5_003;
  const special = [NaN, Infinity, -Infinity, 0, -0, 100, 100.001, -1e-7, 250, -80, 1e30];
  const types = [Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array];
  const mask = Uint32Array.from({ length: Math.ceil(ROWS / 32) }, () => random() < 0.2 ? 0 : Math.floor(random() * 2 ** 32));
  let hitCount = 0;
  for (const [index, Type] of types.entries()) {
    const create = (Column: typeof Type, origin = 0) => Column.from({ length: ROWS }, () =>
      origin + (random() < 0.05 ? special[Math.floor(random() * special.length)]! : random() * 100));
    const values = {
      a: create(Type), b: create(types[(index + 3) % types.length]!), c: create(Float64Array, 1e12), d: new Type(ROWS).fill(7), e: create(Float32Array, 1e5),
    } as Record<string, Float64Array>;
    const axisOrder = Object.keys(values);
    const domains = { a: [0, 100], b: [0, 100], c: [1e12, 1e12 + 100], d: [7, 7], e: [1e5, 1e5 + 100] } as Record<string, [number, number]>;
    const far = {
      ...createParallelFastBuffers({ axisOrder, ids: { length: ROWS } as unknown as string[], valuesByAxis: Object.fromEntries(axisOrder.map((key) => [key, new Float32Array(ROWS)])) }),
      activeMask: index % 2 === 0 ? mask : undefined, normalizedValuesByAxis: {}, normalizedValuesDerivedFromRaw: true, rawValuesByAxis: values,
      domainsByAxis: Object.fromEntries(axisOrder.map((key) => [key, { max: domains[key]![1], min: domains[key]![0], span: domains[key]![1] - domains[key]![0] }])),
    } as ParallelBuffers;
    const views = Object.fromEntries(Object.entries(values).map(([key, column]) => [key, { __parallelCompactGetValue: (row: number) => column[row]!, length: ROWS }]));
    const loop = { ...far, rawValuesByAxis: views as unknown as ParallelBuffers['rawValuesByAxis'] };
    for (const viewports of [{}, { a: { max: 60, min: 40 }, c: { max: 1e12 + 1, min: 1e12 }, d: { max: 8, min: 6 }, e: { max: 1e5 + 50, min: 1e5 + 49.9 } }]) {
      for (const [axisPosition, normalizedValue] of [[0.3, 0.4], [1, 0.62], [1.5, -0.0625], [2.004, 0.5], [2.6, -0.03125], [3, 0.5], [3.7, 1.0625], [4, 0.1]] as const) {
        const query = { axisPosition, maxDistancePx: 3, normalizedValue, plotHeightPx: 700, plotWidthPx: 1600 };
        const [hit, expected] = await Promise.all([far, loop].map((rows) => inspectParallelColumns(rows, query, viewports, () => true)));
        const label = `${Type.name} ${JSON.stringify(viewports)} at ${axisPosition}, ${normalizedValue}`;
        const read = (result: typeof hit) => result && [result.recordIndex, result.distancePx, result.segmentStartAxis, result.sourceIndices!.length];
        assert.deepEqual(read(hit!), read(expected!), label);
        assert.deepEqual(hit?.sourceIndices, expected?.sourceIndices, label);
        assert.equal(hit && getInspectedRows(hit)!.count, expected && expected.sourceIndices!.length, label);
        hitCount += hit?.sourceIndices!.length ?? 0;
      }
    }
  }
  assert.ok(hitCount > 100_000, `there are many hits (${hitCount})`);
}

// A copy with more fields lists its rows no earlier than the result, and its list leads back to the same rows.
{
  const result = (await inspectParallelColumns(buffers, { ...size, axisPosition: 0.4, normalizedValue: 0.3 }, {}, () => true))!;
  const copy = extendInspection(result, { source: 'test' });
  const rows = getInspectedRows(result)!;
  assert.equal(getInspectedRows(copy), rows);
  assert.equal(copy.sourceIndices, result.sourceIndices);
  assert.equal(copy.source, 'test');
  assert.equal(rows.first, result.sourceIndices![0]);
  assert.equal(getListedRows(result.sourceIndices!), rows);
  assert.equal(getInspectedRows({ ...result }), rows);
}
console.log('parallel inspection search tests passed');
