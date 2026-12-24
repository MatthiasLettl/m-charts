import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
} from '@matthiaslettl/m-charts';
import { drawOverlays } from './parts/drawOverlays.ts';

// A day of temperatures, one value per second, from midnight to midnight.
const count = 86_401;
const start = Date.UTC(2026, 5, 1);
const time = Float64Array.from({ length: count }, (_, row) => start + row * 1000);
let noise = 0;
const temperature = Float32Array.from({ length: count }, (_, row) => {
  noise = noise * 0.999 + (Math.random() - 0.5) * 0.06;
  return 18 + 6 * Math.sin(((row / count) * 24 - 9) / 24 * 2 * Math.PI) + noise;
});
const columns = { ids: Array.from({ length: count }, (_, row) => `${row}`), x: time, y: { temperature } };
const spec = { xLabel: 'Time', plots: [{ id: 'temperature', label: 'Temperature', yKey: 'temperature' }] };
const dataDomain = calculateLineDomain(columns, spec);
const plot = await createLinePlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultLineViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultLineBindings({
  gestures: { move: 'inspect' }, referenceLineGestures: { drag: { button: 0 } },
}));

// Clock times on the axis. Values come in milliseconds, like the column.
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
plot.use(createDefaultLineAxes({
  formatTick: ({ axis, label, value }) => axis === 'x' ? clock.format(value) : `${label} °C`,
}));

// A line that people can move.
plot.commands.setReferenceLines([
  { id: 'noon', axis: 'x', value: start + 12 * 3_600_000, label: 'Noon', draggable: true },
]);
plot.on('referencelinechange', ({ value }) => {
  document.querySelector('#line')!.textContent = clock.format(value);
});

// The box while dragging, the line, and a tooltip are drawn by the app.
drawOverlays(plot);
const tooltip = document.createElement('div');
tooltip.className = 'tooltip';
tooltip.hidden = true;
plot.overlayElement.append(tooltip);
plot.on('hoverchange', (hover) => {
  tooltip.hidden = !hover;
  if (!hover) return;
  tooltip.textContent = `${clock.format(hover.point.x)}: ${hover.point.y.toFixed(1)} °C`;
  const { canvasX, canvasY } = hover.canvasPoint;
  // On the right half, the tooltip goes to the left of the pointer.
  const isRight = canvasX > plot.overlayElement.clientWidth / 2;
  tooltip.style.translate = `${isRight ? `calc(${canvasX - 16}px - 100%)` : `${canvasX}px`} ${canvasY}px`;
});
