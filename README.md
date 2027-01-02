# m-charts

<!-- shared:intro -->
**Explore millions of rows without giving up control.**

`m-charts` draws scatter plots, lines, maps, histograms, parallel coordinates and tables
in the browser, with tens of millions of rows, and with hundreds of millions on strong
computers. It uses the graphics card through WebGPU or WebGL2, zooms, selects and filters
fast, and leaves the look and the behavior to you.

**[Documentation](https://m-charts.matthiaslettl.com/docs/)** · **[Live demo](https://m-charts.matthiaslettl.com)** ·
[npm](https://www.npmjs.com/package/@matthiaslettl/m-charts) ·
[Changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md)

![Flights on a map and in a scatter plot, a histogram, parallel coordinates and a table, with the same selection highlighted in all of them](https://raw.githubusercontent.com/MatthiasLettl/m-charts/main/apps/demo/public/preview-explorer.jpg)

<sub>Simulated flights. Map: [VersaTiles](https://versatiles.org),
[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright),
[ESA WorldCover 2021](https://doi.org/10.5281/zenodo.7254221)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), modified.</sub>

**A good fit** if you have many rows, want your own design, or react to what people do in
a chart. You style single rows, assign every gesture and listen to typed events. It works
with any framework or none.

**Not a good fit** for a few hundred values that should look finished right away, or for
pie charts, diagrams and 3D surfaces. It is also not a dashboard: titles, legends,
tooltips and data loading stay in your app.
<!-- /shared:intro -->

## Quick start

<!-- shared:quick-start -->
```sh
npm install @matthiaslettl/m-charts
```

A chart needs an element with a height and columns of numbers. This draws a million
points that people can zoom, select and inspect:

```html
<div id="chart" style="height: 400px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot,
} from '@matthiaslettl/m-charts';

const count = 1_000_000;
const distance = Float32Array.from({ length: count }, () => Math.random() * 30);
const columns = {
  ids: Array.from({ length: count }, (_, row) => `ride-${row}`),
  x: distance,
  y: { fare: distance.map((km) => 4 + km * (2 + Math.random())) },
};
const spec = {
  xLabel: 'Distance in km',
  plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }],
};
const dataDomain = calculateScatterDomain(columns, spec);

const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings()); // gestures for mouse, touch and keyboard
plot.use(createDefaultScatterAxes());

plot.on('selectionchange', ({ selectedCount }) => console.log(`${selectedCount} rows selected`));
// plot.update({ columns: … }) shows new data, plot.dispose() cleans up.
```

[Your first chart](https://m-charts.matthiaslettl.com/docs/tutorials/first-chart/) explains each step.
<!-- /shared:quick-start -->

## Charts

<!-- shared:charts -->
| Chart | Function | Guide |
| --- | --- | --- |
| Scatter plots, bubbles, heatmaps | `createScatterPlot` | [Scatter plots](https://m-charts.matthiaslettl.com/docs/guides/scatter/) |
| Lines and areas | `createLinePlot` | [Lines and areas](https://m-charts.matthiaslettl.com/docs/guides/lines/) |
| Points and paths on a map or globe | `createMapPlot` | [Maps](https://m-charts.matthiaslettl.com/docs/guides/maps/) |
| Histograms and bars | `createHistogramPlot` | [Histograms and bars](https://m-charts.matthiaslettl.com/docs/guides/histograms/) |
| Parallel coordinates | `createParallelPlot` | [Parallel coordinates](https://m-charts.matthiaslettl.com/docs/guides/parallel-coordinates/) |
| Tables | `createTablePlot` | [Tables](https://m-charts.matthiaslettl.com/docs/guides/tables/) |

All of them can [filter each other](https://m-charts.matthiaslettl.com/docs/guides/linked-plots/),
[filter and color rows by rule](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style/) and
[show live data](https://m-charts.matthiaslettl.com/docs/guides/streaming/), such as a
[moving time window](https://m-charts.matthiaslettl.com/docs/guides/streaming/#show-a-moving-time-window).
<!-- /shared:charts -->

## Documentation

<!-- shared:documentation -->
The [documentation](https://m-charts.matthiaslettl.com/docs/) has tutorials, recipes, background and a
reference of every option, command and event, in English and
[German](https://m-charts.matthiaslettl.com/docs/de/).

**For coding agents:** the package contains the whole documentation as
[`llms.md`](https://github.com/MatthiasLettl/m-charts/blob/main/packages/m-charts/llms.md), always in the version that you
have installed. Online, every page is also available as Markdown, listed in
[`llms.txt`](https://m-charts.matthiaslettl.com/docs/llms.txt).

The API is stable: 1.x versions add to it and do not remove or rename anything, see
[What you can rely on](https://m-charts.matthiaslettl.com/docs/explanation/versions/#what-you-can-rely-on).
<!-- /shared:documentation -->

## Work on this repository

```sh
pnpm run setup   # installs everything and creates the data of the demo
pnpm dev         # starts the demo
pnpm docs:dev    # starts the documentation
```

[docs/development.md](docs/development.md) describes the demo, the documentation, the
architecture and the tests, [docs/benchmarks.md](docs/benchmarks.md) the measurements, and
[RELEASING.md](RELEASING.md) the releases.

## Help

Questions, bugs and wishes are welcome as an
[issue](https://github.com/MatthiasLettl/m-charts/issues). Please open one before you spend time on a pull request. Report
security problems [in private](https://github.com/MatthiasLettl/m-charts/blob/main/SECURITY.md).

## License

[MIT](https://github.com/MatthiasLettl/m-charts/blob/main/LICENSE)
