import assert from 'node:assert/strict';

import { createScatterClientDataView } from '@matthiaslettl/m-charts';

import { earthMaker, travel } from '../../apps/demo/src/data/lab/earth.ts';
import { brakeTurn, FLIGHTS, type Flock, flyMaker, isResting, launchMaker, pointMaker, startTurn } from '../../apps/demo/src/data/lab/flock.ts';
import { createStarPalette, KELVIN, SECRET, SECRET_STARS, starColorMaker, starMaker } from '../../apps/demo/src/data/lab/galaxy.ts';
import { FIRST_STRANGE, getHabit, homeMaker, KILOWATTS } from '../../apps/demo/src/data/lab/homes.ts';
import { LAND_COLUMNS, readLand } from '../../apps/demo/src/data/lab/land.ts';
import { breakLines, letterMaker } from '../../apps/demo/src/data/lab/letters.ts';
import { createRandom } from '../../apps/demo/src/data/lab/random.ts';
import { createRangeMask, findRow, RIDE_DOMAINS, wallRideMaker } from '../../apps/demo/src/data/lab/rides.ts';
import { createStarCounter, describeRule, kelvinCounter, type Rule, TRIANGLE } from '../../apps/demo/src/data/lab/rules.ts';
import { createSensors, SENSOR_KEYS, SENSOR_RANGE } from '../../apps/demo/src/data/lab/sensors.ts';
import { SWARM_GRID, swarmMaker } from '../../apps/demo/src/data/lab/swarm.ts';
import { CHUNK_ROWS, makeRows } from '../../apps/demo/src/data/rowMaker.ts';
import { placeBox } from '../../apps/demo/src/routes/lab/billion/starPicture.ts';

const isSorted = (values: ArrayLike<number>) => Array.from(values).every((value, row, all) => row === 0 || all[row - 1]! <= value);
const range = (values: ArrayLike<number>) => Array.from(values).reduce<[number, number]>(([low, high], value) => [Math.min(low, value), Math.max(high, value)], [Infinity, -Infinity]);

// Whether a lasso has all, some or no stars of a box, compared with points in a fine grid.
{
  const random = createRandom(4);
  const star = Array.from({ length: 24 }, (_, index) => ({ x: Math.cos(index / 24 * 2 * Math.PI) * (1 + 0.5 * random()), y: Math.sin(index / 24 * 2 * Math.PI) * (0.6 + 0.8 * random()) }));
  const isInside = (x: number, y: number) => star.reduce((inside, next, index) => {
    const last = star.at(index - 1)!;
    return (next.y > y) !== (last.y > y) && x < (last.x - next.x) * (y - next.y) / (last.y - next.y) + next.x ? !inside : inside;
  }, false);
  const seen = new Set<string>();
  for (let round = 0; round < 3000; round += 1) {
    const [left, bottom, size] = [random() * 4 - 2, random() * 4 - 2, random() ** 3 * 2];
    const place = placeBox(star, left, bottom, left + size, bottom + size);
    seen.add(place);
    if (place === 'edge') continue;
    for (let point = 0; point < 25; point += 1) {
      assert.equal(isInside(left + (point % 5) / 4 * size, bottom + Math.floor(point / 5) / 4 * size), place === 'inside');
    }
  }
  assert.equal(seen.size, 3);
}

// The galaxy comes sorted for the chart, with the logo hidden in it.
const stars = makeRows(starMaker, { rows: 60_000 });
assert.ok(isSorted(stars.x));
const hidden = stars.x.reduce((sum, x, row) => sum + Number(Math.hypot(x - SECRET.x, stars.y[row]! - SECRET.y) < SECRET.radius * 1.5), 0);
assert.ok(hidden >= SECRET_STARS * 0.9, `the logo has ${hidden} stars`);
assert.equal(new Set(KELVIN).size, KELVIN.length);
assert.ok(stars.kelvin.every((kelvin) => KELVIN.includes(kelvin)));
const { color } = makeRows(starColorMaker, { isDark: true, kelvin: stars.kelvin });
const palette = createStarPalette(true);
assert.ok(color.every((value, row) => value === palette[KELVIN.indexOf(stars.kelvin[row]!)]));
// More stars keep the first ones, also those of the logo.
{
  const list = ({ kelvin, size, x, y }: typeof stars) => Array.from(x, (value, row) => [value, y[row], size[row], kelvin[row]].join());
  const [few, many] = [4 * CHUNK_ROWS, 5 * CHUNK_ROWS + 99].map((rows) => list(makeRows(starMaker, { rows })));
  const found = new Set(many);
  assert.equal(many!.length, 5 * CHUNK_ROWS + 99);
  assert.ok(few!.every((star) => found.has(star)));
}

