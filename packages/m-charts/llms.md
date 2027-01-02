<!-- Generated from apps/docs/content/en by `pnpm docs:generate`. Edit the pages there. -->

# m-charts: the complete documentation

m-charts 1.8.5, last changed 2027-01-02

All pages of the documentation in one file, for agents and for reading offline. Import everything from
`@matthiaslettl/m-charts`. The examples with HTML are complete. Shorter blocks leave out imports and
variables that the text explains.

- Start: m-charts documentation, Your first chart, A linked dashboard, Live data
- Charts: Scatter plots, Lines and areas, Maps, Histograms and bars, Parallel coordinates, Tables
- Recipes: Load data, Filters, calculated fields and styles, Linked plots, Gestures, Live data, Axes, tooltips and lines, Colors and dark mode, React, Vue and Svelte, Save and share views, Speed, Copy the source
- Background: Why it is fast, WebGPU and WebGL2, Rows and selections, What stays and what is yours
- Reference: All charts, Scatter plots, Lines and areas, Maps, Histograms and bars, Parallel coordinates, Tables, Client data view, Linked plots, Gestures, Live data, Fixed renderers

## m-charts documentation

m-charts draws scatter plots, lines, maps, histograms, parallel coordinates and tables with millions of rows in the browser. Here you learn how to use it.

```sh
npm install @matthiaslettl/m-charts
```





### Start

