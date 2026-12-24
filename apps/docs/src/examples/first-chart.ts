import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot,
} from '@matthiaslettl/m-charts';

// A million taxi rides: how far they went and what they cost.
const count = 1_000_000;
const ids = Array.from({ length: count }, (_, row) => `ride-${row}`);
const distance = new Float32Array(count);
const fare = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  distance[row] = -8 * Math.log(1 - Math.random());
  fare[row] = 3 + distance[row]! * (1.8 + Math.random()) + Math.random() * 6;
}

const host = document.querySelector<HTMLElement>('#chart')!;
const columns = { ids, x: distance, y: { fare } };
const spec = { xLabel: 'Distance in km', plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }] };
const dataDomain = calculateScatterDomain(columns, spec);

const plot = await createScatterPlot(host, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes());
