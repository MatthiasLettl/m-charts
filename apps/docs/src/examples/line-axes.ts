import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createLinePlot,
  type LinePlotSpec,
} from '@matthiaslettl/m-charts';

// One day at a wind turbine. It stopped for two hours in the afternoon.
const wind = Float32Array.of(5, 6, 8, 7, 5, 4, 6, 7, 9, 10, 11, 12, 14, 13, 14, 15, 13, 12, 10, 9, 8, 9, 7, 6, 4);
const power = wind.map((speed, hour) => hour === 14 || hour === 15 ? 0 : Math.min(3000, speed ** 3 * 2));
const columns = {
  ids: Array.from(wind, (_, hour) => String(hour)),
  x: Float32Array.from(wind, (_, hour) => hour),
  y: { power, wind },
};
const spec: LinePlotSpec = {
  xLabel: 'Hour',
  plots: [{
    id: 'turbine', label: 'Power (kW)',
    yAxes: [{ id: 'power' }, { id: 'wind', label: 'Wind (m/s)', side: 'right' }],
    lines: [{ yKey: 'power', width: 2 }, { yKey: 'wind', yAxisId: 'wind', dash: 'dashed', width: 2 }],
  }],
};

const viewport = {
  x: { min: 0, max: 24 },
  yByPlot: { turbine: { min: 0, max: 3200 } },
  yByAxis: { turbine: { wind: { min: 0, max: 16 } } },
};
const plot = await createLinePlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, viewport, dataDomain: calculateLineDomain(columns, spec),
  navigatorCssPx: 0, mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes({
  formatTick: ({ axis, label, value }) => {
    if (!Number.isInteger(value)) return label;
    return axis === 'x' ? `${value}:00` : String(value);
  },
}));

const count = document.querySelector<HTMLOutputElement>('#count')!;
plot.on('selectionchange', ({ selectedCount, sourceIndicesByYAxis: hits }) => {
  const rows = selectedCount === 1 ? '1 row' : `${selectedCount} rows`;
  count.value = `${rows} · ${hits?.power?.length ?? 0} power · ${hits?.wind?.length ?? 0} wind`;
});