// The rows for the device test need no sorting, and there are exactly as many as asked for.
for (const count of [1000, 700_001]) {
  const light = Uint8Array.from(stars.kelvin, (kelvin) => KELVIN.indexOf(kelvin) >> 1);
  const swarm = makeRows(swarmMaker, { rows: count, seeds: { light, x: stars.x, y: stars.y } });
  assert.deepEqual([swarm.x.length, swarm.y.length, swarm.light.length], [count, count, count]);
  assert.ok(isSorted(swarm.x));
  // Two bytes hold the farthest star, and its place is right to a step of the grid.
  const { middle, steps } = SWARM_GRID;
  if (count > stars.x.length) {
    for (const [row, copy] of [[0, 0], [stars.x.length - 1, Math.floor((stars.x.length - 1) * count / stars.x.length)]] as const) {
      assert.ok(Math.abs(swarm.y[copy]! - (middle + steps * stars.y[row]!)) <= 1);
      assert.equal(swarm.light[copy], light[row]);
    }
    assert.ok(Math.abs(swarm.x.at(-1)! - (middle + steps * stars.x.at(-1)!)) <= 1 && Math.abs(swarm.x[0]! - (middle + steps * stars.x[0]!)) < steps);
  }
}

// All three looks of a rule agree about the stars that they change.
{
  const [cold, warm, hot] = [KELVIN[10]!, KELVIN[200]!, KELVIN[201]!];
  const kelvin = Uint16Array.of(cold, warm, hot);
  const evaluate = (rule: Rule) => {
    const view = createScatterClientDataView({ columns: { ids: ['a', 'b', 'c'], x: Float32Array.of(1, 2, 3), y: { y: Float32Array.of(1, 2, 3) } }, fields: { kelvin: { kind: 'numeric', values: kelvin } }, state: describeRule(rule) });
    const { activeSourceIndices, styles } = view.evaluate();
    return { colors: [...styles.color!.values], rows: [...activeSourceIndices], shapes: styles.shape && [...styles.shape.values] };
  };
  const glowing = evaluate({ above: warm, isDark: true, look: 'color' });
  assert.deepEqual([glowing.colors, glowing.rows], [[0x5a_60_78_70, 0x5a_60_78_70, 0xff_b0_20_ff], [0, 1, 2]]);
  assert.deepEqual(evaluate({ above: cold, isDark: true, look: 'alone' }).rows, [1, 2]);
  const triangles = evaluate({ above: warm, isDark: true, look: 'shape' });
  assert.deepEqual([triangles.colors, triangles.shapes], [[10, 200, 201].map((index) => palette[index]), [0, 0, TRIANGLE.shape]]);
}
{
  const { kelvin } = makeRows(starMaker, { rows: CHUNK_ROWS + 5000 });
  const countHotter = createStarCounter(makeRows(kelvinCounter, { kelvin }).counts);
  for (const above of [0, 5000, 9000, 20_000]) assert.equal(countHotter(above), kelvin.reduce((sum, value) => sum + Number(value > above), 0));
}

// Rides of one day, inside of what the charts show.
const rides = makeRows(wallRideMaker, { rows: 20_000 });
assert.ok(isSorted(rides.hour));
for (const column of Object.keys(RIDE_DOMAINS) as (keyof typeof RIDE_DOMAINS)[]) {
  const { max, min } = RIDE_DOMAINS[column];
  const inside = rides[column].reduce((sum, value) => sum + Number(value >= min && value <= max), 0);
  assert.ok(inside > 0.98 * rides[column].length, `${column}: ${inside} rides are inside`);
}
assert.deepEqual([findRow(Float32Array.of(1, 2, 2, 5), 2), findRow(Float32Array.of(1, 2), 9), findRow(Float32Array.of(1, 2), 0)], [1, 2, 0]);
for (const [start, end] of [[0, 0], [0, 100], [3, 4], [31, 33], [32, 64], [5, 99], [50, 40]] as const) {
  const mask = createRangeMask(100, start, end);
  const bits = Array.from({ length: 100 }, (_, row) => (mask[row >>> 5]! >>> (row & 31)) & 1);
  assert.deepEqual(bits, Array.from({ length: 100 }, (_, row) => Number(row >= start && row < end)), `${start} to ${end}`);
}

// Letters: two bars of ink. Points stay in them, from left to right, and touch both ends.
const cells = Uint32Array.from([4, 5, 34, 35].flatMap((column) => [2, 3, 4, 5, 6, 7].map((row) => column * 10 + row)));
const places = makeRows(letterMaker, { count: 4000, ink: { cells, height: 10 }, size: { height: 1, width: 4 } });
const clean = Array.from(places.x).filter((_, point) => Math.abs(places.y[point]!) <= 0.5);
const [left, right] = range(clean);
assert.ok(left > -2.4 && left < -1.9 && right > 1.9 && right < 2.4, `${left} to ${right}`);
assert.ok(clean.filter((x) => Math.abs(x) < 1.5).length < 0.01 * clean.length);
assert.deepEqual(breakLines('  one   two ', 1), ['one two']);
assert.deepEqual(breakLines('Millionen Punkte', 2), ['Millionen', 'Punkte']);
assert.deepEqual(breakLines('one', 3), ['one']);
assert.equal(breakLines('a bb ccc dddd eeeee', 3).length, 3);
assert.equal(breakLines('a bb ccc dddd eeeee', 3).join(' '), 'a bb ccc dddd eeeee');

