import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { benchmarkRowMaker, getTimeSteps, SIGNAL_RANGE, SIGNAL_STEP, TIME_ORIGIN_NS, TIME_STEP_MS } from '../../apps/demo/src/data/benchmarkRows.ts';
import { suitsLines, type TableColumn } from '../../apps/demo/src/data/explorerTable.ts';
import { flightRowMaker, listFlights } from '../../apps/demo/src/data/flights.ts';
import { rideRowMaker } from '../../apps/demo/src/data/rideTable.ts';
import { rowFieldMaker } from '../../apps/demo/src/data/rowFields.ts';
import {
  arctangent, CHUNK_ROWS, cosine, createColumns, createRandomFrom, makeRows, randomAt, type RowColumns, type RowMaker, sine, sliceColumns,
} from '../../apps/demo/src/data/rowMaker.ts';
import { createScatterFastRecord } from '../../apps/demo/src/data/sampleRecords.ts';
import { createSampleTable, SAMPLE_CHARTS, type SampleId } from '../../apps/demo/src/data/sampleTables.ts';
import { taxiRowMaker } from '../../apps/demo/src/data/taxiRides.ts';
import { FLEET_SIZE, turbineRowMaker } from '../../apps/demo/src/data/windTurbines.ts';

const hash = (columns: unknown) => {
  const sum = createHash('sha256');
  for (const [key, { buffer, byteLength, byteOffset }] of Object.entries(columns as RowColumns)) sum.update(key).update(new Uint8Array(buffer, byteOffset, byteLength));
  return sum.digest('hex').slice(0, 12);
};

// Every device gets these rows, whichever worker makes which chunk. Change a sum only when the rows should change.
const ROWS = 2 * CHUNK_ROWS + 4321;
const TABLES: readonly (readonly [maker: unknown, request: unknown, sum: string])[] = [
  [benchmarkRowMaker, { columns: ['timeSteps', 'phase', 'accepted', 'signalSteps', 'signalValue', 'style', 'barColor', 'lineColor', 'timeMs', 'timeShare'], rows: ROWS }, '952836cd540f'],
  [flightRowMaker, { columns: ['altitude', 'color', 'heading', 'hour', 'latitude', 'longitude', 'phase', 'raised', 'series', 'speed', 'toLatitude', 'toLongitude'], rows: ROWS }, 'a272d58ea317'],
  [rideRowMaker, { rows: ROWS }, '11971dbce7e1'],
  [rowFieldMaker, { rows: ROWS }, 'b7fb508a897c'],
  [taxiRowMaker, { rows: ROWS }, 'be75d178e641'],
  [turbineRowMaker, { columns: ['expected', 'gearbox', 'outside', 'power', 'sinceStart', 'time', 'wind'], rows: ROWS, turbines: 1 }, 'f17a3e85459c'],
  [turbineRowMaker, { columns: ['gearbox', 'power', 'series', 'time', 'wind'], rows: ROWS, turbines: FLEET_SIZE }, '749f29b74101'],
];
for (const [unknownMaker, request, sum] of TABLES) {
  const maker = unknownMaker as RowMaker<unknown, RowColumns>;
  assert.equal(maker.countRows(request), ROWS);
  const columns = createColumns(maker.getColumns(request), ROWS, (bytes) => new ArrayBuffer(bytes));
  // Two workers, the last chunks first.
  const workers = [maker.start(request), maker.start(request)];
  const { starts } = workers[0]!;
  assert.equal(starts[starts.length - 1], ROWS);
  assert.ok(starts.length > 3);
  for (let chunk = starts.length - 2; chunk >= 0; chunk -= 1) {
    workers[chunk % 2]!.fill(chunk, sliceColumns(columns, starts[chunk]!, starts[chunk + 1]!));
  }
  assert.equal(hash(columns), hash(makeRows(maker, request)), maker.kind);
  assert.equal(hash(columns), sum, maker.kind);
}

// No rows and few rows.
for (const [unknownMaker, request] of TABLES) {
  const maker = unknownMaker as RowMaker<unknown, RowColumns>;
  for (const rows of [0, 1, 100]) {
    for (const [key, values] of Object.entries(makeRows(maker, { ...(request as object), rows }))) {
      assert.equal(values.length, rows, `${maker.kind} ${key}`);
    }
  }
}

// The n-th random number is the same as after the ones before it.
{
  const random = createRandomFrom(7, 0);
  const numbers = Array.from({ length: 20 }, random);
  assert.deepEqual(numbers.map((_, n) => randomAt(7, n)), numbers);
  assert.equal(createRandomFrom(7, 12)(), numbers[12]);
}

