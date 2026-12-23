import assert from 'node:assert/strict';

import { suitsLines, type TableColumn } from '../../apps/demo/src/data/explorerTable.ts';
import { createTaxiRides, TAXI_CHARTS } from '../../apps/demo/src/data/taxiRides.ts';
import { createTurbineGenerator, createTurbineTable, FLEET_SIZE, TURBINE_CHARTS } from '../../apps/demo/src/data/windTurbines.ts';

// One turbine: in order of time, with a day without data and three single peaks that nothing else reaches.
{
  const rows = 60_000;
  const next = createTurbineGenerator({ rows, turbines: 1 });
  const { series, time, y } = next(rows);
  assert.equal(series, undefined);
  assert.equal(time.length, rows);
  assert.ok(time.every((value, row) => row === 0 || value >= time[row - 1]!));
  const peaks = [...y.gearbox!.keys()].filter((row) => y.gearbox![row]! > 105);
  assert.equal(peaks.length, 3);
  assert.ok(peaks.every((row) => y.gearbox![row - 1]! < 90 && y.gearbox![row + 1]! < 90));
}

// Batches of a stream hold the same rows as one table.
{
  const options = { rows: 5000, turbines: FLEET_SIZE };
  const whole = createTurbineGenerator(options)(5000);
  const next = createTurbineGenerator(options);
  const [first, second] = [next(1230), next(3770)];
  assert.deepEqual([...first.time, ...second.time], [...whole.time]);
  assert.deepEqual([...first.y.power!, ...second.y.power!], [...whole.y.power!]);
  assert.deepEqual([...first.series!, ...second.series!], [...whole.series!]);
  assert.equal(new Set(whole.series).size, FLEET_SIZE);
}

// The explorer starts with lines where they say more than points.
{
  const pick = ({ columns }: { columns: readonly TableColumn[] }, { color, x, y }: { color: string | null; x: string; y: string }) => {
    const get = (key: string | null) => columns.find((column) => column.key === key);
    const category = get(color);
    return [get(x)!, get(y)!, category?.kind === 'category' ? category : null] as const;
  };
  const [time, power, turbine] = pick(createTurbineTable(9000), TURBINE_CHARTS);
  assert.equal(suitsLines(time, power, turbine), true);
  assert.equal(suitsLines(power, time, turbine), false);
  assert.equal(suitsLines(...pick(createTaxiRides(2000), TAXI_CHARTS)), false);
  // Neither rows in any order nor values that jump around.
  const shuffled = { ...time, values: Float64Array.from(time.values).reverse() };
  assert.equal(suitsLines(shuffled, power, turbine), false);
  const noise = { ...power, values: Float32Array.from(power.values, (_, row) => (row * 7919) % 100) };
  assert.equal(suitsLines(time, noise, null), false);
}

console.log('Wind turbine tests passed');
