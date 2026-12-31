/**
 * Draws the charts of the general picture into the page that `scripts/capture-start-page.ts` opens in development.
 * No page of the demo loads this file.
 *
 * All charts show the same flights, with those from and to Frankfurt selected.
 */
import '@fontsource-variable/geist/index.css';
import '@fontsource-variable/geist-mono/index.css';
import {
  createHistogramClientDataView, createHistogramPlot, createMapClientDataView, createMapLibreBasemap, createMapPlot,
  createParallelClientDataView, createParallelPlot, createParallelPlotBuffers, createScatterClientDataView, createScatterPlot,
  createTableClientDataView, createTablePlot,
} from '@matthiaslettl/m-charts';

import { listFlights } from '../data/flights.ts';
import { loadFlightColumns } from '../data/mapDemoData.ts';
import { createBasemapMap } from '../routes/map/basemaps.ts';
import { createHistogramRendererTheme, getFastScatterTheme, getMapTheme, getParallelFastTheme } from '../theme/plotTheme.ts';

const ROWS = 1_000_000;
const AIRPORT = 'Frankfurt';
const AMBER = [1, 0.75, 0.36, 1] as const;
const AXES = [['hour', 0, 24], ['longitude', -180, 180], ['latitude', -90, 90], ['heading', 0, 360], ['speed', 150, 950], ['altitude', 0, 12_500]] as const;
/** Sorted by longitude, the first of four rows of different flights, some of them selected. */
const FIRST_TABLE_ROW = 461_293;
const renderer = 'webgpu';

const { signal } = new AbortController();
const rows = await loadFlightColumns(ROWS, signal);
const { ids } = rows;
const color = rows.color as Uint8Array;
const colorFormat = 'rgba8';
const series = rows.series as Uint16Array;
const values = { ...rows.y, longitude: rows.x } as Readonly<Record<(typeof AXES)[number][0], Float32Array>>;
const flights = listFlights(ROWS);
const isSelected = Array.from({ length: flights.length }, (_, flight) => flights[flight]!.from === AIRPORT || flights[flight]!.to === AIRPORT);
const selectedSourceIndices = Uint32Array.from([...series.keys()].filter((row) => isSelected[series[row]!]));

/**
 * An element for a plot in a tile. The plot is drawn `scale` times larger and shown smaller, for thinner marks.
 * The room that it keeps for axes and scrollbars stays out of sight.
 */
function addHost(tile: HTMLElement, scale: number, [top, right, bottom, left]: readonly [number, number, number, number]): HTMLElement {
  const host = document.createElement('div');
  tile.append(host);
  host.style.cssText = `height:${tile.clientHeight * scale + top + bottom}px;left:${-left / scale}px;position:absolute;top:${-top / scale}px;`
    + `transform:scale(${1 / scale});transform-origin:0 0;width:${tile.clientWidth * scale + left + right}px`;
  return host;
}

