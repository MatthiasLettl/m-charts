import {
  createLineClientDataView, createLinePlot, createMapClientDataView, createMapPlot, createPlotLink, createScatterClientDataView,
  createScatterPlot, type MapPlotSpec,
} from '@matthiaslettl/m-charts/plots';
import { createColumns, createIds } from './dataCore.browser.js';

const unit = { max: 1, min: 0 };
const bounds = { x: { max: 0.6, min: 0 }, y: { max: 0.9, min: 0 } };
const mapSpecs = {
  'map lines': { layers: [{ type: 'line', yKey: 'y' }] },
  'map points': { layers: [{ type: 'point', yKey: 'y' }] },
  'map segments': { layers: [{ endXKey: 'z', endYKey: 'y', type: 'segment', yKey: 'y' }] },
} satisfies Record<string, MapPlotSpec>;

function createPlot(host: HTMLElement, kind: string, rows: number, isCalculated: boolean) {
  const { x, y, z } = createColumns(rows);
  const columns = { ids: createIds(rows), x, y: { y, z } };
  // The same numbers as before.
  const transformations = isCalculated ? [{ factor: 1, id: 'x', input: 'x', offset: 0, op: 'affine' as const, output: 'calculated' }] : [];
  const settings = { columns, state: { transformations } };
  const binding = isCalculated ? { xField: 'calculated' } : {};
  const renderer = 'webgl2' as const;
  const hideRows = <View extends ReturnType<typeof createScatterClientDataView>>(view: View): View => {
    view.addFilter({ id: 'own', predicate: { field: 'x', op: 'gte', value: 0.3 } });
    return view;
  };
  if (kind in mapSpecs) {
    return createMapPlot(host, {
      clientView: { ...binding, view: hideRows(createMapClientDataView(settings)) }, columns, renderer, spec: mapSpecs[kind as keyof typeof mapSpecs],
      viewport: { center: { x: 0.5, y: 0.5 }, zoom: 8 },
    });
  }
  const xy = {
    axisMode: 'xy' as const, columns, mode: 'select' as const, renderer, spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
    viewport: { x: unit, yByPlot: { y: unit } },
  };
  return kind === 'line'
    ? createLinePlot(host, { ...xy, clientView: { ...binding, view: hideRows(createLineClientDataView(settings)) } })
    : createScatterPlot(host, {
      ...xy, clientView: { ...binding, view: hideRows(createScatterClientDataView(settings)) },
      visualizationMode: kind === 'heatmap' ? 'heatmap' as const : 'points' as const,
    });
}

/** Rows that a rectangle selects in the chart, and in the charts that are linked to it. The filter of the chart hides some of them. */
export async function countSelectedRows(kind: string, rows: number, isCalculated: boolean) {
  const host = document.createElement('div');
  Object.assign(host.style, { height: '300px', width: '400px' });
  document.querySelector('#host')!.append(host);
  const plot = await createPlot(host, kind, rows, isCalculated);
  await plot.ready;
  const link = createPlotLink({ rowCount: rows });
  link.connect('chart', plot);
  const { commands } = plot as Awaited<ReturnType<typeof createScatterPlot>>;
  const request = { bounds: { ...bounds, yKey: 'y' }, plotId: 'y' };
  const counts = [];
  for (const select of [commands.selectRectangle, commands.selectRectangleAsync]) {
    const event = await select(request);
    await new Promise<void>((done) => { setTimeout(done, 60); });
    counts.push({ linked: link.getCount(), own: event?.selectedCount });
    link.clear();
  }
  link.dispose();
  plot.dispose();
  host.remove();
  return counts;
}

/** The range of the navigator and the pinned points before and after a filter hides the lower half of the rows, one of them pinned. */
export async function hidePinnedRow(kind: 'line' | 'scatter', rows: number) {
  const host = document.createElement('div');
  Object.assign(host.style, { height: '300px', width: '400px' });
  document.querySelector('#host')!.append(host);
  const columns = { ids: createIds(rows), x: Float64Array.from({ length: rows }, (_, row) => row / rows), y: { y: Float64Array.from({ length: rows }, (_, row) => row % 7) } };
  const settings = { columns, state: { transformations: ['x', 'y'].map((key) => ({ factor: 2, id: key, input: key, offset: 0, op: 'affine' as const, output: key })) } };
  const options = {
    axisMode: 'xy' as const, columns, mode: 'zoom' as const, renderer: 'webgl2' as const, spec: { plots: [{ id: 'y', label: 'Y', yKey: 'y' }], xLabel: 'X' },
    viewport: { x: { max: 2, min: 0 }, yByPlot: { y: { max: 15, min: -1 } } },
  };
  const view = kind === 'line' ? createLineClientDataView(settings) : createScatterClientDataView(settings);
  const plot = kind === 'line' ? await createLinePlot(host, { ...options, clientView: { view } }) : await createScatterPlot(host, { ...options, clientView: { view } });
  await plot.ready;
  for (const row of [0.25, 0.75]) plot.commands.togglePointMarker({ sourceIndex: rows * row });
  const read = async () => {
    await new Promise<void>((done) => { setTimeout(done, 60); });
    const overlays = plot.commands.getOverlays();
    const domain = overlays.flatMap((overlay) => overlay.kind === 'navigator' ? [overlay.domain] : [])[0]!;
    return { pins: overlays.flatMap((overlay) => overlay.kind === 'point-marker' ? [overlay.sourceIndex / rows] : []), size: domain.max - domain.min };
  };
  const before = await read();
  view.addFilter({ id: 'upper', predicate: { field: 'x', op: 'gte', value: 0.5 } });
  const after = await read();
  plot.dispose();
  host.remove();
  return { after, before };
}
