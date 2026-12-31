import { createDefaultTableBindings, createTablePlot, TABLE_CELL_GESTURES } from '@matthiaslettl/m-charts';

// A million taxi rides. Click a header to sort, and turn the wheel with Ctrl to zoom out.
const count = 1_000_000;
const zones = ['Airport', 'Harbor', 'Midtown', 'Old Town', 'University'];
const zone = new Uint8Array(count);
const distance = new Float32Array(count);
const fare = new Float32Array(count);
const profit = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  zone[row] = Math.floor(Math.random() * zones.length);
  distance[row] = -6 * Math.log(1 - Math.random()) + (zone[row] === 0 ? 12 : 0);
  fare[row] = 3 + distance[row]! * 2.2 + Math.random() * 5;
  profit[row] = fare[row]! * (Math.random() - 0.3);
}

const plot = await createTablePlot(document.querySelector<HTMLElement>('#chart')!, {
  checkboxes: true,
  columns: {
    // The names of the codes.
    axisByColumn: {
      zone: {
        kind: 'categorical', columnKey: 'zone', parameterName: 'zone', title: 'Zone', domain: { min: 0, max: zones.length - 1 },
        categories: zones.map((label, encoded) => ({ encoded, label, value: label })),
      },
    },
    values: { zone, distance, fare, profit },
  },
  spec: {
    columns: [
      { key: 'zone', label: 'Zone', pinned: true, width: 130 },
      { key: 'distance', label: 'Distance', unit: 'km', width: 120 },
      { key: 'fare', label: 'Fare', unit: '$', bar: true, width: 160 },
      {
        key: 'profit', label: 'Profit', unit: '$', bar: true, width: 160,
        cellStyle: (value) => (Number(value) < 0 ? { color: '#e11d48' } : undefined),
      },
    ],
  },
});
plot.use(createDefaultTableBindings({ preset: 'tables', gestures: TABLE_CELL_GESTURES }));
