import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot, FAST_SCATTER_SHAPE_CODES,
} from '@matthiaslettl/m-charts';

// Two measurements of 200,000 parts. Parts that failed stand out.
const count = 200_000;
const time = new Float64Array(count);
const pressure = new Float32Array(count);
const temperature = new Float32Array(count);
const color = new Uint8Array(count * 4);
const size = new Float32Array(count).fill(3);
const shape = new Uint8Array(count);
for (let row = 0; row < count; row += 1) {
  time[row] = row / 1000;
  pressure[row] = 5 + Math.sin(row / 9000) + (Math.random() + Math.random() - 1) * 1.5;
  temperature[row] = 60 + 8 * Math.cos(row / 15000) + (Math.random() + Math.random() - 1) * 9;
  const hasFailed = pressure[row]! > 6.9 && Math.random() < 0.4;
  color.set(hasFailed ? [225, 29, 72, 255] : [59, 130, 246, 120], row * 4);
  if (hasFailed) {
    size[row] = 7;
    shape[row] = FAST_SCATTER_SHAPE_CODES.triangle;
  }
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `part-${row}`), x: time, y: { pressure, temperature },
  color, colorFormat: 'rgba8' as const, size, shape,
};
const spec = {
  xLabel: 'Time in hours',
  plots: [
    { id: 'pressure', label: 'Pressure in bar', yKey: 'pressure' },
    { id: 'temperature', label: 'Temperature in °C', yKey: 'temperature' },
  ],
};
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes());
