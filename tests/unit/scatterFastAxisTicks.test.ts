import assert from 'node:assert/strict';

import {
  createFastScatterDatetimeTickContext,
  createFastScatterAxisTicks,
  encodeFastScatterSchemaRows,
  formatFastScatterAxisValue,
  type FastScatterDatasetSchema,
} from '../../packages/m-charts/src/m-scatter/core/index.ts';

const schema: FastScatterDatasetSchema = {
  columns: [
    { axisType: 'datetime-ns', key: 'time', parameterName: 'Time' },
    {
      axisType: 'categorical',
      categories: [
        { label: 'Warmup', value: 'warmup' },
        { label: 'Steady', value: 'steady' },
      ],
      key: 'stage',
    },
    {
      axisType: 'boolean',
      categories: [
        { label: 'No', value: false },
        { label: 'Yes', value: true },
      ],
      key: 'flag',
    },
    { axisType: 'numeric', key: 'value', unit: 'ms' },
  ],
  plots: [
    { id: 'stage', y: { column: 'stage' } },
    { id: 'flag', y: { column: 'flag' } },
    { id: 'value', y: { column: 'value' } },
  ],
  version: 1,
  x: { column: 'time' },
};

const encoded = encodeFastScatterSchemaRows(
  [
    {
      flag: false,
      stage: 'warmup',
      time: '1717200000000000000',
      value: 0,
    },
    {
      flag: true,
      stage: 'steady',
      time: '1717200000500000000',
      value: 50,
    },
    {
      flag: true,
      stage: 'cooldown',
      time: '1717200001000000123',
      value: 100,
    },
  ],
  schema,
);

const numericTicks = createFastScatterAxisTicks(encoded.columns.axisByColumn.value, {
  count: 3,
  range: { max: 100, min: 0 },
});
assert.deepEqual(numericTicks, [
  { label: '0.00 ms', value: 0 },
  { label: '50.0 ms', value: 50 },
  { label: '100.0 ms', value: 100 },
]);
assert.equal(formatFastScatterAxisValue(encoded.columns.axisByColumn.value, 12.345), '12.3 ms');
const scaledNumericAxis = {
  ...encoded.columns.axisByColumn.value!,
  encodedScale: 0.0025,
};
assert.equal(formatFastScatterAxisValue(scaledNumericAxis, 400), '1.00 ms');

const categoricalTicks = createFastScatterAxisTicks(encoded.columns.axisByColumn.stage, {
  range: { max: 2, min: 0 },
});
assert.deepEqual(categoricalTicks, [
  { label: 'Warmup', value: 0 },
  { label: 'Steady', value: 1 },
  { label: 'cooldown', value: 2 },
]);
assert.equal(formatFastScatterAxisValue(encoded.columns.axisByColumn.stage, 1), 'Steady');

const booleanTicks = createFastScatterAxisTicks(encoded.columns.axisByColumn.flag, {
  range: { max: 1, min: 0 },
});
assert.deepEqual(booleanTicks, [
  { label: 'false', value: 0 },
  { label: 'true', value: 1 },
]);
assert.equal(formatFastScatterAxisValue(encoded.columns.axisByColumn.flag, 0), 'false');
assert.equal(formatFastScatterAxisValue(encoded.columns.axisByColumn.flag, 1), 'true');

const datetimeTicks = createFastScatterAxisTicks(encoded.columns.axisByColumn.time, {
  count: 3,
  range: { max: 500, min: 0 },
});
const scaledDatetimeAxis = {
  ...encoded.columns.axisByColumn.time!,
  encodedScaleMs: 250,
};
assert.equal(
  formatFastScatterAxisValue(scaledDatetimeAxis, 2),
  formatFastScatterAxisValue(encoded.columns.axisByColumn.time, 500),
);
assert.deepEqual(
  datetimeTicks.map((tick) => tick.label),
  ['00:00:00', '00:00:00.25', '00:00:00.5'],
);

const multiDayDatetimeTicks = createFastScatterAxisTicks(encoded.columns.axisByColumn.time, {
  count: 3,
  range: { max: 172_800_000, min: 0 },
});
assert.deepEqual(
  multiDayDatetimeTicks.map((tick) => tick.label),
  ['2024-06-01', '2024-06-02', '2024-06-03'],
);
assert.deepEqual(
  createFastScatterDatetimeTickContext(encoded.columns.axisByColumn.time, {
    count: 3,
    range: { max: 172_800_000, min: 0 },
  }),
  {},
);

const sameDayMultiHourDatetimeTicks = createFastScatterAxisTicks(
  encoded.columns.axisByColumn.time,
  {
    count: 3,
    range: { max: 10_800_000, min: 0 },
  },
);
assert.deepEqual(
  sameDayMultiHourDatetimeTicks.map((tick) => tick.label),
  ['00:00', '01:30', '03:00'],
);
assert.deepEqual(
  createFastScatterDatetimeTickContext(encoded.columns.axisByColumn.time, {
    count: 3,
    range: { max: 10_800_000, min: 0 },
  }),
  { sharedDateLabel: '2024-06-01 UTC' },
);

