import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { benchmarkRowMaker, getTimeSteps, SIGNAL_RANGE, SIGNAL_STEP, TIME_ORIGIN_NS, TIME_STEP_MS } from '../../apps/demo/src/data/benchmarkRows.ts';
import { suitsLines, type TableColumn } from '../../apps/demo/src/data/explorerTable.ts';
import { flightRowMaker, listFlights } from '../../apps/demo/src/data/flights.ts';
import { earthMaker } from '../../apps/demo/src/data/lab/earth.ts';
import { starMaker } from '../../apps/demo/src/data/lab/galaxy.ts';
import { homeMaker } from '../../apps/demo/src/data/lab/homes.ts';
import { wallRideMaker } from '../../apps/demo/src/data/lab/rides.ts';
import { COMPACT_STEP, MAX_ROWS_WITH_DRIVERS, rideRowMaker, type RideRows, SECONDS_PER_MINUTE } from '../../apps/demo/src/data/rideTable.ts';
import { rowFieldMaker } from '../../apps/demo/src/data/rowFields.ts';
import {
  arctangent, CHUNK_ROWS, cosine, createColumns, createRandomFrom, makeRows, randomAt, type RowColumns, type RowMaker, sine, sliceColumns, splitRows,
} from '../../apps/demo/src/data/rowMaker.ts';
import { CELL_STARTS, groupRows, planParts, sortPart } from '../../apps/demo/src/data/rowOrder.ts';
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
// The rows of the lab have none, as they use `Math.sin` and the like, which each engine may round in its own way.
const ROWS = 2 * CHUNK_ROWS + 4321;
const TABLES: readonly (readonly [maker: unknown, request: unknown, sum: string | null])[] = [
  [benchmarkRowMaker, { columns: ['timeSteps', 'phase', 'accepted', 'signalSteps', 'signalValue', 'style', 'barColor', 'lineColor', 'timeMs', 'timeShare'], rows: ROWS }, '952836cd540f'],
  [flightRowMaker, { columns: ['altitude', 'color', 'heading', 'hour', 'latitude', 'longitude', 'phase', 'raised', 'series', 'speed', 'toLatitude', 'toLongitude'], rows: ROWS }, '2b313c866b9c'],
  [rideRowMaker, { rows: ROWS }, '11971dbce7e1'],
  [rideRowMaker, { isCompact: true, rows: ROWS }, 'e23815120229'],
  [rowFieldMaker, { rows: ROWS }, 'b7fb508a897c'],
  [taxiRowMaker, { rows: ROWS }, 'be75d178e641'],
  [earthMaker, { isDark: true, lights: ROWS - 36_000 }, null],
  [starMaker, { rows: ROWS }, null],
  [wallRideMaker, { rows: ROWS }, null],
  [turbineRowMaker, { columns: ['expected', 'gearbox', 'outside', 'power', 'time', 'timeSteps', 'wind'], rows: ROWS, turbines: 1 }, '1b9483bc8a10'],
  [turbineRowMaker, { columns: ['gearbox', 'power', 'series', 'time', 'wind'], rows: ROWS, turbines: FLEET_SIZE }, '749f29b74101'],
];
for (const [unknownMaker, request, sum] of TABLES) {
  const maker = unknownMaker as RowMaker<unknown, RowColumns>;
  assert.equal(maker.countRows(request), ROWS);
  const create = () => createColumns(maker.getColumns(request), ROWS, (bytes) => new ArrayBuffer(bytes));
  let columns = create();
  // Two workers, the last chunks first.
  const workers = [maker.start(request), maker.start(request)];
  const { starts } = workers[0]!;
  assert.equal(starts[starts.length - 1], ROWS);
  assert.ok(starts.length > 3);
  const { order } = maker;
  const cellStarts = new Uint32Array((starts.length - 1) * CELL_STARTS);
  for (let chunk = starts.length - 2; chunk >= 0; chunk -= 1) {
    const slice = sliceColumns(columns, starts[chunk]!, starts[chunk + 1]!);
    workers[chunk % 2]!.fill(chunk, slice);
    if (order !== undefined) groupRows(slice, order, cellStarts.subarray(chunk * CELL_STARTS, (chunk + 1) * CELL_STARTS));
  }
  if (order !== undefined) {
    const sorted = create();
    for (const part of planParts(cellStarts).toReversed()) sortPart(columns, sorted, order, starts, cellStarts, part);
    columns = sorted;
  }
  assert.equal(hash(columns), hash(makeRows(maker, request)), maker.kind);
  if (sum !== null) assert.equal(hash(columns), sum, maker.kind);
}

