import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot,
} from '@matthiaslettl/m-charts';

const count = 100_000;
const x = new Float32Array(count);
const y = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  const angle = row / 900;
  x[row] = Math.cos(angle) * angle + Math.random() * 8;
  y[row] = Math.sin(angle) * angle + Math.random() * 8;
}
const columns = { ids: Array.from({ length: count }, (_, row) => `${row}`), x, y: { y } };
const spec = { xLabel: 'X', plots: [{ id: 'y', label: 'Y', yKey: 'y' }] };
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterAxes());
plot.use(createDefaultScatterBindings({
  gestures: {
    // Like a map: drag to move, turn the wheel to zoom.
    drag: 'pan',
    'touch-drag': 'pan',
    wheel: { action: 'zoom', axisMode: 'xy' },
    'shift+drag': 'zoom',
    'double-click': 'event',
  },
}));
plot.on('gesture', ({ gesture }) => {
  if (gesture === 'double-click') plot.commands.setViewport(createDefaultScatterViewport(dataDomain));
});
