import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
} from '@matthiaslettl/m-charts';

// Half a million measurements of two sensors. One sensor was off for a while.
const count = 500_000;
const start = Date.UTC(2026, 0, 1);
const time = new Float64Array(count);
const indoor = new Float32Array(count);
const outdoor = new Float32Array(count);
let drift = 0;
for (let row = 0; row < count; row += 1) {
  time[row] = start + row * 60_000;
  drift = drift * 0.9995 + (Math.random() - 0.5) * 0.1;
  indoor[row] = 21 + Math.sin(row / 230) + (Math.random() - 0.5) * 0.4;
  outdoor[row] = row > 180_000 && row < 230_000 ? NaN : 9 - 9 * Math.cos(row / 80_000) + 4 * Math.sin(row / 230) + drift * 3;
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `minute-${row}`), x: time, y: { indoor, outdoor },
};
const spec = {
  xLabel: 'Days since 1 January',
  plots: [{
    id: 'temperature', label: 'Temperature in °C',
    lines: [{ label: 'Indoor', yKey: 'indoor' }, { label: 'Outdoor', yKey: 'outdoor' }],
  }],
};
const dataDomain = calculateLineDomain(columns, spec);
const plot = await createLinePlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultLineViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes({
  formatTick: ({ axis, value, label }) => axis === 'x' ? String(Math.round((value - start) / 86_400_000)) : label,
}));