for (let step = -400; step <= 400; step += 1) {
  const angle = step / 20;
  assert.ok(Math.abs(sine(angle) - Math.sin(angle)) < 1e-12);
  assert.ok(Math.abs(cosine(angle) - Math.cos(angle)) < 1e-12);
  assert.ok(Math.abs(arctangent(Math.sin(angle), Math.cos(angle)) - Math.atan2(Math.sin(angle), Math.cos(angle))) < 1e-8);
}

// The charts show the rows of the files that the tests load, and the names of these are part of links.
{
  const rows = 5000;
  const { accepted, phase, signalSteps, signalValue, timeMs, timeSteps } = makeRows(benchmarkRowMaker, {
    columns: ['accepted', 'phase', 'signalSteps', 'signalValue', 'timeMs', 'timeSteps'], rows,
  });
  const random = createRandomFrom(1, 0);
  for (let row = 0; row < rows; row += 1) {
    const record = createScatterFastRecord(row, rows, random, 6);
    assert.equal(accepted![row], record.accepted ? 1 : 0);
    assert.equal(['idle', 'ramp', 'steady', 'cooldown'][phase![row]!], record.phase);
    assert.ok(Math.abs(signalSteps![row]! * SIGNAL_STEP - record.signalValue) < SIGNAL_STEP / 2);
    assert.ok(Math.abs(signalValue![row]! - record.signalValue) < SIGNAL_STEP / 2);
    assert.ok(record.signalValue > SIGNAL_RANGE.min && record.signalValue < SIGNAL_RANGE.max);
    assert.equal(timeSteps![row], getTimeSteps(row));
    assert.equal(timeMs![row], timeSteps![row]! * TIME_STEP_MS);
    // The files also have a few milliseconds by chance.
    assert.ok(Math.abs(Number(TIME_ORIGIN_NS - BigInt(record.timestampNs)) / 1_000_000 + timeMs![row]!) < 40);
  }
}

// One turbine: in order of time, with a day without data and three single peaks that nothing else reaches.
{
  const { gearbox, time } = makeRows(turbineRowMaker, { columns: ['gearbox', 'time'], rows: 60_000, turbines: 1 });
  assert.ok(time!.every((value, row) => row === 0 || value >= time![row - 1]!));
  const peaks = [...gearbox!.keys()].filter((row) => gearbox![row]! > 105);
  assert.equal(peaks.length, 3);
  assert.ok(peaks.every((row) => gearbox![row - 1]! < 90 && gearbox![row + 1]! < 90));
  assert.equal(new Set(makeRows(turbineRowMaker, { columns: ['series'], rows: 5000, turbines: FLEET_SIZE }).series).size, FLEET_SIZE);
}

// All flights are on the way for a while, with places on the earth.
{
  const rows = 40_000;
  const { hour, latitude, longitude, series } = makeRows(flightRowMaker, { columns: ['hour', 'latitude', 'longitude', 'series'], rows });
  assert.ok(hour!.every((value, row) => row === 0 || value >= hour![row - 1]!));
  assert.ok(latitude!.every((value) => Math.abs(value) <= 90));
  assert.ok(longitude!.every((value) => Math.abs(value) <= 180));
  assert.equal(new Set(series).size, listFlights(rows).length);
}

// The explorer starts with lines where they say more than points.
{
  const pick = (id: SampleId, rows: number) => {
    const { color, x, y } = SAMPLE_CHARTS[id];
    const { columns } = createSampleTable(id, rows);
    const get = (key: string | null): TableColumn | undefined => columns.find((column) => column.key === key);
    const category = get(color);
    return [get(x)!, get(y)!, category?.kind === 'category' ? category : null] as const;
  };
  const [time, power, turbine] = pick('wind', 9000);
  assert.equal(suitsLines(time, power, turbine), true);
  assert.equal(suitsLines(power, time, turbine), false);
  assert.equal(suitsLines(...pick('rides', 2000)), false);
  // Neither rows in any order nor values that jump around.
  const shuffled = { ...time, values: Float64Array.from(time.values).reverse() };
  assert.equal(suitsLines(shuffled, power, turbine), false);
  const noise = { ...power, values: Float32Array.from(power.values, (_, row) => (row * 7919) % 100) };
  assert.equal(suitsLines(time, noise, null), false);
}

console.log('Row maker tests passed');