- **[Your first chart](https://m-charts.matthiaslettl.com/docs/tutorials/first-chart.md)** takes you from an empty project to a million
  points in ten minutes.
- **[A linked dashboard](https://m-charts.matthiaslettl.com/docs/tutorials/linked-charts.md)** connects three charts, so that a selection
  in one filters the others.
- **[Live data](https://m-charts.matthiaslettl.com/docs/tutorials/live-data.md)** draws values while they arrive.

### Charts

| Chart | Good for |
| --- | --- |
| [Scatter plots](https://m-charts.matthiaslettl.com/docs/guides/scatter.md) | Two measurements per row, clusters and outliers |
| [Lines](https://m-charts.matthiaslettl.com/docs/guides/lines.md) | Values over time, one or thousands of series |
| [Maps](https://m-charts.matthiaslettl.com/docs/guides/maps.md) | Places, tracks and flights |
| [Histograms and bars](https://m-charts.matthiaslettl.com/docs/guides/histograms.md) | How values are distributed |
| [Parallel coordinates](https://m-charts.matthiaslettl.com/docs/guides/parallel-coordinates.md) | Many columns at once |
| [Tables](https://m-charts.matthiaslettl.com/docs/guides/tables.md) | The rows themselves |

### Find your way

- **Recipes** answer single questions: [load data](https://m-charts.matthiaslettl.com/docs/guides/loading-data.md),
  [filter](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md), [change gestures](https://m-charts.matthiaslettl.com/docs/guides/gestures.md),
  [draw a tooltip](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md).
- **Background** explains [why it is fast](https://m-charts.matthiaslettl.com/docs/explanation/how-it-works.md) and
  [what stays in your app](https://m-charts.matthiaslettl.com/docs/explanation/versions.md).
- **Reference** lists every option, command and event.

### For your coding agent

The [prompt on the start page](https://m-charts.matthiaslettl.com/docs/#agent-prompt) is for an agent that
works in your project. The npm package contains the whole documentation as `llms.md`, always in the
version that you have installed. An agent without access to your project, such as a chat, does not
see it. Download the [documentation as a file](https://m-charts.matthiaslettl.com/docs/llms-full.txt) and
attach it there.

Every page is also available as plain Markdown. Use the button below its title, or replace the
`/` at the end of its address with `.md`. For this start page, add `index.md`. [`llms.txt`](https://m-charts.matthiaslettl.com/docs/llms.txt) lists
all of them.

---

## Your first chart

Install the library and draw a million points that you can zoom, select and inspect.

At the end of this page you have a scatter plot with a million points in your own
project. It takes about ten minutes.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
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
```

Try it: drag to zoom into an area, hold `Shift` and move the mouse to inspect a
point, drag with the right button to select. On a phone, use two fingers to zoom
and tap to inspect.

### 1. Install

You need a project with a bundler, for example a new [Vite](https://vite.dev)
project. A framework is not necessary.

```sh
npm install @matthiaslettl/m-charts
```

### 2. Make room for the chart

A chart fills its host element, so the host needs a height.

```html
<div id="chart" style="height: 420px"></div>
```

### 3. Prepare the data

A chart takes columns, not a list of objects. Each column is a typed array with
one number per row. That is why a million rows fit into a few megabytes, and why
the graphics card can read them directly.

```ts
const rides = [
  { id: 'a', distance: 1.2, fare: 7.5 },
  { id: 'b', distance: 8.4, fare: 24 },
];
const columns = {
  ids: rides.map((ride) => ride.id),
  x: Float32Array.from(rides, (ride) => ride.distance),
  y: { fare: Float32Array.from(rides, (ride) => ride.fare) },
};
```

The keys in `y` are your own names. The spec says which of them to draw, and how
to label the axes:

```ts
const spec = {
  xLabel: 'Distance in km',
  plots: [{ id: 'fare', label: 'Fare in $', yKey: 'fare' }],
};
```

### 4. Draw

Creating a chart is asynchronous, because the browser first has to hand out the
graphics card. Use the code below the chart at the top of this page. Three parts
of it matter:

- `calculateScatterDomain` finds the smallest and largest values, and
  `createDefaultScatterViewport` makes a visible range from them.
- `createDefaultScatterBindings` adds the mouse, touch and keyboard gestures.
  Without them the chart only draws.
- `createDefaultScatterAxes` draws the axes. Leave it out if you draw your own.

### 5. React to a selection

Everything that happens in the chart is an event. This one tells you which rows
someone selected:

```ts
plot.on('selectionchange', ({ selectedCount, sourceIndices }) => {
  console.log(`${selectedCount} rides, the first one is row ${sourceIndices[0]}`);
});
```

`sourceIndices` are the row numbers in your columns. You decide what to do with
them: show details, start an export or ask your server.

### 6. Clean up

Call `plot.dispose()` before you remove the element. This frees the memory on the
graphics card.

### Next

- [Link several charts](https://m-charts.matthiaslettl.com/docs/tutorials/linked-charts.md), so that a selection in one
  filters the others.
- [Style single points](https://m-charts.matthiaslettl.com/docs/guides/scatter.md#color-size-and-shape) by value.
- Use the library in [React, Vue or Svelte](https://m-charts.matthiaslettl.com/docs/guides/frameworks.md).

---

## A linked dashboard

Put a scatter plot, a histogram and a table next to each other, and let a selection in one filter the others.

In this tutorial you build a small dashboard for 200,000 taxi rides. Selecting the night
hours in the histogram shows only the rides of the night in the scatter plot and the table.
It takes about 15 minutes, and you should have done
[Your first chart](https://m-charts.matthiaslettl.com/docs/tutorials/first-chart.md).

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<p><button id="clear" type="button">Show all</button> <span id="count" aria-live="polite">&nbsp;</span></p>
<div style="display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr))">
  <div id="scatter" style="height: 260px"></div>
  <div id="histogram" style="height: 260px"></div>
</div>
<div id="table" style="height: 240px"></div>
```

```ts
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
```

Try it: drag with the right button over some bars of the histogram. On a phone, hold a
finger on the chart for a moment, then drag. "Show all" ends the selection.

The code above is complete. These are its steps:

### 1. Three elements

Each chart needs an element with a height. The grid puts two of them next to each other, and below
each other on a phone.

### 2. The same rows in every chart

Row 5 has to be the same ride everywhere. Create the arrays once, and give each chart
those that it shows. The arrays are shared, so this needs no extra memory.

Each chart has its own form for the columns: scatter plots have `x` and `y`, histograms have
`valuesByParameter`. `createTableColumns` makes the columns of a table from those of a
scatter plot.

### 3. A view for every chart

A link filters through a [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md). Create one per
chart and pass it as `clientView`:

```ts
const view = createHistogramClientDataView({ columns: bars });
const histogram = await createHistogramPlot(host, { clientView: { view }, columns: bars, spec });
```

### 4. Link them

```ts
const link = createPlotLink({ rowCount: count });
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.connect('table', table);
```

That is all. A chart shows the rows that match the selections of the others. It does not
filter itself, so you can still see what lies next to your selection.

### 5. Show the count

```ts
link.on('change', () => {
  element.textContent = `${link.getCount().toLocaleString()} of ${count.toLocaleString()} rides`;
});
```

### 6. Add your own filter

Not every filter comes from a chart. This one could belong to a checkbox:

```ts
const longRides = Array.from(distance.keys()).filter((row) => distance[row]! > 20);
link.setSelection('long', longRides, { keepEmpty: true });
link.setSelection('long', null); // removes it
```

### Next

- [Linked plots](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md) explains the other ways to combine selections.
- [Save and share views](https://m-charts.matthiaslettl.com/docs/guides/save-views.md) puts the state of the dashboard in the URL.
- The [explorer](https://m-charts.matthiaslettl.com/explorer) is a larger dashboard made with the
  same functions. You can open your own file in it.

---

## Live data

Draw measurements while they arrive, follow the newest ones, and pause when someone looks closer.

In this tutorial you draw a line that grows by a thousand values per second. It takes
about ten minutes, and you should have done [Your first chart](https://m-charts.matthiaslettl.com/docs/tutorials/first-chart.md).

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<p><button id="follow" type="button">Follow new values</button> <span id="status" aria-live="polite">Waiting for data</span></p>
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  createDefaultLineAxes, createDefaultLineBindings, createLineStreamingPlot, type LineColumns,
} from '@matthiaslettl/m-charts';

// Stands in for a WebSocket: 200 new measurements, five times a second.
let row = 0;
let value = 50;
async function* receive(): AsyncGenerator<{ columns: LineColumns }> {
  while (row < 200_000) {
    const ids: string[] = [];
    const x = new Float64Array(200);
    const load = new Float32Array(200);
    for (let index = 0; index < 200; index += 1) {
      value += (Math.random() - 0.5) * 2 + (50 - value) * 0.002;
      ids.push(`${row}`);
      x[index] = row / 1000;
      load[index] = value;
      row += 1;
    }
    yield { columns: { ids, x, y: { load } } };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const plot = await createLineStreamingPlot(document.querySelector<HTMLElement>('#chart')!, {
  dataSource: {
    batches: receive(), expectedCount: 200_000,
    spec: { xLabel: 'Seconds', plots: [{ id: 'load', label: 'Load in %', yKey: 'load' }] },
  },
  mode: 'zoom', axisMode: 'xy', viewportPolicy: 'expand',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes());

// Following pauses as soon as someone zooms. The button continues.
const button = document.querySelector<HTMLButtonElement>('#follow')!;
const showStatus = (following: boolean) => {
  document.querySelector('#status')!.textContent = following ? 'Following' : 'Paused';
  button.disabled = following;
};
plot.streaming.on('followingchange', ({ following }) => showStatus(following));
button.addEventListener('click', () => plot.streaming.setViewportFollowing(true));
showStatus(plot.streaming.getViewportFollowing());
```

Try it: zoom into the line while it grows. The view stays where you are, and the button
returns to the newest values.

The code above is complete. These are its steps:

### 1. A source

The chart takes an *async iterable*. That is a function that hands out one batch after the
other with `yield`. Here a timer makes up the numbers. In your app it is a WebSocket, a
`fetch` response or a file, see [Send batches](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#send-batches).

A batch has the same form as the columns of a normal chart:

```ts
const batch = {
  columns: { ids: ['0', '1'], x: new Float64Array([0, 0.001]), y: { load: new Float32Array([50, 51]) } },
};
```

Batches can have any size. The chart puts together what arrives between two pictures.

### 2. The chart

`createLineStreamingPlot` waits for the first batch and then shows the chart. The rest
arrives in the background. `expectedCount` tells how much memory to reserve. A guess is
enough.

### 3. Follow and pause

`viewportPolicy: 'expand'` lets the view grow with the data. As soon as someone zooms, it
stops, because nothing is more annoying than a chart that moves away while you read it. The
event `followingchange` tells you, and the button turns it on again.

### 4. The end

```ts
plot.streaming.done.then(() => console.log('All values are here'));
```

Call `plot.dispose()` when the chart leaves the page. This also stops your source, as soon as it
delivers its next batch. A source that can wait for a long time, such as a WebSocket, needs a
signal to stop right away, see [Send batches](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#send-batches).

### Next

- [Live data in detail](https://m-charts.matthiaslettl.com/docs/guides/streaming.md), with JSON, errors and all options.
- [Lines](https://m-charts.matthiaslettl.com/docs/guides/lines.md) with several series, areas and gaps.

---

## Scatter plots

Draw millions of points, style each one, and switch to bubbles, a heatmap or a density image.

`createScatterPlot` draws one point per row, in one or more subplots that share
the X axis.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot, FAST_SCATTER_SHAPE_CODES,
} from '@matthiaslettl/m-charts';

// Two measurements of 200,000 parts. Parts that failed stand out.
const count = 200_000;
const time = new Float64Array(count);
const pressure = new Float32Array(count);
const temperature = new Float32Array(count);
const color = new Uint8Array(count * 4);
const size = new Float32Array(count).fill(3);
const shape = new Uint8Array(count);
for (let row = 0; row < count; row += 1) {
  time[row] = row / 1000;
  pressure[row] = 5 + Math.sin(row / 9000) + (Math.random() + Math.random() - 1) * 1.5;
  temperature[row] = 60 + 8 * Math.cos(row / 15000) + (Math.random() + Math.random() - 1) * 9;
  const hasFailed = pressure[row]! > 6.9 && Math.random() < 0.4;
  color.set(hasFailed ? [225, 29, 72, 255] : [59, 130, 246, 120], row * 4);
  if (hasFailed) {
    size[row] = 7;
    shape[row] = FAST_SCATTER_SHAPE_CODES.triangle;
  }
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `part-${row}`), x: time, y: { pressure, temperature },
  color, colorFormat: 'rgba8' as const, size, shape,
};
const spec = {
  xLabel: 'Time in hours',
  plots: [
    { id: 'pressure', label: 'Pressure in bar', yKey: 'pressure' },
    { id: 'temperature', label: 'Temperature in °C', yKey: 'temperature' },
  ],
};
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
plot.use(createDefaultScatterAxes());
```

### Data

A scatter plot needs `columns` with the values and a `spec` that says what to draw:

| Column | Meaning |
| --- | --- |
| `ids` | One stable id per row. |
| `x` | `Float32Array` or `Float64Array`. Use `Float64Array` for times in milliseconds. |
| `y` | One array per key. A subplot draws the key in its `yKey`. |
| `color`, `opacity`, `size`, `shape`, `rotation` | Optional looks of single rows. |

Rows can come in any order. Rows that are already sorted by X start faster. A row
with `NaN` in `x` or `y` is not drawn.

The chart reads your arrays and never changes them. For new data, pass a new
`columns` object, even if it holds the same arrays:

```ts
plot.update({ columns: { ...columns, y: { ...columns.y, pressure: newPressure } } });
```

For names, categories and times on an axis, see
[Categories and dates](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#categories-and-dates).

### Several subplots

Each entry in `spec.plots` is a subplot. They are stacked and share the X axis,
so zooming into X changes all of them. `focusedPlotId` shows a single
one:

```ts
plot.update({ focusedPlotId: 'temperature' }); // null shows all again
```

### Color, size and shape

There are three ways to style points, from simple to flexible:

1. **All points:** `theme.defaultPointColor`, `pointSizeScale` and `opacityScale`.
2. **Single rows:** the style columns, as in the example above. `color` takes four
   bytes per row with `colorFormat: 'rgba8'`, or one packed `Uint32` per row with
   `'rgba32'`. `size` is in CSS pixels, `opacity` goes from 0 to 1, `rotation` is
   in radians.
3. **Rules:** a [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md) computes the looks
   from your fields, such as "red where the fare is above 50". Changing a rule does
   not touch the source data.

### Bubbles, heatmap and density

A plot shows every point in view, also with hundreds of millions of them. Points that others cover
completely are left out while drawing, which changes nothing in the picture
([how it works](https://m-charts.matthiaslettl.com/docs/explanation/how-it-works.md#nothing-that-others-cover)).

With many points per pixel, single points still say little, because you only see the
topmost ones. `visualizationMode` counts them instead:

```ts
plot.update({ visualizationMode: 'heatmap', heatmapBinSizePx: 12, heatmapPalette: 'viridis' });
plot.update({ visualizationMode: 'bubble' });
plot.update({ visualizationMode: 'points', overviewMode: 'density' });
```

- `heatmap` colors cells by the number of points in them.
- `bubble` draws a circle per group of points, sized by their number.
- `overviewMode: 'density'` stays with points, but shows a density image while more
  than about a million of them are visible. It keeps the colors of the points, and points
  without neighbors stay as large as before. After zooming in, you see single points again.

The count changes as you zoom. `plot.commands.getAggregation()` returns it.

### Zoom and pan

The visible range is the `viewport`: one X range, and one Y range per subplot.
Set it with a command, and listen to `viewportchange` to store it:

```ts
plot.commands.setViewport({
  x: { min: 0, max: 50 }, yByPlot: { pressure: { min: 4, max: 8 }, temperature: { min: 50, max: 70 } },
});
plot.on('viewportchange', ({ viewport, phase }) => {
  if (phase === 'commit') saveRange(viewport);
});
```

`phase` is `'preview'` while someone drags and `'commit'` at the end. In animations
of your own, pass `'preview'` until the last step. The chart then draws faster
intermediate images.

The gesture for "back" emits `viewportundorequest`. Your app keeps the history,
because it may cover more than this chart.

### Hover and selection

```ts
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover ? `${hover.point.id}: ${hover.point.y}` : '';
});
plot.on('selectionchange', ({ selectedCount, sourceIndices }) => {
  console.log(selectedCount, sourceIndices);
});
```

In bubbles and heatmaps, `hover.aggregate` describes the group under the pointer.
To select from your own code, use `plot.commands.selectRectangle`, `selectLasso` or
the option `selectedSourceIndices`. `selectRectangleAsync` and `selectLassoAsync`
do the same without blocking the page, see
[Rows and selections](https://m-charts.matthiaslettl.com/docs/explanation/rows-and-selections.md).

With `mode: 'lasso'`, the right button draws a free shape instead of a rectangle.
Holding the space bar does the same for one drag.

### Point size with the wheel

By default the wheel asks for another point size, and your app decides:

```ts
plot.on('pointsizeadjustrequest', ({ delta, pointSizeScale = 1 }) => {
  plot.update({ pointSizeScale: Math.min(4, Math.max(0.5, pointSizeScale + delta * 0.1)) });
});
```

To zoom with the wheel instead, [change the gesture](https://m-charts.matthiaslettl.com/docs/guides/gestures.md).

### What to expect with many points

- Every point in view shows, in both renderers and however many rows there are.
- Later rows lie on top of earlier ones. There is one exception: if more than a million
  rows are sorted by X and have their own colors, only an even sample of them keeps this
  order and lies on top. The others lie below in a fixed mixed order. Otherwise the points on the right would
  cover those on the left.
- While many new rows are on their way to the graphics card, you see an even sample of them. The exact picture
  follows a moment later.
- While a slider changes the size, the opacity or a filter faster than the plot can draw, you see some of the pictures on
  the way. The last one is always exact.
- Selections and counts always cover all rows.
- While the view moves, a plot with many points moves the last image until the next one is
  complete. This goes for gestures and for your own animations.

[How it works](https://m-charts.matthiaslettl.com/docs/explanation/how-it-works.md) explains the reasons, and
[Speed](https://m-charts.matthiaslettl.com/docs/guides/speed.md) what you can do on slow computers.

---

## Lines and areas

Draw time series with millions of rows, several lines per plot, gaps, dashes and filled areas.

`createLinePlot` draws lines over a shared X axis. It takes the same columns,
gestures, commands and events as the [scatter plot](https://m-charts.matthiaslettl.com/docs/guides/scatter.md), so you can
switch between the two or show both.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
} from '@matthiaslettl/m-charts';

// Half a million measurements of two sensors. One sensor was off for a while.
const count = 500_000;
const start = Date.UTC(2026, 0, 1);
const time = new Float64Array(count);
const indoor = new Float32Array(count);
const outdoor = new Float32Array(count);
let drift = 0;
for (let row = 0; row < count; row += 1) {
  time[row] = start + row * 60_000;
  drift = drift * 0.9995 + (Math.random() - 0.5) * 0.1;
  indoor[row] = 21 + Math.sin(row / 230) + (Math.random() - 0.5) * 0.4;
  outdoor[row] = row > 180_000 && row < 230_000 ? NaN : 9 - 9 * Math.cos(row / 80_000) + 4 * Math.sin(row / 230) + drift * 3;
}

const columns = {
  ids: Array.from({ length: count }, (_, row) => `minute-${row}`), x: time, y: { indoor, outdoor },
};
const spec = {
  xLabel: 'Days since 1 January',
  plots: [{
    id: 'temperature', label: 'Temperature in °C',
    lines: [{ label: 'Indoor', yKey: 'indoor' }, { label: 'Outdoor', yKey: 'outdoor' }],
  }],
};
const dataDomain = calculateLineDomain(columns, spec);
const plot = await createLinePlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultLineViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes({
  formatTick: ({ axis, value, label }) => axis === 'x' ? String(Math.round((value - start) / 86_400_000)) : label,
}));
```

### Several lines

Each entry of `spec.plots` is a subplot, and all of them share the X axis. Lines
come from your data in one of two ways.

**One column per line.** List the columns in `lines`, as in the example above. A
subplot with a single line can give `yKey` instead.

**One row per value**, as databases often return it. Set `columns.series` to a
number per row. Each number becomes a line, and `spec.series` names them:

```ts
const columns = {
  ids: ['a', 'b', 'c', 'd'],
  x: new Float64Array([0, 0, 1, 1]),
  y: { load: new Float32Array([0.4, 0.7, 0.5, 0.6]) },
  series: new Uint16Array([0, 1, 0, 1]),
};
const spec = {
  xLabel: 'Hour',
  plots: [{ id: 'load', label: 'Load', yKey: 'load' }],
  series: [{ label: 'Machine A' }, { label: 'Machine B', dash: 'dashed' as const }],
};
```

Rows can come in any order. Rows that are sorted by X, also within each series,
start faster.

**Live signals.** To keep adding rows or to show a
[moving time window](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#show-a-moving-time-window), use `createLineStreamingPlot` and
move the view. Replacing all rows with `update` uploads all of them again each time.

### Several Y axes

The blue line shows power in kW on the left. The dashed line shows wind speed in
m/s on the right. At 14:00 the turbine stops even though the wind keeps blowing.
Drag with the right mouse button around the dip, or hold and drag on a touch
screen. The counts below the chart show which readings you picked.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<div style="display: flex; justify-content: center; flex-wrap: wrap; gap: 6px 20px">
  <span><span style="display: inline-block; width: 24px; border-top: 3px solid #257de0; vertical-align: middle"></span> Power (kW)</span>
  <span><span style="display: inline-block; width: 24px; border-top: 3px dashed #e76624; vertical-align: middle"></span> Wind (m/s)</span>
</div>
<div id="chart" style="height: 340px"></div>
<output id="count" style="text-align: center">0 rows · 0 power · 0 wind</output>
```

```ts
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
```

Omit `yAxes` for the usual single scale. Each named axis has its own range,
ticks and title. Give each one a unique `id` within its subplot. By default the
first is on the left and the others are on the right. You can set `side` to
`'left'` or `'right'` on any number of axes. On each side the first one in the
list is closest to the data. Use `plot.update({ spec })` to move an axis.

The first axis is primary and supplies the horizontal grid. Set `primaryYAxisId`
to keep that choice when reordering the list. A line uses its `yAxisId`, then
the one of its entry in `spec.series` if the subplot has that axis, and otherwise
the primary axis. For custom tick labels, `formatTick` receives `yAxisId`.

Panning or zooming along Y moves all scales in that subplot by the same fraction.
The primary range stays in `viewport.yByPlot`. The additional ones are in
`viewport.yByAxis`, keyed by subplot and axis. Older views still work. Missing
ranges keep their current values or start at the data range.
`createDefaultLineViewport(calculateLineDomain(columns, spec))` fits all axes
to their data if you prefer automatic ranges. To change only the
wind scale in this example, keep the rest of the viewport.

```ts
const { viewport } = plot.commands.getStateSnapshot();
plot.commands.setViewport({
  ...viewport,
  yByAxis: {
    ...viewport.yByAxis,
    turbine: { ...viewport.yByAxis?.turbine, wind: { min: 0, max: 20 } },
  },
});
```

**Selection and hover.** A box or lasso picks the points inside it on all axes.
`selectionchange.sourceIndices` counts each source row once. The same row can
appear under several ids in `sourceIndicesByYAxis`. The chart highlights the
whole row. When you append selections from different subplots, hits on axes
with the same id share one list. Each filter keeps the subplot id, the axis id
and the shape in that axis's units. If you drag a lasso outside the subplot,
`points` keeps the original outline and `ranges` limits the search to the
visible part. Apply both when replaying the filter. Brush events expose these
projections in `range.yAxes`. Hover values and `getLines()` also carry `yAxisId`.

The selection commands take coordinates of the primary axis. Give a `yAxisId`
to select just one axis in its own units, here wind speeds of 13 to 16 m/s.

```ts
plot.commands.selectRectangle({
  plotId: 'turbine', yAxisId: 'wind',
  bounds: { x: { min: 12, max: 16 }, y: { min: 13, max: 16 } },
});
```

#### Style Y-axis titles

Set the title text with `label` on each entry in `yAxes`. By default, titles read
from bottom to top on the left and from top to bottom on the right.

In your app's CSS, use `data-side` to turn the titles on the right so both sides
read from bottom to top. Use `data-y-axis-id` to make the `wind` title bolder
even if you move the axis to the left.

```css
.line-plot-overlay-y-title[data-side="right"] {
  transform-box: fill-box;
  transform-origin: center;
  transform: rotate(-90deg);
}

.line-plot-overlay-y-title[data-y-axis-id="wind"] {
  font-weight: 600;
}
```

To limit the rules to one chart, pass `className: 'wind-chart'` to
`createDefaultLineAxes`. Start both selectors with `.wind-chart .line-plot-overlay-y-title`.

### Colors, widths and dashes

| Setting | Per line (`lines`, `series`) | Per row (`columns`) | For all |
| --- | --- | --- | --- |
| Color | `color: [r, g, b, a]` from 0 to 255 | `color` | `theme.lineColors` |
| Opacity | `opacity` | `opacity` | `opacityScale` |
| Width in CSS pixels | `width`, 1.5 by default | `width` | `lineWidthScale` |
| Dashes | `dash`: `'solid'`, `'dashed'`, `'dotted'`, `'dash-dot'` | | |

A row sets the look of the line from itself to the next row, and wins over the
line. Lines without a color take the next one of `theme.lineColors`. On dark
backgrounds, pass `DEFAULT_LINE_COLORS_DARK`.

A line that moves up and down within every few pixels is drawn solid. Its dashes
return when you zoom in.

For a color by rule, use a [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md). This draws the
line red where the load is high:

```ts
const view = createLineClientDataView({ columns });
const plot = await createLinePlot(host, { ...options, clientView: { view } });
view.addStyle({
  id: 'high-load',
  channels: {
    color: {
      op: 'case',
      branches: [{ when: { op: 'gte', field: 'load', value: 0.9 }, value: { op: 'constant', value: '#dc2626' } }],
    },
  },
});
```

### Areas

```ts
plot.update({ visualizationMode: 'area', areaBaseline: 0, areaOpacity: 0.2 });
```

This fills the space between each line and the baseline, which is a value,
`'bottom'` or `'top'`. To keep the baseline in view, pass it when you compute the
range: `calculateLineDomain(columns, spec, { areaBaseline: 0 })`. Areas overlap.
They are not stacked.

### Gaps

A row with `NaN` interrupts its line, and so does a row that a filter hides. The
gap shows that something is missing, instead of suggesting values that nobody
measured. A single row between two gaps becomes a dot. `connectGaps: true` draws
the line across.

A pause without any rows is not a gap, because the chart cannot know how often you
measure. Add a row with `NaN` to show one.

### Hover shows every line

`hoverchange` reports the line under the pointer in `line`, and the value of every
line at that position in `values`. That is what a tooltip for a time series needs:

```ts
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover
    ? hover.values.map((value) => `${value.label}: ${value.y}`).join(', ')
    : '';
});
```

The chart marks the values and draws a vertical guide. `theme.hoverGuideColor`
changes its color. While a large table that is not sorted by X is still being put in order, a pointer waits
for its answer until that is done. Commands such as `hoverAtPoint` answer at once.

### Legend

Your app draws the legend. `getLines` returns the label and the look of every line:

```ts
for (const { color: [red, green, blue], label } of plot.commands.getLines()) {
  const item = document.createElement('li');
  item.textContent = label;
  item.style.borderLeft = `12px solid rgb(${red} ${green} ${blue})`;
  legend.append(item);
}
```

To hide a line, pass a spec without it. Give the others a `color`, so that they
keep theirs.

### Line width with the wheel

By default the wheel asks for another line width, and your app decides:

```ts
plot.on('linewidthadjustrequest', ({ delta, lineWidthScale }) => {
  plot.update({ lineWidthScale: stepLineWidthScale(lineWidthScale, delta) });
});
```

### Why peaks stay visible

A line can only be as detailed as the screen. Where many rows share a pixel
column, the chart draws the first, lowest, highest and last of them. These are rows
of your data, not averages, so every peak stays visible and hover finds it. The
idea comes from
[M4: A Visualization-Oriented Time Series Data Aggregation](https://doi.org/10.14778/2732951.2732953)
by Jugel, Jerzak, Hackenbroich and Markl (2014). The implementation is our own.

With many lines, the chart draws those in front first and leaves out what they hide.
Lines further behind share four points between neighboring pixels once an image needs
more than about 750,000 points. The peaks stay. While the view moves, the graphics
card moves an image that is a little larger than the window, and the chart prepares
the next one beside it.

---

## Maps

Show millions of positions and paths, flat or as a globe, over any map or none.

`createMapPlot` draws points, paths, rays and segments over longitude and latitude.
It has the data format, gestures, commands and events of the
[scatter plot](https://m-charts.matthiaslettl.com/docs/guides/scatter.md), and shows them flat or as a globe, turned and
tilted.

```html
<div id="chart" style="height: 420px"></div>
```

```ts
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
```

The chart draws your data. The map below it comes from a library of your choice, or
stays empty as in this example. Without `viewport` the chart shows all rows.

### Put a map below

`createMapLibreBasemap` connects a map of
[MapLibre GL JS](https://maplibre.org/maplibre-gl-js/docs/). m-charts does not
depend on it: install `maplibre-gl` in your application, version 5 or later for globes.

```ts
import { createDefaultMapBindings, createDefaultMapOverlays, createMapLibreBasemap, createMapPlot } from '@matthiaslettl/m-charts';
import { Map } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';

const map = new Map({
  center: [8, 47], container: host, interactive: false, zoom: 6,
  style: 'https://tiles.versatiles.org/assets/styles/gray/style.json',
});
const plot = await createMapPlot(host, { basemap: createMapLibreBasemap(map), columns, spec });
plot.use(createDefaultMapBindings());
plot.use(createDefaultMapOverlays());

// At the end: first the plot, then the map.
plot.dispose();
map.remove();
```

- The plot lies on its own canvas above the whole map, also above its labels.
  Both move in the same frame.
- With `interactive: false` only the bindings of the plot react. A map with
  gestures or controls of its own works too: the plot follows it.
- Without `viewport` the plot starts where the map is. `fitBounds()` shows all rows.
- Change the style of the map at any time. The plot stays as it is.
- Choose the projection with `map.setProjection()`. The plot follows.

**Tiles.** You choose the service and follow its terms. Most ask you to name
their sources, which the attribution control of MapLibre does. The demo uses
[VersaTiles](https://versatiles.org) and [OpenFreeMap](https://openfreemap.org),
which need no key. A tile service sees which area a visitor looks at, but
gets none of your rows.

**PMTiles.** The [map demo](https://m-charts.matthiaslettl.com/m-map) starts with
a world map from an external provider (**Map service**). Under **Map source**,
choose **Demo files** to explore Zurich. The browser reads only the data
needed for the current view from the archives on the demo site. **Terrain**
adds elevation colors and shaded relief to street maps. **3D** by the compass
tilts the view and turns on terrain. Aerial imagery follows the ground and
keeps its colors. **2D** returns to the view from above.

Under **Your sources**, open a PMTiles file from your device or enter its
direct HTTPS address and choose **Open**. You can mix files and URLs for
the basemap, aerial imagery and elevation. Try this with the downloads under
**Demo files**. Local files stay on your device. The demo keeps the addresses
out of shared links. A remote host sees which parts of the archive you request
and must support [HTTP range requests and CORS](https://docs.protomaps.com/pmtiles/cloud-storage).

To try a worldwide archive, select **URL** for a layer, then **Insert URL**.
You can edit the address. Only **Open** contacts the provider.
[Jason Tally](https://tiles.jasontally.com/en/) independently hosts the
Protomaps basemap. [Mapterhorn](https://mapterhorn.com/data-access/) provides
imagery and terrain. Follow the links on the map for the original sources
and their licences. The providers may update or remove these archives.

The application registers the [PMTiles protocol with MapLibre](https://docs.protomaps.com/pmtiles/maplibre).
It can read a URL with HTTP range requests or a
[file selected in the browser](https://pmtiles.io/typedoc/classes/FileSource.html).
The demo supplies the style and fonts. Both PMTiles modes use the same
`createMapLibreBasemap` and work without a tile service.

### Data

| Column | Meaning |
| --- | --- |
| `ids` | One ID per row. |
| `x` | Longitude in degrees. |
| `y` | Latitude in degrees, and every other number that a layer reads, one array per key. |
| `series` | Optional codes from 0 to 65,535. Rows with the same code form one path. |
| `color` with `colorFormat`, `opacity`, `size`, `shape`, `rotation`, `width` | Optional looks of single rows. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` and the other scatter columns | As in the [scatter plot](https://m-charts.matthiaslettl.com/docs/guides/scatter.md#data). |

Use `Float64Array` for positions if meters matter: a `Float32Array` is off by up to
1 m near the 180th meridian. The plot keeps positions exact to a centimeter,
except in the last 200 m before the edge of the flat map.

A row without a finite longitude or latitude is not drawn and interrupts its path.
The flat map ends at [85.05° north and south](https://wiki.openstreetmap.org/wiki/Slippy_map_tilenames),
so rows closer to the poles are drawn there.

For new data pass a new `columns` object to `plot.update({ columns })`, even if
it holds the same arrays.

### Layers

`spec.layers` lists what to draw, from back to front. All layers share the rows,
so a selection marks a row in each of them.

| Type | Draws | Needs |
| --- | --- | --- |
| `point` | One point per row. `angleKey` turns its shape with the map, for example an arrow along a heading. | `yKey` |
| `line` | A path through the rows of each series, in the order of the table. | `yKey` |
| `ray` | A line from each row into a direction. `lengthKey` or `length` in meters. | `yKey`, `angleKey` |
| `segment` | A line from each row to another place, for example from origin to destination. | `yKey`, `endXKey`, `endYKey` |

```ts
const spec: MapPlotSpec = {
  layers: [
    { type: 'line', yKey: 'latitude', width: 1.5, opacity: 0.6 },
    { type: 'ray', yKey: 'latitude', angleKey: 'heading', length: 500, dash: 'dashed' },
    { type: 'point', yKey: 'latitude', size: 3, rowStyles: false, color: [220, 38, 38, 255] },
  ],
  series: [{ label: 'Truck 1' }, { label: 'Truck 2', dash: 'dotted' }],
};
```

Angles are degrees clockwise from north. Each layer can set `color`, `opacity`,
`label`, `visible` and an `id`. Without one, its type is the id, and further layers of
that type get a number, such as `point-2`.
`xKey` takes the longitude from a column in `y` instead of `x`.

| Look | Layer | Series (`spec.series`) | Row (`columns`) | For all |
| --- | --- | --- | --- | --- |
| Color | `color` from 0 to 255 | `color` | `color` | `theme.layerColors` |
| Opacity | `opacity` | `opacity` | `opacity` | `opacityScale` |
| Radius in CSS pixels | `size`, 4 by default | | `size` | `sizeScale` |
| Width in CSS pixels | `width`, 2 by default | `width` | `width` | `sizeScale` |
| Line type | `dash` | `dash` | | |
| Shape | `shape` | | `shape` | |

A row wins over its series, and a series over the layer. Only opacities multiply. `rowStyles: false`
ignores the rows. The default colors are chosen for light maps. Pass
`theme: { layerColors: DEFAULT_MAP_COLORS_DARK }` on dark ones.

Paths and segments are straight on the flat map. They take the shorter way
around the world, also across the 180th meridian. For a great circle add rows
in between, for example with `moveMapPosition`.

Up to 100,000 points of a layer, later rows lie on top of earlier ones. With more, an even
sample of them lies on top, and it stays the same at every zoom.

### View

A view has a `center`, a `zoom`, and optionally a `bearing` and a `pitch` in
degrees. At zoom 0 the world is 512 CSS pixels wide, and every step doubles it,
as in MapLibre.

```ts
plot.commands.fitBounds(); // all rows
plot.commands.fitBounds({ x: { min: 5.9, max: 10.5 }, y: { min: 45.8, max: 47.8 } }, { durationMs: 400 });
plot.commands.setViewport({ center: { x: 8.54, y: 47.37 }, zoom: 12 }, 'programmatic', 'commit', { durationMs: 400 });
plot.commands.centerRow({ sourceIndex: 3 });

plot.on('viewportchange', ({ phase, viewport }) => {
  if (phase !== 'commit') return;
  // The area in view, for example to load only its rows.
  const bounds = plot.commands.getVisibleBounds();
  if (bounds !== null) load(bounds);
});
```

The bounds end just before the horizon of a tilted map, and at the edge of a
globe. `x.max` is above 180 when they cross the antimeridian.

`project` and `unproject` convert between degrees and CSS pixels. Place HTML of
your own above the map with `project` and the event `viewportrender`, which
follows every frame.

The application keeps the earlier views. `viewportundorequest` asks for the last one:

```ts
const views = [plot.commands.getStateSnapshot().viewport];
plot.on('viewportchange', ({ phase, reason, viewport }) => {
  if (phase === 'commit' && reason !== 'programmatic') views.push(viewport);
});
plot.on('viewportundorequest', () => {
  if (views.length > 1) views.pop();
  plot.commands.setViewport(views.at(-1)!, 'programmatic', 'commit', { durationMs: 400 });
});
```

### Globe, tilt, altitude and terrain

`projection: 'globe'` shows the earth as a sphere, which turns into the flat
map as you zoom in. With a basemap set the projection there instead. Only a
globe shows places beyond 85 degrees north and south. A flat map ends there.

Dragging a globe turns it and never changes its size. The same zoom shows a larger
globe closer to the poles, so its zoom falls on the way there. It can therefore go
below `minZoom`, which applies at the equator.

`altitudeKey` names a column with meters. A row then stands above its place on the
ground, which shows once the map is tilted. `segment` layers also take
`endAltitudeKey`. A view that fits all rows stays above the highest of them. For
an area of your own, add its `altitude` in meters to the bounds.

MapLibre can show mountains with
[`setTerrain`](https://maplibre.org/maplibre-gl-js/docs/API/classes/Map/#setterrain).
Its ground then has its real height above the sea, so give your layers altitudes
above the sea as well. Rows without one are drawn at sea level, below the ground.
Mountains and buildings never hide your data, since the plot lies above the map.

### Many rows

- **Points.** Up to 3 million points per layer are drawn at once. Above that, you
  first see an even sample, and as soon as the view rests the plot adds all other
  rows within a moment. Points that others cover completely are left out, which changes
  nothing in the picture. Hover and selection always use all rows, and every selected
  point shows.
- **Paths.** At rest, every way between two rows shows, except those that others hide and
  steps of less than half a pixel. The first picture has the ways in front, and the rest
  follows, up to a few seconds later if one path with 100 million rows crosses the whole map.
  The page stays usable in the meantime.
- **Directions and direct routes.** The first picture has as many as fit into a frame, up to
  500,000 per layer, as an even sample. At rest, all others follow in short steps. Hover and
  selection always use all rows.
- **While the view moves,** a slow graphics card gets fewer points. When that is not enough on a flat
  map without heights, the plot moves its last picture and draws the next one in short steps. At the
  edges, new places then follow a moment later. Without a graphics card, a moving map shows a small
  part of its marks, and the full picture follows once it rests.

The [benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#maps)
have measurements up to 100 million rows.

### Gestures

There are two sets of gestures. Both have the same actions, and you can change
each gesture. [Gestures](https://m-charts.matthiaslettl.com/docs/guides/gestures.md) explains how.

```ts
plot.use(createDefaultMapBindings()); // like the other charts
plot.use(createDefaultMapBindings({ preset: 'maps' })); // like usual maps
plot.use(createDefaultMapBindings({ gestures: { drag: 'pan', wheel: 'zoom' } })); // your own mix
```

| Action | `charts`, the default | `maps` |
| --- | --- | --- |
| Zoom into an area | Drag | `Shift` + drag |
| Zoom | `Ctrl` + wheel | Wheel, double click |
| Move the map | Middle drag | Drag |
| Turn and tilt | `Ctrl` + drag | `Ctrl` + drag, middle drag |
| Select with a rectangle | Right drag | Right drag |
| Select with a lasso | `Space` + right drag | `Space` + right drag |
| Add to the selection | `Ctrl` + right drag | `Ctrl` + right drag |
| Measure a distance | `Shift` + right drag | `Shift` + right drag |
| Show the values of a row | `Shift` + move | Move |
| Mark a row | Double click | `Shift` + double click |
| Size of points and lines | Wheel | `Ctrl` + wheel |
| Undo a zoom | Middle click, `Q` | Middle click, `Q` |
| North to the top | `N` | `N` |
| Clear the selection | `Esc` | `Esc` |
| One finger | Zoom into an area | Move the map, double tap to zoom |
| Hold, then drag | Select | Select |
| Two fingers | Zoom, move and turn | Zoom, move and turn |

To change a set, dispose what `plot.use` returned and use another one. The view
and the selection stay.

The wheel asks for another size, and your application decides:

```ts
plot.on('sizeadjustrequest', ({ delta, sizeScale }) => {
  plot.update({ sizeScale: stepMapSizeScale(sizeScale, delta) });
});
```

### Hover, selection and measuring

`hoverchange` reports the nearest row in `point`, its layer in `layerId` and, in
`stackCount`, how many points share its pixel. It is `null` when nothing is near.
Draw your own tooltip from it.

A rectangle or lasso selects every row with a mark that touches it, also a path
that only crosses it. `selectionchange`, `selectRectangle`, `selectLasso`, their
`Async` versions and the option `selectedSourceIndices` work as in the scatter
plot. Areas are given in degrees or in pixels:

```ts
plot.commands.selectRectangle({ bounds: { x: { min: 5.9, max: 10.5 }, y: { min: 45.8, max: 47.8 } } });
plot.commands.selectRectangle({ kind: 'append', rect: { xCssPx: 20, yCssPx: 20, widthCssPx: 200, heightCssPx: 100 } });
```

An area across the 180th meridian ends above 180: `{ min: 170, max: 190 }`.

Measuring reports meters along the ground and the direction in
`measurementchange`. `measureMapDistance`, `measureMapBearing` and
`moveMapPosition` calculate the same without a plot.

### Pins, legend and overlays

`createDefaultMapOverlays()` draws drag boxes, lassos, distances, pins, and arrows
at the edge towards selected rows out of view. `kinds` limits what it draws, and
`formatMeasurement` changes the text of a distance.

`markers` places pins. Your application owns the list:

```ts
plot.update({ markers: [{ id: 'depot', label: 'Depot', x: 8.54, y: 47.37, draggable: true }] });
plot.on('markerchange', ({ marker, phase }) => {
  if (phase === 'commit') save(marker);
});
```

`plot.commands.getLegend()` lists the label and color of every layer, or of
every series in it.

### Filters and linked plots

`createMapClientDataView({ columns })` filters, transforms and styles resident
rows, as described in [Filters, calculated fields and styles](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md). `series` is a
field of its own. The `size` channel sets the radius of points, or the width of
lines on a map without a `point` layer.

```ts
const view = createMapClientDataView({ columns });
const plot = await createMapPlot(host, { clientView: { view }, columns, spec });
view.addFilter({ id: 'high', predicate: { field: 'altitude', op: 'gte', value: 1000 } });
```

A rule for the look colors every path by its height:

```ts
view.addStyle({
  id: 'height',
  channels: {
    color: { op: 'continuous', field: 'altitude', domain: [0, 12_000], range: ['#2563eb', '#f97316'] },
  },
});
```

A filtered row interrupts its path. `connectGaps: true` on the layer draws the
path across. The arrays of the view must not change while it is attached.

With a view, `createPlotLink` connects the map to the other charts of the same
rows: select an area on the map, and a histogram shows only its rows. See
[Linked plots](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md). `sharedGpu` shares one GPU device between them.

### Live data

`createMapStreamingPlot` shows the first batch at once and appends the rest. It
takes the batches of a [scatter stream](https://m-charts.matthiaslettl.com/docs/guides/streaming.md) with
the spec of a map:

```ts
import { createDefaultMapBindings, createMapStreamingPlot } from '@matthiaslettl/m-charts';

const plot = await createMapStreamingPlot(host, {
  dataSource: { batches: receive(), spec }, // each batch is { columns }
});
plot.use(createDefaultMapBindings());
await plot.streaming.done;
```

New points, ways and directions lie on top of the others until the stream pauses for a few seconds. From then on, the
picture is the one of a map with the same rows.

Batches leave hidden rows out, since a stream does not take an `activeMask`.
Without a `viewport` and a `basemap` the view grows with the rows. Otherwise it
stays, and `viewportPolicy: 'expand'` lets it follow, see
[streaming viewport](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#follow-new-rows).

### Use another map library

A basemap is a small object. The plot sends every view to it, and draws with the
view that the map really shows:

```ts
import type { MapBasemap } from '@matthiaslettl/m-charts';

const basemap: MapBasemap = {
  attach({ onFrame, onViewChange }) {
    // onFrame: call it right after the map drew a frame, so that the data moves in the same one.
    // onViewChange: call it with 'preview' or 'commit' when the map moved on its own.
    myMap.on('render', onFrame);
    return () => myMap.off('render', onFrame);
  },
  getCamera: () => ({ projection: 'mercator', viewport: myMap.getView() }),
  setView: (viewport) => myMap.jumpTo(viewport),
};
```

The map must use Web Mercator tiles. If its zoom counts tiles of 256 pixels,
subtract 1. A map with a camera of its own, such as a globe, also passes its
matrices in `getCamera`, see the types `MapCameraState` and `MapGlobeMatrices`.
A few lines of your own, such as an SVG of coastlines, work the same way.

### Not included

There are no heatmaps, clusters or filled areas on maps yet.

---

## Histograms and bars

Count millions of values into bars, select bars to get their rows, or show bars that you counted yourself.

`createHistogramPlot` counts your rows into bars. It counts again whenever someone
zooms or changes the bar width, so the bars always fit the visible range.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import { createDefaultHistogramAxes, createDefaultHistogramBindings, createHistogramPlot } from '@matthiaslettl/m-charts';

// Response times of a million requests, and the server that answered.
const count = 1_000_000;
const servers = ['Berlin', 'Dublin', 'Oslo'];
const duration = new Float32Array(count);
const server = new Uint8Array(count);
for (let row = 0; row < count; row += 1) {
  server[row] = Math.random() < 0.5 ? 0 : Math.random() < 0.6 ? 1 : 2;
  duration[row] = 40 + server[row]! * 25 + (Math.random() + Math.random() + Math.random()) * 30 - 30 * Math.log(1 - Math.random());
}

const parameters = [
  { key: 'duration', kind: 'numeric' as const, label: 'Duration', unit: 'ms' },
  {
    key: 'server', kind: 'categorical' as const, label: 'Server',
    categories: servers.map((label, encoded) => ({ encoded, label, value: label })),
  },
];
const plot = await createHistogramPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns: {
    ids: Array.from({ length: count }, (_, row) => `request-${row}`), parameters, valuesByParameter: { duration, server },
  },
  spec: {
    mode: 'histogram', parameters,
    subplots: [
      { id: 'duration', label: 'Duration', parameterKey: 'duration' },
      { id: 'server', label: 'Server', parameterKey: 'server' },
    ],
  },
  binSizes: [{ binSize: 5, mode: 'continuous', parameterKey: 'duration', subplotId: 'duration' }],
});
plot.use(createDefaultHistogramBindings());
plot.use(createDefaultHistogramAxes());
```

### Data

A histogram has its own names for the parts of a chart. A **parameter** is a column
that can be counted, and a **subplot** shows one of them:

| Part | Meaning |
| --- | --- |
| `columns.ids` | One stable id per row. |
| `columns.valuesByParameter` | One array per parameter key. |
| `spec.parameters` | Key, kind, label, unit and, for categories, their names. |
| `spec.subplots` | What to show, from top to bottom. |
| `binSizes` | The bar widths. Without them, the chart picks some. |

A parameter is `numeric`, `categorical`, `boolean` or `datetime-ns`. Categories come
as numbers, and `categories` names them, as in the example above. If you know the range
of a column, pass it as `domain`, so that the first bars do not wait for a scan.

For new data, pass a new `columns` object:

```ts
plot.update({
  columns: { ...columns, valuesByParameter: { ...columns.valuesByParameter, duration: newDurations } },
});
```

### Bar width

By default the wheel asks for another width, and your app decides:

```ts
plot.on('binsizeadjustrequest', ({ binSize, delta }) => {
  if (binSize?.mode !== 'continuous') return;
  const width = Math.min(100, Math.max(1, binSize.binSize * (delta > 0 ? 1.25 : 0.8)));
  plot.commands.setBinSizes({ binSizes: [{ ...binSize, binSize: width }] });
});
```

The zoom stays, and only the axis with the counts adapts. To use one width for all
subplots of a parameter, pass `subplotId: ''`. A width for a certain subplot wins over it.

### Selection

Drag with the right button to select bars. A straight drag along the axis takes the bars it
crosses. The event contains the bars and, once they are looked up, the rows in them:

```ts
plot.on('selectionchange', async ({ selectedBinCount, sourceIndicesStatus, sourceIndices }) => {
  if (sourceIndicesStatus === 'pending') {
    // Many rows. The chart collects them only when you ask.
    plot.commands.materializeSelectionSourceIndices();
    return;
  }
  console.log(`${selectedBinCount} bars with ${sourceIndices.length} rows`);
});
```

The lookup changes nothing on the screen, and reports the rows in a second
`selectionchange`. A selection means rows, not bars: after a zoom, the chart marks the
same rows in the new bars. Rows that arrive later in the same bar are not selected.

`plot.commands.selectBins(...)` selects from your own code.

### Colors within the bars

`columns.color` splits each bar by the color of its rows. For colors by rule, use a
[client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md):

```ts
view.addStyle({
  id: 'by-server', channels: { color: { op: 'hashedColor', field: 'server' } },
});
```

### Bars that you counted yourself

If your database has already counted, pass the bars. The chart then skips the counting:

```ts
import {
  createDefaultHistogramAxes, createDefaultHistogramBindings, createHistogramPlot, normalizeHistogramBarSeries,
} from '@matthiaslettl/m-charts';

const parameters = [{ key: 'weekday', kind: 'categorical' as const, label: 'Weekday' }];
const plot = await createHistogramPlot(document.querySelector<HTMLElement>('#chart')!, {
  aggregation: normalizeHistogramBarSeries({
    subplotId: 'orders', parameterKey: 'weekday',
    bins: [
      { categoryValue: 'Mon', count: 120 }, { categoryValue: 'Tue', count: 98 }, { categoryValue: 'Wed', count: 143 },
    ],
  }),
  spec: { mode: 'bar', parameters, subplots: [{ id: 'orders', label: 'Orders', parameterKey: 'weekday' }] },
});
plot.use(createDefaultHistogramBindings());
plot.use(createDefaultHistogramAxes());
```

Such bars know no rows. Selections contain the bars and a filter for your server, and
filters in the browser are not possible.

### Hover

```ts
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover ? `${hover.bin.count} rows` : '';
});
```

After new data or a filter, the chart clears the hover without an event, because the
same bar may mean other rows. Read `plot.commands.getStateSnapshot().hover` if you
keep a tooltip open.

### What to expect with many rows

- All rows count, always. From about 4 million rows on, the first image shows bars estimated from a
  sample, and the exact ones take their place a moment later. Whatever reads the counts, such as
  `commands.getRenderSnapshot()`, gets the exact ones at once.
- The numbers behind a bar, such as `sourceIndices` or the counts per color, are only worked out when
  you read them. Reading `sourceIndices` of a selection with millions of rows writes a list of that length.
- Counting is fastest with typed arrays, and in shared memory on
  [all processor cores](https://m-charts.matthiaslettl.com/docs/guides/speed.md#use-all-processor-cores). With WebGPU, the graphics card counts
  as well. [Who counts](https://m-charts.matthiaslettl.com/docs/explanation/renderers.md#who-counts) has the details.

---

## Parallel coordinates

Compare many columns at once. Each row is a line across all axes, and brushes narrow the rows down.

`createParallelPlot` draws one vertical axis per column, and one line per row. It shows
which values go together across many columns. The idea goes back to
[Alfred Inselberg](https://doi.org/10.1007/BF01898350) (1985).

```html
<div id="chart" style="height: 420px; margin: 12px 24px 40px"></div>
```

```ts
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
```

Drag with the right button on an axis to keep only a part of it. Several parts of one
axis add up, and several axes narrow each other down.

### Data

This chart takes `buffers`. Create them once from your columns:

```ts
import { createParallelPlotBuffers } from '@matthiaslettl/m-charts';

const buffers = createParallelPlotBuffers({
  ids: ['row-1', 'row-2'],
  axisOrder: ['latency', 'throughput', 'healthy'],
  axes: [
    { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
    { key: 'throughput', kind: 'numeric', label: 'Throughput' },
    { key: 'healthy', kind: 'boolean', label: 'Healthy' },
  ],
  valuesByAxis: {
    latency: new Float32Array([12, 20]), throughput: new Float32Array([900, 840]), healthy: [true, false],
  },
});
```

An axis is `numeric`, `categorical`, `boolean` or `datetime-ns`. `axisOrder` decides
which axes to show and in which order. A row with a missing value runs through a
separate lane below the axes. For new data, create new buffers and pass them to
`plot.update({ buffers })`. With a [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md), only the order of the axes can
change that way: `plot.update({ buffers: { ...buffers, axisOrder } })` moves them and keeps filters, colors and
brushes. For new data, create the view and the chart again.

### Axes and brushes

The brushes need axes that can be grabbed. The default axes draw them, and the hit test
finds them:

```ts
plot.use(createDefaultParallelAxes());
plot.use(createDefaultParallelBindings({ brushHitTest: createParallelDomBrushHitTest() }));
```

The names of the axes are below the chart. Leave about 2 rem of space there, or hide
them with `title: false`. For axes of your own, pass your own `brushHitTest`.

### Selection

```ts
plot.on('selectionchange', ({ selectedCount, sourceIndices, filters }) => {
  console.log(selectedCount, sourceIndices, filters);
});
plot.commands.commitBrushIntervals({ latency: { min: 0, max: 15 }, healthy: { min: 0.5, max: 1.5 } });
```

Intervals use the values of the axis. `filters` describes the same choice as conditions
for a server. During a drag of your own, call `previewBrushIntervals` and commit at the
end.

Unlike in the other charts, `plot.update({ brushIntervals })` reports events, as if
someone had brushed.

### Zoom one axis

Dragging along an axis zooms only this axis, and the rows outside continue in lanes above
and below. The small buttons there bring one end back. From your code:

```ts
plot.commands.setAxisViewports({ latency: { min: 0, max: 50 } });
plot.commands.undoAxisViewport();
plot.commands.resetAxisViewports();
```

A zoom does not change which rows are selected.

### Many lines

Up to two million line segments, about 500,000 rows with five axes, the chart draws every
line. Above that, single lines would only fill the space. It then counts for each pair of
neighboring axes how many rows go from each pixel to each other pixel, and draws these
counts. Every row is in the picture, and lines with a large share of the rows stay sharp.

While someone drags an axis or zooms, the chart draws from the same counts, so it stays
fluid with 100 million rows as well. After a filter or a new color, the first picture can come from a
sample, and the exact one replaces it a moment later. If a slider changes a filter or a color, the picture
follows it from such samples, and is exact when it rests.
[All processor cores](https://m-charts.matthiaslettl.com/docs/guides/speed.md#use-all-processor-cores) and
[small types](https://m-charts.matthiaslettl.com/docs/guides/speed.md#prepare-the-data) help this chart most.

Counting rows per pair of axes and drawing these counts is also how
[Stumpfegger and others](https://doi.org/10.1016/j.cag.2022.10.008) (2022) show billions of rows. They
build on the binned plots of Matej Novotny and Helwig Hauser (2006).

These options change that, and can only be set at creation:

| Option | Default | Meaning |
| --- | --- | --- |
| `renderMode` | `'auto'` | `'direct'` always draws every line, `'density'` only the counts. |
| `directSegmentLimit` | 2,000,000 | Where `auto` switches. |
| `binResolution` | One per row of pixels | Steps per axis when counting. |
| `representativeRecordLimit` | 120,000 | Lines that stand for all rows if WebGL2 cannot count on this device. |

Selections and hover always cover all rows. `Shift` and moving the mouse highlights every
line near the pointer, also those hidden in the density.

### Line opacity

The keys `+`, `-` and `0` ask for another opacity, and your app decides:

```ts
plot.on('lineopacityadjustrequest', ({ adjustment, currentScale }) => {
  const scale = adjustment === 'reset' ? 1 : currentScale * (adjustment === 'increase' ? 1.25 : 0.8);
  plot.commands.updateLineOpacityScale(scale);
});
```

---

## Tables

Scroll, sort, select and zoom hundreds of millions of rows, with the gestures and links of the charts.

`createTablePlot` shows rows and columns with the values of the other charts. It has
their data format, gestures, commands and events, and stays fluid with hundreds of
millions of rows. Zoom out until all rows fit, and the text turns into bars and colors.

This example enables [cell selection](https://m-charts.matthiaslettl.com/docs/guides/tables.md#select-and-copy). Drag across a few distances
and fares, then copy with `Ctrl+C` or `⌘C`. Use the checkboxes to select whole rides.

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import { createDefaultTableBindings, createTablePlot, TABLE_CELL_GESTURES } from '@matthiaslettl/m-charts';

// A million taxi rides. Click a header to sort, and turn the wheel with Ctrl to zoom out.
const count = 1_000_000;
const zones = ['Airport', 'Harbor', 'Midtown', 'Old Town', 'University'];
const zone = new Uint8Array(count);
const distance = new Float32Array(count);
const fare = new Float32Array(count);
const profit = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  zone[row] = Math.floor(Math.random() * zones.length);
  distance[row] = -6 * Math.log(1 - Math.random()) + (zone[row] === 0 ? 12 : 0);
  fare[row] = 3 + distance[row]! * 2.2 + Math.random() * 5;
  profit[row] = fare[row]! * (Math.random() - 0.3);
}

const plot = await createTablePlot(document.querySelector<HTMLElement>('#chart')!, {
  checkboxes: true,
  columns: {
    // The names of the codes.
    axisByColumn: {
      zone: {
        kind: 'categorical', columnKey: 'zone', parameterName: 'zone', title: 'Zone', domain: { min: 0, max: zones.length - 1 },
        categories: zones.map((label, encoded) => ({ encoded, label, value: label })),
      },
    },
    values: { zone, distance, fare, profit },
  },
  spec: {
    columns: [
      { key: 'zone', label: 'Zone', pinned: true, width: 130 },
      { key: 'distance', label: 'Distance', unit: 'km', width: 120 },
      { key: 'fare', label: 'Fare', unit: '$', bar: true, width: 160 },
      {
        key: 'profit', label: 'Profit', unit: '$', bar: true, width: 160,
        cellStyle: (value) => (Number(value) < 0 ? { color: '#e11d48' } : undefined),
      },
    ],
  },
});
plot.use(createDefaultTableBindings({ preset: 'tables', gestures: TABLE_CELL_GESTURES }));
```

The table draws its rows on a canvas. It needs neither WebGPU nor WebGL2, and has no
`renderer` option. The header consists of normal elements, so your buttons and
filters fit in. The host needs a height. Without `spec` the table shows every column.

### Data

| Column | Meaning |
| --- | --- |
| `values` | One array per column: numbers, big integers, texts, booleans, or `null` for missing values. |
| `ids` | Optional ID of each row. |
| `axisByColumn` | What encoded numbers mean, such as timestamps and category codes. The same descriptions as in the columns of a scatter plot. |
| `color` with `colorFormat`, `opacity` | Optional looks of single rows, as in the other charts. |
| `rowCount` | The length of the first column by default. |
| `sourceIndex`, `activeMask`, `recordIdentityBySourceIndex` | As in the [scatter plot](https://m-charts.matthiaslettl.com/docs/guides/scatter.md#data). |

The table reads your arrays and never copies or changes them. Row 5 is the same
row in every chart with these arrays. `createTableColumns(columns)` turns the
columns of a scatter plot, a line plot or a map into those of a table.

**Times** are nanoseconds since 1970, for example in a `BigInt64Array` with
`kind: 'datetime-ns'`. The table shows them in UTC, or as `format` says:

```ts
const pickup: TableColumnSpec = {
  key: 'pickup', kind: 'datetime-ns',
  format: (ns) => typeof ns === 'bigint' ? new Date(Number(ns / 1_000_000n)).toLocaleString() : '',
};
```

Encoded times and category codes with an entry in `axisByColumn` need no `kind`.
`format` and `cellStyle` then get the decoded value.

Prefer typed arrays, and category codes instead of repeated texts. Both need less
memory and sort faster. For new data pass a new `columns` object to
`plot.update({ columns })`. When you remove rows, the later ones move up, so pass
the new `selectedSourceIndices` and `selectedCellRanges` along with them.

### Columns

| Setting | Default | Effect |
| --- | --- | --- |
| `key` | | The column in `values`. |
| `id` | `key` | Its name in commands and events. |
| `label`, `unit` | the title in `axisByColumn`, or `key` | Text of the header. |
| `format` | by the kind of value | `(value, row) => string` |
| `kind` | detected | `'numeric'`, `'datetime-ns'`, `'boolean'` or `'categorical'`, which also covers free text. |
| `align` | numbers on the right | `'left'`, `'center'` or `'right'` |
| `width`, `minWidth`, `maxWidth` | fits the content, `48`, none | In CSS pixels. |
| `pinned` | `false` | Comes first and stays in place while the others scroll. |
| `bar` | `false` | A bar behind the number. `domain` sets where it begins and ends. |
| `sortable` | `true` | `false` ignores clicks on the header. |
| `font`, `cellStyle`, `render` | none | See below. |

Pinned columns scroll with the others when they would take more than 60% of the
width, as on a phone.

`locale` sets the format of numbers and the order of texts, `en` by default.

### Fonts and colors

The table takes the font and the text color of the page, and a monospace font for
numbers and times. Set others for the table, for numbers, or for one column. The
header follows your CSS.

```ts
plot.update({
  font: { family: 'Inter, sans-serif', size: 14 },
  numberFont: { family: 'Inter, sans-serif', size: 14 },
  theme: { barColor: '#0e749033', selectionColor: '#b45309' },
});
```

Load web fonts in your page as usual. The table draws again when they arrive.

**Rows.** `columns.color` marks rows, for example those that need attention.
`rowColor` says how: `'mark'`, the default, is a stripe at the start of the row,
`'background'` a light tint and `'text'` colors the text. A transparent color
leaves a row as it is, and an `opacity` below 1 fades it.

**Cells.** `cellStyle` colors single cells:

```ts
const profit: TableColumnSpec = {
  key: 'profit', cellStyle: (value) => Number(value) < 0 ? { color: '#b91c1c' } : undefined,
};
```

It runs for the visible cells of every frame, so keep it cheap. Do not use color
alone to say something.

### Elements of your own

`render` fills an element of the page in every visible row: an icon with a
tooltip, a button, a link or a small chart. Such a column needs an `id`, but no values.

```ts
const info: TableColumnSpec = {
  id: 'info', label: '', width: 44,
  render(element, { sourceIndex }) {
    const button = document.createElement('button');
    button.textContent = 'i';
    button.setAttribute('aria-label', `Details of row ${sourceIndex}`);
    button.onclick = () => openDetails(sourceIndex);
    element.replaceChildren(button);
  },
};
```

A few elements serve all rows. While you scroll, `render` runs again with the next
row, so replace what an earlier row left. A returned function runs before that.
Clicks on buttons and links stay with them, and everything else in the element
belongs to the gestures of the table. The overview hides the elements.

`getHeaderSlot` returns an element in the header of a column for filters or
menus. It moves with the column:

```ts
plot.commands.getHeaderSlot('fare')?.append(filterButton);
```

`plot.overlayElement` lies above the rows. The event `viewportrender` reports after
every frame where rows and columns are, for elements that follow them.

### Sort

A click on a header sorts ascending, then descending, then not at all. `Shift` or
`Ctrl` + click adds a column.

```ts
await plot.commands.setSort([{ columnId: 'zone', direction: 'ascending' }, { columnId: 'fare', direction: 'descending' }]);
plot.on('sortchange', ({ sort }) => save(sort));
```

Missing values always come last, and rows with the same value keep their order.
The first rows of the new order show at once, also with 100 million rows, since the
table only looks for the rows in view, and for others once you scroll to them. All rows are
sorted first if a column is no typed array or has more than 4,096 categories, or if the page
does not allow WebAssembly. That runs in small steps. Until the new order is ready, the table
shows the old one, and `isOrdering` in `getStateSnapshot()` is `true`. The option `sort` sets the first order. To
reset the view in that time, use `commands.fitRows()`. A `viewport` in `update`
that repeats the last reported view counts as passed back and changes nothing.

To let a server sort, set `sortable: false` for the columns, handle a click on the
header yourself with `headerGestures: { click: 'event' }`, and pass the new
`columns`.

### Move, resize, pin and store columns

Dragging a header moves the column, dragging its edge changes the width, and a
double click there fits the content. `columnlayoutchange` reports the result, and
the application stores it where it wants:

```ts
const stored = localStorage.getItem('columns');
const plot = await createTablePlot(host, { columns, spec, columnLayout: stored === null ? undefined : JSON.parse(stored) });
plot.on('columnlayoutchange', ({ layout, phase }) => {
  if (phase === 'commit') localStorage.setItem('columns', JSON.stringify(layout));
});
```

The commands `moveColumn`, `setColumnWidth`, `setColumnPinned`, `setColumnHidden`,
`setColumnLayout` and `fitColumn` do the same from your own controls.

### Zoom and the overview

A drag over rows fills the height with them, like a zoom into a chart. The other
rows stay above and below, and you can scroll to them. Rows never get higher than
normal, so a drag over a few rows of normal height only scrolls there. A new
sort goes back to the first row and keeps the height. The action
`isolate` hides the others instead, until the zoom is undone:
`gestures: { drag: 'isolate' }`. `zoomToRows()` does the same for any rows. To keep
only some rows for longer, use a [filter](https://m-charts.matthiaslettl.com/docs/guides/tables.md#filters-and-linked-plots).

`Ctrl` + wheel makes the rows flatter or higher. Below 14 pixels a row has
no room for text. Numbers then become bars and texts become colors. When several
rows share a line, it shows the range of their numbers and how often each text
occurs. `showOverview()` goes there directly, and `fitRows()` returns.

A sorted table in the overview shows how the other columns go along with the
sorted one.

As for the other charts, the application keeps the earlier views:

```ts
const earlier: TableViewport[] = [];
let current = plot.commands.getStateSnapshot().viewport;
plot.on('viewportchange', ({ phase, reason, viewport }) => {
  if (phase !== 'commit') return;
  if (reason === 'rectangle-zoom' || reason === 'zoom') earlier.push(current);
  current = viewport;
});
plot.on('viewportundorequest', () => {
  const view = earlier.pop();
  if (view !== undefined) plot.commands.setViewport(view);
});
```

A viewport has `top`, the position of the first visible row, `left` in pixels,
`rowHeight`, and `rows`, the only rows that show, or `null` for all. A `rowHeight` of 0 shows all
rows at once, no matter how many there are later. Store it instead of the current
height when a view should come back as the overview.

### Gestures

There are two sets of gestures. Both have the same actions, and you can change
each gesture. [Gestures](https://m-charts.matthiaslettl.com/docs/guides/gestures.md) explains how.

```ts
plot.use(createDefaultTableBindings()); // like the other charts
plot.use(createDefaultTableBindings({ preset: 'tables' })); // like usual tables
plot.use(createDefaultTableBindings({ gestures: { 'double-click': 'event' } })); // your own mix
```

| Action | `charts`, the default | `tables` |
| --- | --- | --- |
| Zoom into rows | Drag | `Shift` + drag |
| Select rows | Right drag | Drag, right drag |
| Add rows | `Ctrl` + right drag | `Ctrl` + drag, `Ctrl` + right drag |
| Select one row, a range, or add one | Click, `Shift` + click, `Ctrl` + click | the same |
| Scroll | Wheel, middle drag, scrollbars | the same |
| Scroll sideways | `Shift` + wheel, or a trackpad | the same |
| Flatter or higher rows | `Ctrl` + wheel | the same |
| Highlight a row | `Shift` + move | Move |
| Undo a zoom | Middle click, `Q` | the same |
| Clear the selection | `Esc` | the same |
| Move the focus | Arrows, `Page Up`, `Page Down`, `Home`, `End` | the same |
| Select with the keyboard | `Space`, `Shift` + arrows, `Ctrl` + `A` | the same |
| Copy | `Ctrl` + `C` | the same |
| One finger | Scroll, tap to highlight | Scroll, tap to select |
| Hold, then drag | Select | Select |
| Two fingers | Flatter or higher rows | the same |

With the focus in the header, `Enter` sorts, `Alt` + arrows change the width, and
`Alt` + `Shift` + arrows move the column. On a Mac, `Cmd` works like `Ctrl`.

`headerGestures` and `checkboxGestures` change the gestures there.

### Hover, menus and jumps

`hoverchange` reports the row, and the cell with its text, value and place on the
screen. It is `null` when nothing is below the pointer.

Row numbers are the same in every chart, so a hover in the table can mark the row
elsewhere, and the other way round:

```ts
plot.on('hoverchange', (hover) => {
  // The other chart reports what a command marks as well. Ignore that answer.
  if (hover?.source !== 'programmatic') scatter.commands.setHoverSourceIndex(hover?.point.sourceIndex ?? null);
});
scatter.on('hoverchange', (hover) => {
  if (hover?.source !== 'programmatic') plot.commands.setHoverSourceIndex(hover?.point.sourceIndex ?? null);
});
```

For a menu of your own, assign a gesture to `'event'` and ask what is there:

```ts
plot.use(createDefaultTableBindings({ gestures: { 'right-click': 'event' } }));
plot.on('gesture', ({ gesture, point }) => {
  if (gesture !== 'right-click' || point === undefined) return;
  const cell = plot.commands.getCellAtPoint(point);
  if (cell !== null) openMenu(cell.rect, cell.columnId, cell.sourceIndex);
});
```

`scrollToRow({ sourceIndex })` brings a row into view and marks it for a moment,
for example the point that somebody clicked in a chart. It returns `false` if a
filter or a zoom hides the row.

### Select and copy

`selectionchange`, `selectRows`, `selectAll`, `clearSelection` and the option
`selectedSourceIndices` use the row numbers of the other charts. Marks beside the
scrollbar show where the selected rows are.

`checkboxes: true` adds a box before each row, and one in the header for all
visible rows. The boxes show the same selection as the rows. A click adds a row, and a drag
over them adds several. The table reports what is selected. Actions such as delete
or export belong to your application.

You can bind the same row range as a `Shift` + click to any key. For example,
check a row, click another cell to focus it, then press `Shift` + `Space`.
The table selects both rows and every row between them in the current order.

```ts
plot.use(createDefaultTableBindings({
  gestures: {
    click: 'focus',
    'shift+key:space': { action: 'select', range: true },
  },
}));
```

The checkbox, `Space` and the start of a row drag set the same row anchor.
Focusing a cell keeps it. If the anchor is missing or hidden, selection starts
at the focused row. Add `kind: 'append'` to keep previously selected rows.
Neither preset binds a key to this action by default.

#### Cells

To select individual values, add `TABLE_CELL_GESTURES` to either preset. You can
override any entry or assign just `drag: 'select-cells'` and `click: 'focus'`.

```ts
plot.use(createDefaultTableBindings({ preset: 'tables', gestures: TABLE_CELL_GESTURES }));
```

| Action | With cell gestures |
| --- | --- |
| Focus a cell and keep both selections | Click or tap |
| Mark a block | Left drag, or hold and drag on touch |
| Add a cell or another block | `Ctrl` or `⌘` + click or drag |
| Extend or shrink the active block | `Shift` + arrow, click, Page Up, Page Down, Home or End |
| Select rows | Right drag or checkboxes |
| Cancel a drag, then clear cells, then rows | `Esc`, one step per press |

Moving the focus on its own keeps all blocks and sets a new starting cell.
The next `Shift` range replaces the selection. To add that range instead,
hold `Ctrl` or `⌘` as you `Shift` + click.

Use the same rows as in `selectRows` and add column IDs. Positions include both
ends. A block keeps the same source rows and column IDs through sorts, moves and
filters. `setFocusedCell` reveals a cell, returns `false` for one missing or hidden,
and accepts `null` to clear the focus.

```ts
const { commands } = plot;
commands.selectCells({ from: 0, to: 4, columnIds: ['distance', 'fare'] });
commands.selectCells({ sourceIndices: [12, 27], columnIds: ['profit'], kind: 'append' });
commands.setFocusedCell({ columnId: 'distance', sourceIndex: 12 });
const text = commands.getSelectionText({ target: 'cells', headers: true });
```

`cellselectionchange` and `onCellSelectionChange` report all blocks in `ranges`.
Read them from `getStateSnapshot().selectedCellRanges`, restore them silently
with `plot.update({ selectedCellRanges: ranges })`, or clear them with
`clearCellSelection()`. Cell gestures leave row selections, linked plots and
`selectionchange` alone, even during a drag. `clearSelection()` clears rows only.

#### Copy

`getSelectionText()` returns tab-separated text. `copySelection()` and `Ctrl+C`
or `⌘C` write it to the clipboard. With both rows and cells selected, the last
selection made in the table wins. A focus change or an update from a linked plot
keeps that choice. Both commands take `target: 'cells'` or `target: 'rows'` to
choose explicitly. With the default `'auto'` and no selection, `copySelection()`
copies the focused cell as plain text, preserving tabs and line breaks.
`getSelectionText()` returns an empty string in that case.

The text uses the current table order and formatting. Only selected rows and
value columns that are still shown participate, including those outside the
viewport. Across blocks, missing intersections stay empty and overlaps appear
once. For example, selecting just the distance of one ride and the fare of
another gives two rows with one empty field each. `headers: true` adds labels
and units. `maxRows` defaults to 100,000. The `copy` event reports the row count,
truncation and success. If all selected values are hidden, the clipboard stays as it was.

### Filters and linked plots

`createTableClientDataView({ columns })` filters, transforms and styles the rows,
as described in [Filters, calculated fields and styles](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md):

```ts
const view = createTableClientDataView({ columns });
const plot = await createTablePlot(host, { clientView: { view }, columns, spec });
view.addFilter({ id: 'expensive', predicate: { field: 'fare', op: 'gte', value: 30 } });
```

A style colors whole rows, and `rowColor` says how:

```ts
view.addStyle({
  id: 'zone',
  channels: {
    color: { op: 'categorical', field: 'zone', values: { Airport: '#00b894', City: '#257de0' } },
  },
});
plot.update({ rowColor: 'background' });
```

With a view, `createPlotLink` connects the table to the charts of the same rows. A
drag over a histogram then filters the table. `link.connect('table', plot, { filters: false })`
lets the selection in the table only mark rows, without hiding them in the
charts. See [Linked plots](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md).

A quick filter in the header is a histogram or an input of your own in a header
slot, which edits the view. The [demo](https://m-charts.matthiaslettl.com/m-table) shows it.

### Live data

```ts
import { createDefaultTableBindings, createTableStreamingPlot } from '@matthiaslettl/m-charts';

const plot = await createTableStreamingPlot(host, {
  dataSource: { batches: receive(), spec }, // each batch is { columns }
  viewportPolicy: 'expand', // keeps the newest rows in view
});
plot.use(createDefaultTableBindings());
await plot.streaming.done;
```

Following pauses when somebody scrolls or zooms, not for a selection, and
`plot.streaming.setViewportFollowing(true)` continues and goes back to rows of normal height, see [streaming viewport](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#follow-new-rows).
New rows join a sorted table in their place, so there is no newest end to follow.
Batches leave hidden rows out, since a stream does not take an `activeMask`. All of
them encode a column in the same way, with the same scale and origin from the first
batch on. Only new categories can join.

### Accessibility

Screen readers get a real table with the visible rows, the position of each row,
the sort and the selection. The table takes the keyboard focus, and everything
except the free placement of a drag also works with keys. Set `label` to the name
of the table, and `selectAllLabel` to a translation. The keys
follow the [pattern for grids](https://www.w3.org/WAI/ARIA/apg/patterns/grid/) of the W3C.
The table respects
[reduced motion](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion)
and has larger targets for fingers.

### How it stays fast

- The table only touches the rows in view, so the number of rows does not matter
  while you scroll.
- After a sort, the table looks at a sample of the rows to estimate which values are in view, and
  finds their rows in one pass. The idea comes from
  [Floyd and Rivest](https://doi.org/10.1145/360680.360691) (1975). A list of all
  rows in their order only follows for the overview, or when you look at many places. A radix sort makes it in the
  background. Above about 500 million rows, it would not fit into the memory of a browser, so the table goes on
  looking for the rows in view. While the sorted overview uses a sample, it can miss
  individual cell marks. Copying still includes those cells.
- A row selection is one bit per row. It only becomes a list when you read `sourceIndices`. The marks next to the
  scrollbar come from counts, also in a sorted table.
- A cell block stores its rows once for all its columns. A short drag needs only a short list of row numbers.
- The overview reads prepared summaries of 128 rows each, for every column. They
  are made in the background once you zoom out, in at most 5 ms per frame.

The [benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md#tables)
have measurements up to 100 million rows.

The overview follows the idea of the [Table Lens](https://doi.org/10.1145/191666.191776)
by Ramana Rao and Stuart K. Card (1994). [HighTable](https://rednegra.net/blog/20260212-virtual-scroll/)
describes how a scrollbar can cover more rows than a browser can lay out. The code
of m-charts is its own.

### Not included

The table does not edit cells, group rows or load them from a server.

---

## Load data

Turn JSON, CSV, Parquet or a database result into the columns that a chart reads.

The charts load nothing themselves. They read typed arrays, one per column, and any
format can become that. This page shows the usual ways.

### From a list of objects

This works for up to about a million rows. Fill the arrays in one loop:

```ts
interface Ride { id: string; distance: number; fare: number | null }
const response = await fetch('/api/rides');
const rides: Ride[] = await response.json();

const ids: string[] = [];
const x = new Float32Array(rides.length);
const fare = new Float32Array(rides.length);
rides.forEach((ride, row) => {
  ids.push(ride.id);
  x[row] = ride.distance;
  fare[row] = ride.fare ?? NaN; // NaN means missing
});
const columns = { ids, x, y: { fare } };
```

### From Parquet, Arrow or DuckDB

These formats already store columns, so little work is left. This is how a query in
[DuckDB-Wasm](https://duckdb.org/docs/stable/clients/wasm/overview) becomes a chart:

```js
const result = await connection.query(
  'SELECT distance::FLOAT AS distance, fare::FLOAT AS fare FROM rides',
);
const columns = {
  ids: Array.from({ length: result.numRows }, (_, row) => String(row)),
  x: result.getChild('distance').toArray(),
  y: { fare: result.getChild('fare').toArray() },
};
```

Cast in the query. A `FLOAT` arrives as a `Float32Array`, while a `BIGINT` or
`DECIMAL` would arrive in a type that charts cannot draw. For missing values, the
[Arrow format](https://arrow.apache.org/docs/format/Columnar.html) leaves open which number
stands in the array. Replace them in the query as well, for example with
`coalesce(fare, 'nan')::FLOAT`.

### From CSV

Use a parser that you like, in a [web worker](https://m-charts.matthiaslettl.com/docs/guides/loading-data.md#large-files) for large files. Then fill the
arrays as above. The [explorer of the demo](https://m-charts.matthiaslettl.com/explorer)
opens CSV and Parquet files, also from your server with `/explorer?file=https://…` if the server
[allows other websites](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS). Its first
rows appear while the rest is on its way. The source shows how to
[detect dates, categories and decimal commas](https://github.com/MatthiasLettl/m-charts/blob/main/apps/demo/src/data/readings.ts)
and how to
[read a large file in several workers](https://github.com/MatthiasLettl/m-charts/blob/main/apps/demo/src/data/loadTable.ts).

### Which array for which value

| Value | Array |
| --- | --- |
| Measurements | `Float32Array`. It has about seven digits, which is more than a screen shows. |
| Times in milliseconds, coordinates | `Float64Array`. `Float32Array` would round times to minutes. |
| Times in nanoseconds | `BigInt64Array`, see [Categories and dates](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#categories-and-dates). |
| Categories, up to 256 | `Uint8Array` with codes, and the names separately. |
| Yes or no | `Uint8Array` with 0 and 1. |
| Missing | `NaN` in the float arrays. |

How to name categories and times on an axis is described under
[Categories and dates](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#categories-and-dates).

### Large files

- **Parse in a [worker](https://developer.mozilla.org/en-US/docs/Web/API/Worker)** and send the arrays
  as [transferable objects](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects),
  which copies nothing:
  `postMessage(columns, [columns.x.buffer, columns.y.fare.buffer])`. Columns in
  [shared memory](https://m-charts.matthiaslettl.com/docs/guides/speed.md#use-all-processor-cores) need no transfer, and several workers can fill
  them at once.
- **Send columns, not JSON.** Ten million rows with two `Float32` columns are 80 MB as
  binary data, and several times that as JSON.
- **Show the first rows early.** With [live data](https://m-charts.matthiaslettl.com/docs/guides/streaming.md), the chart starts with
  the first batch.
- **Keep the ids short.** Strings use more memory than all numbers of a row. If a row
  number is enough, create the ids when you need them, see
  [Speed](https://m-charts.matthiaslettl.com/docs/guides/speed.md#memory).

### From a server, all rows

The fastest way is one binary file per column, as the browser has nothing to parse then. Write each
part to its place while it arrives. That needs no second copy of the column, and the memory can be
shared between the processor cores:

```ts
async function loadColumn(url: string, rowCount: number, signal?: AbortSignal) {
  const { body, ok, status } = await fetch(url, { signal });
  if (!ok || body === null) throw new Error(`The server answered with ${status}.`);
  const byteLength = rowCount * Float32Array.BYTES_PER_ELEMENT;
  const bytes = new Uint8Array(globalThis.crossOriginIsolated ? new SharedArrayBuffer(byteLength) : new ArrayBuffer(byteLength));
  const reader = body.getReader();
  let length = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    bytes.set(part.value, length);
    length += part.value.length;
  }
  if (length !== byteLength) throw new Error(`Expected ${byteLength} bytes and got ${length}.`);
  return new Float32Array(bytes.buffer);
}
const [x, fare] = await Promise.all([loadColumn('/rides/distance.f32', rowCount), loadColumn('/rides/fare.f32', rowCount)]);
```

To see the first rows before the last ones arrive, send the rows in batches and use
[live data](https://m-charts.matthiaslettl.com/docs/guides/streaming.md). CSV and Parquet files from a server work like local ones, since the
body of a response is a stream as well.

### From a server, only what is needed

A chart takes many millions of rows, and a database may have more. Then load the aggregate or
the range that people look at. `viewportchange` with `phase: 'commit'` tells you the
visible range, and the `filters` in `selectionchange` describe a selection as conditions
for your query:

```ts
let latest = 0;
plot.on('viewportchange', async ({ viewport, phase }) => {
  if (phase !== 'commit') return;
  const request = latest += 1;
  const next = await loadRange(viewport.x.min, viewport.x.max);
  // A slow answer must not replace a newer one.
  if (request === latest) plot.update({ columns: next });
});
```

---

## Filters, calculated fields and styles

Filter rows, compute new fields and style by rule in the browser, without touching the source data.

A **client data view** sits between your columns and a chart. It keeps the source as it
is, and describes on top which rows to show, which fields to compute and how rows look.
Changing it needs no server and does not load the data into the graphics card again.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<label>Show fares up to <input id="limit" type="range" min="5" max="120" value="120" /> $<output id="value">120</output></label>
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterClientDataView, createScatterPlot,
} from '@matthiaslettl/m-charts';

const count = 500_000;
const distance = new Float32Array(count);
const fare = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  distance[row] = 30 * Math.random() ** 2;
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
```

Use one when people explore the same data for a while. If your server prepares what to
show, you do not need it.

### Create and attach

Each chart has its own function to create a view. Pass the view when you create the chart:

```ts
const view = createScatterClientDataView({
  columns,
  fields: {
    // Columns that the chart does not draw, for filters and colors.
    driver: { kind: 'categorical', values: drivers },
    isShared: { kind: 'boolean', values: sharedRides },
  },
});
const plot = await createScatterPlot(host, { ...options, clientView: { view }, columns });
```

| Chart | Function | Fields that already exist |
| --- | --- | --- |
| Scatter | `createScatterClientDataView` | `xKey`, or `x` without one, and the keys of `y` |
| Lines | `createLineClientDataView` | As for scatter, and `series` |
| Map | `createMapClientDataView` | As for scatter, and `series` |
| Histogram | `createHistogramClientDataView` | The keys of `valuesByParameter` |
| Parallel coordinates | `createParallelClientDataView` | The axes |
| Table | `createTableClientDataView` | The columns |

A view belongs to one set of rows. For new rows, create a new view and a new chart. A
[live chart](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#filter-compute-and-style-live-rows) makes a view for its growing rows
itself, and bars that you counted yourself take none.

### Filter

Each filter has an id, so that you can change or remove it later. Several filters all have
to match:

```ts
view.addFilter({ id: 'fare', predicate: { op: 'between', field: 'fare', min: 5, max: 80 } });
view.addFilter({
  id: 'drivers',
  predicate: {
    op: 'or',
    args: [
      { op: 'in', field: 'driver', values: ['Kim', 'Lee'] },
      { op: 'startsWith', field: 'driver', value: 'A', caseSensitive: false },
    ],
  },
});
view.updateFilter('fare', { id: 'fare', predicate: { op: 'gte', field: 'fare', value: 10 } });
view.removeFilter('drivers');
```

| Conditions | |
| --- | --- |
| Compare | `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `between` |
| Lists | `in`, `notIn` |
| Text | `contains`, `startsWith`, `endsWith` |
| Missing values | `isNull`, `isValid` |
| Shapes | `pointInPolygon` |
| Combine | `and`, `or`, `not` |
| Two fields | `compare` with two expressions |

Missing values match no condition except `isNull`. `not` turns the whole result around, so
`not` around `eq` includes missing values. Add `isValid` if you do not want them.

`{ ...filter, enabled: false }` keeps a filter in the list without using it.

### Compute new fields

```ts
view.addTransformation({
  id: 'per-km', op: 'calculate', output: 'perKm',
  expression: { op: 'divide', left: { op: 'field', field: 'fare' }, right: { op: 'field', field: 'distance' } },
});
```

- **`calculate`** takes an expression of `add`, `subtract`, `multiply`, `divide`, `modulo`,
  `power`, `min`, `max`, `abs`, `negate`, `log`, `log10`, `sqrt`, `exp`, `round`, `floor`,
  `ceil`, `lower`, `upper`, `trim`, `concat`, `coalesce` and `case`.
- **`affine`** computes `factor * input + offset`.
- **`difference`** subtracts the row before or after, optionally per group and in the order
  of another field:

```ts
view.addTransformation({
  id: 'change', op: 'difference', input: 'fare', output: 'change', direction: 'backward',
  orderBy: 'distance', partitionBy: ['driver'], missingValue: 'null',
});
```

A computed field works like any other. To draw one, map it when you create the chart:
`clientView: { view, yFieldByKey: { fare: 'perKm' } }`. With `output: 'fare'` it takes the
place of the original in the chart, while your array stays as it is.

### Style by rule

A rule sets `color`, `opacity`, `size`, `shape` or `rotation`. Where several rules match, the
last one wins, for each of these on its own:

```ts
view.addStyle({
  id: 'look',
  channels: {
    color: { op: 'hashedColor', field: 'driver' }, // the same driver always gets the same color
    size: { op: 'continuous', field: 'fare', domain: [0, 100], range: [2, 9] },
    opacity: {
      op: 'case',
      branches: [{ when: { op: 'eq', field: 'isShared', value: true }, value: { op: 'constant', value: 1 } }],
      fallback: { op: 'constant', value: 0.25 },
    },
  },
});
```

`categorical` assigns a value to each category, and `field` reads the look from a field.
Lines use `size` as their width. Histograms, parallel coordinates and tables use `color`
and `opacity`.

What no rule sets comes from your style columns. To start from the theme instead, set
`sourceStyleMode: 'ignore'`.

### The order

1. Filters on the source, which is the default.
2. Computed fields, in their order. A difference only sees the rows that are left.
3. Filters with `stage: 'transformed'`. They can use computed fields.
4. Styles, in their order.

### Keep or remove a selection

A selection does not filter by itself. This keeps only the selected rows:

```ts
const { selectedSourceIndices } = plot.commands.getStateSnapshot();
view.addFilter({
  id: 'selection', predicate: { op: 'in', field: 'row', values: Array.from(selectedSourceIndices) },
});
```

It needs a field with the row number: `row: { kind: 'numeric', values: rowNumbers }`. For
rows that you know as numbers and that need not be saved, `view.setRowMask(mask)` is
faster:

```ts
import { createRowMask, getSelectedRowMask } from '@matthiaslettl/m-charts';

view.setRowMask(createRowMask(foundRows, view.dataset.rowCount));
view.setRowMask(null); // shows all again

// Keeps what somebody has selected last, also with millions of rows
let selected = createRowMask([], view.dataset.rowCount);
plot.on('selectionchange', (event) => { selected = getSelectedRowMask(event, view.dataset.rowCount); });
keepButton.addEventListener('click', () => view.setRowMask(selected));
```

To let the selection of one chart filter others, [link them](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md).

### Save and restore

```ts
const saved = JSON.stringify(view.exportState());
view.replaceState(JSON.parse(saved));
```

The state contains the rules, not the data. Pass `datasetKey` and `datasetVersion` when you
create the view, and it rejects rules for other data.

### Without blocking the page

Most changes take a few milliseconds, also with millions of rows, so you rarely need this. If many rules for
many rows take longer, a worker keeps the page responsive:

```ts
import { createClientDataViewWorkerEvaluator, createScatterClientDataView } from '@matthiaslettl/m-charts';

const worker = new Worker(
  new URL('@matthiaslettl/m-charts/client-data-view/worker', import.meta.url), { type: 'module' },
);
const view = createScatterClientDataView({
  columns, asyncEvaluator: createClientDataViewWorkerEvaluator(worker),
});
const isApplied = await view.batchAsync(() => {
  view.addFilter({ id: 'fare', predicate: { op: 'gte', field: 'fare', value: 10 } });
  view.addFilter({ id: 'distance', predicate: { op: 'lt', field: 'distance', value: 30 } });
});
```

`batchAsync` computes several changes at once. `isApplied` is `false` if a newer change
overtook this one. The worker keeps a copy of the columns, which needs memory. Some
bundlers want the path of a worker file instead: create one with
`import '@matthiaslettl/m-charts/client-data-view/worker'` in it.

---

## Linked plots

Let a selection in one chart filter all the others, with live previews and one shared graphics device.

`createPlotLink` connects scatter plots, lines, maps, histograms, parallel coordinates
and tables that show the same rows. A selection in one filters the others.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<p><button id="clear" type="button">Show all</button> <span id="count" aria-live="polite">&nbsp;</span></p>
<div style="display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr))">
  <div id="scatter" style="height: 260px"></div>
  <div id="histogram" style="height: 260px"></div>
</div>
<div id="table" style="height: 240px"></div>
```

```ts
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
```

Drag with the right button over the bars or the points. "Show all" clears the selections.

### Link charts

Row `i` must be the same record in every chart. Give each chart its own client view.
The link filters through it, next to the filters you set yourself:

```ts
const link = createPlotLink({ rowCount: columns.ids.length });
link.connect('scatter', scatter);
link.connect('histogram', histogram);
link.on('change', () => console.log(`${link.getCount()} rows match`));
```

`connect` returns a disposable that unlinks the chart. Disposing a chart unlinks it
too. Both also remove its selection.

Without `rowCount`, the link takes the number of rows from its charts and grows with
[live charts](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#link-live-charts).

`connect` throws for charts without a client view, with another number of rows, with a
`sourceIndex` column that reorders the rows and for bars that were counted before. It also throws when
a `validateWith` check of a view refuses the rows, and then changes nothing. Without `rowCount`, the number of
rows may differ as long as a linked live chart is still loading.

### How selections combine

Every linked plot, and every other source, has at most one selection. `resolve`
decides which rows a plot shows:

| `resolve` | A plot shows |
| --- | --- |
| `crossfilter` (default) | The rows that match the selections of all *other* plots. A plot does not filter itself, so you can still widen its selection. |
| `intersect` | The rows that match all selections. |
| `union` | The rows that match at least one selection. |
| `single` | The rows of the latest selection. A new one clears the one before. |

A selection can also just mark rows. `connect(id, plot, { filters: false })` shows a
plot the filtered rows, and keeps its own selection out of the link. That suits a
table where people pick rows to work with:

```ts
import {
  createDefaultTableBindings, createTableClientDataView, createTablePlot, type PlotLink, type TableColumns,
} from '@matthiaslettl/m-charts';

export async function addTable(host: HTMLElement, link: PlotLink, columns: TableColumns) {
  const table = await createTablePlot(host, { checkboxes: true, clientView: { view: createTableClientDataView({ columns }) }, columns });
  table.use(createDefaultTableBindings());
  link.connect('table', table, { filters: false });
  return table;
}
```

The subplots of one histogram share its selection. Use one histogram per
column when they should filter each other.

`getCount()` and `getRowMask()` without an id combine all selections. With an
id they answer for that plot. `getSelection(id)` returns the rows of one
selection. If you only want to know whether there is one, `hasSelection(id)`
does not list its rows.

### Select from your application

A selection does not need a plot or a mouse. Every id works, and the way to
combine rows is an argument, not a modifier key:

```ts
import { createPlotLink } from '@matthiaslettl/m-charts';

const link = createPlotLink({ rowCount: 1000 });
link.setSelection('list', [3, 5, 8]);
link.setSelection('list', [13], { kind: 'append' }); // or 'replace', 'intersect', 'subtract'
link.setSelection('search', [], { keepEmpty: true }); // no hits, so no rows
link.setSelection('search', null); // removes one selection
link.clear(); // removes all of them
```

Select rows of a linked plot through the link, or with the commands of the plot
such as `selectBins` or `setSelectedSourceIndices`. They replace a parallel
brush. The controlled option `selectedSourceIndices` only marks rows and does
not filter other plots. `connect` takes over what gestures and commands selected
before, unless the link already has a selection with this id.

A parallel brush or histogram bins without any rows leave the other plots
empty until you clear them, as the plot still shows the brush. An empty selection
in a scatter plot, a line plot, a map or a table removes the selection. So does `setSelection` without rows, as for a
list where nothing is selected. Pass `keepEmpty: true` where no rows means no
hits, as for a search or a filter.

Rows are row numbers or `{ mask }` with one bit per row. Always wrap a mask: on
its own, its words would count as row numbers. `createRowMask` and
`rowMaskToIndices` convert between the two.

With millions of selected rows, a mask is much faster than a list. `getSelectedRowMask(event, rowCount)`
reads one from `selectionchange`, and `plot.update(selectRowMask(mask, rowCount))` marks its rows in a
plot without a link.

### Previews

Linked plots follow a gesture while it runs. Histograms count ranges on one
column (a parallel axis or a histogram brush) from prepared tables, so each
step costs well under a millisecond at any size. Plots that draw single rows
follow at any size as well. With many rows they can be a few frames behind the
gesture, and plots that are out of view follow later. To let them change only at
the end of a gesture, set `previewRowLimit` to the number of rows from which that
should happen. The limit also applies to histograms with more than
64 colors, or with so many bins that a table would need more than 8 million cells.

A gesture prepares the tables with its start, on parallel coordinates with its
first move. To prepare them earlier, call `link.prepare(id)`, for example when
a chart scrolls into view. No hover is needed. `link.preview(id, rows)` shows a preview from
your own input. It ends with a selection for the same id, `link.clear()` or
`link.cancelPreview()`. One preview runs at a time, so another one takes its place.

A cancelled gesture changes nothing: `pointercancel`, `brushcancel` and
`link.cancelPreview()` drop the preview, and committed selections stay as they
are. Parallel coordinates have `commands.cancelBrushPreview()` for bindings of
your own.

### Select without blocking the page

`selectLassoAsync` and `selectRectangleAsync` on scatter plots, lines and maps find the
same rows as `selectLasso` and `selectRectangle`. WebGPU scatter plots search on
the GPU from 100,000 rows on. WebGL2, lines and maps search on the CPU in slices of
8 ms.

```ts
import { createDefaultScatterBindings, type ScatterPlotInstance } from '@matthiaslettl/m-charts';

declare const plot: ScatterPlotInstance;
const controller = new AbortController();
const selection = await plot.commands.selectRectangleAsync({
  bounds: { x: { max: 5, min: 0 }, y: { max: 10, min: 0 }, yKey: 'price' },
  kind: 'append', plotId: 'price', signal: controller.signal,
});
if (selection === null) console.log('Aborted, or replaced by a newer selection');

// The default gestures can use them too.
plot.use(createDefaultScatterBindings({ asyncSelection: true }));
```

An aborted or outdated search resolves to `null` and leaves the selection
alone. Heat maps select whole cells and still answer at once. Storing the
selected rows and updating linked plots stays on the main thread.

### Share one GPU device

By default every WebGPU plot has its own device and its own copy of the data.
Pass one `createSharedGpu()` to all of them to use a single device:

```ts
import { createSharedGpu } from '@matthiaslettl/m-charts';

const sharedGpu = createSharedGpu();
// await createScatterPlot(host, { ...options, sharedGpu });
// await createHistogramPlot(host, { ...options, sharedGpu });
console.log(sharedGpu.getDiagnostics().savedBytes);
```

Scatter plots that use the same typed array objects for `x` or `y` then also
share the uploaded columns. Do not change the content of these arrays in
place; pass a new array instead. `sharedGpu` is fixed at creation, and WebGL2
ignores it. The device closes with its last plot and opens again for the next.
If the device is lost, all of its plots are affected.

### What the link does and what stays in your application

| m-charts | Your application |
| --- | --- |
| Draw, zoom, hover and select | Load data and decide which charts to show |
| Combine selections and filter the linked plots | Search field, export and undo |
| Default gestures, replaceable through `plot.use(...)` | Which input means what, and when to select |
| Events and commands with explicit parameters | URL, permissions and storage |

Measured times are in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md).
The [live demo](https://m-charts.matthiaslettl.com/explorer) links these charts for a million rows, and for up to 100 million
if your computer allows it. Its button "Play through" moves a filter with every picture.

The ways to combine selections (crossfilter, intersect, union and single) and the
counts prepared in advance for instant previews follow ideas from
[Mosaic](https://idl.uw.edu/mosaic/) by the UW Interactive Data Lab. Such counts are also
described in [Falcon](https://doi.org/10.1145/3290605.3300924) by Dominik Moritz, Bill Howe
and Jeffrey Heer (2019). While a brush moves, only the rows that it adds or takes away are counted, an
idea from [Crossfilter](https://github.com/crossfilter/crossfilter). The code of m-charts is its own.

---

## Gestures

Assign every mouse, keyboard and touch gesture to an action, to your own code, or to nothing.

The default bindings turn gestures into commands. The option `gestures` decides for
each gesture whether it runs an action, only reports an event, or does nothing.

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot,
} from '@matthiaslettl/m-charts';

const count = 100_000;
const x = new Float32Array(count);
const y = new Float32Array(count);
for (let row = 0; row < count; row += 1) {
  const angle = row / 900;
  x[row] = Math.cos(angle) * angle + Math.random() * 8;
  y[row] = Math.sin(angle) * angle + Math.random() * 8;
}
const columns = { ids: Array.from({ length: count }, (_, row) => `${row}`), x, y: { y } };
const spec = { xLabel: 'X', plots: [{ id: 'y', label: 'Y', yKey: 'y' }] };
const dataDomain = calculateScatterDomain(columns, spec);
const plot = await createScatterPlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterAxes());
plot.use(createDefaultScatterBindings({
  gestures: {
    // Like a map: drag to move, turn the wheel to zoom.
    drag: 'pan',
    'touch-drag': 'pan',
    wheel: { action: 'zoom', axisMode: 'xy' },
    'shift+drag': 'zoom',
    'double-click': 'event',
  },
}));
plot.on('gesture', ({ gesture }) => {
  if (gesture === 'double-click') plot.commands.setViewport(createDefaultScatterViewport(dataDomain));
});
```

Gestures you leave out keep their default. The
[reference](https://m-charts.matthiaslettl.com/docs/reference/gestures.md) lists all names, actions and defaults. Maps and
tables also have a [preset](https://m-charts.matthiaslettl.com/docs/guides/gestures.md#presets-for-maps-and-tables) with the gestures people
know from other maps and tables.

### React in your app

A gesture set to `'event'` emits `gesture` and changes nothing in the chart. This
opens a row on click:

```ts
plot.use(createDefaultScatterBindings({ gestures: { click: 'event' } }));
plot.on('gesture', ({ gesture, point }) => {
  if (gesture !== 'click' || point === undefined) return;
  const hit = plot.commands.hoverAtPoint({
    pointerCssX: point.xCssPx, pointerCssY: point.yCssPx, source: 'shift-hover',
  });
  if (hit) openRow(hit.point.sourceIndex);
});
```

Bindings of your own can emit the same event with `plot.commands.emitGesture`.

### Modifier keys

Put `alt+`, `ctrl+`, `meta+` or `shift+` in front of a name: `'ctrl+wheel'`,
`'alt+shift+drag'`. The entry with the most held keys wins, so `'drag'` also covers
`Alt` as long as nothing is set for `'alt+drag'`. To change a default with
modifiers, name it with them: `'shift+move'`, not `move`.

Keys look like `'key:f'`, `'key:escape'` or `'key:space'`. They only run with
exactly the `Alt`, `Ctrl` and `Meta` keys that they name, so `'key:f'` leaves
`Ctrl+F` to the browser. They need the keyboard focus in the chart. Set
`host.tabIndex = 0` for that, and call `host.focus()` when the chart should take the
keys. No key reacts while someone types into a form field.

### Presets for maps and tables

By default maps and tables work like the other charts, so that one habit fits all.
`preset` switches to the usual gestures of their kind:

```ts
map.use(createDefaultMapBindings({ preset: 'maps' })); // drag moves, the wheel zooms
table.use(createDefaultTableBindings({ preset: 'tables' })); // a click selects one row
```

`gestures` changes single entries of either preset.

### Touch

One finger zooms into an area, two fingers zoom and pan, a tap shows details, and
holding for 0.4 seconds before the drag selects. In a table, one finger scrolls.
Fingers use the same commands and events as the mouse, so you need no second path.
Handles have larger targets for fingers. A pen works like a mouse.

### Scroll the page past a chart

By default a chart takes every swipe. In a page that scrolls, set `pageScroll`:

```ts
plot.use(createDefaultScatterBindings({ pageScroll: true }));
```

Vertical swipes then scroll the page, and one finger drags sideways or after a hold.
In parallel coordinates, where drags are vertical, one finger drags only after a
hold. Zoom there with two fingers.

A gesture that is off leaves the touch to the page. With `'touch-drag': false` one
finger always scrolls. Elements of your own over the chart with
[`touch-action: none`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/touch-action)
still stop the page. Use
`touch-action: var(--m-charts-touch-action, none)` for them.

### Buttons over a chart

The bindings listen on the parent of the host, so that tooltips next to it do not
get in the way. For buttons over the chart, such as a legend, pass
`inputElement: host`. The bindings then leave clicks on them alone. Maps,
parallel coordinates and tables listen on the host from the start.

---

## Live data

Show a chart after the first rows, add more while they arrive, and follow the newest ones.

Each chart has a second function for data that arrives in pieces, such as
`createScatterStreamingPlot` and `createLineStreamingPlot`. It shows the first batch
and then only uploads what is new. It keeps all rows, without a maximum number, and can
show the newest ones in a [moving time window](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#show-a-moving-time-window).

The box while dragging [needs a few more lines](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#the-box-while-dragging).

```html
<p><button id="follow" type="button">Follow new values</button> <span id="status" aria-live="polite">Waiting for data</span></p>
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  createDefaultLineAxes, createDefaultLineBindings, createLineStreamingPlot, type LineColumns,
} from '@matthiaslettl/m-charts';

// Stands in for a WebSocket: 200 new measurements, five times a second.
let row = 0;
let value = 50;
async function* receive(): AsyncGenerator<{ columns: LineColumns }> {
  while (row < 200_000) {
    const ids: string[] = [];
    const x = new Float64Array(200);
    const load = new Float32Array(200);
    for (let index = 0; index < 200; index += 1) {
      value += (Math.random() - 0.5) * 2 + (50 - value) * 0.002;
      ids.push(`${row}`);
      x[index] = row / 1000;
      load[index] = value;
      row += 1;
    }
    yield { columns: { ids, x, y: { load } } };
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const plot = await createLineStreamingPlot(document.querySelector<HTMLElement>('#chart')!, {
  dataSource: {
    batches: receive(), expectedCount: 200_000,
    spec: { xLabel: 'Seconds', plots: [{ id: 'load', label: 'Load in %', yKey: 'load' }] },
  },
  mode: 'zoom', axisMode: 'xy', viewportPolicy: 'expand',
});
plot.use(createDefaultLineBindings());
plot.use(createDefaultLineAxes());

// Following pauses as soon as someone zooms. The button continues.
const button = document.querySelector<HTMLButtonElement>('#follow')!;
const showStatus = (following: boolean) => {
  document.querySelector('#status')!.textContent = following ? 'Following' : 'Paused';
  button.disabled = following;
};
plot.streaming.on('followingchange', ({ following }) => showStatus(following));
button.addEventListener('click', () => plot.streaming.setViewportFollowing(true));
showStatus(plot.streaming.getViewportFollowing());
```

### Send batches

A batch is a set of columns, as for a normal chart. Any
[async iterable](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Iteration_protocols)
can deliver them:

```ts
import { createDefaultScatterBindings, createScatterStreamingPlot } from '@matthiaslettl/m-charts';

async function* receive(signal: AbortSignal) {
  const socket = new WebSocket('wss://example.com/measurements');
  socket.binaryType = 'arraybuffer';
  const waiting: ArrayBuffer[] = [];
  let wake = () => {};
  let isOpen = true;
  socket.onmessage = ({ data }) => { waiting.push(data); wake(); };
  socket.onclose = () => { isOpen = false; wake(); };
  signal.addEventListener('abort', () => socket.close(), { once: true });
  let row = 0;
  try {
    while (isOpen || waiting.length) {
      const data = waiting.shift();
      if (!data) {
        await new Promise<void>((resolve) => { wake = resolve; });
        continue;
      }
      const values = new Float32Array(data);
      const x = Float32Array.from(values, (_, index) => row + index);
      yield { columns: { ids: Array.from(x, String), x, y: { value: values } } };
      row += values.length;
    }
  } finally {
    socket.close();
  }
}

const loading = new AbortController();
const plot = await createScatterStreamingPlot(host, {
  signal: loading.signal,
  dataSource: { batches: receive(loading.signal), spec: { xLabel: 'Row', plots: [{ id: 'value', label: 'Value', yKey: 'value' }] } },
  mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
```

- **Batches of any size.** The chart puts small ones together before it draws. A batch costs what
  it brings, however many rows are there already. In three cases the chart goes through all rows again: a
  heatmap whose range grows, more than a million different bubbles, and a sorted table with a filter.
- **Keep the types.** Every batch needs the same columns with the same kinds of arrays.
- **`expectedCount`** is optional and saves memory copies. Scatter plots, lines, maps and
  tables may receive more. Histograms and parallel coordinates check the number at the end.
- **`idAt`** makes the ids from the row number: `idAt: (row) => String(row)`. This saves memory.
  Every batch still needs a list with one entry per row, which may be empty:
  `ids: new Array(count).fill('')`. Tables need no ids.
- **Pass a signal to your source.** A function that waits for the next message cannot be stopped
  from outside. Without the signal, the socket above would stay open after `dispose()`.

| Chart | Special |
| --- | --- |
| Scatter, lines | `domain` sets the full range in advance, if you know it. |
| Map | Over a basemap the view stays where it is, unless you set `viewportPolicy: 'expand'`. `domain` holds the area as `{ x, y }`, each with `min` and `max`. |
| Histogram | Takes raw rows, not bars. |
| Parallel coordinates | Needs `domainsByAxis` with the range of each axis from the start, and from -0.5 to 7.5 for 8 categories. A later batch can name more categories in `axes`, behind the ones before. Times count in milliseconds from the first one. `getBuffers()` returns the rows, and `axisviewportchange` reports the visible range. |
| Table | Stays at the first rows. With `viewportPolicy: 'expand'` it shows the newest ones. |

### Follow new rows

The view grows with the data until someone zooms or pans. Then it stays, and the rows
keep arriving. A button continues:

```ts
plot.streaming.setViewportFollowing(true);
plot.streaming.on('followingchange', ({ following }) => {
  element.textContent = following ? 'Following' : 'Paused';
});
```

`fitViewport()` shows everything once without following. `getBounds()` returns the range of
all rows, and `boundschange` reports when it grows. Scatter plots, lines and histograms add some room at the edges.

If you pass a `viewport` at the start, the view stays there. `viewportPolicy: 'expand'`
lets it follow anyway. With `'preserve'` it only follows after `setViewportFollowing(true)`. With
`pauseViewportFollowingOnInteraction: false`, gestures no longer pause.

When you store the visible range, skip the automatic changes. `viewportchange` marks them
with `reason: 'stream'`.

#### Show a moving time window

For the last minute of a signal, keep adding rows and move the view. Start with
`viewportPolicy: 'preserve'`, so that only your code moves it:

```ts
plot.streaming.on('boundschange', () => {
  const { x } = plot.streaming.getColumns();
  const now = x[x.length - 1]!;
  const { viewport } = plot.commands.getStateSnapshot();
  plot.commands.setViewport({ ...viewport, x: { min: now - 60_000, max: now } });
});
```

Take the end of the window from the last row and not from `bounds`. The room at the edges of `bounds` is a share of the whole
range, so that after a while it would be longer than your window. The code is for rows in the order of their time, all with a time in milliseconds, without a
[client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md) that calculates X. Otherwise keep the latest time yourself.
Leave out `domain`, because `boundschange` does not come with it.

That only uploads the new rows. `plot.update({ columns })` with the rows of each window uploads
all of them every time. When such updates come faster than the chart can draw them, it finishes the picture
that it has begun and goes on with the newest rows. The ones in between never appear.
With WebGL2, a scatter plot only does this for arrays in plain objects. With getters, classes or a
[client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md) that styles rows by rule, it can stand still until the updates pause.

Older rows stay in memory, on the graphics card too, until you remove the chart. If a page runs for days, create the chart
again from time to time with the rows that you still need.

### End and stop

```ts
plot.streaming.done.then(
  () => console.log(`${plot.streaming.getProgress().loadedCount} rows`),
  (error) => console.log('The connection broke or was stopped', error),
);
loading.abort(); // closes the connection and keeps the rows so far
plot.dispose(); // removes the chart
```

`plot.streaming.abort()` stops loading as well, but cannot wake a source that is waiting.

`done` also rejects when your iterable throws. The rows so far stay visible.

### From your server

The fastest way is binary: the numbers of the columns, without JSON. `readColumnBatches` reads them while
they arrive:

```ts
import { createScatterStreamingPlot, readColumnBatches } from '@matthiaslettl/m-charts';

const response = await fetch('/api/rides');
const parts = readColumnBatches(response.body!, {
  columns: { time: Float64Array, fare: Float32Array }, rowsPerBlock: 65_536,
});
async function* readRides() {
  for await (const { columns, ids } of parts) yield { columns: { ids, x: columns.time, y: { fare: columns.fare } } };
}
const plot = await createScatterStreamingPlot(host, {
  dataSource: { batches: readRides(), spec: { xLabel: 'Time', plots: [{ id: 'fare', label: 'Fare', yKey: 'fare' }] } },
  mode: 'zoom', axisMode: 'xy',
});
```

The server sends blocks of `rowsPerBlock` rows, and in each block one column after the other, here
65,536 times 8 bytes and then 65,536 times 4 bytes. The lowest byte of a number comes first, as in the memory of
common computers. Only the last block may be shorter. The next part is read when the chart is ready for it.

### From JSON

For a long JSON response of the form `{ "records": [ … ] }`, the library reads the rows
while they arrive. It needs a schema that names the columns:

```ts
import {
  createScatterJsonRecordBatchSource, createScatterStreamingPlot, createScatterStreamSourceFromRecordBatches,
} from '@matthiaslettl/m-charts';

const response = await fetch('/api/points');
const records = createScatterJsonRecordBatchSource(response.body!, {
  schema: {
    version: 1,
    columns: [
      { key: 'id', role: 'id' },
      { key: 'time', axisType: 'datetime-ns', title: 'Time' },
      { key: 'machine', axisType: 'categorical', title: 'Machine' },
    ],
    x: { column: 'time' },
    plots: [{ id: 'machine', label: 'Machine', y: { column: 'machine' } }],
  },
});
const plot = await createScatterStreamingPlot(host, {
  dataSource: createScatterStreamSourceFromRecordBatches(records), mode: 'zoom', axisMode: 'xy',
});
```

Categories get their place on the axis in the order of their first appearance, unless
the schema lists them.

### Filter, compute and style live rows

A live chart makes its own [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md) if you pass `clientView`. New
rows go through the same filters, formulas and styles as the ones before them:

```ts
const plot = await createScatterStreamingPlot(host, {
  clientView: {
    state: {
      filters: [{ id: 'fast', predicate: { op: 'gte', field: 'speed', value: 20 } }],
      styles: [{ id: 'look', channels: { color: { op: 'hashedColor', field: 'driver' } } }],
    },
  },
  dataSource, mode: 'zoom', axisMode: 'xy',
});
plot.streaming.view?.updateFilter('fast', { id: 'fast', predicate: { op: 'gte', field: 'speed', value: 40 } });
```

Columns that the chart does not draw come with the batches as `fields`, each time the same ones:
`{ columns, fields: { speed: { kind: 'numeric', values: speeds } } }`. `plot.streaming.view` changes the
rules at any time, and only that goes through all rows. A new batch only costs what it brings. For
differences between rows this holds with `direction: 'backward'`, as long as the rows arrive in the order of `orderBy` and
`partitionBy` gives at most 2,097,152 groups. With `'forward'`, or when `orderBy` is a column with categories, every batch
goes through all rows.

- **Names.** `xField` and `yFieldByKey` name the fields for X and Y, for example a computed one. Histograms have
  `fieldByParameter`, parallel coordinates `fieldByAxis` and tables `fieldByKey`.
- **Hidden rows count for the range** that the chart follows. A calculated X or Y leaves out the rows that a filter without
  `stage: 'transformed'` hides, since they get no value. Another formula or filter changes the range at once.
- **New rows report no `change`** of the view. `updateFields` does not work here, since the stream brings the values.

### Link live charts

Create a [link](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md) without `rowCount`, and it follows the streams of its charts. Each of them needs a
`clientView`, which may be empty:

```ts
const link = createPlotLink();
link.connect('points', scatter);
link.connect('histogram', histogram);
```

Row `i` must be the same record in every stream. New rows wait for the slowest stream, so that all charts
show the same ones. While someone drags a selection, they come once per second at most. A brush on a parallel
axis and selected histogram bars also select among the new rows. Any other selection keeps the rows it had.

When loading is done, `plot.streaming.getColumns()` returns all rows, or `getBuffers()` for parallel
coordinates. On a page that [uses all processor cores](https://m-charts.matthiaslettl.com/docs/guides/speed.md#use-all-processor-cores), columns of 32 MB
and more are in shared memory, which a `Blob` does not take. Copy them with `slice()` for a download.

---

## Axes, tooltips and lines

Use the default axes, format their values, show dates and categories, and draw tooltips and lines on top.

The library draws the data, and offers axes that you can replace. Tooltips, legends and
the box while dragging belong to your app, because they carry your design. This page
shows how little that takes.

```html
<style>
  .rectangle-zoom { fill: rgb(37 99 235 / 0.12); stroke: #2563eb; }
  .rectangle-selection, .lasso { fill: rgb(13 148 136 / 0.16); stroke: #0d9488; }
  .reference-line { stroke: currentColor; stroke-dasharray: 5 4; }
  .tooltip {
    background: #18181b; border-radius: 6px; color: #fff; left: 0; margin: -36px 0 0 8px; padding: 3px 8px;
    pointer-events: none; position: absolute; top: 0; white-space: nowrap; width: max-content;
  }
</style>
<p>The line is at <output id="line">12:00</output>. Drag it.</p>
<div id="chart" style="height: 420px"></div>
```

```ts
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
} from '@matthiaslettl/m-charts';
import { drawOverlays } from './parts/drawOverlays.ts';

// A day of temperatures, one value per second, from midnight to midnight.
const count = 86_401;
const start = Date.UTC(2026, 5, 1);
const time = Float64Array.from({ length: count }, (_, row) => start + row * 1000);
let noise = 0;
const temperature = Float32Array.from({ length: count }, (_, row) => {
  noise = noise * 0.999 + (Math.random() - 0.5) * 0.06;
  return 18 + 6 * Math.sin(((row / count) * 24 - 9) / 24 * 2 * Math.PI) + noise;
});
const columns = { ids: Array.from({ length: count }, (_, row) => `${row}`), x: time, y: { temperature } };
const spec = { xLabel: 'Time', plots: [{ id: 'temperature', label: 'Temperature', yKey: 'temperature' }] };
const dataDomain = calculateLineDomain(columns, spec);
const plot = await createLinePlot(document.querySelector<HTMLElement>('#chart')!, {
  columns, spec, dataDomain, viewport: createDefaultLineViewport(dataDomain), mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultLineBindings({
  gestures: { move: 'inspect' }, referenceLineGestures: { drag: { button: 0 } },
}));

// Clock times on the axis. Values come in milliseconds, like the column.
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
plot.use(createDefaultLineAxes({
  formatTick: ({ axis, label, value }) => axis === 'x' ? clock.format(value) : `${label} °C`,
}));

// A line that people can move.
plot.commands.setReferenceLines([
  { id: 'noon', axis: 'x', value: start + 12 * 3_600_000, label: 'Noon', draggable: true },
]);
plot.on('referencelinechange', ({ value }) => {
  document.querySelector('#line')!.textContent = clock.format(value);
});

// The box while dragging, the line, and a tooltip are drawn by the app.
drawOverlays(plot);
const tooltip = document.createElement('div');
tooltip.className = 'tooltip';
tooltip.hidden = true;
plot.overlayElement.append(tooltip);
plot.on('hoverchange', (hover) => {
  tooltip.hidden = !hover;
  if (!hover) return;
  tooltip.textContent = `${clock.format(hover.point.x)}: ${hover.point.y.toFixed(1)} °C`;
  const { canvasX, canvasY } = hover.canvasPoint;
  // On the right half, the tooltip goes to the left of the pointer.
  const isRight = canvasX > plot.overlayElement.clientWidth / 2;
  tooltip.style.translate = `${isRight ? `calc(${canvasX - 16}px - 100%)` : `${canvasX}px`} ${canvasY}px`;
});
```

### Default axes

```ts
const axes = createDefaultScatterAxes({
  xTitle: 'Duration',
  xTickCount: 6,
  formatTick: ({ axis, value, label }) => axis === 'x' ? `${value} s` : label,
});
plot.use(axes);
axes.update({ yTickCount: 4 }); // changes them later
```

`createDefaultLineAxes`, `createDefaultHistogramAxes` and `createDefaultParallelAxes` work
the same way. The reference lists the options for [scatter plots and lines](https://m-charts.matthiaslettl.com/docs/reference/scatter.md#axes),
[histograms](https://m-charts.matthiaslettl.com/docs/reference/histograms.md#axes) and
[parallel coordinates](https://m-charts.matthiaslettl.com/docs/reference/parallel-coordinates.md#axes). A map and a table need no axes.

The axes take the text color of the page. To change parts, use the class names in your CSS,
such as `scatter-fast-overlay-grid-line` or `line-plot-overlay-x-label`. The reference lists them.
Any rule of yours wins over the defaults. The line chart example shows how to
[rotate the titles on one side and style a single Y axis](https://m-charts.matthiaslettl.com/docs/guides/lines.md#style-y-axis-titles).

For axes of your own, leave out the default ones. `plot.commands.getLayout()` returns where
each subplot lies. Draw again on `layoutchange`, and when the visible range changes:

| Chart | Event |
| --- | --- |
| Scatter, lines | `viewportrender`, once for every frame |
| Histogram | `viewportchange` |
| Parallel coordinates | `axisviewportpreview` during a gesture, and `axisviewportchange` at its end |

### Categories and dates

A chart calculates with numbers. For a category or a time on an axis, describe what the
numbers mean with `axisByColumn`. If your data comes as objects, one function does it all:

```ts
import { encodeScatterSchemaRows } from '@matthiaslettl/m-charts';

const { columns, spec } = encodeScatterSchemaRows(
  [
    { id: 'a', time: '1780300800000000000', machine: 'Press', state: 'ok' },
    { id: 'b', time: '1780300860000000000', machine: 'Mill', state: 'failed' },
  ],
  {
    version: 1,
    columns: [
      { key: 'id', role: 'id' },
      { key: 'time', axisType: 'datetime-ns', title: 'Time' },
      {
        key: 'machine', axisType: 'categorical', title: 'Machine',
        categories: [{ value: 'Mill', order: 0 }, { value: 'Press', order: 1 }],
      },
    ],
    x: { column: 'time' },
    plots: [{ id: 'machine', label: 'Machine', y: { column: 'machine' } }],
  },
);
```

Times are whole nanoseconds since 1970, as text or as a safe integer. Multiply milliseconds
by a million: `` `${BigInt(Date.now()) * 1_000_000n}` ``. The axis shows them in UTC.

For columns that you built yourself, there are three ways:

- **Times:** put milliseconds in a `Float64Array` and format them with `formatTick`, as in
  the example above. This also gives you any time zone.
- **Times to the nanosecond:** a `Float64Array` holds times since 1970 only in steps of about 250
  nanoseconds. Pass a `BigInt64Array` to a [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md) instead, and name it
  with `xKey`:

```ts
// `times` is a BigInt64Array with nanoseconds since 1970. The view puts it in the place of `x`.
const timeColumns = { ...columns, x: new Float64Array(times.length), xKey: 'time' };
const view = createScatterClientDataView({
  columns: timeColumns, fields: { time: { kind: 'datetime-ns', values: times } },
});
const range = { min: 0, max: Number(times.at(-1)! - times[0]!) / 1e6 }; // milliseconds since the first row
const plot = await createScatterPlot(host, {
  ...options, clientView: { view }, columns: timeColumns,
  dataDomain: { ...options.dataDomain!, x: range }, viewport: { ...options.viewport, x: range },
});
```

  The axis shows them in UTC with all their digits. The chart itself counts milliseconds since the first
  row. That is exact to the nanosecond for up to 49 days, and to 2 nanoseconds for a year. The time of a
  point under the pointer is `times[hover.point.sourceIndex]`. For lines, use `createLineClientDataView`.
- **Categories:** put codes in the column and pass their names in `axisByColumn`:

```ts
const machines = ['Mill', 'Press', 'Saw'];
const axisByColumn = {
  machine: {
    kind: 'categorical' as const, columnKey: 'machine', parameterName: 'machine', title: 'Machine',
    domain: { min: 0, max: machines.length - 1 },
    categories: machines.map((label, encoded) => ({ encoded, label, value: label })),
  },
};
const categoryColumns = { ...columns, axisByColumn };
```

Histograms and parallel coordinates have their own fields for this, `parameters` and
`axes`. A histogram counts times in milliseconds since the `datetimeOriginNs` of the parameter, or since
1970 without it. Parallel coordinates take nanoseconds as `bigint` or text.

### Tooltip

`hoverchange` tells which row is under the pointer, and `null` when none is. Put your element
into `plot.overlayElement`, which lies exactly over the chart:

```ts
const box = document.createElement('div');
box.className = 'tooltip';
plot.overlayElement.append(box);
plot.on('hoverchange', (hover) => {
  box.hidden = !hover;
  if (!hover) return;
  box.textContent = `${hover.point.id}: ${hover.point.y}`;
  box.style.translate = `${hover.canvasPoint.canvasX}px ${hover.canvasPoint.canvasY}px`;
});
```

By default people hold `Shift` to inspect points, because a tooltip can be in the way.
`gestures: { move: 'inspect' }` shows it always. Near the right edge, put it on the left of
the pointer, as the example above does.

### The box while dragging

A chart reports what it would like to have drawn: boxes, lassos, guides and lines. The event
`overlaychange` brings all of them with their pixels. This function draws them for scatter
plots, lines and histograms, and you can copy it:

```ts
import type {
  HistogramOverlayDescriptor, HistogramPlotInstance, LinePlotInstance, ScatterOverlayDescriptor, ScatterPlotInstance,
} from '@matthiaslettl/m-charts';

const SVG = 'http://www.w3.org/2000/svg';

/** Draws the box while someone drags, lassos, and reference lines. Style them with the class names. */
export function drawOverlays(plot: HistogramPlotInstance | LinePlotInstance | ScatterPlotInstance): void {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'overlays');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none';
  plot.overlayElement.append(svg);

  const add = (name: string, kind: string, attributes: Record<string, number | string>) => {
    const element = document.createElementNS(SVG, name);
    element.setAttribute('class', kind);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    svg.append(element);
  };
  const draw = (overlays: readonly (HistogramOverlayDescriptor | ScatterOverlayDescriptor)[]) => {
    svg.replaceChildren();
    for (const overlay of overlays) {
      if (overlay.kind === 'rectangle-zoom' || overlay.kind === 'rectangle-selection') {
        const { heightCssPx: height, widthCssPx: width, xCssPx: x, yCssPx: y } = overlay.rect;
        add('rect', overlay.kind, { height, width, x, y });
      } else if (overlay.kind === 'lasso') {
        add('polygon', overlay.kind, { points: overlay.points.map((point) => `${point.xCssPx},${point.yCssPx}`).join(' ') });
      } else if (overlay.kind === 'reference-line') {
        for (const { xCssPx: x, y1CssPx: y1, y2CssPx: y2 } of overlay.segments) add('line', overlay.kind, { x1: x, x2: x, y1, y2 });
      }
    }
  };
  draw(plot.commands.getOverlays());
  // All three charts report changes in the same way.
  (plot as ScatterPlotInstance).on('overlaychange', ({ overlays }) => draw(overlays));
}
```

The `<style>` of the example at the top gives each class a color.

For maps, `createDefaultMapOverlays` does this. Parallel coordinates and tables draw their
own.

### Vertical lines at an X value

Scatter plots and lines can show vertical lines, for example for a limit or a point in time.
People can move them if you allow it:

```ts
plot.commands.setReferenceLines([
  { id: 'limit', axis: 'x', value: 42, label: 'Limit', draggable: true },
]);
plot.on('referencelinechange', ({ id, value, phase }) => {
  if (phase === 'commit') save({ id, value });
});
plot.commands.setReferenceLineValue({ id: 'limit', value: 45 });
```

Moving needs `referenceLineGestures: { drag: { button: 0 } }` in the default gestures. With
`create`, a double click asks for a new line with `referencelinecreaterequest`, and your app
adds it. Moving a line redraws no data, so it stays smooth at any size, for example as the
playhead of a video.

### Legend

A legend is a list in your page. For lines, `plot.commands.getLines()` returns names and
colors, see [Lines](https://m-charts.matthiaslettl.com/docs/guides/lines.md#legend).

---

## Colors and dark mode

Set the colors of a chart, follow the light or dark mode of the page, and change both without a new chart.

Axes and tables take the text color of your page on their own. The canvas does not know
your CSS, so the colors in it come from `theme`. This follows the
[mode of the system](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-color-scheme):

```ts
const light = {
  backgroundColor: [1, 1, 1, 1], subplotBackgroundColor: [1, 1, 1, 1],
  defaultPointColor: [37, 99, 235, 255], selectedOverlayColor: [0.88, 0.35, 0.04, 0.9],
} as const;
const dark = {
  backgroundColor: [0.07, 0.07, 0.08, 1], subplotBackgroundColor: [0.09, 0.09, 0.1, 1],
  defaultPointColor: [125, 185, 255, 255], selectedOverlayColor: [1, 0.75, 0.36, 0.9],
} as const;
const isDark = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => plot.update({ theme: isDark.matches ? dark : light });
isDark.addEventListener('change', applyTheme);
applyTheme();
```

Pass one theme for each mode. A new theme replaces the old one completely, and
`undefined` changes nothing. Optional fields that you leave out keep their defaults.

> **Two ranges:** The colors of the data in scatter plots, line charts and maps go from 0 to 255. All others go from
> 0 to 1: backgrounds, selections, the bars of histograms and the lines of parallel coordinates. The
> tables of the reference say which one applies.

### Which colors each chart has

| Chart | Theme | Ready-made for dark pages |
| --- | --- | --- |
| Scatter | [Theme](https://m-charts.matthiaslettl.com/docs/reference/scatter.md#theme) | |
| Lines | [Theme](https://m-charts.matthiaslettl.com/docs/reference/lines.md#theme) | `DEFAULT_LINE_COLORS_DARK` |
| Map | [Theme](https://m-charts.matthiaslettl.com/docs/reference/maps.md#theme) | `DEFAULT_MAP_COLORS_DARK` |
| Histogram | [Theme](https://m-charts.matthiaslettl.com/docs/reference/histograms.md#theme) | |
| Parallel coordinates | [Theme](https://m-charts.matthiaslettl.com/docs/reference/parallel-coordinates.md#theme) | |
| Table | [Theme](https://m-charts.matthiaslettl.com/docs/reference/tables.md#theme) | Follows the page |

### Colors that work for everyone

- The eight default line colors are chosen so that people who are color-blind can tell
  neighbors apart. With more lines, highlight a few instead of giving each a color.
- Do not let color be the only sign, as the
  [accessibility guidelines](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)
  ask as well. Scatter plots have five shapes, lines have dashes.
- The palettes `mono`, `viridis` and `magma` of the heatmap also read well in grayscale.
  [How viridis and magma were made](https://bids.github.io/colormap/) explains why.

### Colors of single rows

Use the style columns of the chart or [rules](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md#style-by-rule). Both
win over the theme.

---

## React, Vue and Svelte

Use a chart in a component, pass new data to it, and clean up without leaks.

The library knows no framework. In each of them you do the same: create the chart when the
element exists, call `update` for changes, and `dispose` at the end.

Creating is asynchronous, and a component can disappear in the meantime. Therefore pass a
`signal`. It cancels a chart that is not ready yet.

### React

```tsx
import { useEffect, useRef, useState } from 'react';
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot, type ScatterPointColumns, type ScatterPlotInstance, type ScatterPlotSpec,
} from '@matthiaslettl/m-charts';

interface Props {
  columns: ScatterPointColumns;
  onSelect: (rows: Uint32Array) => void;
  spec: ScatterPlotSpec;
}

export function ScatterChart({ columns, onSelect, spec }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState<ScatterPlotInstance | null>(null);
  const first = useRef({ columns, spec });

  useEffect(() => {
    const abort = new AbortController();
    let created: ScatterPlotInstance | undefined;
    const { columns, spec } = first.current;
    const dataDomain = calculateScatterDomain(columns, spec);
    createScatterPlot(host.current!, {
      columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain),
      mode: 'zoom', axisMode: 'xy', signal: abort.signal,
    }).then((plot) => {
      created = plot;
      plot.use(createDefaultScatterBindings());
      plot.use(createDefaultScatterAxes());
      setPlot(plot);
    }, (error) => {
      if (!abort.signal.aborted) console.error(error);
    });
    return () => {
      abort.abort();
      created?.dispose();
      setPlot(null);
    };
  }, []);

  useEffect(() => plot?.update({ columns, spec }), [plot, columns, spec]);
  useEffect(() => plot?.on('selectionchange', (event) => onSelect(event.sourceIndices)), [plot, onSelect]);

  return <div ref={host} style={{ height: 420 }} />;
}
```

- **Keep `columns` stable.** Build it with `useMemo` or outside of the component. A new object
  on every render uploads all rows again.
- **Pass big arrays to few components.** Development builds of React
  [record changed props](https://react.dev/reference/dev-tools/react-performance-tracks) for its
  developer tools, which can take long with millions of values.
- In [strict mode](https://react.dev/reference/react/StrictMode), React runs each effect twice
  during development. That is fine here, because of the `signal`.

### Vue

```vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
  type LineColumns, type LinePlotInstance, type LinePlotSpec,
} from '@matthiaslettl/m-charts';

const props = defineProps<{ columns: LineColumns; spec: LinePlotSpec }>();
const host = useTemplateRef('host');
const plot = shallowRef<LinePlotInstance>(); // shallowRef, because a deep proxy would slow the chart down
const abort = new AbortController();

onMounted(() => {
  const dataDomain = calculateLineDomain(props.columns, props.spec);
  createLinePlot(host.value!, {
    columns: props.columns, spec: props.spec, dataDomain, viewport: createDefaultLineViewport(dataDomain),
    mode: 'zoom', axisMode: 'xy', signal: abort.signal,
  }).then((created) => {
    created.use(createDefaultLineBindings());
    created.use(createDefaultLineAxes());
    plot.value = created;
  }, (error) => {
    if (!abort.signal.aborted) console.error(error);
  });
});
// Also runs when the chart is ready, for changes in the meantime.
watch([plot, () => props.columns, () => props.spec], ([chart, columns, spec]) => chart?.update({ columns, spec }));
onBeforeUnmount(() => {
  abort.abort();
  plot.value?.dispose();
});
</script>

<template>
  <div ref="host" style="height: 420px"></div>
</template>
```

Hold the columns in a [`shallowRef`](https://vuejs.org/api/reactivity-advanced.html#shallowref) as
well. A normal `ref` would wrap every array.

### Svelte

```svelte
<script lang="ts">
  import {
    createDefaultTableBindings, createTablePlot, type TableColumns, type TablePlotInstance,
  } from '@matthiaslettl/m-charts';

  let { columns }: { columns: TableColumns } = $props();
  let plot = $state.raw<TablePlotInstance>(); // raw, because a deep proxy would slow the chart down

  function chart(host: HTMLElement) {
    const abort = new AbortController();
    let created: TablePlotInstance | undefined;
    createTablePlot(host, { columns, signal: abort.signal }).then((table) => {
      created = table;
      table.use(createDefaultTableBindings());
      plot = table;
    }, (error) => {
      if (!abort.signal.aborted) console.error(error);
    });
    return { destroy() { abort.abort(); created?.dispose(); } };
  }
  $effect(() => plot?.update({ columns }));
</script>

<div use:chart style="height: 420px"></div>
```

[`$state.raw`](https://svelte.dev/docs/svelte/$state#$state.raw) is the right choice for the columns
as well.

### Subplots that come and go

An update keeps the visible range, so a subplot with a new `id` has no Y range yet and stays
empty. If your subplots change, pass their ranges in the same update. In the React
component above, this effect replaces the one with `update`:

```tsx
useEffect(() => {
  if (!plot) return;
  const { x, yByPlot } = plot.commands.getStateSnapshot().viewport;
  const full = createDefaultScatterViewport(calculateScatterDomain(columns, spec));
  // Subplots that were there before keep their range.
  plot.update({ columns, spec, viewport: { x, yByPlot: { ...full.yByPlot, ...yByPlot } } });
}, [plot, columns, spec]);
```

In Vue, the same lines go into `watch`. Lines work the same way with `createDefaultLineViewport` and `calculateLineDomain`.

### Server rendering

Importing the library on a server is safe. Creating a chart needs a browser, so do it in an
effect or in `onMounted`, as above. In Next.js, the component needs
[`'use client'`](https://nextjs.org/docs/app/api-reference/directives/use-client).

### Plain HTML

Without a bundler, a CDN for modules such as [esm.sh](https://esm.sh) works:

```html
<div id="chart" style="height: 420px"></div>
<script type="module">
  import { createTablePlot } from 'https://esm.sh/@matthiaslettl/m-charts';
  await createTablePlot(document.querySelector('#chart'), {
    columns: { values: { name: ['Ada', 'Grace'], year: new Uint16Array([1815, 1906]) } },
  });
</script>
```

---

## Save and share views

Keep zoom, selection and filters in the URL or a database, and offer undo.

A chart keeps no history and writes no URL. It reports every change, and your app decides
what to store. This gives you undo across several charts, links to share and views in a
database, all with the same few events.

### Zoom in the URL

```ts
plot.on('viewportchange', ({ viewport, phase, reason }) => {
  if (phase !== 'commit' || reason === 'stream') return;
  const url = new URL(location.href);
  url.searchParams.set('view', JSON.stringify(viewport));
  history.replaceState(null, '', url);
});
const saved = new URL(location.href).searchParams.get('view');
if (saved) plot.commands.setViewport(JSON.parse(saved));
```

`phase` is `'commit'` once per gesture, so the URL does not change during a drag. Check what
you read from a URL, since anyone can write it.

| Chart | Event | Set it again |
| --- | --- | --- |
| Scatter, lines, histogram, table | `viewportchange` | `commands.setViewport(viewport)` |
| Map | `viewportchange` | `commands.setViewport(viewport)` |
| Parallel coordinates | `axisviewportchange` | `commands.setAxisViewports(ranges)` |

After `zoomToRows()` or the drag action `isolate`, a table shows only some rows and keeps them in
`viewport.rows`, with one bit per row. That is too long for a URL, and JSON loses the type of the array. Convert it when you store such a
view elsewhere:

```ts
const { rows, ...view } = table.commands.getStateSnapshot().viewport;
save({ ...view, rows: rows && { count: rows.count, mask: Array.from(rows.mask) } });

const restore = (saved: TableViewport) => table.commands.setViewport({
  ...saved, rows: saved.rows && { count: saved.rows.count, mask: new Uint32Array(saved.rows.mask) },
});
```

### Undo

The middle mouse button, `Q` and a double tap ask for the previous view:

```ts
const past = [plot.commands.getStateSnapshot().viewport];
plot.on('viewportchange', ({ viewport, phase }) => {
  if (phase === 'commit' && viewport !== past.at(-1)) past.push(viewport);
});
plot.on('viewportundorequest', () => {
  if (past.length < 2) return;
  past.pop();
  plot.update({ viewport: past.at(-1)! }); // `update` emits no event
});
```

All charts work this way, except parallel coordinates. They keep the earlier ranges of their
axes themselves, see `commands.undoAxisViewport`.

### Selection

Store the ids, not the row numbers. Row numbers change when the data does:

```ts
plot.on('selectionchange', ({ sourceIndices }) => {
  save(Array.from(sourceIndices, (row) => columns.ids[row]));
});
```

To restore it, look up the rows and pass them. `selectedSourceIndices` is a normal option:

```ts
const found = savedIds.map((id) => columns.ids.indexOf(id)).filter((row) => row >= 0);
const rows = Uint32Array.from(found).sort();
plot.update({ selectedSourceIndices: rows });
```

For large selections, build a `Map` from id to row once. If you want to store how rows were
selected instead of which, use `filters` from the event. They contain the ranges and shapes
on the axes, and suit a query on a server.

### Filters and styles

A client data view exports all of its rules as JSON:

```ts
save(view.exportState());
```

See [Save and restore](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md#save-and-restore).

A linked group of charts is restored with one selection per chart:

```ts
const rows = link.getSelection('scatter'); // null without a selection
save(rows && Array.from(rows));

// `keepEmpty` also restores a selection that no row matches.
const restore = (saved: number[] | null) => link.setSelection('scatter', saved, { keepEmpty: true });
```

### As an image

The charts have no export function, because an image usually needs a title and a legend from
your app. This gives you the data layer as a picture:

```ts
plot.commands.render();
await new Promise(requestAnimationFrame); // some charts draw on the next frame
const picture = document.createElement('canvas');
const canvas = plot.commands.getCanvas();
picture.width = canvas.width;
picture.height = canvas.height;
picture.getContext('2d')!.drawImage(canvas, 0, 0);
```

With WebGL2 this needs `preserveDrawingBuffer: true`, set when you create the chart. Otherwise the
browser may [clear the image](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext#preservedrawingbuffer)
before you copy it. Axes are an SVG in `plot.overlayElement`, which you can draw on top.

---

## Speed

What makes a chart fast or slow, how many rows are realistic, and how to find the cause when it stutters.

With the defaults, 5 million rows are fluid even on an office laptop from 2016, and 25 million on
any good computer. This page is for the cases where that is not enough.

### How many rows

| | Realistic |
| --- | --- |
| Phones | 1 million |
| Office laptops without a separate graphics card | 5 million |
| Current laptops and desktop computers | 25 million, and up to 100 million with enough memory |
| Strong computers with WebGPU | [Up to a billion](https://m-charts.matthiaslettl.com/docs/guides/speed.md#hundreds-of-millions-of-rows) |

Two numbers decide. **Memory:** each row takes 4 bytes per `Float32` column in your page, and
about the same on the graphics card. Smaller types take less, and colors and sizes from
[rules](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md) take almost nothing in the page. **Pixels:** a large window on a high-resolution screen
costs more than more rows do. Measured numbers are in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), and the
[device test](https://m-charts.matthiaslettl.com/lab) of the demo finds the limit of your own
computer.

### Is the graphics card used at all?

This is the most common reason for slow charts on otherwise good computers: remote desktops,
virtual machines and some company laptops draw with the processor.

```ts
const { gpu, renderer, software } = plot.getDiagnostics();
if (software) element.textContent = 'Your browser draws without a graphics card. Very large data will be slow.';
console.log(renderer, gpu);
```

The charts work there too, up to about a million rows. While the view moves, lines and maps move their last
picture, and the exact one follows a moment later.

In Chrome and Edge, `chrome://gpu` shows the same. Often the setting "Use graphics
acceleration when available" is off.

### Create once, then update

- Keep the chart and call `plot.update(…)`. Creating one again uploads everything again.
- Pass a new `columns` object only when values changed. For looks and filters, use a
  [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md).
- For live data, [add the new rows](https://m-charts.matthiaslettl.com/docs/guides/streaming.md) instead of replacing all of them, also for a
  [moving time window](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#show-a-moving-time-window).
- Hide a chart with CSS instead of removing it, if it comes back soon.

### Prepare the data

- **Sort by X.** Lines start faster then, and scatter plots find the point under the pointer at
  once.
- **Use the smallest type that fits:** `Float32Array` where seven digits are enough, and `Uint8Array`,
  `Uint16Array` or `Int16Array` for small whole numbers. They take less memory, also on the graphics card
  with WebGPU, and filters and counts read them faster. A browser gives one array 2 to 4 GB at most, so a
  billion rows need columns of one or two bytes.
- **Pass what you know.** `dataDomain` in scatter plots and lines and `domain` for the bars of a table
  save a scan over all rows. With `domain`, the first bars of a histogram do not wait for one.
- **Prepare in a worker,** so that the page stays usable while loading. See
  [Large files](https://m-charts.matthiaslettl.com/docs/guides/loading-data.md#large-files).

### Use all processor cores

Filters, selections, colors and sorting go through all rows. From a million rows on, the charts
share this work between all processor cores, if the columns are in memory that every core can read:

```ts
const byteLength = rowCount * Float32Array.BYTES_PER_ELEMENT;
const fare = new Float32Array(globalThis.crossOriginIsolated ? new SharedArrayBuffer(byteLength) : new ArrayBuffer(byteLength));
```

On an Apple M4 Pro, a filter on a column with 25 million rows then takes 1 millisecond instead of 6. Without
shared memory everything works the same, on one core.

Browsers only allow it on pages that are
[cross-origin isolated](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated).
Your server sends two headers for that:

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

They also keep out images, frames and scripts from other sites that do not agree to it, so try the page
afterwards. If they do keep something out that you need, browsers like Chrome and Edge take one other header instead,
on computers from [version 137](https://chromestatus.com/feature/5141940204208128) and on Android from 146. It
[isolates the page alone](https://github.com/WICG/document-isolation-policy#document-isolation-policy-in-a-nutshell), so windows
and frames of other sites keep working, and their images load without cookies. Other browsers ignore it and use one core:

```http
Document-Isolation-Policy: isolate-and-credentialless
```

If your site sets a content security policy, it needs `blob:` in
[`worker-src`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/worker-src).

### Hundreds of millions of rows

A billion rows work in every chart but maps, which end at about 200 million. On an Apple M4 Pro, a scatter plot
with a billion points and a color by one value starts in about 0.6 seconds in Chrome, and then answers a new filter in
about 0.1. That needs a few things:

- **Columns of one or two bytes** in shared memory. Two `Uint16Array` for the position and one `Uint8Array` for the
  color are 5 GB for a billion rows.
- **Simple styles in a scatter plot**, such as a color by one value. Several rules for the same rows, or sizes and
  shapes from formulas, take up to 8 more bytes per point on the graphics card. The values that they read stay there
  too, up to 1 GB altogether if there is room, so that the next change is fast. In parallel coordinates, mixed colors
  take 4 bytes. Lines and histograms need no memory per row for them.
- **WebGPU**, and a graphics card with room for the same columns. WebGL2 needs 4 bytes for each value.
- **No list of all rows.** Do not read `sourceIndices` of a large selection, which takes 4 bytes per row.
  `selectedCount` has the number, and a mask of a [link](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md) takes one bit per row.

### Memory

Text needs the most. A million ids are around 50 MB, while a million numbers are 4 MB. For
many millions of rows, let the ids be created when they are read:

```ts
const count = 10_000_000;
const ids = new Proxy([] as string[], {
  get: (target, key) => key === 'length' ? count
    : typeof key === 'string' && /^\d+$/u.test(key) ? `row-${key}` : Reflect.get(target, key),
});
```

Tables need no `ids` at all. For several WebGPU charts of the same rows, share the graphics
memory with [one device](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md#share-one-gpu-device).

A map keeps 16 bytes on the graphics card for each point that it has drawn, whatever the types of its columns
are, and 12 bytes per row in your page for their order.

`plot.dispose()` frees the memory of the graphics card at once. Without it, a browser may
keep it for long.

### Your own code in the way

If the picture stutters and `software` is `false`, the reason is often in the app:

- **Work in `viewportchange` or `hoverchange`.** They fire many times per second. Skip
  `phase: 'preview'`, or wait for the next frame.
- **State in a framework.** Setting state on every hover draws the whole page again. Write
  the tooltip directly into its element.
- **Large selections.** `sourceIndices` can hold millions of rows. Create objects only for the
  rows that you show.

The performance panel of the browser tells the two apart. In Chrome, long yellow blocks
[are JavaScript](https://developer.chrome.com/docs/devtools/performance/reference).

### Settings that help on slow computers

- `visualizationMode: 'heatmap'` or `overviewMode: 'density'` in scatter plots.
- Fewer rows for phones. The number of processor cores in
  [`navigator.hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency)
  and the width of the screen are good enough signs.

`renderer: 'webgl2'` is worth a try as well. Which one is faster depends on the browser and
the driver, see [WebGPU and WebGL2](https://m-charts.matthiaslettl.com/docs/explanation/renderers.md).

---

## Copy the source

Use the TypeScript source in your project instead of the npm package, for example to change it.

You can copy the source into your project instead of installing the package. This makes
sense if you want to change the library itself, or if your company does not allow packages
from npm. Otherwise use the package: you get updates with one command, and bundlers leave
out what you do not use.

The code has the MIT license. Keep the `LICENSE` file, and `THIRD_PARTY_NOTICES.md` for the
WebAssembly part and the colors of the heatmap.

### Copy

Copy the whole folder
[`packages/m-charts/src`](https://github.com/MatthiasLettl/m-charts/tree/main/packages/m-charts/src).
Its parts import each other, and bundlers leave out the charts that you do not use.

Then import from the copy:

```js
import { createScatterPlot } from './vendor/m-charts/index.js';
```

### Settings

- TypeScript needs `module: "ESNext"` or newer, `moduleResolution: "bundler"` and `strict`.
- The files import each other with `.js` at the end, as
  [TypeScript describes](https://www.typescriptlang.org/docs/handbook/modules/theory.html). Vite, esbuild
  and Rspack resolve this on their own.
- Up to TypeScript 7.0, install `@webgpu/types` and add it to `types`.
- The WebAssembly module is inside of a TypeScript file. Nothing has to be served.
- The `react` folders contain no React. They only hold helpers for color rules.

### Update

Note the version that you copied from. For an update, replace the whole folder and look into the
[changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md).

If you need a change that others could use as well, an
[issue](https://github.com/MatthiasLettl/m-charts/issues) is welcome.

---

## Why it is fast

What happens between your columns and the picture, and which work the library avoids.

Drawing 100 million rows in a browser is not a question of one trick. Most of the speed
comes from work that never happens.

### Columns instead of objects

A million JavaScript objects with three fields need more than 50 MB and are spread over the
whole memory. Three `Float32Array` columns, a kind of
[typed array](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Typed_arrays), need 12 MB
and lie in one piece. The graphics card takes them as they are, so nothing is converted between
your data and the first image.

That is why the library asks you for columns, even though objects would be more convenient.

### The data stays on the graphics card

Your columns are uploaded once. Zooming and panning only change a few numbers that tell the
graphics card which part to show. A selection sends one mark per row, and a filter one bit.

The bars of a histogram, the cells of a heatmap and the groups of bubbles are counted on the graphics card
or on the processor, whichever has the rows at hand. On the processor, that happens in slices between two
images or in other threads, so that no gesture waits for it.

### Many rows per instruction

Filters, colors, formulas and counts go through whole columns. A small WebAssembly module does that in blocks
of 32,768 rows, with [instructions](https://github.com/WebAssembly/spec/blob/main/proposals/simd/SIMD.md)
that handle up to 16 values at once. It works through a rule step by step, each step for the whole block, as
[MonetDB/X100](https://ir.cwi.nl/pub/16497) (Boncz and others, 2005) introduced for databases. For each block
of a column, the chart also remembers the lowest and highest value. A filter then skips the blocks in which
all rows pass, or none.

If your columns are in shared memory, [all processor cores](https://m-charts.matthiaslettl.com/docs/guides/speed.md#use-all-processor-cores) take blocks
at the same time.

A change only costs what depends on it. While you drag one of several filters, the rows of the others are
known already. Texts are compared once, however many rows have them. And colors by a rule are not written into
an array for every row: in scatter plots and maps, the graphics card works them out for the points that it
draws.

### No more marks than pixels

A window has about 2,000 pixels across. A line of 10 million values cannot show more detail
than that. For each pixel column, the library looks up the first, lowest, highest and last
value and draws only those. No peak gets lost, and the picture is practically the same as with
all values, as the authors of this method show in
[M4](https://doi.org/10.14778/2732951.2732953) (Jugel et al., 2014). Prepared tables with the lowest and highest values make the lookup quick at any zoom.

### Nothing that others cover

Ten million points in a window of two million pixels mostly lie on top of each other. You see the
last ones, and the others cost time without changing the picture. So a scatter plot draws its rows
in portions, starting with those on top, and notes which pixels are full. The graphics card asks
these notes first and leaves out every point that would only touch full pixels. The picture is the
same as if every point had been drawn, one after the other. A map does the same with points and paths, on the
processor and before they reach the graphics card.

The method comes from
[Hierarchical Occlusion Maps](https://doi.org/10.1145/258734.258781) (Zhang and others, 1997): draw what
lies on top, keep how much it covers in coarser and coarser summaries, and ask these before drawing the
rest. An earlier method, [Hierarchical Z-Buffer Visibility](https://doi.org/10.1145/166117.166147) (Greene,
Kass and Miller, 1993), asks such summaries of the depth. Charts with thousands of lines work the same way, with
[masks per pixel](https://doi.org/10.1145/237170.237207) (Greene, 1996).

### What you see with many rows

| Chart | With very many rows |
| --- | --- |
| Scatter | Every visible point, except those that others cover |
| Bubbles, heatmap and density | Every row is counted |
| Lines | The first, lowest, highest and last value per pixel column, except where other lines cover them. Rows in no order show a sample until the chart has sorted them |
| Map | Every visible point, way and direction, except points and ways that others cover |
| Histogram | Every row is counted |
| Parallel coordinates | Every row counts for each pair of axes. Lines with a large share of the rows are drawn as lines |
| Table | Only the rows in view, or bars over many rows in the overview |

This only concerns the picture. Selections, filters, counts and exports always work with every
row.

### Moving comes first

While you drag, a chart has about 8 to 16 milliseconds per image, since screens show 60 to 120
of them per second. If the full picture takes
longer, the library moves the last one, which was drawn a little larger than the window, and
prepares the next one in slices beside it. That one takes its place as soon as it is complete,
usually many times per second.

This is about more than looks. In [a study](https://doi.org/10.1109/TVCG.2014.2346452) by Zhicheng
Liu and Jeffrey Heer (2014), half a second of extra delay was enough for people to look at less of
the data and to notice less in it.

For the same reason, a slow answer never blocks the next one: when the pointer has moved on,
its old search is dropped.

### Little on top

The library has no framework, no layout engine and no animations. It creates a few elements,
and one chart with gestures and axes adds between 140 and 270 KB, compressed, to your page. About 55 KB of
that are the WebAssembly, which all charts share. Your app draws the rest with its own means.

Where the limits are is shown in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), including
the cases that go badly.

---

## WebGPU and WebGL2

Which way of drawing a chart uses, how it decides, and when you should decide yourself.

Browsers offer two ways to use the graphics card.
[**WebGL2**](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext) has worked in
every current browser for years.
[**WebGPU**](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) is newer, can also calculate on the graphics card, and is not available
everywhere. The library has both, and all functions work with both.

### The automatic choice

`renderer: 'auto'` is the default. It takes WebGPU, and changes to WebGL2 in these cases:

- The browser has no WebGPU, or it does not start.
- WebGPU would only run on the processor, while WebGL2 runs on the graphics card.

You find out what was chosen:

```ts
console.log(plot.renderer, plot.fallbackReason, plot.getDiagnostics());
```

The choice is made once, when the chart is created. To change it, create a new chart.

### Choose yourself

```ts
const plot = await createScatterPlot(host, { ...options, renderer: 'webgl2' });
```

`'webgpu'` and `'webgl2'` are strict: if it does not work, creating the chart fails. That is
useful for tests, or if you have measured that one of them is faster for your users. If neither
works with `'auto'`, the promise rejects with an `AggregateError` that holds both reasons.

A table draws text on a normal canvas. It needs neither, takes no `renderer`, and
`plot.renderer` is `'canvas2d'`.

### Differences

| | WebGPU | WebGL2 |
| --- | --- | --- |
| Browsers | Current Chrome and Edge, Safari from macOS 26 and iOS 26, Firefox depending on the system ([list](https://caniuse.com/webgpu)) | All current ones ([list](https://caniuse.com/webgl2)) |
| Page | Only [over HTTPS and on `localhost`](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts) | Any |
| Several charts | Can [share one device](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md#share-one-gpu-device) and their columns | Each has its own |
| Rectangles and lassos in the background | On the graphics card in scatter plots from 100,000 rows on | In slices on the processor |

All charts look the same with both. Smoothed edges can differ slightly, and so can colors by a rule, by one of 256
steps. With more than a million rows that are sorted by X and have their own colors, the points
[on top](https://m-charts.matthiaslettl.com/docs/guides/scatter.md#what-to-expect-with-many-points) are the same, but others can show between them.

### Who does what

The graphics card draws every chart except tables, and does what it can do with rows that it already has. The
processor does everything whose result the page needs at once. It works in WebAssembly, with
[all cores](https://m-charts.matthiaslettl.com/docs/guides/speed.md#use-all-processor-cores) from about a million rows on.

| Chart | Graphics card | Processor |
| --- | --- | --- |
| Scatter | Leaves out points that others cover, and mixes colors, sizes and shapes from rules. With WebGPU, also rectangles and lassos in the background, from 100,000 rows on | Hover, blocking selections |
| Density view of a scatter plot | With WebGPU, counts the points of each pixel. With WebGL2, only if not all cores can read the rows | Counts otherwise, and always without a graphics card |
| Heatmap, bubbles | With WebGPU, counts from about a million rows on | Counts otherwise |
| Lines | Only draws | Finds the lowest and highest value per pixel column, what other lines cover, and the styles of what shows |
| Map | Only draws | Finds what is in view and what others cover, and the styles of what shows |
| Histogram | With WebGPU, counts from about 4 million rows on | Counts otherwise. Also with bars in many colors, or if the column has one or two bytes per value and all cores can read it |
| Parallel coordinates | With WebGPU, counts lines and their colors from 200,000 rows on, finds the line under the pointer from 100,000 and the rows of a brush from a million | All of that otherwise |
| Table | Nothing | Everything, on a normal canvas |

These are the reasons:

- **Filters, formulas and sorting** are always on the processor. Hover, selections, tables and your own code need the
  visible rows at once, and an answer from the graphics card only comes with one of the next pictures. Shaders also
  calculate with [32-bit numbers](https://www.w3.org/TR/WGSL/#floating-point-types) at most, while formulas use 64 bits,
  as JavaScript does. Colors from rules are the exception. They only have 256 steps, so the graphics card works them
  out itself where that is exact enough.
- **Counting** pays off on the graphics card when the rows are there already and only a few numbers come back. With
  fewer rows, the processor is done before the answer would arrive.
- **Lines and maps** need only a few of the rows for a picture. Summaries and a spatial order lead the processor to
  them in a few milliseconds, while a graphics card would have to read all rows each time.

If something is missing, the numbers stay the same, and only the speed changes:

| Without | What happens |
| --- | --- |
| WebGPU | WebGL2 draws the same, and the processor counts and selects |
| A graphics card | The browser draws with the processor. The charts notice that and draw less at a time, see [speed](https://m-charts.matthiaslettl.com/docs/guides/speed.md#is-the-graphics-card-used-at-all) |
| Shared memory | One core does the work of the processor, in slices between two pictures |
| WebAssembly | JavaScript does it |

### Who counts

Independent of the renderer, `aggregationBackend` decides who counts the bars of a histogram:

- `'auto'`, the default, takes [WebAssembly](https://developer.mozilla.org/en-US/docs/WebAssembly)
  and otherwise JavaScript. With WebGPU, the graphics card counts from about 4 million rows on.
- `'rust-wasm'` always stays on the processor, with WebAssembly.
- `'typescript'` always takes JavaScript, for example if your security rules forbid WebAssembly.

All give the same numbers. `plot.getDiagnostics().aggregationBackend` tells whether WebAssembly works
in this browser.

### Lost graphics card

A driver update, a sleeping laptop or too little memory can take the graphics card away. The
charts report that with `contextlost`, and draw again after `contextrestored`:

```ts
plot.on('contextlost', () => { element.textContent = 'The graphics card is busy. One moment, please.'; });
plot.on('contextrestored', () => { element.textContent = ''; });
```

If the graphics card goes away again before the chart has a picture, the chart tries it three times in a row. Then
`renderstatechange` reports `error`.

### What it needs

- WebGPU or WebGL2, except for tables. Browsers without both, from before about 2021, are not
  supported.
- An element with a height. Without one there is nothing to draw on.
- If your site sets a content security policy, WebAssembly needs
  [`'wasm-unsafe-eval'`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)
  in `script-src`. Without it, counting falls back to JavaScript.

---

## Rows and selections

How rows keep their identity through filters and new data, and what a selection event tells you.

### The row number

Everything in the library refers to rows by their number, the position in your columns. Events
call it `sourceIndex`, and lists of them `sourceIndices`. It stays the same when people zoom,
sort or filter. So you can look up anything in your own data:

```ts
plot.on('selectionchange', ({ sourceIndices }) => {
  const ids = Array.from(sourceIndices, (row) => columns.ids[row]);
  const total = sourceIndices.reduce((sum, row) => sum + columns.y.fare![row]!, 0);
  console.log(ids, total);
});
```

If your columns set `sourceIndex`, because they hold only some rows or in another order, the
number comes from there. Then look it up in the complete data instead of these columns.

When the data changes, the numbers may mean other rows. Then translate them through your ids,
or clear the selection.

`sourceIndices` is a `Uint32Array`, since a selection can have millions of rows. Create objects
only for the ones you show.

### Selection, filter and mark

Three things look alike and are not the same:

| | What happens | Who does it |
| --- | --- | --- |
| **Selection** | Rows are highlighted. The others stay. | A gesture or a command |
| **Filter** | The other rows disappear. | A [client data view](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md) or a [link](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md) |
| **Mark** | Single points keep their label. | Double click, or `togglePointMarker` |

A selection never filters on its own. Your app decides what it means: a filter, a list of
details, an export or a request to your server.

### Selections cover all rows

A rectangle or lasso selects every row in it, including those that lie below others or are
not drawn at the current zoom. The number in `selectedCount` is therefore exact. Histograms
call it `selectedSourceCount`.

Three details matter with many rows:

- **Histograms** report `sourceIndicesStatus: 'pending'` for large selections and collect the
  rows [when you ask](https://m-charts.matthiaslettl.com/docs/guides/histograms.md#selection).
- **`selectRectangleAsync` and `selectLassoAsync`** search without blocking the page. With
  `asyncSelection: true`, the default gestures use them.
- **Parallel coordinates** may answer a moment later. Listen to `selectionchange` rather than
  reading the state right after a command.

### Conditions instead of rows

Next to the rows, `filters` describes the same selection as ranges and shapes on the axes. This
is what you send to a server that has more rows than the browser:

```ts
plot.on('selectionchange', ({ filters }) => {
  save(filters); // for example: x from 3 to 5 and fare from 10 to 20
});
```

If your columns carry the names of their source, in `source` fields of the columns and axes,
the conditions contain them as well. Tables have no `filters`, since their selection is a list of rows.

### Rows from several tables

If one chart shows rows from several tables, give it `tableBySourceIndex`, or
`recordIdentityBySourceIndex` with a table and a key per row. In scatter plots, lines and maps,
`point.record` of `hoverchange` then holds both. For a selection, look up its `sourceIndices` in
the same lists.

### Your state wins

The option `selectedSourceIndices` sets a selection from outside. `update` changes the chart in
silence, while a command reports an event. This way, state that you pass back does not go in
circles:

```ts
plot.update({ selectedSourceIndices: new Uint32Array([3, 5]) }); // no event
plot.commands.clearSelection(); // emits `selectionchange`
```

Parallel coordinates are the exception. There, `update` with `selectedSourceIndices`,
`brushIntervals`, `axisViewports` or new `buffers` emits the events with `source: 'command'`. If
your app owns the selection and passes it with `update`, ignore the event that answers it.

---

## What stays and what is yours

What the library does, what your app does, and what you can rely on in new versions.

### Chart, not dashboard

m-charts does the part that is hard to do fast: drawing, counting, zooming, selecting and
filtering. Everything that carries your design or knows your data stays in your app:

| m-charts | Your app |
| --- | --- |
| Draw, zoom, pan, hover, select | Load data and decide which charts to show |
| Count bars, bubbles and density | Titles, legends, tooltips and menus |
| Filter, calculate and color in the browser | The user interface for that |
| Combine the selections of several charts | Undo, URL, storage, export |
| Default gestures and axes that you can replace | What a gesture means |

It is a good fit if you have many rows, want your own design, or react to what people do in
a chart. For a few hundred values and a finished look, a library such as [Chart.js](https://www.chartjs.org)
or [ECharts](https://echarts.apache.org) takes less work. For pie charts, diagrams with boxes and 3D surfaces, you need another library
anyway.

### Four ways to talk to a chart

- **`plot.update(options)`** sets state from your app, without an event for it.
  [Parallel coordinates](https://m-charts.matthiaslettl.com/docs/explanation/rows-and-selections.md#your-state-wins) are the exception.
- **`plot.commands`** does what a gesture would do, and emits the events of it.
- **`plot.on(event, listener)`** tells what happened. It returns a function that stops listening.
- **`plot.use(binding)`** adds gestures or axes. It returns an object with `dispose()`.

`plot.dispose()` removes everything at once.

### What you can rely on

Versions follow [semantic versioning](https://semver.org). Within 1.x:

- Options, commands, events and exported names are added, never removed or renamed.
- What was optional does not become required.
- Old names, such as those with `Fast`, keep working.

These things may change in a minor version, and the
[changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md) names them:

- Details of the picture, such as smoothing or which points are drawn when there are too many.
- Default values, if a new one is better for most people.
- Interfaces that you implement yourself, and mocks in tests, may miss new fields.
- The structure of the elements in a chart. Class names in this documentation stay.

### TypeScript

The types need TypeScript 5.7 or later and `moduleResolution` set to `bundler`, `node16` or
`nodenext`. Every version is tested with TypeScript 5.9, 6 and 7. The package is ESM only, and
its only dependency holds type declarations.

### Help

Questions, bugs and wishes are welcome as an
[issue](https://github.com/MatthiasLettl/m-charts/issues). Please report security problems
[in private](https://github.com/MatthiasLettl/m-charts/blob/main/SECURITY.md).

---

## All charts

What every chart has in common: creating, updating, the instance, diagnostics and shared graphics memory.

Each chart has a function that creates it. All are asynchronous and take an element with a
height and the options of the chart.

| Chart | Create | With live data |
| --- | --- | --- |
| [Scatter](https://m-charts.matthiaslettl.com/docs/reference/scatter.md) | `createScatterPlot` | `createScatterStreamingPlot` |
| [Lines](https://m-charts.matthiaslettl.com/docs/reference/lines.md) | `createLinePlot` | `createLineStreamingPlot` |
| [Map](https://m-charts.matthiaslettl.com/docs/reference/maps.md) | `createMapPlot` | `createMapStreamingPlot` |
| [Histogram](https://m-charts.matthiaslettl.com/docs/reference/histograms.md) | `createHistogramPlot` | `createHistogramStreamingPlot` |
| [Parallel coordinates](https://m-charts.matthiaslettl.com/docs/reference/parallel-coordinates.md) | `createParallelPlot` | `createParallelStreamingPlot` |
| [Table](https://m-charts.matthiaslettl.com/docs/reference/tables.md) | `createTablePlot` | `createTableStreamingPlot` |

### Options of every chart

| Name | Type | Meaning |
| --- | --- | --- |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `sharedGpu` | `SharedGpu` | Share one GPU device and equal columns with other plots. Creation-only. |
| `clientView` | `FastScatterClientViewBinding` | Optional additive resident client-side data view. Creation-only. |
| `theme` | `FastScatterTheme` | Colors of the background, points and selection. |

Tables only take `signal`, `clientView` and `theme` of these. Histograms also have
`aggregationBackend`, which picks what counts the bars. Scatter plots and parallel coordinates still
take it, but it changes nothing in the picture.

### The instance

| Member | Meaning |
| --- | --- |
| `update(options)` | Changes options. A selection or range that you pass is not reported as an event, except in [parallel coordinates](https://m-charts.matthiaslettl.com/docs/explanation/rows-and-selections.md#your-state-wins). |
| `commands` | Actions, listed on the page of each chart. |
| `on(event, listener)` | Listens to an event. Returns a function that stops listening. |
| `use(binding)` | Attaches gestures, axes or a binding of your own. Returns an object with `dispose()`. |
| `hostElement`, `overlayElement` | The element of the chart, and the one above the canvas for your HTML. Parallel coordinates only have `hostElement`. |
| `dispose()` | Removes the chart, its listeners and its graphics memory. |

These belong to every instance as well, except for tables:

| Name | Type | Meaning |
| --- | --- | --- |
| `renderer` (required) | `'webgpu' \| 'webgl2'` | The renderer in use. |
| `interactive` (required) | `Promise<void>` | Resolves once the chart shows data and reacts to input. |
| `ready` (required) | `Promise<void>` | Resolves once the final renderer has drawn. |
| `getDiagnostics` (required) | `() => { renderer: ResolvedPlotRenderer; aggregationBackend?: Computation; fallbackReason?: string } & GpuInfo` | Read after a computation, since the backend may depend on the input. `gpu` names the GPU and `software` tells whether the CPU draws instead. |
| `fallbackReason` | `string` | Why WebGL2 is used although WebGPU was preferred. |

`getDiagnostics()` returns `renderer`, `aggregationBackend` (`'rust-wasm'`, `'typescript'`, or
`'external'` for counted bars), `fallbackReason`, `gpu` with the name of the graphics card, and
`software`, which is `true` when the processor draws.

Tables draw without the graphics card. Their `renderer` is `'canvas2d'`, and `getDiagnostics()` returns
nothing else.

### A binding of your own

A binding is an object with `attach`. It gets the instance and returns what to clean up:

```ts
const logSelection = {
  attach(chart: ScatterPlotInstance) {
    const stop = chart.on('selectionchange', ({ selectedCount }) => console.log(selectedCount));
    return { dispose: stop };
  },
};
plot.use(logSelection);
```

### Shared graphics memory

`createSharedGpu()` returns an object for the option `sharedGpu` of several charts, see
[Share one GPU device](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md#share-one-gpu-device).

| Name | Type | Meaning |
| --- | --- | --- |
| `getDiagnostics` | `() => SharedGpuDiagnostics` | Graphics card, memory in use and connected charts. |

---

## Scatter plots

Every option, command and event of a scatter plot.

How to use them is described in [Scatter plots](https://m-charts.matthiaslettl.com/docs/guides/scatter.md).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `FastScatterPointColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `spec` (required) | `FastScatterPlotSpec` | What to draw: subplots, axes and layers. |
| `viewport` (required) | `FastScatterViewport` | Visible x range and the y range of each subplot. |
| `mode` (required) | `'zoom' \| 'pan' \| 'select' \| 'lasso' \| 'hover' \| 'measure'` | The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. |
| `axisMode` (required) | `'x' \| 'y' \| 'xy'` | For bindings of your own. The default gestures take their axes from `gestures`. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `aggregationBackend` | `'auto' \| 'rust-wasm' \| 'typescript'` | Accepted for compatibility. Has no effect: rows are counted without WebAssembly, which is faster. |
| `indexedStyle` | `boolean` | Enables generated styles when explicit style columns are absent. Creation-only. |
| `packedStyles` | `FastScatterWebgpuPackedStyles` | Supplies prepacked WebGPU style storage. Creation-only. |
| `pointCapacity` | `number` | Optional initial GPU point capacity. Creation-only. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device and equal columns with other plots. Creation-only. |
| `clientView` | `FastScatterClientViewBinding` | Optional additive resident client-side data view. Creation-only. |
| `forceWebglUnavailable` | `boolean` | Behaves as if WebGL2 were missing, to test your fallback. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `navigatorCssPx` | `number` | Height reserved below the plots for the navigator, in CSS pixels. Defaults to 36. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `onReferenceLineChange` | `(event: FastScatterReferenceLineChangeEvent) => void` | Called with every `referencelinechange`. |
| `onReferenceLineCreateRequest` | `(event: FastScatterReferenceLineCreateRequestEvent) => void` | Called with every `referencelinecreaterequest`. |
| `onReferenceLineHoverChange` | `(event: FastScatterReferenceLineHoverEvent \| null) => void` | Called with every `referencelinehoverchange`. |
| `referenceLines` | `FastScatterReferenceLine[]` | Vertical lines at an x value. The user can move the draggable ones. |
| `dataDomain` | `FastScatterDataDomain` | Optional prepared domain used to avoid rescanning appended columns. |
| `hoverIndex` | `FastScatterHoverIndexSet \| null` | A lookup grid you built ahead of time. The chart builds its own without it. |
| `focusedPlotId` | `string \| null` | Shows only this subplot. |
| `renderingMode` | `FastScatterRenderingMode` | How overlapping points are combined. |
| `overviewMode` | `'points' \| 'density'` | What a plot shows while more than a million points are visible. `density` shows every point as a count per pixel, and glyphs again after zooming in. Defaults to `points`. |
| `opacityScale` | `number` | Multiplies the opacity of all points. |
| `pointSizeScale` | `number` | Multiplies the size of all points. |
| `theme` | `FastScatterTheme` | Colors of the background, points and selection. |
| `visualizationMode` | `'points' \| 'bubble' \| 'heatmap'` | Draws every point, counts in bubbles, or counts in a heatmap. |
| `heatmapBinSizePx` | `number` | Size of a heatmap cell in CSS pixels. |
| `heatmapPalette` | `'mono' \| 'viridis' \| 'magma' \| 'turbo'` | Colors of the heatmap. |
| `aggregation` | `FastScatterAggregationSet \| null` | Counts you computed yourself for the heatmap or bubbles. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: FastScatterViewport, reason: FastScatterViewportChangeReason, phase: FastScatterViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(selection: FastScatterSelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(hover: FastScatterHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(measurement: FastScatterMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(metrics: FastScatterMetricsEvent) => void` | Called with every `metrics`. |
| `onViewportRender` | `(viewport: FastScatterViewport) => void` | Called with every `viewportrender`. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `xLabel` | `string` | Label of the shared x axis. |
| `plots` | `XySubplotSpec[]` | One entry per subplot, stacked from top to bottom. |

A subplot in `plots`:

| Name | Type | Meaning |
| --- | --- | --- |
| `id` | `string` | Unique id of the subplot. |
| `label` | `string` | Label of its y axis. |
| `yKey` | `string` | Column in `columns.y` to draw. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `ids` (required) | `string[]` | One stable id per row. |
| `x` (required) | `XyTypedNumericArray` | The x values, one per row. |
| `y` (required) | `Readonly<Record<string, XyTypedNumericArray>>` | The y columns by key, each with one value per row. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `xKey` | `string` | Name of the x column, returned with selections and hovers. |
| `xOrder` | `Uint32Array` | Row numbers sorted by x, if you already have them. Saves sorting unsorted data. |
| `color` | `XyColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `opacity` | `Float32Array` | One opacity per row, from 0 to 1. |
| `size` | `Float32Array` | One point size per row, in CSS pixels. |
| `rotation` | `Float32Array` | One rotation per row, in radians. Same as `rotationRadians`. |
| `rotationDegrees` | `Float32Array` | One rotation per row, in degrees. |
| `rotationRadians` | `Float32Array` | One rotation per row, in radians. |
| `shape` | `Uint8Array` | One shape number per row, see `FAST_SCATTER_SHAPE_CODES`. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyRange` | Visible x range, shared by all subplots. |
| `yByPlot` (required) | `Readonly<Record<string, XyRange>>` | Visible range of the primary Y axis of each subplot, by subplot id. |
| `yByAxis` | `Readonly<Record<string, Readonly<Record<string, XyRange>>>>` | Additional Y ranges of line subplots, by subplot id and then axis id. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `getAggregation` | `() => FastScatterAggregationSet \| null` | The counts behind the heatmap or bubbles, or `null`. |
| `playEasterEgg` | `(options?: FastScatterEasterEggPlaybackOptions) => boolean` | Plays the hidden animation. Returns whether it started. |
| `requestHeatmapBinSizeAdjust` | `(request: { delta: number; heatmapBinSizePx?: number; palette?: FastScatterHeatmapPalette; source?: 'command' \| 'keyboard' \| 'wheel' }) => void` | Emits `heatmapbinsizeadjustrequest`. Your app sets the new cell size. |
| `requestPointSizeAdjust` | `(request: { delta: number; mode?: FastScatterVisualizationMode; pointSizeScale?: number; source?: 'command' \| 'keyboard' \| 'wheel' }) => void` | Emits `pointsizeadjustrequest`. Your app sets the new point size. |
| `getRenderSnapshot` | `() => FastScatterRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getStateSnapshot` | `() => FastScatterStateSnapshot` | The current state: viewport, selection, hover and options. |
| `hoverAtPoint` | `(request: { pointerCssX: number; pointerCssY: number; source: Exclude<FastScatterHoverEvent['source'], 'programmatic'> }) => FastScatterHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `setMeasurement` | `(measurement: FastScatterMeasurementEvent \| null) => void` | Shows a measurement, or removes it with `null`. |
| `selectLasso` | `(request: FastScatterLassoSelectionRequest) => FastScatterSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. |
| `selectLassoAsync` | `(request: FastScatterLassoSelectionRequest & { signal?: AbortSignal }) => Promise<FastScatterSelectionEvent \| null>` | Selects the same rows as `selectLasso` without blocking the page, on the GPU with the WebGPU renderer. Resolves with null and leaves the current selection alone when `signal` aborts, or when the selection changes in another way or the plot is disposed before the rows are known. |
| `selectRectangle` | `(request: FastScatterRectangleSelectionRequest) => FastScatterSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. |
| `selectRectangleAsync` | `(request: FastScatterRectangleSelectionRequest & { signal?: AbortSignal }) => Promise<FastScatterSelectionEvent \| null>` | Like `selectLassoAsync`, for a rectangle in data coordinates. |
| `clearHover` | `(reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearPointMarkers` | `() => void` | Removes all pinned points. |
| `clearSelection` | `(kind?: XySelectionKind) => XySelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `clearOverlays` | `(kind?: XyOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getOverlays` | `() => XyOverlayDescriptor[]` | All current overlays: boxes while dragging, reference lines and those from `setOverlays`. |
| `getReferenceLineAtPoint` | `(request: { draggableOnly?: boolean; hitToleranceCssPx?: number; pointerCssX: number; pointerCssY: number }) => XyReferenceLineHit \| null` | The reference line under a point, or `null`. |
| `getReferenceLines` | `() => XyReferenceLine[]` | The current reference lines. |
| `getLayout` | `() => XyLayoutSnapshot` | Plot, navigator and axis geometry for the current host size and options. |
| `getPlotRectAtPoint` | `(pointerCssX: number, pointerCssY: number) => XyPlotRect \| null` | The subplot under a point, or `null`. |
| `getPlotXKey` | `() => string \| null` | Name of the x column. |
| `getPlotYKey` | `(plotId: string) => string \| null` | Name of the y column of a subplot. |
| `getNavigatorRect` | `() => XyPlotRect \| null` | Position of the navigator below the chart, or `null` when it is off. |
| `getNavigatorWindowPixels` | `(widthCssPx: number) => { leftCssPx: number; widthCssPx: number }` | Position and width of the visible range inside the navigator. |
| `emitBrushEvent` | `(event: XyBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `setActivePlot` | `(plotId: string \| null, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the subplot that keyboard and tools act on. |
| `setCursorState` | `(cursor: XyCursorState, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the mouse cursor over the chart. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setOverlays` | `(overlays: XyOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `requestReferenceLineCreate` | `(request: { pointerCssX: number; pointerCssY: number; source?: 'pointer' \| 'programmatic' }) => XyReferenceLineCreateRequestEvent \| null` | Emits `referencelinecreaterequest`. Your app adds the line. |
| `setReferenceLineHover` | `(request: { detailsVisible?: boolean; hit: XyReferenceLineHit; pointerCssX: number; pointerCssY: number } \| null) => XyReferenceLineHoverEvent \| null` | Shows a reference line as hovered. |
| `setReferenceLines` | `(lines: XyReferenceLine[]) => void` | Replaces the reference lines. |
| `setReferenceLineValue` | `(request: { emit?: boolean; id: string; phase?: XyReferenceLineChangePhase; previousValue?: number; source?: XyReferenceLineChangeSource; value: number }) => boolean` | Moves a reference line. |
| `togglePointMarker` | `(request: { sourceIndex: number }) => boolean` | Pins a row, or removes its pin. Returns whether it is pinned now. |
| `setViewport` | `(viewport: XyViewport, reason?: XyViewportChangeReason, phase?: XyViewportChangePhase) => void` | Shows this range and emits `viewportchange`. |
| `panFromDrag` | `(request: { axisMode: XyAxisMode; currentPointerCssX: number; currentPointerCssY: number; plotId: string; startPointerCssX: number; startPointerCssY: number; startViewport: XyViewport; updateCount?: number }) => XyDragPanResult \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `dragNavigator` | `(request: { currentPointerCssX: number; edge: 'max' \| 'min' \| null; startPointerCssX: number; startWindow: XyRange; updateCount?: number; widthCssPx: number }) => XyRange \| null` | Moves or resizes the visible range by a drag in the navigator. |
| `zoomToRectangle` | `(request: { axisMode: XyAxisMode; axisModeStrategy?: XyRectangleZoomAxisModeStrategy; currentPointerCssX: number; currentPointerCssY: number; plotRect: XyPlotRect; startPointerCssX: number; startPointerCssY: number; startedAt?: number }) => XyRectangleZoomResult \| null` | Zooms to a dragged rectangle. |
| `zoomAtPointer` | `(request: { axisMode: XyAxisMode; deltaMode: number; deltaX?: number; deltaY: number; pointerCssX: number; pointerCssY: number; phase?: XyViewportChangePhase }) => XyWheelZoomResult \| null` | Zooms by a wheel step around a point. |
| `getPlotYKeys` | `(plotId: string, yAxisId?: string) => string[]` | Every column of a subplot, which can show several lines. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `heatmapbinsizeadjustrequest` | `FastScatterHeatmapBinSizeAdjustRequestEvent` | The user asked for larger or smaller heatmap cells. |
| `hoverchange` | `FastScatterHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `measurementchange` | `FastScatterMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `FastScatterMetricsEvent` | Timings of the last draw, for diagnostics. |
| `pointsizeadjustrequest` | `FastScatterPointSizeAdjustRequestEvent` | The user asked for larger or smaller points. |
| `activeplotchange` | `XyActivePlotChangeEvent` | Another subplot became active. |
| `brushcancel` | `XyBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `XyBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `XyBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `XyBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `XyContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `XyContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `XyCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `layoutchange` | `XyLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `overlaychange` | `XyOverlayChangeEvent` | The overlays changed. |
| `referencelinechange` | `XyReferenceLineChangeEvent` | A reference line was moved. |
| `referencelinecreaterequest` | `XyReferenceLineCreateRequestEvent` | The user asked for a new reference line. |
| `referencelinehoverchange` | `XyReferenceLineHoverEvent \| null` | Another reference line is hovered, or none (`null`). |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `XySelectionEvent` | The selected rows changed. |
| `viewportchange` | `XyViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportrender` | `XyViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `filters` (required) | `XySelectionFilter[]` | The drawn shape as a filter, for repeating the selection elsewhere. |
| `sourceIndices` (required) | `Uint32Array` | Source rows of the selection. |
| `selectedCount` (required) | `number` | Number of selected rows. |
| `kind` (required) | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `tool` (required) | `'lasso' \| 'programmatic' \| 'rectangle'` | The tool that made the selection. |
| `viewport` (required) | `XyViewport` | The visible range at that moment. |
| `sourceIndicesByYAxis` | `Readonly<Record<string, Uint32Array>>` | Selected source rows by Y axis id. A row can appear on several axes but only once in the union. |
| `durationMs` | `number` | Time the lookup took. |
| `plotId` | `string` | Id of the subplot it happened in. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `point` (required) | `XyPointRef` | The hovered row with its id, values and subplot. |
| `canvasPoint` (required) | `XyCanvasPoint` | Position in the canvas, in CSS pixels. |
| `candidateCount` (required) | `number` | Number of items that were compared. |
| `distancePx` (required) | `number` | Distance from the pointer in CSS pixels. |
| `durationMs` (required) | `number` | Time the lookup took. |
| `pinned` (required) | `boolean` | Whether the hover stays when the pointer leaves. |
| `source` (required) | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |
| `sourcePointIndex` (required) | `number` | Position of the row in the columns. |
| `aggregate` | `{ axis?: { x: FastScatterAggregateAxisRange; y: FastScatterAggregateAxisRange }; count: number; kind: 'bubble' \| 'heatmap'; membership?: FastScatterAggregationMembershipSpan; sampleIds?: string[]; visual?: \| { aggregateIndex: number; kind: 'bubble'; radiusCssPx: number } \| { cellIndex: number; kind: 'heatmap'; xBin: number; yBin: number }; xLabel: string; yLabel: string }` | The hovered bubble or heatmap cell, when counts are shown. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` (required) | `[number, number, number, number]` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `defaultPointColor` (required) | `[number, number, number, number]` | Color of points without their own, as RGBA from 0 to 255. |
| `selectedOverlayColor` (required) | `[number, number, number, number]` | Color of selected rows, as RGBA with channels from 0 to 1. |
| `subplotBackgroundColor` (required) | `[number, number, number, number]` | Background of each subplot, as RGBA with channels from 0 to 1. |
| `alphaScaleMultiplier` | `number` | Multiplies the opacity of all points. |
| `bubbleColor` | `[number, number, number, number]` | Color of the circles in the bubble view, as RGBA from 0 to 255. |
| `colorMixAmount` | `number` | How far point colors move towards `colorMixColor`, from 0 to 1. |
| `colorMixColor` | `[number, number, number]` | Color that all point colors are mixed with, as RGB from 0 to 255. |
| `selectedPointGrowth` | `number` | How much larger the mark of a selected point is than the point, from 0 (its size) to 1. Default 1. |

### Gestures

Options of `createDefaultScatterBindings`. The gestures themselves are listed under
[Gestures](https://m-charts.matthiaslettl.com/docs/reference/gestures.md).

| Name | Type | Meaning |
| --- | --- | --- |
| `easterEgg` | `false \| ScatterEasterEggBindingOptions` | Settings of the hidden animation. `false` turns it off. |
| `asyncSelection` | `boolean` | Select without blocking the page, see `selectLassoAsync`. The `selectionchange` event then arrives after the gesture has ended. If the selection is dropped before that, a `brushcancel` event follows. |
| `gestures` | `XyGestureMap` | What each mouse, keyboard and touch gesture does, on top of the defaults. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the parent of the chart's host. |
| `pageScroll` | `boolean` | Vertical swipes over the plot scroll the page. One finger then drags sideways or after a hold. Default false: the plot takes every swipe. |
| `rectangleBrushGestures` | `XyRectangleBrushGesture[]` | Extra modifier and button combinations that draw a rectangle. |
| `referenceLineGestures` | `false \| XyReferenceLineGestures` | Gestures that create, move and inspect reference lines. `false` turns them off. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

### Axes

Options of `createDefaultScatterAxes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `className` | `string` | Extra class names on the root `<svg>`. |
| `formatTick` | `(context: DefaultXyAxesTickContext) => string` | Replaces tick labels. Return `context.label` to keep the default. |
| `hitRegions` | `boolean` | Transparent per-plot hit rectangles for tests and pointer tooling. Default true. |
| `xTickCount` | `number` | X ticks. Defaults to 5, or 3 when a plot is narrower than 360 CSS px. |
| `xTitle` | `string \| false` | X axis title. Defaults to `spec.xLabel`; `false` hides it. |
| `yTickCount` | `number` | Ticks on each Y axis. Defaults to 3. |
| `yTitle` | `string \| false` | Primary Y title of every subplot. Defaults to the axis or subplot label. `false` hides all Y titles. |

| Class name | Element |
| --- | --- |
| `scatter-fast-overlay` | The `<svg>` with everything |
| `scatter-fast-overlay-plot-frame` | Frame of a subplot |
| `scatter-fast-overlay-grid-line` | Grid lines |
| `scatter-fast-overlay-axis-line`, `scatter-fast-overlay-axis-tick` | Axis and its ticks |
| `scatter-fast-overlay-x-label`, `scatter-fast-overlay-y-label` | Values at the ticks |
| `scatter-fast-overlay-x-title`, `scatter-fast-overlay-y-title` | Titles |

### Reference lines

Lines for `setReferenceLines`:

| Name | Type | Meaning |
| --- | --- | --- |
| `axis` (required) | `'x'` | Always `'x'`: the line is vertical. |
| `id` (required) | `string` | Unique id of the line. |
| `value` (required) | `number` | Position on the x axis. |
| `draggable` | `boolean` | Lets the user move the line. |
| `label` | `string` | Text at the top of the line. |
| `plotIds` | `string[]` | Subplots that show the line. All of them without it. |
| `style` | `XyReferenceLineStyle` | Color, width and dash of the line. |

### Helpers

| Function | Result |
| --- | --- |
| `calculateScatterDomain(columns, spec)` | Smallest and largest values, for `dataDomain` |
| `createDefaultScatterViewport(domain)` | A visible range with a small margin |
| `encodeScatterSchemaRows(rows, schema)` | [Columns and spec](https://m-charts.matthiaslettl.com/docs/guides/axes-and-overlays.md#categories-and-dates) from objects |
| `createScatterClientDataView(options)` | A [client data view](https://m-charts.matthiaslettl.com/docs/reference/client-data-view.md) |

---

## Lines and areas

Every option, command and event of a line chart.

How to use them is described in [Lines and areas](https://m-charts.matthiaslettl.com/docs/guides/lines.md).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `LineColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `spec` (required) | `LinePlotSpec` | What to draw: subplots, axes and layers. |
| `viewport` (required) | `XyViewport` | Visible x range and the y range of each subplot. |
| `mode` (required) | `'zoom' \| 'pan' \| 'select' \| 'lasso' \| 'hover' \| 'measure'` | The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. |
| `axisMode` (required) | `'x' \| 'y' \| 'xy'` | For bindings of your own. The default gestures take their axes from `gestures`. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `LineClientViewBinding` | Creation-only pipeline over resident source rows. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `navigatorCssPx` | `number` | Height reserved below the plots for the navigator, in CSS pixels. Defaults to 36. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `onReferenceLineChange` | `(event: XyReferenceLineChangeEvent) => void` | Called with every `referencelinechange`. |
| `onReferenceLineCreateRequest` | `(event: XyReferenceLineCreateRequestEvent) => void` | Called with every `referencelinecreaterequest`. |
| `onReferenceLineHoverChange` | `(event: XyReferenceLineHoverEvent \| null) => void` | Called with every `referencelinehoverchange`. |
| `referenceLines` | `XyReferenceLine[]` | Vertical lines at an x value. The user can move the draggable ones. |
| `dataDomain` | `XyDataDomain` | Optional prepared domain used to avoid rescanning appended columns. |
| `focusedPlotId` | `string \| null` | Shows only this subplot. |
| `opacityScale` | `number` | Multiplies every opacity. Default 1. |
| `theme` | `LineTheme` | Colors of the background, lines and selection. |
| `visualizationMode` | `'line' \| 'area'` | `'line'` draws lines, `'area'` also fills the space below them. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: XyViewport, reason: XyViewportChangeReason, phase: XyViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(selection: XySelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(hover: LineHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(measurement: XyMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(metrics: XyMetricsEvent) => void` | Called with every `metrics`. |
| `onViewportRender` | `(viewport: XyViewport) => void` | Called with every `viewportrender`. |
| `areaBaseline` | `number \| 'bottom' \| 'top'` | Edge of the filled area: a Y value, or an edge of the plot. Default 0. |
| `areaOpacity` | `number` | Opacity of the filled area relative to its line. Default 0.2. |
| `connectGaps` | `boolean` | Draws lines across missing and filtered rows. Default false. |
| `lineWidthScale` | `number` | Multiplies every line width. Default 1. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `plots` (required) | `LineSubplotSpec[]` | One entry per subplot, stacked from top to bottom. |
| `xLabel` (required) | `string` | Label of the shared x axis. |
| `series` | `LineSeriesSpec[]` | Looks and labels by the codes in `columns.series`. |

A subplot in `plots`:

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Unique id of the subplot. |
| `label` (required) | `string` | Label of its y axis. |
| `yAxes` | `LineYAxisSpec[]` | Independent Y scales, in order from the plot outwards on each side. Omit for a single left axis. |
| `primaryYAxisId` | `string` | Axis of `yByPlot` and of lines without an assignment. Defaults to the first axis. Set this when reordering axes. |
| `lines` | `LineSpec[]` | The lines of this subplot. Not needed for a single line. |
| `yKey` | `string` | Column in `columns.y` to draw as a single line. Required without `lines`. |

An optional scale in `yAxes` has the following fields.

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Stable id, unique in this subplot. |
| `label` | `string` | Axis title. Defaults to the subplot label for the primary axis and the axis id for others. |
| `side` | `'left' \| 'right'` | Defaults to left for the first axis and right for the rest. |

A line in `lines`:

| Name | Type | Meaning |
| --- | --- | --- |
| `yKey` (required) | `string` | Column in `columns.y` to draw. |
| `id` | `string` | Defaults to `yKey`. |
| `label` | `string` | Name in legends and tooltips. |
| `yAxisId` | `string` | Axis of this line in its subplot. Takes precedence over the series. Defaults to the primary axis. |
| `color` | `LineColor` | Defaults to the next color of `theme.lineColors`. |
| `dash` | `'solid' \| 'dashed' \| 'dotted' \| 'dash-dot'` | Solid, dashed or dotted. |
| `opacity` | `number` | From 0 to 1. |
| `width` | `number` | In CSS pixels. Default 1.5. |

Each entry in `spec.series` describes one series.

| Name | Type | Meaning |
| --- | --- | --- |
| `label` | `string` | Name of this series in legends and tooltips. Defaults to `Series` and the series code. |
| `yAxisId` | `string` | Axis for rows of this series in subplots that declare that axis. |
| `color` | `LineColor` | Defaults to the next color of `theme.lineColors`. |
| `dash` | `'solid' \| 'dashed' \| 'dotted' \| 'dash-dot'` | Solid, dashed or dotted. |
| `opacity` | `number` | From 0 to 1. |
| `width` | `number` | In CSS pixels. Default 1.5. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyRange` | Visible x range, shared by all subplots. |
| `yByPlot` (required) | `Readonly<Record<string, XyRange>>` | Visible range of the primary Y axis of each subplot, by subplot id. |
| `yByAxis` | `Readonly<Record<string, Readonly<Record<string, XyRange>>>>` | Additional Y ranges of line subplots, by subplot id and then axis id. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyTypedNumericArray` | The x values, one per row. |
| `y` (required) | `Readonly<Record<string, XyTypedNumericArray>>` | The y columns by key, each with one value per row. |
| `ids` (required) | `string[]` | One stable id per row. |
| `series` | `Uint8Array \| Uint16Array \| Uint32Array` | Series of each row from 0. Rows of one series form a line of their own. |
| `width` | `Float32Array` | Line width per row in CSS pixels. 0 keeps the width of the line. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `xKey` | `string` | Name of the x column, returned with selections and hovers. |
| `xOrder` | `Uint32Array` | Row numbers sorted by x, if you already have them. Saves sorting unsorted data. |
| `color` | `XyColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `opacity` | `Float32Array` | One opacity per row, from 0 to 1. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `getPlotYKeys` | `(plotId: string, yAxisId?: string) => string[]` | Every Y column of a subplot, optionally limited to one named scale. |
| `getLines` | `() => LineLegendItem[]` | Label and looks of every line, for example for a legend. |
| `getStateSnapshot` | `() => LineStateSnapshot` | The current state: viewport, selection, hover and options. |
| `hoverAtPoint` | `(request: Parameters<XyPlotCommands['hoverAtPoint']>[0]) => LineHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `requestLineWidthAdjust` | `(request: Pick<LineWidthAdjustRequestEvent, 'delta'> & Partial<LineWidthAdjustRequestEvent>) => void` | Emits `linewidthadjustrequest`. |
| `clearHover` | `(reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearPointMarkers` | `() => void` | Removes all pinned points. |
| `clearSelection` | `(kind?: XySelectionKind) => XySelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `clearOverlays` | `(kind?: XyOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getOverlays` | `() => XyOverlayDescriptor[]` | All current overlays: boxes while dragging, reference lines and those from `setOverlays`. |
| `getReferenceLineAtPoint` | `(request: { draggableOnly?: boolean; hitToleranceCssPx?: number; pointerCssX: number; pointerCssY: number }) => XyReferenceLineHit \| null` | The reference line under a point, or `null`. |
| `getReferenceLines` | `() => XyReferenceLine[]` | The current reference lines. |
| `getLayout` | `() => XyLayoutSnapshot` | Plot, navigator and axis geometry for the current host size and options. |
| `getPlotRectAtPoint` | `(pointerCssX: number, pointerCssY: number) => XyPlotRect \| null` | The subplot under a point, or `null`. |
| `getPlotXKey` | `() => string \| null` | Name of the x column. |
| `getPlotYKey` | `(plotId: string) => string \| null` | Name of the y column of a subplot. |
| `getNavigatorRect` | `() => XyPlotRect \| null` | Position of the navigator below the chart, or `null` when it is off. |
| `getNavigatorWindowPixels` | `(widthCssPx: number) => { leftCssPx: number; widthCssPx: number }` | Position and width of the visible range inside the navigator. |
| `getRenderSnapshot` | `() => XyRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `emitBrushEvent` | `(event: XyBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `setActivePlot` | `(plotId: string \| null, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the subplot that keyboard and tools act on. |
| `setCursorState` | `(cursor: XyCursorState, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the mouse cursor over the chart. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setOverlays` | `(overlays: XyOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `requestReferenceLineCreate` | `(request: { pointerCssX: number; pointerCssY: number; source?: 'pointer' \| 'programmatic' }) => XyReferenceLineCreateRequestEvent \| null` | Emits `referencelinecreaterequest`. Your app adds the line. |
| `setReferenceLineHover` | `(request: { detailsVisible?: boolean; hit: XyReferenceLineHit; pointerCssX: number; pointerCssY: number } \| null) => XyReferenceLineHoverEvent \| null` | Shows a reference line as hovered. |
| `setReferenceLines` | `(lines: XyReferenceLine[]) => void` | Replaces the reference lines. |
| `setReferenceLineValue` | `(request: { emit?: boolean; id: string; phase?: XyReferenceLineChangePhase; previousValue?: number; source?: XyReferenceLineChangeSource; value: number }) => boolean` | Moves a reference line. |
| `togglePointMarker` | `(request: { sourceIndex: number }) => boolean` | Pins a row, or removes its pin. Returns whether it is pinned now. |
| `setViewport` | `(viewport: XyViewport, reason?: XyViewportChangeReason, phase?: XyViewportChangePhase) => void` | Shows this range and emits `viewportchange`. |
| `panFromDrag` | `(request: { axisMode: XyAxisMode; currentPointerCssX: number; currentPointerCssY: number; plotId: string; startPointerCssX: number; startPointerCssY: number; startViewport: XyViewport; updateCount?: number }) => XyDragPanResult \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `dragNavigator` | `(request: { currentPointerCssX: number; edge: 'max' \| 'min' \| null; startPointerCssX: number; startWindow: XyRange; updateCount?: number; widthCssPx: number }) => XyRange \| null` | Moves or resizes the visible range by a drag in the navigator. |
| `setMeasurement` | `(measurement: XyMeasurementEvent \| null) => void` | Shows a measurement, or removes it with `null`. |
| `selectLasso` | `(request: XyLassoSelectionRequest) => XySelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. |
| `selectLassoAsync` | `(request: XyLassoSelectionRequest & { signal?: AbortSignal }) => Promise<XySelectionEvent \| null>` | Selects the same rows as `selectLasso` without blocking the page. Large scatter plots use the GPU for it with WebGPU. Resolves with null and leaves the current selection alone when `signal` aborts, or when the selection changes in another way or the plot is disposed before the rows are known. |
| `selectRectangle` | `(request: XyRectangleSelectionRequest) => XySelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. |
| `selectRectangleAsync` | `(request: XyRectangleSelectionRequest & { signal?: AbortSignal }) => Promise<XySelectionEvent \| null>` | Like `selectLassoAsync`, for a rectangle in data coordinates. |
| `zoomToRectangle` | `(request: { axisMode: XyAxisMode; axisModeStrategy?: XyRectangleZoomAxisModeStrategy; currentPointerCssX: number; currentPointerCssY: number; plotRect: XyPlotRect; startPointerCssX: number; startPointerCssY: number; startedAt?: number }) => XyRectangleZoomResult \| null` | Zooms to a dragged rectangle. |
| `zoomAtPointer` | `(request: { axisMode: XyAxisMode; deltaMode: number; deltaX?: number; deltaY: number; pointerCssX: number; pointerCssY: number; phase?: XyViewportChangePhase }) => XyWheelZoomResult \| null` | Zooms by a wheel step around a point. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `hoverchange` | `LineHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `linewidthadjustrequest` | `LineWidthAdjustRequestEvent` | The user asked for thicker or thinner lines. |
| `activeplotchange` | `XyActivePlotChangeEvent` | Another subplot became active. |
| `brushcancel` | `XyBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `XyBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `XyBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `XyBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `XyContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `XyContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `XyCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `layoutchange` | `XyLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `measurementchange` | `XyMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `XyMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `XyOverlayChangeEvent` | The overlays changed. |
| `referencelinechange` | `XyReferenceLineChangeEvent` | A reference line was moved. |
| `referencelinecreaterequest` | `XyReferenceLineCreateRequestEvent` | The user asked for a new reference line. |
| `referencelinehoverchange` | `XyReferenceLineHoverEvent \| null` | Another reference line is hovered, or none (`null`). |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `XySelectionEvent` | The selected rows changed. |
| `viewportchange` | `XyViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportrender` | `XyViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `values` | `LineHoverValue[]` | Nearest row of every line of every subplot, in the order of the spec. |
| `line` | `LineHoverValue` | The line under the pointer. |
| `point` | `XyPointRef` | The hovered row with its id, values and subplot. |
| `canvasPoint` | `XyCanvasPoint` | Position in the canvas, in CSS pixels. |
| `candidateCount` | `number` | Number of items that were compared. |
| `distancePx` | `number` | Distance from the pointer in CSS pixels. |
| `durationMs` | `number` | Time the lookup took. |
| `pinned` | `boolean` | Whether the hover stays when the pointer leaves. |
| `source` | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |
| `sourcePointIndex` | `number` | Position of the row in the columns. |

Each entry in `values` gives the original coordinates and the position in the chart.

| Name | Type | Meaning |
| --- | --- | --- |
| `canvasPoint` (required) | `{ canvasX: number; canvasY: number }` | Position in CSS pixels from the top left of the canvas. |
| `sourceIndex` (required) | `number` | Row in the source data. |
| `x` (required) | `number` | Value in the shared X coordinates. |
| `y` (required) | `number` | Value in this line's own Y coordinates. |
| `color` (required) | `LineColor` | Color of this line. |
| `label` (required) | `string` | Name of the line in a tooltip or legend. |
| `lineId` (required) | `string` | `id` of the `LineSpec`, followed by `:` and the code when the columns have series. |
| `plotId` (required) | `string` | Id of the subplot that contains this line. |
| `yKey` (required) | `string` | Column in `columns.y` that supplies the values. |
| `series` | `number` | Code from `columns.series`. |
| `yAxisId` | `string` | Resolved scale of this line when the subplot declares `yAxes`. |

The payload of `selectionchange` is that of [scatter plots](https://m-charts.matthiaslettl.com/docs/reference/scatter.md#events).
For [named Y axes](https://m-charts.matthiaslettl.com/docs/guides/lines.md#several-y-axes), `sourceIndicesByYAxis` groups
the hits by axis. Each filter carries the corresponding `yAxisId`.

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `[number, number, number, number]` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `hoverGuideColor` | `[number, number, number, number]` | Vertical line at the hovered position. Alpha 0 hides it. |
| `lineColors` | `LineColor[]` | Colors of the lines, in order. They repeat when there are more lines. |
| `selectedOverlayColor` | `[number, number, number, number]` | Color of selected rows, as RGBA with channels from 0 to 1. |
| `subplotBackgroundColor` | `[number, number, number, number]` | Background of each subplot, as RGBA with channels from 0 to 1. |

### Gestures and axes

`createDefaultLineBindings` and `createDefaultLineAxes` take the options of a scatter plot, see
[Gestures](https://m-charts.matthiaslettl.com/docs/reference/scatter.md#gestures) and [Axes](https://m-charts.matthiaslettl.com/docs/reference/scatter.md#axes) there. The class names
start with `line-plot-overlay` instead of `scatter-fast-overlay`.

For each named Y axis, the title (`.line-plot-overlay-y-title`), axis line and
group of ticks carry `data-side` (`left` or `right`) and `data-y-axis-id` (the
`id` in `yAxes`). Use them to [style titles by side or axis](https://m-charts.matthiaslettl.com/docs/guides/lines.md#style-y-axis-titles).
To style the wind tick labels, use `[data-y-axis-id="wind"] .line-plot-overlay-y-label`.

### Helpers

| Function | Result |
| --- | --- |
| `calculateLineDomain(columns, spec)` | Smallest and largest values, for `dataDomain` |
| `createDefaultLineViewport(domain)` | A visible range with a small margin |
| `createLineClientDataView(options)` | A [client data view](https://m-charts.matthiaslettl.com/docs/reference/client-data-view.md) |
| `DEFAULT_LINE_COLORS`, `DEFAULT_LINE_COLORS_DARK` | Colors for light and dark pages |

---

## Maps

Every option, command and event of a map.

How to use them is described in [Maps](https://m-charts.matthiaslettl.com/docs/guides/maps.md).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `MapColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `spec` (required) | `MapPlotSpec` | What to draw: subplots, axes and layers. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `MapClientViewBinding` | Creation-only pipeline over resident source rows. |
| `preserveDrawingBuffer` | `boolean` | Keeps the pixels for `toDataURL()`. WebGL2 only. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `viewport` | `MapBounds \| MapViewport` | The view of the basemap by default, or all rows without a basemap. |
| `mode` | `'select' \| 'lasso'` | What a selection gesture draws. Default `select`, a rectangle. |
| `opacityScale` | `number` | Multiplies every opacity. Default 1. |
| `theme` | `MapTheme` | Colors of the layers, selection and hover. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: ResolvedMapViewport, reason: MapViewportChangeReason, phase: MapViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(selection: MapSelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(hover: MapHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(measurement: MapMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(metrics: MapMetricsEvent) => void` | Called with every `metrics`. |
| `basemap` | `MapBasemap` | A map below the data, see `createMapLibreBasemap`. Creation-only. Empty by default. |
| `markers` | `MapMarker[]` | Places with a pin above the data. |
| `maxZoom` | `number` | Default 22, or the limit of the basemap. |
| `minZoom` | `number` | Default 0, or the limit of the basemap. On a globe it applies at the equator and falls towards the poles, so that the smallest size stays the same. |
| `onMarkerChange` | `(event: MapMarkerChangeEvent) => void` | Called with every `markerchange`. |
| `projection` | `'mercator' \| 'globe'` | Without a basemap. A basemap brings its own projection. Default `mercator`. |
| `sizeScale` | `number` | Multiplies the size of points and the width of lines. Default 1. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `layers` (required) | `MapLayerSpec[]` | From back to front. |
| `series` | `MapSeriesSpec[]` | Looks and labels by the codes in `columns.series`. |

A layer in `layers`. Which fields apply depends on its `type`:

| Name | Type | Meaning |
| --- | --- | --- |
| `type` (required) | `'line' \| 'point' \| 'ray' \| 'segment'` | `'line'`: Connects the rows of each series, in their order. `'point'`: Draws one point per row. `'ray'`: Draws a line from the position of a row into a direction. `'segment'`: Draws a line from the position of a row to another one. |
| `yKey` (required) | `string` | Column in `columns.y` with the latitude. |
| `connectGaps` | `boolean` | `'line'`: Draws across missing and filtered rows. Default false. |
| `altitudeKey` | `string` | Column in `columns.y` with the height above the ground in meters. |
| `color` | `MapColor` | For rows without a color of their own. Defaults to the next color of `theme.layerColors`. |
| `id` | `string` | Defaults to the type of the layer. |
| `label` | `string` | Name in legends and tooltips. |
| `opacity` | `number` | From 0 to 1. |
| `rowStyles` | `boolean` | False ignores the colors, opacities, sizes and shapes of the rows. Default true. |
| `visible` | `boolean` | Default true. |
| `xKey` | `string` | Column in `columns.y` with the longitude. Defaults to `columns.x`. |
| `dash` | `'solid' \| 'dashed' \| 'dotted' \| 'dash-dot'` | `'line'`, `'ray'`, `'segment'`: Pattern of the line. Default `solid`. |
| `width` | `number` | `'line'`, `'ray'`, `'segment'`: In CSS pixels. Default 2. |
| `angleKey` | `string` | `'point'`: Column with a direction in degrees clockwise from north. It turns the shape together with the map. `'ray'` (required): Column with the direction in degrees clockwise from north. |
| `shape` | `'circle' \| 'square' \| 'triangle' \| 'pin' \| 'arrow'` | `'point'`: Shape of all points without their own. Default `circle`. |
| `size` | `number` | `'point'`: Radius in CSS pixels. Default 4. |
| `length` | `number` | `'ray'`: In meters, for rows without a value in `lengthKey`. Default 1000. |
| `lengthKey` | `string` | `'ray'`: Column with the length in meters. |
| `endAltitudeKey` | `string` | `'segment'`: Column with the altitude of the end in meters. |
| `endXKey` | `string` | `'segment'` (required): Column with the longitude of the end. |
| `endYKey` | `string` | `'segment'` (required): Column with the latitude of the end. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `x` (required) | `XyTypedNumericArray` | The x values, one per row. |
| `y` (required) | `Readonly<Record<string, XyTypedNumericArray>>` | The y columns by key, each with one value per row. |
| `ids` (required) | `string[]` | One stable id per row. |
| `series` | `Uint8Array \| Uint16Array \| Uint32Array` | Path of each row from 0. |
| `width` | `Float32Array` | Width of lines, rays and segments per row in CSS pixels. 0 keeps the width of the layer. |
| `rotation` | `Float32Array` | One rotation per row, in radians. Same as `rotationRadians`. |
| `rotationDegrees` | `Float32Array` | One rotation per row, in degrees. |
| `rotationRadians` | `Float32Array` | One rotation per row, in radians. |
| `shape` | `Uint8Array` | One shape number per row, see `FAST_SCATTER_SHAPE_CODES`. |
| `size` | `Float32Array` | One point size per row, in CSS pixels. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `xKey` | `string` | Name of the x column, returned with selections and hovers. |
| `color` | `XyColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `opacity` | `Float32Array` | One opacity per row, from 0 to 1. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `center` (required) | `MapPosition` | Longitude and latitude in the middle of the map. |
| `zoom` (required) | `number` | At 0 the world is 512 CSS pixels wide. Every step doubles it. |
| `bearing` | `number` | Compass direction at the top in degrees. Default 0, north. |
| `pitch` | `number` | Tilt from 0, straight down, to 85 degrees. Default 0. |

### Markers

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Unique id of the marker. |
| `x` (required) | `number` | Longitude, from -180 to 180. |
| `y` (required) | `number` | Latitude, from -90 to 90. |
| `color` | `MapColor` | Color of the marker. |
| `draggable` | `boolean` | Lets users drag the marker, see `markerchange`. |
| `label` | `string` | Text next to the marker. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `centerRow` | `(request: MapAnimationOptions & { sourceIndex: number }) => ResolvedMapViewport \| null` | Moves a row to the middle without changing the scale. Null for a row without a position. |
| `clearHover` | `(reason?: CommandReason) => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearOverlays` | `(kind?: MapOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `clearPointMarkers` | `() => void` | Removes all pinned points. |
| `clearSelection` | `(kind?: XySelectionKind) => MapSelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `emitBrushEvent` | `(event: MapBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. The default bindings call it for gestures mapped to `'event'`. |
| `fitBounds` | `(bounds?: MapBounds \| null, options?: MapFitOptions) => ResolvedMapViewport \| null` | Shows an area, or all rows without one. Null while there is nothing to show. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getDataBounds` | `() => MapBounds \| null` | The area of all visible positions. Null without any. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getLayout` | `() => MapLayoutSnapshot` | Current size and position of the map, in CSS pixels. |
| `getLegend` | `() => MapLegendItem[]` | Label and color of every layer, or of every series in it. |
| `getMarkers` | `() => MapMarker[]` | The markers set with `setMarkers`. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getOverlays` | `() => MapOverlayDescriptor[]` | The overlays set with `setOverlays`. |
| `getRenderSnapshot` | `() => MapRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getStateSnapshot` | `() => MapStateSnapshot` | The current state: viewport, selection, hover and options. |
| `getVisibleBounds` | `() => MapBounds \| null` | The visible area, for example to load only its data. Null while only the sky is visible. |
| `hoverAtPoint` | `(request: { pointerCssX: number; pointerCssY: number; source: Exclude<MapHoverEvent['source'], 'programmatic'> }) => MapHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `moveViewport` | `(move: MapViewportMove) => ResolvedMapViewport \| null` | Changes position, scale, direction and tilt in one step, like two fingers do. |
| `panFromDrag` | `(request: { currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number; startViewport: MapViewport }) => ResolvedMapViewport \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `project` | `(position: MapPosition, altitudeMeters?: number) => { visible: boolean; xCssPx: number; yCssPx: number }` | Place of a position on the screen. `visible` is false behind the globe and the camera. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestSizeAdjust` | `(request: Pick<MapSizeAdjustRequestEvent, 'delta'> & Partial<MapSizeAdjustRequestEvent>) => void` | Emits `sizeadjustrequest`. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. The application keeps the earlier views. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `rotateFromDrag` | `(request: { currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number; startViewport: MapViewport }) => ResolvedMapViewport \| null` | Sideways turns the map around its center, up and down tilts it. |
| `selectLasso` | `(request: MapLassoSelectionRequest) => MapSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectLassoAsync`. |
| `selectLassoAsync` | `(request: MapLassoSelectionRequest & { signal?: AbortSignal }) => Promise<MapSelectionEvent \| null>` | Selects the same rows as `selectLasso` without blocking the page. Resolves with null and leaves the current selection alone when `signal` aborts, or when the selection changes in another way or the plot is disposed before the rows are known. |
| `selectRectangle` | `(request: MapRectangleSelectionRequest) => MapSelectionEvent \| null` | Selects before it returns. The page waits meanwhile, see `selectRectangleAsync`. |
| `selectRectangleAsync` | `(request: MapRectangleSelectionRequest & { signal?: AbortSignal }) => Promise<MapSelectionEvent \| null>` | Like `selectLassoAsync`, for a rectangle. |
| `setCursorState` | `(cursor: MapCursorState, reason?: CommandReason) => void` | Sets the mouse cursor over the chart. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setMarkerPosition` | `(request: { emit?: boolean; id: string; phase?: MapMarkerChangeEvent['phase']; position: MapPosition; previousPosition?: MapPosition; source?: MapMarkerChangeEvent['source'] }) => boolean` | Moves a marker until the application sets its markers again. |
| `setMarkers` | `(markers: MapMarker[]) => void` | Replaces the markers. |
| `setMeasurement` | `(measurement: MapMeasurementEvent \| null, pointer?: { x: number; y: number }) => void` | Shows a distance. `pointer` in CSS pixels tells which copy of the world it is on, when there is more than one. |
| `setOverlays` | `(overlays: MapOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `setViewport` | `(viewport: MapBounds \| MapViewport, reason?: MapViewportChangeReason, phase?: MapViewportChangePhase, options?: MapAnimationOptions) => void` | An animated change ends with one `commit`. |
| `togglePointMarker` | `(request: { sourceIndex: number }) => boolean` | Pins a row, or removes its pin. Returns whether it is pinned now. |
| `unproject` | `(xCssPx: number, yCssPx: number) => MapPosition \| null` | The place below a point of the screen. Null in the sky and next to the globe. |
| `zoomAtPointer` | `(request: { deltaMode: number; deltaY: number; phase?: MapViewportChangePhase; pointerCssX: number; pointerCssY: number }) => ResolvedMapViewport \| null` | Zooms by a wheel step around a point. |
| `zoomToRectangle` | `(request: MapAnimationOptions & { currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number }) => ResolvedMapViewport \| null` | Shows a rectangle of the screen as large as possible. Null when it is too small. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `brushcancel` | `MapBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `MapBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `MapBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `MapBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `XyContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `XyContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `MapCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `hoverchange` | `MapHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `layoutchange` | `MapLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `markerchange` | `MapMarkerChangeEvent` | A marker is being moved or was moved. |
| `measurementchange` | `MapMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `MapMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `MapOverlayChangeEvent` | The overlays changed. |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `MapSelectionEvent` | The selected rows changed. |
| `sizeadjustrequest` | `MapSizeAdjustRequestEvent` | The user asked for larger or smaller points. |
| `viewportchange` | `MapViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportrender` | `MapViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `durationMs` | `number` | Time the lookup took. |
| `filters` | `MapSelectionFilter[]` | The drawn shape as a filter, for repeating the selection elsewhere. |
| `kind` | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `plotId` | `string` | Id of the subplot it happened in. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |
| `selectedCount` | `number` | Number of selected rows. |
| `sourceIndices` | `Uint32Array` | Source rows of the selection. |
| `tool` | `'lasso' \| 'programmatic' \| 'rectangle'` | The tool that made the selection. |
| `viewport` | `ResolvedMapViewport` | The visible range at that moment. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `candidateCount` | `number` | Rows close to the pointer that were compared. |
| `canvasPoint` | `XyCanvasPoint` | Position in the canvas, in CSS pixels. |
| `distancePx` | `number` | Distance from the pointer in CSS pixels. |
| `durationMs` | `number` | Time the lookup took. |
| `layerId` | `string` | Id of the hovered layer. |
| `layerType` | `'line' \| 'point' \| 'ray' \| 'segment'` | Type of the hovered layer. |
| `pinned` | `boolean` | Whether the hover stays when the pointer leaves. |
| `point` | `MapPointRef` | `plotId` is always `map`. |
| `source` | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |
| `sourcePointIndex` | `number` | Position of the row in the columns. |
| `stackCount` | `number` | Points of the layer at the same pixel, including this one. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `[number, number, number, number]` | Transparent by default, so that the basemap or the page shows. |
| `hoverColor` | `[number, number, number, number]` | Color of the hovered item. |
| `layerColors` | `MapColor[]` | Colors of the layers, in order. They repeat when there are more layers. |
| `selectedOverlayColor` | `[number, number, number, number]` | Color of selected rows, as RGBA with channels from 0 to 1. |

### Gestures

Options of `createDefaultMapBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `asyncSelection` | `boolean` | Select without blocking the page, see `selectLassoAsync`. The `selectionchange` event then arrives after the gesture has ended. If the selection is dropped before that, a `brushcancel` event follows. |
| `gestures` | `MapGestureMap` | What each mouse, keyboard and touch gesture does, on top of the preset. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the chart's host. |
| `pageScroll` | `boolean` | Vertical swipes over the map scroll the page. One finger then drags sideways or after a hold. Default false: the map takes every swipe. |
| `preset` | `'charts' \| 'maps'` | Default `charts`. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

### Overlays

Options of `createDefaultMapOverlays`, which draws boxes, distances and pins:

| Name | Type | Meaning |
| --- | --- | --- |
| `defaultStyles` | `boolean` | False leaves all looks to the class names. They start with `map-plot-`. |
| `formatMeasurement` | `(measurement: MapMeasurementEvent) => string` | Text next to a measured distance. By default like `12.4 km · 243°`. |
| `kinds` | `MapOverlayKind[]` | What to draw. Everything by default. The application can draw the rest from `overlaychange`. |

All of its class names start with `map-plot-`.

---

## Histograms and bars

Every option, command and event of a histogram.

How to use them is described in [Histograms and bars](https://m-charts.matthiaslettl.com/docs/guides/histograms.md).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `spec` (required) | `HistogramPlotSpec` | Parameters and subplots to show. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `aggregationBackend` | `'auto' \| 'rust-wasm' \| 'typescript'` | Aggregation preference. `auto` uses Rust/WASM when the input supports it. |
| `requestTimestampQuery` | `boolean` | Requests GPU timestamp-query support when the adapter exposes it. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `HistogramClientViewBinding` | Optional creation-bound client pipeline; source data remains immutable. |
| `forceWebglUnavailable` | `boolean` | Behaves as if WebGL2 were missing, to test your fallback. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `canvasLabel` | `string` | Accessible name of the canvas. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `columns` | `HistogramColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `viewport` | `HistogramViewport` | Visible range of each subplot. Fits the data without it. |
| `mode` | `'zoom' \| 'pan' \| 'select' \| 'lasso' \| 'hover' \| 'measure'` | The default gestures only read `'lasso'`: selecting then draws a free shape. The other values are for bindings of your own. |
| `axisMode` | `'x' \| 'y' \| 'xy'` | For bindings of your own. The default gestures take their axes from `gestures`. |
| `theme` | `HistogramRendererTheme` | Colors of the background, bars, selection and hover. |
| `aggregation` | `HistogramAggregationSet` | Counts you computed yourself. The chart then does not count the rows. |
| `selectedSourceIndices` | `Uint32Array \| number[]` | Source rows shown as selected. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `onViewportChange` | `(viewport: HistogramViewport, reason: HistogramViewportChangeReason, phase: HistogramViewportChangePhase) => void` | Called with every `viewportchange`. |
| `onSelectionChange` | `(event: HistogramSelectionEvent) => void` | Called with every `selectionchange`. |
| `onHoverChange` | `(event: HistogramHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMeasurementChange` | `(event: HistogramMeasurementEvent \| null) => void` | Called with every `measurementchange`. |
| `onMetrics` | `(event: HistogramMetricsEvent) => void` | Called with every `metrics`. |
| `binSizes` | `HistogramBinSizeState[]` | Bin size per subplot. Chosen from the data without it. |
| `focusedSubplotId` | `string \| null` | Shows only this subplot. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `mode` | `'histogram' \| 'bar'` | `'histogram'` counts the rows: numbers in bins, categories with one bar each. `'bar'` draws bars that you counted yourself. |
| `parameters` | `HistogramParameterSpec[]` | The columns that can be shown, with their kind, label and unit. |
| `subplots` | `HistogramSubplotSpec[]` | One entry per subplot, stacked from top to bottom. |

A parameter in `parameters`:

| Name | Type | Meaning |
| --- | --- | --- |
| `key` (required) | `HistogramParameterKey` | Column key. |
| `kind` (required) | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | How the values are read: as numbers, categories, booleans or times. |
| `label` (required) | `string` | Name shown to the user. |
| `categories` | `HistogramCategorySpec[]` | The categories in the order of their bars, with the number stored in the column. |
| `datetimeOriginNs` | `string` | Time that the stored values count from, in nanoseconds since 1970. |
| `epochNsValues` | `string[]` | Lossless semantic values when the column stores millisecond offsets. |
| `encodedScaleMs` | `number` | Milliseconds per stored unit of a time column. |
| `domain` | `HistogramRange` | Smallest and largest value to show. Read from the data without it. |
| `source` | `HistogramSelectionSource` | Where the column comes from. Returned with selections. |
| `sourceTables` | `HistogramTableKey[]` | Names of the tables that have this column. |
| `unit` | `string` | Unit shown after the label. |

A subplot in `subplots`:

| Name | Type | Meaning |
| --- | --- | --- |
| `id` | `HistogramSubplotId` | Unique id of the subplot. |
| `label` | `string` | Label of the subplot. |
| `parameterKey` | `HistogramParameterKey` | The parameter it shows. |

### Columns

| Name | Type | Meaning |
| --- | --- | --- |
| `ids` (required) | `string[]` | One stable id per row. |
| `valuesByParameter` (required) | `Readonly< Record<HistogramParameterKey, HistogramValueColumn> >` | The values of each parameter, one per row. |
| `activeMask` | `Uint32Array` | Optional row visibility bitset; source columns and indexes remain immutable. |
| `color` | `HistogramColorArray` | One color per row, used to split the bars. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `displayFields` | `HistogramDisplayField[]` | Extra columns to show in your own details view. |
| `parameters` | `HistogramParameterSpec[]` | Column descriptions, when they are not part of the spec. |
| `recordIdentityBySourceIndex` | `HistogramRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `sourceIndex` | `HistogramSourceIndexArray` | Source row of each entry, when the columns are a subset or in another order. |
| `tableBySourceIndex` | `HistogramTableKey[]` | Name of the table each source row came from. |

### Bar width

An entry in `binSizes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `binSize` (required) | `number` | Width of a bin in the unit of the values. |
| `mode` (required) | `'continuous' \| 'fixed-category'` | `'continuous'` for numbers and times, `'fixed-category'` for one bar per category. |
| `parameterKey` (required) | `HistogramParameterKey` | The parameter it belongs to. |
| `subplotId` (required) | `HistogramSubplotId` | The subplot it belongs to. |
| `adjustment` | `'set' \| 'none' \| 'increase' \| 'decrease'` | Whether the size was raised, lowered or set. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `subplotById` | `Readonly<Record<HistogramSubplotId, HistogramSubplotViewport>>` | Visible x and y range of each subplot. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `clearHover` | `(reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearOverlays` | `(kind?: HistogramOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `clearSelection` | `(kind?: HistogramSelectionKind) => HistogramSelectionEvent \| null` | Clears the selection and emits `selectionchange`. |
| `getBinAtPoint` | `(pointerCssX: number, pointerCssY: number) => HistogramBinHit \| null` | The bar under a point, or `null`. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getLayout` | `() => HistogramLayout` | Current CSS-pixel layout of the host and its subplot rects. |
| `getOverlays` | `() => HistogramOverlayDescriptor[]` | All current overlays: boxes while dragging and those from `setOverlays`. |
| `getPlotRectAtPoint` | `(pointerCssX: number, pointerCssY: number) => HistogramPlotRect \| null` | The subplot under a point, or `null`. |
| `getRenderSnapshot` | `() => HistogramRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getDataViewport` | `() => HistogramViewport` | Full-data fit bounds at the current bin sizes, without changing the viewport. |
| `getSpec` | `() => HistogramPlotSpec` | The plot spec currently in use, including any `update({ spec })`. |
| `getStateSnapshot` | `() => HistogramStateSnapshot` | The current state: viewport, selection, hover and options. |
| `emitBrushEvent` | `(event: HistogramBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `hoverAtPoint` | `(request: { pinned?: boolean; pointerCssX: number; pointerCssY: number; source: Exclude<HistogramHoverEvent['source'], 'programmatic'> }) => HistogramHoverEvent \| null` | Finds the bar at a point, shows it as hovered and emits `hoverchange`. |
| `panFromDrag` | `(request: { axisMode?: HistogramAxisMode; currentPointerCssX: number; currentPointerCssY: number; startPointerCssX: number; startPointerCssY: number; startViewport: HistogramViewport; subplotId: string; updateCount?: number }) => HistogramDragPanResult \| null` | Moves the visible range by a drag, starting from the range at its start. |
| `materializeSelectionSourceIndices` | `() => HistogramSelectionEvent \| null` | Lists the source rows of the selected bars. |
| `materializeVisibleMembership` | `() => HistogramAggregationSet \| null` | Lists the source rows of every visible bar. Costs time and memory on large data. |
| `queryBinsInLasso` | `(request: { points: HistogramPoint[]; subplotId?: string }) => HistogramSelectionResult \| null` | The bars inside a lasso, without selecting them. |
| `queryBinsInRectangle` | `(request: { bounds: HistogramPixelBounds; subplotId?: string }) => HistogramSelectionResult \| null` | The bars inside a rectangle, without selecting them. |
| `render` | `() => HistogramRendererRenderMetrics \| null` | Draws now instead of on the next frame. |
| `requestBinSizeAdjust` | `(request: { binSize?: HistogramBinSizeAdjustRequestEvent['binSize']; delta: number; source?: HistogramBinSizeAdjustRequestEvent['source']; subplotId?: string }) => void` | Emits `binsizeadjustrequest`. Your app decides on the new bin size. |
| `requestViewportUndo` | `(source?: HistogramViewportUndoRequestEvent['source']) => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `selectBins` | `(request: { binDescriptors?: HistogramBinDescriptor[]; binIndices?: number[]; kind?: HistogramSelectionKind; sourceIndices?: Uint32Array \| number[]; subplotId?: string }) => HistogramSelectionEvent \| null` | Selects bars by index, descriptor or source rows. |
| `selectLasso` | `(request: { kind?: HistogramSelectionKind; points: HistogramPoint[]; subplotId?: string }) => HistogramSelectionEvent \| null` | Selects the bars inside a lasso. |
| `selectRectangle` | `(request: { bounds: HistogramPixelBounds; kind?: HistogramSelectionKind; subplotId?: string }) => HistogramSelectionEvent \| null` | Selects the bars inside a rectangle. |
| `setBinSizes` | `(request: { binSizes: HistogramBinSizeState[]; materializeMembership?: boolean }) => HistogramAggregationSet \| null` | Changes the bin sizes and counts again. |
| `setActivePlot` | `(plotId: string \| null, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the subplot that keyboard and tools act on. |
| `setCursorState` | `(cursor: HistogramCursorState, reason?: 'binding' \| 'command' \| 'pointer' \| 'programmatic') => void` | Sets the mouse cursor over the chart. |
| `setMeasurement` | `(measurement: HistogramMeasurementEvent \| null) => void` | Shows a measurement, or removes it with `null`. |
| `setOverlays` | `(overlays: HistogramOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `setViewport` | `(viewport: HistogramViewport, reason?: HistogramViewportChangeReason, phase?: HistogramViewportChangePhase) => void` | Shows this range and emits `viewportchange`. |
| `zoomAtPointer` | `(request: { axisMode?: HistogramAxisMode; deltaMode: number; deltaY: number; pointerCssX: number; pointerCssY: number }) => HistogramWheelZoomResult \| null` | Zooms by a wheel step around a point. |
| `zoomToRectangle` | `(request: { axisMode?: HistogramAxisMode; axisModeStrategy?: HistogramRectangleZoomAxisModeStrategy; currentPointerCssX: number; currentPointerCssY: number; plotRect: HistogramPlotRect; startPointerCssX: number; startPointerCssY: number; startedAt?: number }) => HistogramRectangleZoomResult \| null` | Zooms to a dragged rectangle. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `activeplotchange` | `HistogramActivePlotChangeEvent` | Another subplot became active. |
| `binsizeadjustrequest` | `HistogramBinSizeAdjustRequestEvent` | The user asked for larger or smaller bins. |
| `brushcancel` | `HistogramBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `HistogramBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `HistogramBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `HistogramBrushEvent & { phase: 'start' }` | A drag started. |
| `contextlost` | `HistogramContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `HistogramContextEvent` | The graphics context is back and the chart was drawn again. |
| `cursorchange` | `HistogramCursorChangeEvent` | The mouse cursor over the chart changed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `hoverchange` | `HistogramHoverEvent \| null` | Another bar is hovered, or none (`null`). |
| `layoutchange` | `HistogramLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `measurementchange` | `HistogramMeasurementEvent \| null` | The measurement changed or was removed (`null`). |
| `metrics` | `HistogramMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `HistogramOverlayChangeEvent` | The overlays changed. |
| `renderstate` | `HistogramRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `HistogramRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `HistogramSelectionEvent` | The selected rows changed. |
| `viewportchange` | `HistogramViewportChangeEvent` | The visible range changed, by the user or by a command. |
| `viewportundorequest` | `HistogramViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `binDescriptors` (required) | `HistogramBinDescriptor[]` | The selected bars. |
| `filters` (required) | `HistogramSelectionFilter[]` | The selected bars as filters, for repeating the selection elsewhere. |
| `kind` (required) | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `selectedBinCount` (required) | `number` | Number of selected bars. |
| `selectedSourceCount` (required) | `number` | Number of rows in the selected bars. |
| `sourceIndices` (required) | `HistogramSourceIndexArray` | Source rows of the selection. |
| `sourceIndicesAvailable` (required) | `boolean` | Whether `sourceIndices` lists the rows. |
| `tool` (required) | `'lasso' \| 'programmatic' \| 'rectangle'` | The tool that made the selection. |
| `viewport` (required) | `HistogramViewport` | The visible range at that moment. |
| `durationMs` | `number` | Time the lookup took. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |
| `sourceIndicesStatus` | `'available' \| 'pending' \| 'unavailable'` | Whether `sourceIndices` is ready, still being computed or not possible. |
| `subplotId` | `HistogramSubplotId` | Id of the subplot it happened in. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `bin` | `HistogramBinRef` | The hovered bar with its range and count. |
| `canvasPoint` | `HistogramCanvasPoint` | Position in the canvas, in CSS pixels. |
| `candidateCount` | `number` | Number of items that were compared. |
| `durationMs` | `number` | Time the lookup took. |
| `pinned` | `boolean` | Whether the hover stays when the pointer leaves. |
| `source` | `'measure' \| 'programmatic' \| 'shift-hover'` | Whether the pointer, the keyboard or your code caused it. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `HistogramRendererColor` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `defaultBarColor` | `HistogramRendererColor` | Color of bars without their own, with channels from 0 to 1. |
| `gridLineColor` | `HistogramRendererColor` | Color of the grid lines, with channels from 0 to 1. |
| `hoverOverlayColor` | `HistogramRendererColor` | Color over the hovered bar, with channels from 0 to 1. |
| `outOfRangeMarkerColor` | `HistogramRendererColor` | Color of the marks for bars outside the visible range, with channels from 0 to 1. |
| `selectedOverlayColor` | `HistogramRendererColor` | Color of selected rows, as RGBA with channels from 0 to 1. |
| `subplotBackgroundColor` | `HistogramRendererColor` | Background of each subplot, as RGBA with channels from 0 to 1. |

### Gestures

Options of `createDefaultHistogramBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `gestures` | `HistogramGestureMap` | What each mouse, keyboard and touch gesture does, on top of the defaults. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the parent of the chart's host. |
| `pageScroll` | `boolean` | Vertical swipes over the plot scroll the page. One finger then drags sideways or after a hold. Default false: the plot takes every swipe. |
| `rectangleBrushGestures` | `HistogramRectangleBrushGesture[]` | Extra modifier and button combinations that draw a rectangle. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

### Axes

Options of `createDefaultHistogramAxes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `className` | `string` | Extra class names for the root `<svg class="histogram-fast-overlay">`. |
| `formatTick` | `(tick: DefaultHistogramAxisTickContext) => string` | Replace or adjust tick labels. Receives the built-in label. |
| `title` | `string \| false \| ((subplot: DefaultHistogramAxisSubplot) => string \| false)` | Count axis title. A string applies to every subplot, `false` hides it. Defaults to `# <parameter label> (<unit>)`. |
| `xTickCount` | `number` | Fixed x tick count. By default it follows the plot width: one tick per 84 px (140 px for datetimes), clamped to 2-5. Categories always get one tick each. |
| `yTickCount` | `number` | Count axis tick count. Defaults to 5. |

| Class name | Element |
| --- | --- |
| `histogram-fast-overlay` | The `<svg>` with everything |
| `histogram-fast-overlay-plot-frame` | Frame of a subplot |
| `histogram-fast-overlay-grid-line` | Grid lines |
| `histogram-fast-overlay-x-label`, `histogram-fast-overlay-y-label` | Values at the ticks |
| `histogram-fast-overlay-axis-title` | Title of the counts |

### Helpers

| Function | Result |
| --- | --- |
| `normalizeHistogramBarSeries(series)` | An `aggregation` from [bars that you counted](https://m-charts.matthiaslettl.com/docs/guides/histograms.md#bars-that-you-counted-yourself) |
| `createDefaultHistogramViewport(aggregation)` | A visible range for these bars |
| `createHistogramClientDataView(options)` | A [client data view](https://m-charts.matthiaslettl.com/docs/reference/client-data-view.md) |

---

## Parallel coordinates

Every option, command and event of parallel coordinates.

How to use them is described in [Parallel coordinates](https://m-charts.matthiaslettl.com/docs/guides/parallel-coordinates.md).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `buffers` (required) | `ParallelBuffers` | The data, prepared with `createParallelPlotBuffers`. |
| `renderer` | `'auto' \| 'webgpu' \| 'webgl2'` | Defaults to WebGPU. WebGL2 takes over when WebGPU cannot start, or when only WebGL2 runs on a GPU. Explicit choices are strict. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. |
| `aggregationBackend` | `'auto' \| 'rust-wasm' \| 'typescript'` | Exact CPU finalization preference. Rust/WASM falls back to TypeScript. |
| `requestTimestampQuery` | `boolean` | Requests optional GPU timestamp-query support. Creation-only. |
| `sharedGpu` | `SharedGpu` | Share one GPU device with other plots. Creation-only. |
| `clientView` | `ParallelClientViewBinding` | Optional creation-bound client pipeline; source data remains immutable. |
| `forceWebglUnavailable` | `boolean` | Behaves as if WebGL2 were missing, to test your fallback. |
| `preserveDrawingBuffer` | `boolean` | Keeps the last frame readable, for example for screenshots. Costs speed. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `theme` | `ParallelFastTheme` | Colors of the background, lines and selection. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `onMetrics` | `(event: ParallelFastRendererMetricsEvent) => void` | Called with every `metrics`. |
| `binResolution` | `number` | Bins along each axis in the density modes. Default: one per row of pixels. Creation-only. |
| `directSegmentLimit` | `number` | Maximum directly rendered adjacent-axis segments. Creation-only. |
| `renderMode` | `'auto' \| 'density' \| 'direct'` | Controls automatic direct/density selection. Creation-only. |
| `representativeRecordLimit` | `number` | Without effect on the picture, because the counts hold every row. Creation-only. |
| `axisViewports` | `ParallelAxisViewports` | Visible range per axis. An axis without one shows all of its data. |
| `baseCanvasClassName` | `string` | CSS class of the canvas with the lines. |
| `baseCanvasLabel` | `string` | Accessible name of the canvas with the lines. |
| `hoverCanvasClassName` | `string` | CSS class of the canvas with the hovered line. |
| `lineOpacityScale` | `number` | Multiplies the opacity of all lines. |
| `brushIntervals` | `ParallelBrushIntervals` | Selected ranges per axis. |
| `inspection` | `ParallelFastInspectionState \| null` | Row shown in detail. |
| `preselectedOverlayEnabled` | `boolean` | Highlights `preselectedSourceIndices`. |
| `preselectedSourceIndices` | `Uint32Array` | Source rows to highlight before the user filters. |
| `selectedVisualUpdateDelayMs` | `number` | Waits this long before drawing a new selection, so fast changes are drawn once. Default: 0. |

### Columns

What `createParallelPlotBuffers` takes:

| Name | Type | Meaning |
| --- | --- | --- |
| `axisOrder` (required) | `ParallelFastAxisKey[]` | Axis keys from left to right. |
| `ids` (required) | `string[]` | One stable id per row. |
| `valuesByAxis` (required) | `Readonly<Record<ParallelFastAxisKey, ParallelFastValueArray>>` | The values of each axis, one per row. |
| `axes` | `ParallelFastAxisSpec[]` | Label, kind, unit and range of each axis. |
| `color` | `ParallelFastColorArray` | One color per row. |
| `colorFormat` | `'rgba8' \| 'hex'` | `'rgba8'` for four bytes per row, `'hex'` for CSS hex strings. |
| `opacity` | `ParallelFastOpacityArray` | One opacity per row, from 0 to 1. |
| `preselectedSourceIndices` | `Uint32Array` | Source rows to highlight before the user filters. |
| `recordIdentityBySourceIndex` | `{ id: string; sourceIndex: number; table: string }[]` | Your own record keys per source row, for looking up the original records. |
| `tableBySourceIndex` | `string[]` | Name of the table each source row came from. |

An axis in `axes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `key` (required) | `ParallelFastAxisKey` | Column key. |
| `categories` | `ParallelFastCategorySpec[]` | The categories in the order they appear on the axis. |
| `kind` | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | How the values are read: as numbers, categories, booleans or times. |
| `label` | `string` | Name shown to the user. |
| `source` | `ParallelFastSelectionSource` | Where the column comes from. Returned with selections. |
| `unit` | `string` | Unit shown after the label. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getHoverCanvas` | `() => HTMLCanvasElement` | The second canvas that shows the hovered line. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getLayout` | `() => ParallelFastLayout` | Current host size and axis positions. Changes emit `layoutchange`. |
| `getOverlays` | `() => ParallelFastOverlayDescriptor[]` | All current overlays: boxes while dragging and those from `setOverlays`. |
| `getRenderSnapshot` | `() => ParallelFastRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getStateSnapshot` | `() => ParallelFastStateSnapshot` | The current state: viewport, selection, hover and options. |
| `clearBrushes` | `(options?: ParallelFastBrushCommandOptions) => void` | Removes all ranges from the axes. |
| `resetAxisViewports` | `(options?: ParallelFastAxisViewportCommandOptions) => void` | Shows the full range of every axis again. |
| `undoAxisViewport` | `(options?: ParallelFastAxisViewportCommandOptions) => void` | Goes back to the previous axis ranges. |
| `clearInspection` | `(options?: ParallelFastInspectionCommandOptions) => void` | Removes the row shown in detail. |
| `clearOverlays` | `(kind?: ParallelFastOverlayKind) => void` | Removes all overlays, or only those of one kind. |
| `commitBrushIntervals` | `(brushIntervals: ParallelBrushIntervals, options?: ParallelFastBrushCommandOptions) => void` | Sets the ranges on the axes and selects the matching rows. |
| `drawHover` | `() => ParallelWebgl2HoverDrawMetrics \| null` | Draws only the hovered line again. |
| `emitBrushEvent` | `(event: ParallelFastBrushEvent \| ParallelFastBrushCancelEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `cancelBrushPreview` | `(options?: ParallelFastBrushCommandOptions) => void` | Drop a brush preview and show the committed brushes again. The selection does not change. |
| `previewBrushIntervals` | `(brushIntervals: ParallelBrushIntervals, options?: ParallelFastBrushCommandOptions) => void` | Shows ranges while the user drags, without a final selection. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestLineOpacityAdjustment` | `(adjustment: ParallelFastLineOpacityAdjustment, options?: ParallelFastLineOpacityAdjustCommandOptions) => void` | Emits a request for stronger or fainter lines. Your app applies it. |
| `removeBrushInterval` | `(axis: ParallelParameter, axisRangeIndex: number, options?: ParallelFastBrushCommandOptions) => void` | Removes one range from an axis. |
| `resolveInspectionAtPoint` | `(query: ParallelInspectionQuery) => Promise<ParallelNearestRecordResult \| null> \| null` | Finds the line nearest to a point. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => ParallelWebgl2HoverUpdateMetrics \| null` | Shows a source row as hovered, or none with `null`. |
| `setHoverState` | `(state: ParallelFastHoverVisualState) => ParallelWebgl2HoverUpdateMetrics \| null` | Sets the hovered row and how it is drawn. |
| `setInspection` | `(inspection: ParallelFastInspectionState \| null, options?: ParallelFastInspectionCommandOptions) => void` | Shows a row in detail, or none with `null`. |
| `setOverlays` | `(overlays: ParallelFastOverlayDescriptor[], reason?: 'replace' \| 'set') => void` | Replaces your overlays, such as lines, regions and labels. |
| `setPreselectedSourceIndices` | `(sourceIndices: Uint32Array) => void` | Highlights these source rows. |
| `setAxisViewports` | `(axisViewports: ParallelAxisViewports, options?: ParallelFastAxisViewportCommandOptions) => void` | Sets the visible range of one or more axes. |
| `setSelectedSourceIndices` | `(sourceIndices: Uint32Array, options?: ParallelFastSelectionCommandOptions) => void` | Shows these source rows as selected. |
| `updateLineOpacityScale` | `(lineOpacityScale: number) => ParallelWebgl2RendererDrawMetrics \| null` | Changes how strong the lines are drawn. |
| `updateTheme` | `(theme: ParallelFastTheme \| undefined) => { base: ParallelWebgl2RendererDrawMetrics \| null; hover: ParallelWebgl2HoverDrawMetrics \| null }` | Changes the colors and draws again. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `axisviewportchange` | `ParallelFastAxisViewportChangeEvent` | The visible range of an axis changed. |
| `axisviewportpreview` | `ParallelFastAxisViewportChangeEvent` | The visible range of an axis changes while the user drags. |
| `contextlost` | `ParallelFastContextEvent` | The browser took the graphics context away. The chart restores itself. |
| `contextrestored` | `ParallelFastContextEvent` | The graphics context is back and the chart was drawn again. |
| `dispose` | `ParallelFastDisposeEvent` | The chart was removed. |
| `brushcancel` | `ParallelFastBrushCancelEvent` | A drag was cancelled. The selection stays as it was. |
| `brushchange` | `ParallelFastBrushEvent` | The ranges on the axes changed. |
| `brushcommit` | `ParallelFastBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `ParallelFastBrushEvent` | A drag moved. |
| `hovervisualchange` | `ParallelFastHoverVisualChangeEvent` | The hovered line was drawn or removed. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. |
| `inspectionchange` | `ParallelFastInspectionChangeEvent` | The row shown in detail changed. |
| `layoutchange` | `ParallelFastLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `lineopacityadjustrequest` | `ParallelFastLineOpacityAdjustRequestEvent` | The user asked for stronger or fainter lines. |
| `metrics` | `ParallelFastRendererMetricsEvent` | Timings of the last draw, for diagnostics. |
| `overlaychange` | `ParallelFastOverlayChangeEvent` | The overlays changed. |
| `renderstate` | `ParallelFastRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `ParallelFastRenderStateEvent` | Drawing started, finished or failed. |
| `selectionchange` | `ParallelFastSelectionChangeEvent` | The selected rows changed. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `[number, number, number, number]` | Background of the whole chart, as RGBA with channels from 0 to 1. |
| `lineColor` | `[number, number, number, number]` | Color of lines without their own, with channels from 0 to 1. |
| `preselectedColor` | `[number, number, number, number]` | Color of highlighted rows, with channels from 0 to 1. |
| `selectedColor` | `[number, number, number, number]` | Color of selected rows, with channels from 0 to 1. |

### Gestures

Options of `createDefaultParallelBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `brushHitTest` | `ParallelFastBrushHitTest \| null` | Your own lookup of the axis or range under the pointer. |
| `axisBrushGestures` | `ParallelFastAxisBrushGesture[]` | Extra modifier and button combinations that draw a range on an axis. |
| `coordinateTarget` | `HTMLElement` | Element that pointer positions are measured from. Defaults to the chart's host. |
| `gestures` | `ParallelGestureMap` | What each mouse, keyboard and touch gesture does, on top of the defaults. `'event'` only emits the `gesture` event, `false` turns a gesture off. |
| `ignoreKeyboardTarget` | `(target: EventTarget \| null) => boolean` | Return `true` to ignore keys pressed in an element, such as a text field. |
| `inputAdapter` | `DomInputAdapter` | Your own source of pointer, wheel and key events. |
| `inputElement` | `HTMLElement` | Element that receives pointer, touch and keyboard input. Defaults to the chart's host. |
| `inspection` | `ParallelFastInspectionOptions` | How the row under the pointer is looked up. |
| `keyboardTarget` | `EventTarget` | Element that receives keyboard shortcuts. |
| `pageScroll` | `boolean` | Vertical swipes over the plot scroll the page. One finger then drags after a hold. Default false: the plot takes every swipe. |
| `shortcutGate` | `() => boolean` | Return `false` to turn keyboard shortcuts off for a moment. |

### Axes

Options of `createDefaultParallelAxes`:

| Name | Type | Meaning |
| --- | --- | --- |
| `tickCount` | `number` | Ticks per numeric or datetime axis, including both boundary values. Defaults to 6, or 5 from six axes and 4 from eight axes. Categorical and boolean axes label every visible category that fits. |
| `formatTick` | `(value: number, axis: ParallelParameter, metadata: ParallelFastAxisMetadata \| undefined) => string` | Replaces tick, boundary and brush labels. Categories are passed as their encoded value. |
| `title` | `false \| ((axis: ParallelParameter, metadata: ParallelFastAxisMetadata \| undefined) => string)` | Axis titles. Defaults to the axis metadata label or key; `false` hides them. |
| `restoreButtons` | `boolean` | Shows "Reset" buttons that restore one end of a zoomed axis. Defaults to true. |
| `className` | `string` | Extra class names for the overlay root. |
| `defaultStyles` | `boolean` | Installs zero-specificity default styles so the axes render without application CSS, and marks the root with `parallel-fast-axis-defaults`. Any rule for the documented classes overrides them. Pass false when your CSS styles every class. Defaults to true. |

| Class name | Element |
| --- | --- |
| `parallel-fast-axis-overlay` | The element with everything |
| `parallel-fast-axis-guide` | One axis, with its key in `data-axis` |
| `parallel-fast-axis-line`, `parallel-fast-axis-tick`, `parallel-fast-axis-tick-label` | Line, ticks and values |
| `parallel-fast-axis-value-min`, `parallel-fast-axis-value-max` | Values at the ends |
| `parallel-fast-axis-label` | Name of the axis |
| `parallel-fast-axis-special-rail` | Lanes for missing values and values outside of the zoom |
| `parallel-fast-axis-range-reset` | Buttons that bring one end of the axis back |
| `parallel-fast-axis-brush`, `parallel-fast-axis-brush-band` | A selected part of the axis |
| `parallel-fast-axis-brush-handle-min`, `parallel-fast-axis-brush-handle-max` | Its ends |

`createParallelDomBrushHitTest()` finds axes and brushes by these names. For axes of your own, use
the same names, or pass your own `brushHitTest`.

---

## Tables

Every option, command and event of a table.

How to use them is described in [Tables](https://m-charts.matthiaslettl.com/docs/guides/tables.md).

### Options

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` (required) | `TableColumns` | The data. Columns are used as they are and must not be changed afterwards. |
| `signal` | `AbortSignal` | Cancels creation. |
| `clientView` | `TableClientViewBinding` | Creation-only pipeline over resident source rows. |
| `canvasClassName` | `string` | CSS class of the canvas. |
| `checkboxes` | `boolean` | Boxes before the first column that select rows, with one in the header for all rows of the table. Default false. |
| `columnLayout` | `TableColumnState[]` | Order, widths and pinning from an earlier `columnlayoutchange` event. |
| `defaultStyles` | `boolean` | False leaves the looks of the header and the scrollbars to the class names. They start with `table-plot-`. Creation-only. |
| `font` | `TableFont` | Font of the cells. Defaults to the font of the page, 13 pixels. |
| `headerHeight` | `number` | In CSS pixels. 0 hides the header. Default 36. |
| `hostClassName` | `string` | CSS class of the element the chart creates. |
| `hoverSourceIndex` | `number \| null` | Source row shown as hovered. |
| `label` | `string` | For screen readers. |
| `locale` | `string` | For numbers and the order of texts, for example `de`. Default `en`. |
| `numberFont` | `TableFont` | Font of numbers and times. Defaults to the monospace font of the system. |
| `onCellSelectionChange` | `(selection: TableCellSelectionEvent) => void` | Called with every `cellselectionchange`. |
| `onColumnLayoutChange` | `(event: TableColumnLayoutChangeEvent) => void` | Called with every `columnlayoutchange`. |
| `onHoverChange` | `(hover: TableHoverEvent \| null) => void` | Called with every `hoverchange`. |
| `onMetrics` | `(metrics: TableMetricsEvent) => void` | Called with every `metrics`. |
| `onSelectionChange` | `(selection: TableSelectionEvent) => void` | Called with every `selectionchange`. |
| `onSortChange` | `(event: TableSortChangeEvent) => void` | Called with every `sortchange`. |
| `onViewportChange` | `(viewport: TableViewport, reason: TableViewportChangeReason, phase: TableViewportChangePhase) => void` | Called with every `viewportchange`. |
| `overlayClassName` | `string` | CSS class of the overlay element. |
| `rowColor` | `'background' \| 'mark' \| 'text'` | Where the colors in `columns.color` appear. Default `mark`, a stripe at the start of the row. |
| `rowHeight` | `number` | Height of a row with text in CSS pixels. Default 28. |
| `scrollbars` | `boolean` | Default true. Creation-only. |
| `selectAllLabel` | `string` | For screen readers, on the box in the header. Default `Select all rows`. |
| `selectedCellRanges` | `TableCellRange[]` | Selected cell blocks, independent of `selectedSourceIndices`. Set silently with `update`. |
| `selectedSourceIndices` | `Uint32Array` | Source rows shown as selected. |
| `sort` | `TableSort[]` | The first column counts most. |
| `spec` | `TablePlotSpec` | Every column in `columns.values` by default. |
| `theme` | `TableTheme` | Colors of the text, lines and highlighted rows. |
| `viewport` | `Partial<TableViewport>` | First visible row and horizontal position. |

### Spec

| Name | Type | Meaning |
| --- | --- | --- |
| `columns` | `TableColumnSpec[]` | The columns to show, from left to right. |

A column in `columns`:

| Name | Type | Meaning |
| --- | --- | --- |
| `align` | `'left' \| 'right' \| 'center'` | Numbers are on the right by default, everything else on the left. |
| `bar` | `boolean` | Draws a bar for the number behind its text. Default false. |
| `cellStyle` | `(value: ClientDataValue, row: number) => TableCellStyle \| undefined` | Colors for single cells, for example red for numbers below zero. Runs for the visible rows of every frame, so keep it cheap. |
| `domain` | `{ max: number; min: number }` | Where the bars of a number begin and end. Defaults to the values of the column. |
| `font` | `TableFont` | On top of the font of the table. |
| `format` | `(value: ClientDataValue, row: number) => string` | Text of a value. `row` is the position in `columns`. |
| `id` | `string` | Defaults to `key`. |
| `key` | `string` | Column in `columns.values`, or a field of the client view. A column with an `id` and `render` works without one. |
| `kind` | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | Detected by default. Tells for example timestamps from other numbers. |
| `label` | `string` | Defaults to the title in `axisByColumn` or to `key`. |
| `maxWidth` | `number` | Largest width the user can drag to, in CSS pixels. |
| `minWidth` | `number` | Default 48. |
| `pinned` | `boolean` | Pinned columns come first and stay in place. |
| `render` | `(element: HTMLElement, cell: TableElementCell) => (() => void) \| void` | Fills an element of the page for each visible row, for example with an icon, a button or a link, instead of drawing the text. A few elements serve all rows, so an element keeps what an earlier row put into it. A returned function runs before the next row and when the element goes away. The overview hides the elements. |
| `sortable` | `boolean` | False ignores clicks on the header. Default true. |
| `unit` | `string` | Next to the label, for example `km/h`. |
| `width` | `number` | In CSS pixels. Fits the content by default. |

### Columns

The data:

| Name | Type | Meaning |
| --- | --- | --- |
| `values` (required) | `Readonly<Record<string, TableColumnValues>>` | The values of each column, one per row. |
| `activeMask` | `Uint32Array` | Optional visibility bits in source row order. |
| `axisByColumn` | `Readonly<Record<string, XyEncodedAxis>>` | What encoded numbers mean, for example timestamps and category codes. |
| `color` | `XyColorArray` | Shown as a mark at the start of each row, or as `rowColor` says. Transparent colors leave a row as it is. |
| `colorFormat` | `'rgba8' \| 'rgba32'` | `'rgba8'` for four bytes per row, `'rgba32'` for one packed `Uint32` per row. |
| `ids` | `string[]` | One stable id per row. The row number is used without it. |
| `opacity` | `Float32Array` | From 0 to 1. Rows below 1 fade. |
| `recordIdentityBySourceIndex` | `XyRecordIdentity[]` | Your own record keys per source row, for looking up the original records. |
| `rowCount` | `number` | Defaults to the length of the first column. |
| `sourceIndex` | `Uint32Array` | Source row of each entry, when the columns are a subset or in another order. |

### Viewport

| Name | Type | Meaning |
| --- | --- | --- |
| `left` | `number` | How far the columns that are not pinned are scrolled, in CSS pixels. |
| `rowHeight` | `number` | In CSS pixels. Below 1 several rows share a line. |
| `rows` | `TableRowSet \| null` | The only rows that show, or null for all rows. |
| `top` | `number` | Position of the first row that is visible, with fractions. |

### Commands

| Command | Type | What it does |
| --- | --- | --- |
| `clearCellSelection` | `() => TableCellSelectionEvent \| null` | Clears only the cell blocks. Returns null when there were none. |
| `clearHover` | `() => void` | Removes the hover and emits `hoverchange` with `null`. |
| `clearSelection` | `() => TableSelectionEvent \| null` | Clears the row selection and emits `selectionchange`. |
| `copySelection` | `(options?: TableTextOptions) => Promise<boolean>` | Copies the selected cells or rows as tab-separated text. In `auto`, copies the focused cell when neither is selected. |
| `emitBrushEvent` | `(event: TableBrushEvent) => void` | Emits a brush event. Custom bindings use it to report a drag. |
| `emitGesture` | `(event: PlotGestureEvent) => void` | Emits `gesture`. Default bindings call it for gestures mapped to `'event'`. |
| `fitColumn` | `(columnId?: string) => void` | Sets the width of a column to its content. All columns without an id. |
| `fitRows` | `() => void` | All rows at their normal height, from the first one. |
| `getCanvas` | `() => HTMLCanvasElement` | The canvas the chart draws on. |
| `getCellAtPoint` | `(point: GesturePoint) => TableCell \| null` | What is below a point of the plot, for example of a `gesture` event. |
| `getColumnAtPoint` | `(point: GesturePoint) => string \| null` | The column of a header or of cells at a point. |
| `getHeaderSlot` | `(columnId: string) => HTMLElement \| null` | An element in the header of a column for buttons, filters or a small chart. It moves with the column. |
| `getHostElement` | `() => HTMLElement` | The element the chart was created in. |
| `getLayout` | `() => TableLayoutSnapshot` | Current sizes and positions of header, columns and rows, in CSS pixels. |
| `getOverlayElement` | `() => HTMLDivElement` | The element above the canvas for your own HTML. |
| `getRenderSnapshot` | `() => XyRenderSnapshot` | What the last frame drew: viewport, sizes and render state. |
| `getRowPosition` | `(sourceIndex: number) => number` | Where a row is at the moment, or -1. |
| `getSelectionText` | `(options?: TableTextOptions) => string` | Selected cells or rows as tab-separated text in table order. Empty without a selection. |
| `getSourceIndex` | `(position: number) => number \| null` | The row at a position, or null. |
| `getStateSnapshot` | `() => TableStateSnapshot` | The current state: viewport, selection, hover and options. |
| `hoverAtPoint` | `(point: GesturePoint) => TableHoverEvent \| null` | Finds the row at a point, shows it as hovered and emits `hoverchange`. |
| `moveColumn` | `(request: { columnId: string; index: number; phase?: TableColumnLayoutChangeEvent['phase'] }) => void` | `index` counts all columns, also hidden ones. |
| `render` | `() => void` | Draws now instead of on the next frame. |
| `requestViewportUndo` | `(source?: 'command' \| 'keyboard' \| 'pointer') => void` | Emits `viewportundorequest`. Your app keeps the history and sets the range. |
| `resize` | `() => void` | Measures the host again. Size changes are normally noticed on their own. |
| `scrollBy` | `(request: { phase?: TableViewportChangePhase; rows?: number; xCssPx?: number; yCssPx?: number }) => boolean` | Scrolls by rows or by CSS pixels. |
| `scrollToRow` | `(request: TableScrollToRowRequest) => boolean` | Returns false for a row that a filter or a zoom hides. |
| `selectAll` | `() => TableSelectionEvent \| null` | Selects every visible row. |
| `selectCells` | `(request: TableCellRequest) => TableCellSelectionEvent \| null` | Selects a block of cells, replacing earlier blocks unless `kind` is `append`. Keeps selected rows. |
| `selectRows` | `(request: TableRowRequest & { kind?: TableSelectionKind }) => TableSelectionEvent \| null` | Selects rows by position or range. |
| `setColumnHidden` | `(columnId: string, hidden: boolean) => void` | Hides or shows a column. |
| `setColumnLayout` | `(layout: TableColumnState[]) => void` | Sets order, width, pinning and visibility of the columns, for example from a stored view. |
| `setColumnPinned` | `(columnId: string, pinned: boolean) => void` | Keeps a column at the left edge, or releases it. |
| `setColumnWidth` | `(request: { columnId: string; phase?: TableColumnLayoutChangeEvent['phase']; width: number }) => void` | Sets the width of a column in CSS pixels. |
| `setFocusedCell` | `(cell: TableCellAddress \| null) => boolean` | Moves the keyboard focus in the table and reveals the cell, or clears it with null. Returns false for a missing or hidden cell. |
| `setHoverSourceIndex` | `(sourceIndex: number \| null) => void` | Shows a source row as hovered, or none with `null`. |
| `setSort` | `(sort: TableSort[], source?: TableSortChangeEvent['source']) => Promise<boolean>` | Resolves with true once the table shows the new order, or with false when another one replaced it. |
| `setViewport` | `(viewport: Partial<TableViewport>, reason?: TableViewportChangeReason, phase?: TableViewportChangePhase) => void` | Scrolls to a row or horizontal position and emits `viewportchange`. |
| `showOverview` | `() => void` | Rows so flat that all of them fit, with bars instead of text. |
| `toggleRow` | `(sourceIndex: number) => TableSelectionEvent \| null` | Adds a row to the selection, or takes it out. |
| `toggleSort` | `(request: { append?: boolean; columnId: string; first?: TableSortDirection; source?: TableSortChangeEvent['source'] }) => Promise<boolean>` | Ascending, descending, then without order. `append` keeps the other columns. |
| `zoomRows` | `(request: { phase?: TableViewportChangePhase; scale: number; startViewport?: TableViewport; yCssPx?: number }) => TableViewport` | Changes the row height. The row at `yCssPx` stays where it is. |
| `zoomToRows` | `(request: TableRowRequest) => TableViewport \| null` | Shows only these rows, as high as they fit. |

#### Cell selection and focus

`selectCells` takes the same row request as `selectRows`, plus column IDs and an optional selection kind.

```ts
type TableRowRequest = { from: number; to: number } | { rows: TableRowSet } | { sourceIndices: Uint32Array | number[] }
```

```ts
type TableCellRequest = TableRowRequest & { columnIds: string[]; kind?: TableSelectionKind }
```

`setFocusedCell` accepts this address or `null`.

| Name | Type | Meaning |
| --- | --- | --- |
| `columnId` | `string` | Column ID, by default the key of the column. |
| `sourceIndex` | `number` | Source row, independent of its position in the table. |

`selectedCellRanges` holds a list of these blocks.

| Name | Type | Meaning |
| --- | --- | --- |
| `columnIds` | `string[]` | Selected columns by ID, including any that have since been hidden. |
| `sourceIndices` | `Uint32Array` | Read on demand for large ranges. |

#### Copy

`getSelectionText` and `copySelection` share these options.

| Name | Type | Meaning |
| --- | --- | --- |
| `headers` | `boolean` | Include column labels and units. Default false. |
| `maxRows` | `number` | Default 100,000. |
| `target` | `'auto' \| 'rows' \| 'cells'` | `auto` (default) takes the last selection made in the table when both exist. |

### Events

| Event | Payload | When |
| --- | --- | --- |
| `brushcancel` | `TableBrushEvent & { phase: 'cancel' }` | A drag was cancelled. The selection stays as it was. |
| `brushcommit` | `TableBrushEvent & { phase: 'commit' }` | A drag ended. |
| `brushpreview` | `TableBrushEvent & { phase: 'preview' }` | A drag moved. |
| `brushstart` | `TableBrushEvent & { phase: 'start' }` | A drag started. |
| `cellselectionchange` | `TableCellSelectionEvent` | The selected cells changed. Row selection and links are independent. |
| `columnlayoutchange` | `TableColumnLayoutChangeEvent` | A column was moved, resized, pinned or hidden. |
| `copy` | `TableCopyEvent` | The user copied rows or cells. |
| `gesture` | `PlotGestureEvent` | Gestures that the default bindings map to `'event'`. `plotId` is the id of the column. |
| `hoverchange` | `TableHoverEvent \| null` | Another row is hovered, or none (`null`). |
| `layoutchange` | `TableLayoutChangeEvent` | The size or position of the chart's areas changed. |
| `metrics` | `TableMetricsEvent` | Timings of the last draw, for diagnostics. |
| `renderstate` | `XyRenderStateEvent` | Same as `renderstatechange`. |
| `renderstatechange` | `XyRenderStateEvent` | Drawing started, finished or failed. |
| `rowschange` | `TableRowsChangeEvent` | The visible rows changed, by sorting, a filter or a link. |
| `selectionchange` | `TableSelectionEvent` | The selected rows changed. |
| `sortchange` | `TableSortChangeEvent` | The sorting changed. |
| `viewportchange` | `TableViewportChangeEvent` | The table was scrolled, by the user or by a command. |
| `viewportrender` | `TableViewportRenderEvent` | A frame with a new visible range was drawn. Keep your own HTML in sync with it. |
| `viewportundorequest` | `XyViewportUndoRequestEvent` | The user asked to go back to the previous range. |

The payload of `selectionchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `durationMs` | `number` | Time the lookup took. |
| `kind` | `'replace' \| 'append'` | How the new rows were combined with the previous selection. |
| `plotId` | `string` | Always `table`. |
| `sampleIds` | `string[]` | Ids of the first selected rows. |
| `selectedCount` | `number` | Number of selected rows. |
| `sourceIndices` | `Uint32Array` | Source rows of the selection. |
| `tool` | `'programmatic' \| 'rows' \| 'row'` | `rows` for rows that follow each other in the table, `row` for a single one. |
| `viewport` | `TableViewport` | The visible range at that moment. |

`cellselectionchange` reports cell blocks independently of rows.

| Name | Type | Meaning |
| --- | --- | --- |
| `kind` | `'replace' \| 'append'` | How the last block was combined with the others. |
| `ranges` | `TableCellRange[]` | All selected blocks. Empty after clearing the cell selection. |

`copy` reports the result of a clipboard request.

| Name | Type | Meaning |
| --- | --- | --- |
| `copied` | `boolean` | False when the browser did not allow it or there were no visible values to copy. |
| `rowCount` | `number` | Rows in the text, 0 when all of them are hidden. |
| `truncated` | `boolean` | The selection has more rows than one copy takes. |

The payload of `hoverchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `cell` | `TableCell \| null` | Null next to the columns and for a row that a command hovers. |
| `point` | `TableRowRef` | The hovered row with its id and position. |
| `source` | `'programmatic' \| 'pointer'` | Whether the pointer, the keyboard or your code caused it. |

The payload of `sortchange`:

| Name | Type | Meaning |
| --- | --- | --- |
| `sort` | `TableSort[]` | The columns to sort by, in order. Empty means the original order. |
| `source` | `'command' \| 'keyboard' \| 'pointer'` | Whether the pointer, the keyboard or your code caused it. |

### Theme

| Name | Type | Meaning |
| --- | --- | --- |
| `backgroundColor` | `string` | Transparent by default. |
| `barColor` | `string` | Color of data bars. |
| `categoryColors` | `string[]` | For the most frequent values of a column in the overview. |
| `hoverColor` | `string` | Color of the hovered item. |
| `lineColor` | `string` | Color of the lines between rows and columns. |
| `mutedTextColor` | `string` | Color of the header text and of empty values. |
| `negativeBarColor` | `string` | Bars below zero. |
| `selectionColor` | `string` | For selected rows, ticked boxes and drags that select. |
| `textColor` | `string` | Color of the text. |

### Gestures

Options of `createDefaultTableBindings`:

| Name | Type | Meaning |
| --- | --- | --- |
| `checkboxGestures` | `TableGestureMap` | The same as `gestures` for the boxes before the first column, on top of what the rows do. |
| `columnResize` | `boolean` | Drag the edge of a header to change the width, double-click it to fit the content. Default true. |
| `gestures` | `TableGestureMap` | What each mouse, keyboard and touch gesture on the rows does, on top of the preset. `'event'` only emits the `gesture` event, `false` turns a gesture off. Bind `{ action: 'select', range: true }` to a key to select through the focused row. |
| `headerGestures` | `TableHeaderGestureMap` | The same for the header. |
| `pageScroll` | `boolean` | Vertical swipes over the table scroll the page. Default false. |
| `preset` | `'charts' \| 'tables'` | Default `charts`. |
| `suppressContextMenu` | `boolean` | Prevents the browser's context menu over the chart. |

In `gestures`, bind `{ action: 'select', range: true }` to a key to select
from the row anchor through the focused row. See [table gestures](https://m-charts.matthiaslettl.com/docs/reference/gestures.md#tables).

---

## Client data view

Fields, filters, calculated fields and style rules of a client data view, and the methods to change them.

How to use it is described in [Filters, calculated fields and styles](https://m-charts.matthiaslettl.com/docs/guides/filter-and-style.md).

### Create

The functions `createScatterClientDataView`, `createLineClientDataView`, `createMapClientDataView`,
`createHistogramClientDataView`, `createParallelClientDataView` and `createTableClientDataView` take
`columns`, for parallel coordinates `buffers`, and the options below except `dataset`.
`createClientDataView` takes a dataset that you put together yourself.

| Name | Type | Meaning |
| --- | --- | --- |
| `dataset` (required) | `ClientDataSet` | The columns the view reads. |
| `asyncEvaluator` | `ClientDataAsyncEvaluator` | Evaluates in a worker instead of on the main thread. |
| `onListenerError` | `(error: unknown, event: ClientDataViewChangeEvent) => void` | Receives subscriber errors after commit; other subscribers still run. Defaults to console.error. |
| `state` | `Partial<Omit<ClientDataViewState, 'revision' \| 'version'>>` | Filters, transformations and styles to start with. |

A field in `fields`:

| Name | Type | Meaning |
| --- | --- | --- |
| `kind` | `'boolean' \| 'numeric' \| 'datetime-ns' \| 'categorical'` | How the values are read: as numbers, categories, booleans or times. |
| `values` | `ClientDataFieldValues` | One value per source row. After you write other values into the same array, call `updateFields` of the view, which remembers its results. |

### Methods

| Name | Type | Meaning |
| --- | --- | --- |
| `dataset` | `ClientDataSet` | The columns this view reads. They are never changed. |
| `addFilter` | `(filter: ClientDataFilter) => void` | Adds a filter at the end of the list. Throws when the id is taken. |
| `addStyle` | `(style: ClientStyleRule) => void` | Adds a style rule at the end of the list. Later rules win. |
| `addTransformation` | `(transformation: ClientDataTransformation) => void` | Adds a calculated field at the end of the list. Later steps can read it. |
| `evaluate` | `() => ClientDataViewEvaluation` | Runs the current filters, calculations and styles and returns the result. On a cross-origin isolated page, results with a million rows and more can be in shared memory. |
| `validateWith` | `(validator: (evaluation: ClientDataViewEvaluation, state: ClientDataViewState) => void) => ClientDataViewUnsubscribe` | Reject a mutation before it becomes visible to any subscriber. |
| `exportState` | `() => ClientDataViewState` | A detached copy of the state that can be stored as JSON. |
| `getFilters` | `() => ClientDataFilter[]` | The current filters, in order, as a frozen snapshot. |
| `getState` | `() => Readonly<ClientDataViewState>` | The current state as a frozen snapshot. |
| `getStyles` | `() => ClientStyleRule[]` | The current style rules, in order, as a frozen snapshot. |
| `getTransformations` | `() => ClientDataTransformation[]` | The current transformations, in order, as a frozen snapshot. |
| `on` | `(event: 'change' \| 'filterchange' \| 'stylechange' \| 'transformationchange', listener: ClientDataViewListener) => ClientDataViewUnsubscribe` | Calls the listener after a change. Returns a function that stops listening. |
| `removeFilter` | `(id: string) => void` | Removes the filter with this id. |
| `removeStyle` | `(id: string) => void` | Removes the style rule with this id. |
| `removeTransformation` | `(id: string) => void` | Removes the transformation with this id. |
| `reorderFilters` | `(ids: string[]) => void` | Puts the filters in this order. Pass every id once. |
| `reorderStyles` | `(ids: string[]) => void` | Puts the style rules in this order. Pass every id once. |
| `reorderTransformations` | `(ids: string[]) => void` | Puts the transformations in this order. Pass every id once. |
| `replaceState` | `(state: ClientDataViewState) => void` | Replaces the whole state in one step, for example with a stored one. |
| `replaceStateAsync` | `(state: ClientDataViewState) => Promise<boolean>` | Atomic worker evaluation. Resolves false if superseded by another mutation. |
| `batchAsync` | `(action: () => void) => Promise<boolean>` | Stage ordinary mutations synchronously, evaluate once in the configured worker. |
| `updateFields` | `(fields: Readonly<Record<string, ClientDataField>>, datasetVersion?: string) => void` | Replace same-row metadata columns; attached plots validate their mappings first. Pass the same arrays again after you wrote other values into them. Only what follows from these columns is worked out again. An empty object works everything out again. |
| `dispose` | `() => void` | Releases the optional evaluator and all subscriptions. Dispose plots first. |
| `setRowMask` | `(mask: Uint32Array \| null) => void` | Show only the marked rows, in addition to the view's own filters. One bit per source row, least significant bit first; `null` removes the mask. The view keeps the array, so pass a new one for each change. Transformations and styles keep the values they have without the mask, and `exportState()` does not contain it. Emits `change` and `filterchange` with the operation `replace` and no `targetId`. |
| `updateFilter` | `(id: string, filter: ClientDataFilter) => void` | Replaces the filter with this id and keeps its position. |
| `updateStyle` | `(id: string, style: ClientStyleRule) => void` | Replaces the style rule with this id and keeps its position. |
| `updateTransformation` | `(id: string, transformation: ClientDataTransformation) => void` | Replaces the transformation with this id and keeps its position. |

### Filters

| Name | Type | Meaning |
| --- | --- | --- |
| `id` (required) | `string` | Unique id among all filters, transformations and styles. |
| `predicate` (required) | `ClientDataPredicate` | Rows that match stay visible. |
| `stage` | `'source' \| 'transformed'` | Defaults to source. Transformed filters do not feed back into differences. |
| `enabled` | `boolean` | `false` keeps it in the list without using it. |

```ts
type ClientDataPredicate = { op: 'compare'; left: ClientDataExpression; right: ClientDataExpression; comparison: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte' } | { op: 'contains' | 'startsWith' | 'endsWith'; field: string; value: string; caseSensitive?: boolean } | { op: 'and'; args: ClientDataPredicate[] } | { op: 'or'; args: ClientDataPredicate[] } | { op: 'not'; arg: ClientDataPredicate } | { op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'; field: string; value: ClientDataScalar } | { op: 'between'; field: string; min: ClientDataScalar; max: ClientDataScalar; inclusive?: boolean } | { op: 'in' | 'notIn'; field: string; values: ClientDataScalar[] } | { op: 'pointInPolygon'; points: { x: number; y: number }[]; xField: string; yField: string } | { op: 'isNull' | 'isValid'; field: string }
```

- `and` without conditions is true, `or` without conditions is false.
- `between` includes both ends, unless `inclusive` is `false`.
- Categories compare exactly: `1` is not `'1'`.
- Times take nanoseconds since 1970 as text or a safe integer.
- `in` without values matches nothing. `notIn` without values matches all that are not missing.

### Calculated fields

```ts
type ClientDataTransformation = { op: 'calculate'; id: string; enabled?: boolean; output: string; expression: ClientDataExpression } | ClientDataAffineTransformation | ClientDataDifferenceTransformation
```

```ts
type ClientDataExpression = { op: 'field'; field: string } | { op: 'literal'; value: ClientDataScalar | null } | { op: 'add' | 'subtract' | 'multiply' | 'divide' | 'modulo' | 'power' | 'min' | 'max'; left: ClientDataExpression; right: ClientDataExpression } | { op: 'abs' | 'negate' | 'log' | 'log10' | 'sqrt' | 'exp' | 'round' | 'floor' | 'ceil' | 'lower' | 'upper' | 'trim'; input: ClientDataExpression } | { op: 'coalesce' | 'concat'; args: ClientDataExpression[] } | { op: 'case'; branches: { when: ClientDataPredicate; value: ClientDataExpression }[]; fallback: ClientDataExpression }
```

A result that does not exist, such as a division by zero, is missing. `concat` treats missing
parts as empty.

### Styles

| Name | Type | Meaning |
| --- | --- | --- |
| `channels` (required) | `Partial<Readonly<Record<ClientStyleChannel, ClientStyleExpression>>>` | Color, opacity, size, shape or rotation to set. |
| `id` (required) | `string` | Unique id among all filters, transformations and styles. |
| `enabled` | `boolean` | `false` keeps it in the list without using it. |
| `when` | `ClientDataPredicate` | Only styles rows that match. Styles all rows without it. |

```ts
type ClientStyleExpression = { op: 'field'; field: string } | { op: 'constant'; value: ClientStyleValue } | { op: 'categorical'; field: string; values?: Readonly<Record<string, ClientStyleValue>>; fallback?: ClientStyleExpression } | { op: 'hashedColor'; field: string } | { clamp?: boolean; domain: [number, number]; field: string; op: 'continuous'; range: [ClientStyleValue, ClientStyleValue] } | { branches: { value: ClientStyleExpression; when: ClientDataPredicate }[]; fallback?: ClientStyleExpression; op: 'case' }
```

| Chart | Looks it can draw |
| --- | --- |
| Scatter | `color`, `opacity`, `size`, `shape`, `rotation` |
| Lines | `color`, `opacity`, `size` as the width of the line |
| Map | `color`, `opacity`, `size`, `shape`, `rotation` |
| Histogram, parallel coordinates, table | `color`, `opacity` |

### Which field a chart draws

`clientView` takes the view and, optionally, other names for what the chart draws. They cannot
change later.

| Chart | Names |
| --- | --- |
| Scatter, lines, map | `xField`, `yFieldByKey` |
| Histogram | `fieldByParameter` |
| Parallel coordinates | `fieldByAxis` |
| Table | `fieldByKey` |

---

## Linked plots

Every option and method of a link between charts.

How to use it is described in [Linked plots](https://m-charts.matthiaslettl.com/docs/guides/linked-plots.md).

### Create

`createPlotLink(options)`:

| Name | Type | Meaning |
| --- | --- | --- |
| `resolve` | `'crossfilter' \| 'intersect' \| 'single' \| 'union'` | Defaults to `crossfilter`. |
| `rowCount` | `number` | Number of rows that all linked charts share. Without it, the link reads the number from its charts and follows their streams. New rows wait until every linked stream has them, so that all charts show the same rows. Brushes on parallel axes and selected histogram bars also select among new rows. Any other selection is a list of rows and has none of them. |
| `previewRowLimit` | `number` | While a gesture is running, plots that draw single rows follow it up to this many rows. Above it they change when the gesture ends. Histograms follow ranges on one column at any size. Without a limit, plots with more than 10,000,000 rows follow as long as the browser keeps up. |

### Methods

| Name | Type | Meaning |
| --- | --- | --- |
| `connect` | `(id: string, plot: LinkablePlot, options?: PlotLinkConnectOptions) => Disposable` | Link a plot under an id. Its selections become the link's selections, and the link sets the row mask of its client view. Every plot needs its own view. Dispose the result to unlink the plot. |
| `clear` | `(id?: string) => void` | Remove one selection, or all of them. |
| `cancelPreview` | `() => void` | Drop a running preview. Committed selections stay as they are. |
| `dispose` | `() => void` | Disconnects all charts and clears the link. |
| `getCount` | `(id?: string) => number` | Number of rows that match, see `getRowMask`. |
| `getSelection` | `(id: string) => Uint32Array \| null` | The rows of one selection, or null when there is none. `hasSelection` does not list them. |
| `hasSelection` | `(id: string) => boolean` | Whether there is a selection with this id. |
| `getRowMask` | `(id?: string) => RowMask \| null` | The rows a plot shows because of the link, or null without a restriction. Without an id this combines all selections. |
| `on` | `(type: 'change', listener: (event: PlotLinkChangeEvent) => void) => Unsubscribe` | Calls the listener after every change. Returns a function that stops listening. |
| `prepare` | `(id: string, dimension?: string) => void` | Prepare instant previews before a gesture starts, for example when a view becomes visible. A gesture prepares them itself otherwise. `dimension` is a histogram subplot id or a parallel axis and defaults to all of the plot. |
| `preview` | `(id: string, rows: PlotLinkRows, options?: PlotLinkSelectionOptions) => void` | Show rows as if they were selected, until a selection with this id or `cancelPreview()`. |
| `setSelection` | `(id: string, rows: PlotLinkRows \| null, options?: PlotLinkSelectionOptions) => void` | Select rows from application code. The id can name a linked plot or any other source, such as a table or a form. An empty result removes the selection, unless `keepEmpty` is set. |

Options of `connect`:

| Name | Type | Meaning |
| --- | --- | --- |
| `filters` | `boolean` | False when the selection of this plot only marks rows and should not hide them in the other plots. The others still filter this one. Defaults to true. |

Options of `setSelection`:

| Name | Type | Meaning |
| --- | --- | --- |
| `keepEmpty` | `boolean` | Whether a result without rows still counts and hides every row, for example for a search without hits. By default it removes the selection. |
| `kind` | `'replace' \| 'append' \| 'intersect' \| 'subtract'` | How the rows combine with the selection of the same id. `replace` by default. |

### The event `change`

| Name | Type | Meaning |
| --- | --- | --- |
| `id` | `string \| null` | The changed selection, or null when several changed at once, for example with `single`. |

### Masks

| Function | Result |
| --- | --- |
| `createRowMask(rows, rowCount)` | One bit per row |
| `countRowMask(mask)` | How many rows are marked |
| `rowMaskToIndices(mask)` | Their row numbers |
| `selectRowMask(mask, rowCount)` | The rows as an option for `plot.update` of any chart |
| `getSelectedRowMask(event, rowCount)` | The rows of a `selectionchange` event of any chart |

---

## Gestures

All gesture names, actions, settings and defaults.

How to use them is described in [Gestures](https://m-charts.matthiaslettl.com/docs/guides/gestures.md). What this page says
about scatter plots also holds for lines.

### Names

| Kind | Names |
| --- | --- |
| Drag | `drag` (left button), `middle-drag`, `right-drag`, `touch-drag`, `touch-hold-drag` |
| Press | `click`, `double-click`, `middle-click`, `right-click`, `touch-tap`, `touch-double-tap` |
| Two fingers | `touch-pinch` |
| Pointer | `move`, `wheel` |
| Keyboard | `key:` and the value of [`KeyboardEvent.key`](https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/key) in lower case, `key:space` for the space bar |

A click is a press that moves at most 3 pixels. When both a click and the drag of
that button do something, the drag is cancelled as soon as the press turns out to be
a click. A double click reports its two clicks as well. A double tap reports the
first tap.

`rectangleBrushGestures`, `axisBrushGestures`, `referenceLineGestures` and the
navigator come before `gestures`. A brush for the plain left button also belongs to
`touch-drag`, unless you set `touch-drag`.

### Actions

Pass the name. Actions with settings also take an object, such as
`{ action: 'zoom', axisMode: 'x' }`. `'event'` only reports the gesture, and `false`
turns it off.

| Gesture | Scatter, lines and histogram | Parallel coordinates |
| --- | --- | --- |
| Drag | `zoom`, `pan`, `select`, `measure`, `brush` | `zoom`, `pan`, `select`, `brush` |
| Press | `inspect`, `undo`, `clear`, and `marker` in scatter plots and lines | `inspect`, `undo`, `clear` |
| `wheel` | `adjust`, `zoom`, `pan` | `adjust`, `zoom`, `pan` |
| `touch-pinch` | `zoom`, `pan` | `zoom`, `pan` |
| `move` | `inspect` | `inspect` |
| Key | `undo`, `clear`, `lasso` while held | `undo`, `clear`, `increase`, `decrease`, `reset` |

- `zoom` with a drag takes `axisMode: 'auto' | 'x' | 'y' | 'xy'`. `auto`, the default,
  follows the direction of the drag. `zoom` and `pan` elsewhere take `'x' | 'y' | 'xy'`.
  In parallel coordinates both change the nearest axis.
- `zoom` with a pinch also pans. `pan` keeps the scale.
- `select` takes `kind: 'replace' | 'append'` and, in scatter plots and histograms,
  `shape: 'auto' | 'rectangle' | 'lasso'`. `auto` uses a lasso with `mode: 'lasso'` or
  while the `lasso` key is held.
- `brush` only reports the range with the brush events.
- `adjust` requests another point size, line width, bin size or line opacity.
- `undo` emits `viewportundorequest` in scatter plots, lines and histograms, where your
  app keeps the history. Parallel coordinates undo the last axis range.
- `inspect` with a click or tap keeps the details until the next gesture that does
  something. Listen to `hoverchange`, in parallel coordinates to `inspectionchange`.

### Defaults

| Gesture | Scatter, lines and histogram | Parallel coordinates |
| --- | --- | --- |
| `drag` | `zoom` | `zoom` |
| `shift+drag` | off | as `drag` |
| `alt+shift+drag` | `zoom` of both axes | as `drag` |
| `right-drag` | `select` | `select` |
| `ctrl+right-drag` | `select`, `kind: 'append'` | `select`, `kind: 'append'` |
| `shift+right-drag` | `measure` | as `right-drag` |
| `middle-drag`, `middle-click` | `pan`, `undo` (off with `Shift`) | `pan`, `undo` |
| `double-click` | `marker` in scatter plots and lines | off |
| `shift+move` | `inspect` | `inspect` |
| `wheel` | `adjust` | off |
| `ctrl+wheel`, `shift+wheel`, `alt+wheel` | `zoom` of both axes, y, x | off |
| `key:q` | `undo` | off |
| `key:escape` | `clear` | `clear` |
| `key:space` | `lasso` | off |
| `key:.` `key:+` / `key:,` `key:-` / `key:0` | off | `increase` / `decrease` / `reset` |
| `touch-drag` | `zoom` | `zoom` |
| `touch-pinch` | `zoom` | `zoom` |
| `touch-tap` | `inspect` | `inspect` |
| `touch-hold-drag` | `select` | `select` |
| `touch-double-tap` | `undo` | `undo` |

`click`, `right-click` and everything else are off.

### Maps

A map has one scale for both directions, so `zoom` takes no `axisMode`. It starts with
the defaults of a scatter plot, except for these:

| Gesture | `preset: 'charts'`, the default | `preset: 'maps'` |
| --- | --- | --- |
| `drag` | `zoom` | `pan` |
| `shift+drag` | off | `zoom` |
| `alt+shift+drag` | `zoom` | off |
| `ctrl+drag` | `rotate` | `rotate` |
| `middle-drag` | `pan` | `rotate` |
| `wheel` | `adjust` | `zoom` |
| `ctrl+wheel`, `shift+wheel`, `alt+wheel` | `zoom` | `adjust` |
| `move`, `shift+move` | off, `inspect` | `inspect` |
| `double-click`, `shift+double-click` | `marker` | `zoom`, `marker` |
| `touch-drag`, `touch-double-tap` | `zoom`, `undo` | `pan`, `zoom` |
| `key:n` | `north` | `north` |

- `rotate` with a drag turns the map sideways and tilts it up and down. As a pinch it
  turns with the fingers, and tilts when both move up or down.
- `zoom` with a press doubles the scale there.
- `north` turns the map back and lays it flat.

`MAP_GESTURES` holds both presets.

### Tables

| Gesture | Actions in the rows |
| --- | --- |
| Drag | `zoom`, `isolate`, `select`, `select-cells`, `scroll`, `brush` |
| Press | `select`, `select-cells`, `focus`, `inspect`, `undo`, `clear` |
| `wheel` | `scroll`, `zoom` |
| `touch-pinch` | `zoom` |
| `move` | `inspect` |
| Key | `move`, `select`, `toggle`, `select-all`, `copy`, `undo`, `clear`, and `sort`, `resize`, `reorder` with the focus in the header |

- `zoom` with a drag fills the height with these rows, and the others stay above and below.
  With a wheel or a pinch it changes the height of the rows.
- `isolate` shows only these rows until the zoom is undone.
- `select` takes the pressed row or, for a key, the focused row. `kind` can be
  `'replace'` (default), `'append'` or `'toggle'` for a single row. With `range: true`,
  both gestures select from the same row anchor through the target row. A range
  replaces the selection unless you set `kind: 'append'`. A key requires focus in the body.
- `focus` moves the focus and keeps the selections. `select-cells` marks a cell or
  a block. It takes `kind: 'replace' | 'append'`. A press with `range: true` adjusts the active block.
  After moving only the focus it starts a new range there and applies `kind`.
- `scroll` with a wheel takes `axis: 'x' | 'y'`.
- `move` takes `to`, such as `'down'` or `'last-row'`, and `extend: true` to select on the
  way. The default is `target: 'rows'`. With `target: 'cells'` you adjust the active block.
  If you moved the focus on its own, the new block starts there and replaces the selection.
- `headerGestures` changes the header, where a press can `sort` and a drag can `reorder` or
  `scroll`. `checkboxGestures` changes the boxes before the rows.
- In the event `gesture`, `plotId` is the id of the column. `getCellAtPoint(point)` returns
  the cell.

The [table guide](https://m-charts.matthiaslettl.com/docs/guides/tables.md#gestures) lists the defaults of both presets.
`TABLE_GESTURES`, `TABLE_HEADER_GESTURES` and `TABLE_CHECKBOX_GESTURES` hold them.
Pass `gestures: TABLE_CELL_GESTURES` to add [cell selection](https://m-charts.matthiaslettl.com/docs/guides/tables.md#select-and-copy) to either preset.

### The event

A gesture set to `'event'` emits `gesture` with this payload. Drags report `start`,
`preview`, then `commit` or `cancel`. A pinch has no `cancel`: it keeps what the fingers
did. All others report `commit`.

| Name | Type | Meaning |
| --- | --- | --- |
| `gesture` (required) | `string` | Name without modifiers, for example `'touch-tap'` or `'key:f'`. |
| `modifiers` (required) | `InputModifiers` | Modifier keys held during the gesture. |
| `originalEvent` (required) | `Event` | For example to call `preventDefault()`. |
| `phase` (required) | `'preview' \| 'commit' \| 'cancel' \| 'start'` | Start, movement, end or cancellation of a drag. |
| `plotId` (required) | `string \| null` | The subplot or axis where the gesture began. Null outside of them and for keys. |
| `delta` | `{ mode: number; x: number; y: number }` | Wheel movement, as in `WheelEvent`. |
| `point` | `GesturePoint` | Position in the plot, between the fingers for a pinch. Missing for keys. |
| `scale` | `number` | Distance between two fingers, relative to the start of the pinch. |
| `startPoint` | `GesturePoint` | Where a drag or pinch began. |

---

## Live data

Sources, options and the controller of charts that grow.

How to use it is described in [Live data](https://m-charts.matthiaslettl.com/docs/guides/streaming.md).

### Options

The functions with `Streaming` in their name take the options of the normal chart. Left out is what
the source brings: `columns`, `spec`, `dataDomain`, `buffers` of parallel coordinates and `aggregation` of
histograms. In addition:

| Name | Type | Meaning |
| --- | --- | --- |
| `dataSource` (required) | `LineStreamSource` | The rows and what to draw. |
| `viewportPolicy` | `'expand' \| 'preserve'` | Whether the view grows with the data. By default it does, unless you set a `viewport`. |
| `pauseViewportFollowingOnInteraction` | `boolean` | Default true: following stops when someone zooms or pans. False leaves it to your application. |
| `onStreamProgress` | `(progress: XyStreamProgress) => void` | Called after every batch. |
| `signal` | `AbortSignal` | Cancels pending creation. Streaming plots continue to observe it while loading. Stops loading when it is aborted. |

`clientView` has no `view` here, since the stream makes it from its rows:

| Chart | Fields of `clientView` |
| --- | --- |
| Scatter, lines, map | `state`, `xField`, `yFieldByKey`, `onListenerError` |
| Histogram | `state`, `fieldByParameter`, `onListenerError` |
| Parallel coordinates | `state`, `fieldByAxis`, `onListenerError` |
| Table | `state`, `fieldByKey`, `onListenerError` |

### The source

Scatter plots and lines:

| Name | Type | Meaning |
| --- | --- | --- |
| `spec` (required) | `LinePlotSpec` | What to draw, as for a chart without a stream. |
| `batches` (required) | `AsyncIterable<LineStreamBatch>` | Where the rows come from, for example an async generator. |
| `expectedCount` | `number` | Allocation hint only; streams may exceed it and grow geometrically. |
| `initialCapacity` | `number` | Number of rows to reserve memory for at the start. |
| `domain` | `XyDataDomain` | Prepared full-stream domain. Supplying it keeps the viewport stable. |
| `idAt` | `(sourceIndex: number) => string` | Optional lazy global ID resolver, avoiding materialized ID strings. |

The others differ in what they know in advance:

| Chart | Fields |
| --- | --- |
| Map | As above. `domain` is an area with `x` and `y`, each with `min` and `max`. |
| Histogram | `batches`, `spec`, `expectedCount`, `idAt`, `initialCapacity` |
| Parallel coordinates | `batches`, `domainsByAxis`, `expectedCount`, `idAt`, `initialCapacity`, `missingValueCountByAxis` |
| Table | `batches`, `spec`, `expectedCount`, `initialCapacity` |

### The controller

`plot.streaming` controls loading and the visible range:

| Name | Type | Meaning |
| --- | --- | --- |
| `done` (required) | `Promise<void>` | Resolves with the last batch. Rejects when the source fails or loading is stopped. |
| `abort` (required) | `(reason?: unknown) => void` | Stops loading and keeps the rows so far. |
| `getColumns` (required) | `() => LineColumns` | All rows so far. |
| `getProgress` (required) | `() => XyStreamProgress` | Number of rows so far, the expected number, and whether loading is complete. |
| `getBounds` (required) | `() => XyDataDomain` | The full range of the data so far. Scatter plots, lines and histograms add some room at the edges. |
| `getViewportFollowing` (required) | `() => boolean` | Whether the visible range follows new rows. |
| `fitViewport` (required) | `() => void` | Fits once and pauses following. |
| `setViewportFollowing` (required) | `(following: boolean) => void` | Enabling immediately fits the latest bounds, then follows future growth. |
| `on` (required) | `<K extends "boundschange" \| "followingchange">(type: K, handler: EventHandler<StreamingViewportEvents<XyDataDomain>[K]>) => Unsubscribe` | Listens to an event. Returns a function that stops listening. |
| `view` | `ClientDataView` | The view of `clientView`. New rows come without a `change` event, and a row mask hides them. |

For parallel coordinates, `getBuffers()` replaces `getColumns()`.

| Event of `plot.streaming` | Payload |
| --- | --- |
| `boundschange` | `bounds`, as from `getBounds()` |
| `followingchange` | `following`, and `reason`: `'interaction'` or `'command'` |

Automatic changes of the visible range emit the normal `viewportchange` with `reason: 'stream'`,
or `axisviewportchange` in parallel coordinates.

`viewportPolicy` starts as `'preserve'` for tables, for maps with a `basemap`, and when you pass a
`viewport`, or `axisViewports` for parallel coordinates. Otherwise it is `'expand'`.

### Helpers

| Function | Result |
| --- | --- |
| `readColumnBatches(body, { columns, rowsPerBlock, signal })` | Batches of columns from a [binary response](https://m-charts.matthiaslettl.com/docs/guides/streaming.md#from-your-server) |
| `createScatterJsonRecordBatchSource(stream, { schema })` | Batches of rows from `{ "records": [ … ] }` |
| `createScatterStreamSourceFromRecordBatches(batches)` | A source for `createScatterStreamingPlot` |

---

## Fixed renderers

Imports that always use WebGPU or always WebGL2, without waiting for the choice.

The functions on the other pages choose between WebGPU and WebGL2 and are asynchronous. The
functions here belong to one renderer and return the chart at once. You need them only in
special cases: for code from before version 0.2, or to reach details of a renderer.
Otherwise pass [`renderer`](https://m-charts.matthiaslettl.com/docs/explanation/renderers.md#choose-yourself).

```ts
import { MScatter, MScatterWebgpu } from '@matthiaslettl/m-charts';

const webgl2 = MScatter.createScatterPlot(host, options); // not asynchronous
const webgpu = MScatterWebgpu.createScatterPlot(host, options);
await webgpu.ready; // rejects if WebGPU does not start
console.log(webgpu.getWebgpuDiagnostics());
```

| Namespace | Same as import path |
| --- | --- |
| `MScatter`, `MScatterWebgpu` | `/m-scatter`, `/m-scatter-webgpu` |
| `MLine`, `MLineWebgpu` | `/m-line`, `/m-line-webgpu` |
| `MMap`, `MMapWebgpu` | `/m-map`, `/m-map-webgpu` |
| `MHistogram`, `MHistogramWebgpu` | `/m-histogram`, `/m-histogram-webgpu` |
| `MParallel`, `MParallelWebgpu` | `/m-parallel`, `/m-parallel-webgpu` |
| `MTable` | `/m-table` |
| `PlotEngine`, `PlotEngineWebgpu` | `/plot-engine`, `/plot-engine-webgpu` |

The paths follow `@matthiaslettl/m-charts`, as in `@matthiaslettl/m-charts/m-scatter`. Options,
commands, events and gestures are those of the normal charts.

### What is different

- **Nothing falls back.** Listen to `renderstatechange` and `contextlost`, or wait for `ready`
  with WebGPU.
- **Histograms with WebGL2** apply a bar width to all subplots of a parameter, unless you set
  `aggregationBackend`.
- **WebGPU** has more: `interactive` resolves with the first image, `ready` with the complete
  one, `getWebgpuDiagnostics()` shows times and memory, and `waitForGpuIdle()` waits for all
  work so far.
- **Parallel coordinates with WebGL2** draw every line faster if you create the buffers with
  `includeWebglSegmentBuffers: true`.
