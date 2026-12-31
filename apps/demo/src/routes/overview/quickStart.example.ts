// The start page shows this file from the first import on. The type check keeps it correct.
// Lines of up to 45 characters fit on a phone.
declare const host: HTMLElement;
declare const rides: { distance: Float32Array; fare: Float32Array; ids: string[] };
declare function showInTable(rows: ArrayLike<number>): void;

import {
  calculateScatterDomain, createScatterPlot,
  createDefaultScatterAxes,
  createDefaultScatterBindings,
  createDefaultScatterViewport,
} from '@matthiaslettl/m-charts';

const columns = {
  ids: rides.ids,
  x: rides.distance, y: { fare: rides.fare },
};
const spec = {
  xLabel: 'Distance (km)',
  plots: [{
    id: 'fare', yKey: 'fare', label: 'Fare',
  }],
};
const dataDomain =
  calculateScatterDomain(columns, spec);

const plot = await createScatterPlot(host, {
  columns, spec, dataDomain,
  viewport:
    createDefaultScatterViewport(dataDomain),
  mode: 'select', axisMode: 'xy',
});
plot.use(createDefaultScatterAxes());
// Zoom, pan, select, or your own gestures.
plot.use(createDefaultScatterBindings());

// What a selection means is up to you.
plot.on('selectionchange', (selection) => {
  showInTable(selection.sourceIndices);
});