// Sorted in parts is the same as sorted at once. Rows with the same value stay in the order that they were made in.
{
  const values = Float32Array.from({ length: ROWS }, (_, row) => [-1, -0.25, 0, 1e-9, 0.5, 1, Math.fround(randomAt(3, row) * 2 - 1)][row % 7]!);
  const maker: RowMaker<null> = {
    countRows: () => ROWS, getColumns: () => ({ row: 'u32', value: 'f32' }), kind: 'test', order: { key: 'value', max: 1, min: -1 },
    start: () => ({
      fill(chunk, { row, value }) {
        for (let index = 0; index < row!.length; index += 1) row![index] = chunk * CHUNK_ROWS + index;
        value!.set(values.subarray(chunk * CHUNK_ROWS, chunk * CHUNK_ROWS + value!.length));
      },
      starts: splitRows(ROWS),
    }),
  };
  const { row, value } = makeRows(maker, null);
  const expected = Uint32Array.from(values.keys()).sort((left, right) => values[left]! - values[right]! || left - right);
  assert.equal(Buffer.compare(Buffer.from(row!.buffer), Buffer.from(expected.buffer)), 0);
  assert.ok(value!.every((next, place) => next === values[expected[place]!]));
}

// Compact rides are like the others, with the pickup in whole minutes and hundredths of a kilometer and a euro.
{
  const full = makeRows(rideRowMaker, { rows: 100_000 });
  const compact = makeRows(rideRowMaker, { isCompact: true, rows: 100_000 });
  assert.ok(compact.pickup.every((minutes, row) => Math.abs(minutes - full.pickup[row]! / SECONDS_PER_MINUTE) < 5));
  const average = (values: Iterable<number>) => Array.from(values).reduce((sum, value) => sum + value, 0) / 100_000;
  for (const key of ['distance', 'fare'] as const) assert.ok(Math.abs(average(compact[key]) * COMPACT_STEP / average(full[key]) - 1) < 0.02);
  for (const key of ['driver', 'zone'] as const) assert.ok(Math.abs(average(compact[key]!) / average(full[key]!) - 1) < 0.02);
  assert.equal('driver' in rideRowMaker.getColumns({ isCompact: true, rows: MAX_ROWS_WITH_DRIVERS + 1 }), false);
}

// The rides of a table with more than 25 million rows are like the others too, and still in the order of their pickups.
{
  const rows = 30_000_000;
  const { fill, starts } = rideRowMaker.start({ rows });
  const chunk = 200;
  const columns = createColumns(rideRowMaker.getColumns({ rows }), CHUNK_ROWS, (bytes) => new ArrayBuffer(bytes)) as unknown as Required<RideRows>;
  fill(chunk, columns);
  const { distance, driver, duration, fare, pickup, ride, tip, zone } = columns;
  assert.equal(ride[0], starts[chunk]! + 1);
  assert.ok(pickup.every((seconds, row) => (row === 0 || seconds >= pickup[row - 1]!) && Math.abs(seconds - (starts[chunk]! + row) / rows * 31 * 86_400) < 6 * 3600));
  assert.ok(new Set(driver).size > 200 && new Set(distance).size > 1000 && new Set(zone).size === 3);
  assert.ok(fare.every((euros, row) => euros > distance[row]! * 2 && duration[row]! > 1.5 && !(tip[row]! > euros)));
}

// Homes come in whole days.
{
  const homes = { homes: 300, steps: 97 };
  const { starts } = homeMaker.start(homes);
  assert.ok(Array.from(starts).every((start) => start % homes.steps === 0));
  assert.equal(starts[starts.length - 1], homeMaker.countRows(homes));
}

// No rows and few rows.
for (const [unknownMaker, request] of TABLES) {
  const maker = unknownMaker as RowMaker<unknown, RowColumns>;
  if (!Object.hasOwn(request as object, 'rows')) continue;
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

// All flights are on the way for a while, with places on the earth. High up they fly at their speed, so nothing jumps.
{
  const rows = 400_000;
  const { altitude, hour, latitude, longitude, series } = makeRows(flightRowMaker, { columns: ['altitude', 'hour', 'latitude', 'longitude', 'series'], rows });
  assert.ok(hour!.every((value, row) => row === 0 || value >= hour![row - 1]!));
  assert.ok(latitude!.every((value) => Math.abs(value) <= 90));
  assert.ok(longitude!.every((value) => Math.abs(value) <= 180));
  assert.equal(new Set(series).size, listFlights(rows).length);
  const last = new Map<number, number>();
  const degrees = Math.PI / 180;
  let longest = 0;
  for (let row = 0; row < rows; row += 1) {
    const before = last.get(series![row]!);
    last.set(series![row]!, row);
    // The flight with this number turns back at once.
    if (before === undefined || altitude![row]! < 9000 || series![row] === 3) continue;
    const [low, high] = [latitude![before]! * degrees, latitude![row]! * degrees];
    const along = Math.sin((high - low) / 2) ** 2 + Math.cos(low) * Math.cos(high) * Math.sin((longitude![row]! - longitude![before]!) * degrees / 2) ** 2;
    longest = Math.max(longest, 2 * 6371 * Math.asin(Math.sqrt(along)) / (hour![row]! - hour![before]!));
  }
  assert.ok(longest < 1100, `${longest} km/h`);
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