// Every flight ends where the points belong.
const random = createRandom(1);
const from = { x: Float32Array.from({ length: 200 }, () => random()), y: Float32Array.from({ length: 200 }, () => random()) };
const to = { x: from.x.map((x) => 1 - x), y: from.y.map((y) => -y) };
const { color: pointColors, pace } = makeRows(pointMaker, { count: 200, stops: [[255, 0, 0], [0, 0, 255]] });
assert.equal(pointColors[0], 0xff00_00d7);
assert.ok(pointColors[199]! >>> 24 < 5);
for (const flight of FLIGHTS) {
  let flock: Flock = makeRows(launchMaker, { flight: null, from: null, seed: 1, to: from });
  assert.deepEqual([flock.x, flock.y], [from.x, from.y]);
  assert.ok(isResting(flock));
  if (flight !== 'swirl') flock = makeRows(launchMaker, { flight, from: flock, seed: 1, to });
  let turn = startTurn(flight);
  let steps = 0;
  let spare: Flock | undefined;
  do {
    assert.ok((steps += 3) < 1500, `${flight} never rests`);
    // Three steps at once, into the memory of the step before.
    [flock, spare] = [makeRows(flyMaker, { from: flock, pace, pointer: null, steps: 3, to, turn }, spare), flock];
    turn = brakeTurn(turn, 3);
  } while (!isResting(flock));
  assert.ok(flock.x.every((x, point) => Math.hypot(x - to.x[point]!, flock.y[point]! - to.y[point]!) < 0.05), flight);
  // The pointer pushes its neighbors away.
  const pointer = { x: to.x[0]! + 0.01, y: to.y[0]! };
  for (let step = 0; step < 60; step += 1) flock = makeRows(flyMaker, { from: flock, pace, pointer, steps: 1, to, turn: 0 });
  assert.ok(Math.hypot(flock.x[0]! - pointer.x, flock.y[0]! - pointer.y) > 0.03);
}

// Even the strongest quakes stay on the chart, for as long as it runs.
const long = createSensors(1000);
for (let batch = 0; batch < 10_000; batch += 1) for (const values of Object.values(long.read(100).values)) assert.ok(values.every((value) => value > SENSOR_RANGE.min && value < SENSOR_RANGE.max));
// Sensors go on where the last rows ended.
const sensors = createSensors(1000);
const first = sensors.read(1500);
const second = sensors.read(500);
assert.ok(isSorted([...first.time, ...second.time]));
assert.ok(Math.abs(second.time.at(-1)! - 2) < 0.01);
SENSOR_KEYS.forEach((key, index) => {
  const mean = second.values[key].reduce((sum, value) => sum + value, 0) / 500;
  assert.ok(Math.abs(mean - (4 - index)) < 0.5, `${key} swings around ${mean}`);
});

// Nine homes are strange, and they come last.
const homes = makeRows(homeMaker, { homes: 100, steps: 25 });
assert.deepEqual([homes.hour[0], homes.hour[24], homes.home[24], homes.home[25]], [0, 24, 0, 1]);
for (let home = 0; home < 100; home += 1) assert.equal(getHabit(home, 100) >= FIRST_STRANGE, home >= 91);
// All readings are on the chart, as nobody can move it further.
for (const [homes, steps] of [[10_000, 481], [50_000, 97]] as const) assert.ok(makeRows(homeMaker, { homes, steps }).power.every((power) => power > KILOWATTS.min && power < KILOWATTS.max));

// A third of a flat map is land. Berlin is, the middle of the Atlantic is not.
const land = readLand();
const isLand = (longitude: number, latitude: number) => land[Math.floor((90 - latitude) * 2) * LAND_COLUMNS + Math.floor((longitude + 180) * 2)] === 1;
assert.deepEqual([isLand(13.4, 52.5), isLand(-100, 40), isLand(134, -25), isLand(-35, 30), isLand(-150, 0)], [true, true, true, false, false]);

// Lights and routes share the rows of one table.
const earth = makeRows(earthMaker, { isDark: true, lights: 2000 });
assert.equal(earth.lightLatitude.filter((latitude) => !Number.isNaN(latitude)).length, 2000);
assert.ok(earth.longitude.every((longitude, row) => Number.isNaN(earth.lightLatitude[row]!) !== Number.isNaN(earth.routeLatitude[row]!) && Math.abs(longitude) <= 540));
// Halfway from the equator at 0 degrees to the one at 90 degrees.
const out = new Float64Array(3);
travel({ angle: Math.PI / 2, from: [1, 0, 0], to: [0, 1, 0] }, 0.5, out);
assert.ok(Math.abs(out[0]! - 45) < 1e-9 && Math.abs(out[1]!) < 1e-9 && out[2]! > 0);
