import { createDefaultHistogramAxes, createDefaultHistogramBindings, createHistogramPlot } from '@matthiaslettl/m-charts';

// Response times of a million requests, and the server that answered.
const count = 1_000_000;
const servers = ['Berlin', 'Dublin', 'Oslo'];
const duration = new Float32Array(count);
const server = new Uint8Array(count);
for (let row = 0; row < count; row += 1) {
  server[row] = Math.random() < 0.5 ? 0 : Math.random() < 0.6 ? 1 : 2;
  duration[row] = 40 + server[row]! * 25 + (Math.random() + Math.random() + Math.random()) * 30 - 30 * Math.log(1 - Math.random());
}

const parameters = [
  { key: 'duration', kind: 'numeric' as const, label: 'Duration', unit: 'ms' },
  {
    key: 'server', kind: 'categorical' as const, label: 'Server',
    categories: servers.map((label, encoded) => ({ encoded, label, value: label })),
  },
];
const plot = await createHistogramPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns: {
    ids: Array.from({ length: count }, (_, row) => `request-${row}`), parameters, valuesByParameter: { duration, server },
  },
  spec: {
    mode: 'histogram', parameters,
    subplots: [
      { id: 'duration', label: 'Duration', parameterKey: 'duration' },
      { id: 'server', label: 'Server', parameterKey: 'server' },
    ],
  },
  binSizes: [{ binSize: 5, mode: 'continuous', parameterKey: 'duration', subplotId: 'duration' }],
});
plot.use(createDefaultHistogramBindings());
plot.use(createDefaultHistogramAxes());
