import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterClientDataView, createScatterPlot,
} from '@matthiaslettl/m-charts';

const count = 500_000;
const distance = new Float32Array(count);
const fare = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  distance[row] = -8 * Math.log(1 - Math.random());
  fare[row] = 3 + distance[row]! * (1.6 + Math.random() * 1.6) + Math.random() * 6;
}
const columns = {
  ids: Array.from({ length: count }, (_, row) => `ride-${row}`), x: distance, xKey: 'distance', y: { fare },
};
const view = createScatterClientDataView({ columns });

// A field that is not in the data: the price per kilometer. Points take their color from it.
view.addTransformation({
  id: 'per-km', op: 'calculate', output: 'perKm',
  expression: { op: 'divide', left: { op: 'field', field: 'fare' }, right: { op: 'field', field: 'distance' } },
});
view.addStyle({
  id: 'price', channels: { color: { op: 'continuous', field: 'perKm', domain: [1.5, 5], range: ['#3b82f6', '#e11d48'] } },
});

const spec = { xLabel: 'Distance in km', plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }] };
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  clientView: { view }, columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain),
  mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes());

const setLimit = (value: number) => {
  document.querySelector('#value')!.textContent = String(value);
  if (view.getFilters().length) view.removeFilter('limit');
  view.addFilter({ id: 'limit', predicate: { op: 'lte', field: 'fare', value } });
};
document.querySelector<HTMLInputElement>('#limit')!.addEventListener('input', (event) => {
  setLimit(Number((event.target as HTMLInputElement).value));
});
