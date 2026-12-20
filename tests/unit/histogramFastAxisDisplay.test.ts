import assert from 'node:assert/strict';

import {
  createHistogramAxisTicks,
  formatHistogramAxisValue,
  formatHistogramBinLabel,
  formatHistogramBinRange,
  type HistogramParameterSpec,
} from '../../packages/m-charts/src/m-histogram/core/index.ts';

const numericParameter: HistogramParameterSpec = {
  key: 'temperature',
  kind: 'numeric',
  label: 'Temperature',
  unit: 'C',
};

const booleanParameter: HistogramParameterSpec = {
  categories: [
    { encoded: 0, label: 'Off', value: false },
    { encoded: 1, label: 'On', value: true },
  ],
  key: 'active',
  kind: 'boolean',
  label: 'Active',
};

const datetimeParameter: HistogramParameterSpec = {
  datetimeOriginNs: '1710000000000000000',
  key: 'timestamp',
  kind: 'datetime-ns',
  label: 'Timestamp',
};

assert.deepEqual(
  createHistogramAxisTicks(booleanParameter, { max: 1.5, min: -0.5 }),
  [
    { label: 'false', value: 0 },
    { label: 'true', value: 1 },
  ],
);

// Datetime tick labels never repeat: they gain precision when the span's
// default precision would repeat a value.
{
  const DAY_MS = 86_400_000;
  // 2024-06-01T00:00:00Z, so labels are easy to read.
  const dayParameter: HistogramParameterSpec = { ...datetimeParameter, datetimeOriginNs: '1717200000000000000' };
  const labels = (min: number, max: number, count = 5) =>
    createHistogramAxisTicks(dayParameter, { max, min }, count).map((tick) => tick.label);
  const assertDistinct = (values: readonly string[]) =>
    assert.equal(new Set(values).size, values.length, values.join(' | '));

  // The demo's timestamp span: about 2.5 days, so dates alone repeat.
  assert.deepEqual(labels(0, 2 * DAY_MS), ['06-01 00:00', '06-01 12:00', '06-02 00:00', '06-02 12:00', '06-03 00:00']);
  // Whole-day steps keep the plain date.
  assert.deepEqual(labels(0, 4 * DAY_MS), ['2024-06-01', '2024-06-02', '2024-06-03', '2024-06-04', '2024-06-05']);
  // Hours keep minutes; sub-second spans gain fractions.
  assert.deepEqual(labels(0, 4 * 3_600_000), ['00:00', '01:00', '02:00', '03:00', '04:00']);
  assert.deepEqual(labels(0, 2), ['00:00:00', '00:00:00.0005', '00:00:00.001', '00:00:00.0015', '00:00:00.002']);
  assert.deepEqual(labels(0, 2_000), ['00:00:00', '00:00:00.5', '00:00:01', '00:00:01.5', '00:00:02']);
  for (const count of [2, 3, 4, 5, 6, 9]) {
    for (const span of [1.2 * DAY_MS, 1.5 * DAY_MS, 3 * DAY_MS, 40 * DAY_MS, 7_200_000, 90_000, 1_500, 3, 0.004]) {
      assertDistinct(labels(DAY_MS / 3, DAY_MS / 3 + span, count));
    }
  }
}

assert.equal(formatHistogramAxisValue(numericParameter, 12.5), '12.5 C');
assert.equal(formatHistogramAxisValue(booleanParameter, 0), 'false');
assert.match(
  formatHistogramAxisValue(datetimeParameter, 0),
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
);

assert.equal(
  formatHistogramBinLabel(booleanParameter, {
    category: { encoded: 1, label: 'On', value: true },
    center: 1,
    index: 1,
    max: 1.5,
    min: 0.5,
    parameterKey: 'active',
    subplotId: 'active',
  }),
  'true',
);

assert.equal(
  formatHistogramBinRange(numericParameter, {
    center: 2,
    index: 0,
    max: 4,
    min: 0,
    parameterKey: 'temperature',
    subplotId: 'temperature',
  }),
  '0.00 C to 4.00 C',
);

// A narrow zoom adds digits instead of repeating a label.
const narrowLabels = createHistogramAxisTicks(
  { domain: { max: 2000, min: 0 }, key: 'n', kind: 'numeric', label: 'N' },
  { max: 1000.4, min: 1000 },
  5,
).map((tick) => tick.label);
assert.deepEqual(narrowLabels, ['1000.0', '1000.1', '1000.2', '1000.3', '1000.4']);

assert.deepEqual(
  createHistogramAxisTicks(
    { domain: { max: 100, min: 0 }, key: 'n', kind: 'numeric', label: 'N' },
    { max: 50 + 1e-9, min: 50 - 1e-9 },
    4,
  ).map((tick) => tick.label),
  ['50.0', '50.0', '50.0', '50.0'],
);

console.log('histogram-fast axis display tests passed');
