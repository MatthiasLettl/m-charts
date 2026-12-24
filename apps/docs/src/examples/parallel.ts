import {
  createDefaultParallelAxes, createDefaultParallelBindings, createParallelDomBrushHitTest, createParallelPlot,
  createParallelPlotBuffers,
} from '@matthiaslettl/m-charts';

// 50,000 batteries. Capacity depends on temperature, and the maker on both.
const count = 50_000;
const makers = ['Alpha', 'Beta', 'Gamma'];
const temperature = new Float32Array(count);
const current = new Float32Array(count);
const capacity = new Float32Array(count);
const cycles = new Float32Array(count);
const maker = Array.from({ length: count }, (_, row) => {
  temperature[row] = 5 + Math.random() * 40;
  current[row] = 1 + Math.random() * 4;
  const code = Math.floor(Math.random() * makers.length);
  capacity[row] = 95 - Math.abs(temperature[row]! - 24) * 0.7 - current[row]! * 2 - code * 4 + Math.random() * 6;
  cycles[row] = capacity[row]! * 14 + Math.random() * 250;
  return makers[code]!;
});

const buffers = createParallelPlotBuffers({
  ids: Array.from({ length: count }, (_, row) => `battery-${row}`),
  axisOrder: ['maker', 'temperature', 'current', 'capacity', 'cycles'],
  axes: [
    { key: 'maker', kind: 'categorical', label: 'Maker' },
    { key: 'temperature', kind: 'numeric', label: 'Temperature', unit: '°C' },
    { key: 'current', kind: 'numeric', label: 'Current', unit: 'A' },
    { key: 'capacity', kind: 'numeric', label: 'Capacity', unit: '%' },
    { key: 'cycles', kind: 'numeric', label: 'Cycles' },
  ],
  valuesByAxis: { maker, temperature, current, capacity, cycles },
});
const plot = await createParallelPlot(document.querySelector<HTMLElement>('#chart')!, { buffers, lineOpacityScale: 0.5 });
plot.use(createDefaultParallelAxes());
plot.use(createDefaultParallelBindings({ brushHitTest: createParallelDomBrushHitTest() }));
plot.commands.commitBrushIntervals({ capacity: { min: 85, max: 100 } });