const DRAW: Readonly<Record<string, (tile: HTMLElement) => Promise<unknown>>> = {
  async histogram(tile) {
    const parameters = [{ domain: { max: 80, min: -5 }, key: 'latitude', kind: 'numeric' as const, label: 'Latitude' }];
    const columns = { ids, parameters, valuesByParameter: { latitude: values.latitude } };
    await createHistogramPlot(addHost(tile, 1, [6, 12, 28, 96]), {
      clientView: { view: createHistogramClientDataView({ columns }) }, columns, renderer, selectedSourceIndices,
      spec: { mode: 'histogram', parameters, subplots: [{ id: 'latitude', label: '', parameterKey: 'latitude' }] },
      theme: { ...createHistogramRendererTheme('dark'), defaultBarColor: [0.43, 0.35, 0.72, 1] },
    });
  },
  /** `data-view` has the longitude, the latitude and the zoom, `data-scale` how much larger the map is drawn. */
  async map(tile) {
    const scale = Number(tile.dataset.scale);
    const [x, y, zoom] = tile.dataset.view!.split(',').map(Number) as [number, number, number];
    const viewport = { center: { x, y }, zoom: zoom + Math.log2(scale) };
    const host = addHost(tile, scale, [0, 0, 0, 0]);
    const map = await createBasemapMap(host, { name: 'versatiles', projection: 'mercator', terrain: false, themeMode: 'dark' }, viewport, signal);
    const isIdle = map.once('idle');
    map.on('styledata', () => {
      for (const { id, type } of map.getStyle().layers) if (type === 'symbol') map.setLayoutProperty(id, 'visibility', 'none');
    });
    await createMapPlot(host, {
      basemap: createMapLibreBasemap(map), clientView: { view: createMapClientDataView({ columns: rows }) }, columns: rows, renderer, selectedSourceIndices,
      spec: { layers: [{ id: 'paths', opacity: Number(tile.dataset.opacity), type: 'line', width: 1, yKey: 'latitude' }] },
      theme: { ...getMapTheme('dark'), selectedOverlayColor: AMBER }, viewport,
    });
    await isIdle;
  },
  async parallel(tile) {
    const buffers = createParallelPlotBuffers({
      axes: AXES.map(([key]) => ({ key, kind: 'numeric', label: key })), axisOrder: AXES.map(([key]) => key), color, colorFormat, ids, valuesByAxis: values,
    }, { preparedDomainsByAxis: Object.fromEntries(AXES.map(([key, min, max]) => [key, { max, min, span: max - min }])) });
    // So many lines cross that only faint ones leave a shape.
    const selectedColor = [AMBER[0], AMBER[1], AMBER[2], 0.003] as const;
    await createParallelPlot(addHost(tile, 1.5, [0, 0, 0, 0]), {
      buffers, clientView: { view: createParallelClientDataView({ buffers }) }, renderer, selectedSourceIndices,
      theme: { ...getParallelFastTheme('dark'), preselectedColor: selectedColor, selectedColor },
    });
  },
  /** The height over Europe. */
  async scatter(tile) {
    const columns = { color, colorFormat, ids, x: values.longitude, xKey: 'longitude', y: { altitude: values.altitude } } as const;
    await createScatterPlot(addHost(tile, 1.5, [12, 12, 50, 104]), {
      axisMode: 'xy', clientView: { view: createScatterClientDataView({ columns }) }, columns, mode: 'select', navigatorCssPx: 0, opacityScale: 0.35, pointSizeScale: 0.4, renderer, selectedSourceIndices,
      spec: { plots: [{ id: 'altitude', label: '', yKey: 'altitude' }], xLabel: '' },
      theme: { ...getFastScatterTheme('dark'), selectedPointGrowth: 0 },
      viewport: { x: { max: 34, min: -14 }, yByPlot: { altitude: { max: 12_500, min: 0 } } },
    });
  },
  async table(tile) {
    const columns = { color, colorFormat, ids, rowCount: ROWS, values: { altitude: values.altitude, longitude: values.longitude, series } } as const;
    await createTablePlot(addHost(tile, 1, [0, 15, 15, 0]), {
      checkboxes: false, clientView: { view: createTableClientDataView({ columns }) }, columns, label: 'Flights', selectedSourceIndices,
      sort: [{ columnId: 'longitude', direction: 'ascending' }],
      spec: { columns: [
        { align: 'left', format: (_value, row) => `${flights[series[row]!]!.from} → ${flights[series[row]!]!.to}`, key: 'series', label: 'Flight', width: 162 },
        { bar: true, domain: { max: 12_000, min: 0 }, format: (value) => `${(Number(value) / 1000).toPrecision(2)} km`, key: 'altitude', label: 'Altitude', width: 70 },
        { key: 'longitude', width: 80 },
      ] },
      theme: { selectionColor: '#ffbf5c' },
      viewport: { left: 0, rowHeight: 28, rows: null, top: FIRST_TABLE_ROW },
    });
  },
};

// The table draws its text only once.
await document.fonts.load('16px "Geist Variable"');
await Promise.all(Array.from(document.querySelectorAll<HTMLElement>('[data-chart]'), (tile) => DRAW[tile.dataset.chart!]!(tile)));
await document.fonts.ready;
document.body.dataset.ready = '';
