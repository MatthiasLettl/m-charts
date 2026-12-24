import {
  calculateScatterDomain, createDefaultHistogramAxes, createDefaultHistogramBindings, createDefaultScatterAxes,
  createDefaultScatterBindings, createDefaultScatterViewport, createDefaultTableBindings, createHistogramClientDataView,
  createHistogramPlot, createPlotLink, createScatterClientDataView, createScatterPlot, createTableClientDataView,
  createTableColumns, createTablePlot,
} from '@matthiaslettl/m-charts';

// 200,000 taxi rides. Row 5 is the same ride in all three charts.
const count = 200_000;
const ids = Array.from({ length: count }, (_, row) => `ride-${row}`);
const distance = new Float32Array(count);
const fare = new Float32Array(count);
const hour = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  hour[row] = (15 + (Math.random() + Math.random() + Math.random() - 1.5) * 10 + 24) % 24;
  distance[row] = -8 * Math.log(1 - Math.random());
  fare[row] = 3 + distance[row]! * (hour[row]! < 6 ? 3 : 2) + Math.random() * 6;
}

const points = { ids, x: distance, xKey: 'distance', y: { fare, hour } };
const scatterSpec = { xLabel: 'Distance in km', plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }] };
const dataDomain = calculateScatterDomain(points, scatterSpec);
const scatter = await createScatterPlot(document.querySelector<HTMLElement>('#scatter')!, {
  clientView: { view: createScatterClientDataView({ columns: points }) }, columns: points, spec: scatterSpec, dataDomain,
  viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
scatter.use(createDefaultScatterBindings());
scatter.use(createDefaultScatterAxes());

const parameters = [{ key: 'hour', kind: 'numeric' as const, label: 'Hour', domain: { min: 0, max: 24 } }];
const bars = { ids, parameters, valuesByParameter: { hour } };
const histogram = await createHistogramPlot(document.querySelector<HTMLElement>('#histogram')!, {
  clientView: { view: createHistogramClientDataView({ columns: bars }) }, columns: bars,
  spec: { mode: 'histogram', parameters, subplots: [{ id: 'hour', label: 'Hour', parameterKey: 'hour' }] },
  binSizes: [{ binSize: 1, mode: 'continuous', parameterKey: 'hour', subplotId: 'hour' }],
});
histogram.use(createDefaultHistogramBindings());
histogram.use(createDefaultHistogramAxes());

const rows = createTableColumns(points);
const table = await createTablePlot(document.querySelector<HTMLElement>('#table')!, {
  clientView: { view: createTableClientDataView({ columns: rows }) }, columns: rows,
});
table.use(createDefaultTableBindings());

const link = createPlotLink({ rowCount: count });
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.connect('table', table);
const showCount = () => {
  document.querySelector('#count')!.textContent = `${link.getCount().toLocaleString('en')} of ${count.toLocaleString('en')} rides`;
};
link.on('change', showCount);
document.querySelector('#clear')!.addEventListener('click', () => link.clear());
showCount();