const minuteLevelDatetimeTicks = createFastScatterAxisTicks(
  encoded.columns.axisByColumn.time,
  {
    count: 3,
    range: { max: 120_000, min: 0 },
  },
);
assert.deepEqual(
  minuteLevelDatetimeTicks.map((tick) => tick.label),
  ['00:00:00', '00:01:00', '00:02:00'],
);

const secondLevelDatetimeTicks = createFastScatterAxisTicks(
  encoded.columns.axisByColumn.time,
  {
    count: 3,
    range: { max: 2000, min: 0 },
  },
);
assert.deepEqual(
  secondLevelDatetimeTicks.map((tick) => tick.label),
  ['00:00:00', '00:00:01', '00:00:02'],
);

const subSecondDatetimeTicks = createFastScatterAxisTicks(
  encoded.columns.axisByColumn.time,
  {
    count: 3,
    range: { max: 500, min: 0 },
  },
);
assert.deepEqual(
  subSecondDatetimeTicks.map((tick) => tick.label),
  [
    '00:00:00',
    '00:00:00.25',
    '00:00:00.5',
  ],
);
assert.equal(
  formatFastScatterAxisValue(encoded.columns.axisByColumn.time, 1000.000123),
  '2024-06-01T00:00:01.000000123 UTC',
);

// Short multi-day spans add the time of day until every label differs.
const timeAxis = encoded.columns.axisByColumn.time;
const labelsFor = (max: number, count = 5) =>
  createFastScatterAxisTicks(timeAxis, { count, range: { max, min: 0 } }).map((tick) => tick.label);
const dayAndHalf = labelsFor(129_600_000);
assert.deepEqual(dayAndHalf, ['06-01 00:00', '06-01 09:00', '06-01 18:00', '06-02 03:00', '06-02 12:00']);
const threeDays = labelsFor(259_200_000);
assert.deepEqual(threeDays, ['06-01 00:00', '06-01 18:00', '06-02 12:00', '06-03 06:00', '06-04 00:00']);
// Whole-day steps keep the plain date.
assert.deepEqual(labelsFor(345_600_000), ['2024-06-01', '2024-06-02', '2024-06-03', '2024-06-04', '2024-06-05']);
// A span of just over one day keeps the date next to each time.
assert.deepEqual(labelsFor(86_400_000 + 4_000, 5), [
  '06-01 00:00', '06-01 06:00', '06-01 12:00', '06-01 18:00', '06-02 00:00',
]);
assert.deepEqual(labelsFor(90_000, 7), ['00:00:00', '00:00:15', '00:00:30', '00:00:45', '00:01:00', '00:01:15', '00:01:30']);
for (const max of [90_000_000, 129_600_000, 200_000_000, 259_200_000, 3_000_000, 61_000, 1500]) {
  for (const count of [3, 5, 7, 9]) {
    const labels = labelsFor(max, count);
    assert.equal(new Set(labels).size, labels.length, `Distinct labels for ${max} ms / ${count}: ${labels.join(' | ')}`);
  }
}
// The shared-date title only appears when every tick has the same date.
assert.deepEqual(createFastScatterDatetimeTickContext(timeAxis, { count: 5, range: { max: 129_600_000, min: 0 } }), {});

// Scaled numeric axes keep encoded tick positions but label decoded values.
const scaledTicks = createFastScatterAxisTicks(
  { kind: 'numeric', encodedScale: 0.0025, encodedOffset: 10, unit: 'a.u.' },
  { count: 3, range: { min: 0, max: 20_000 } },
);
assert.deepEqual(scaledTicks.map((tick) => tick.value), [0, 10_000, 20_000]);
assert.deepEqual(scaledTicks.map((tick) => tick.label), [
  formatFastScatterAxisValue({ kind: 'numeric', encodedScale: 0.0025, encodedOffset: 10, unit: 'a.u.' }, 0),
  formatFastScatterAxisValue({ kind: 'numeric', encodedScale: 0.0025, encodedOffset: 10, unit: 'a.u.' }, 10_000),
  formatFastScatterAxisValue({ kind: 'numeric', encodedScale: 0.0025, encodedOffset: 10, unit: 'a.u.' }, 20_000),
]);
assert.match(scaledTicks[2]!.label, /^60/);

// A narrow zoom adds digits instead of repeating a label.
assert.deepEqual(
  createFastScatterAxisTicks({ kind: 'numeric' }, { count: 5, range: { min: 1000, max: 1000.4 } }).map((tick) => tick.label),
  ['1000.0', '1000.1', '1000.2', '1000.3', '1000.4'],
);

// A near-constant range keeps short labels instead of long, still repeated ones.
assert.deepEqual(
  createFastScatterAxisTicks({ kind: 'numeric' }, { count: 4, range: { min: 50 - 1e-9, max: 50 + 1e-9 } }).map((tick) => tick.label),
  ['50.0', '50.0', '50.0', '50.0'],
);

console.log('scatter-fast axis tick tests passed');
