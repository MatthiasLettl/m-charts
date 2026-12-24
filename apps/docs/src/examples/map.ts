import { createDefaultMapBindings, createDefaultMapOverlays, createMapPlot } from '@matthiaslettl/m-charts';

// 60 ships with 5,000 positions each, somewhere on the Atlantic.
const ships = 60;
const positions = 5000;
const count = ships * positions;
const longitude = new Float64Array(count);
const latitude = new Float64Array(count);
const series = new Uint16Array(count);
for (let ship = 0; ship < ships; ship += 1) {
  let heading = Math.random() * 2 * Math.PI;
  let x = -60 + Math.random() * 40;
  let y = 15 + Math.random() * 35;
  for (let step = 0; step < positions; step += 1) {
    heading += (Math.random() - 0.5) * 0.15;
    x += Math.cos(heading) * 0.01;
    y += Math.sin(heading) * 0.008;
    const row = ship * positions + step;
    longitude[row] = x;
    latitude[row] = y;
    series[row] = ship;
  }
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `position-${row}`), x: longitude, y: { latitude }, series,
};
const plot = await createMapPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec: { layers: [{ type: 'line', yKey: 'latitude', width: 1.5 }] },
});
plot.use(createDefaultMapBindings({ preset: 'maps' }));
plot.use(createDefaultMapOverlays());
