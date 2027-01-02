---
title: Live data
description: Show a chart after the first rows, add more while they arrive, and follow the newest ones.
---

Each chart has a second function for data that arrives in pieces, such as
`createScatterStreamingPlot` and `createLineStreamingPlot`. It shows the first batch
and then only uploads what is new. It keeps all rows, without a maximum number, and can
show the newest ones in a [moving time window](#show-a-moving-time-window).

::example{name="live" height="480"}

## Send batches

A batch is a set of columns, as for a normal chart. Any
[async iterable](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Iteration_protocols)
can deliver them:

```ts send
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

## Follow new rows

The view grows with the data until someone zooms or pans. Then it stays, and the rows
keep arriving. A button continues:

```ts follow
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

### Show a moving time window

For the last minute of a signal, keep adding rows and move the view. Start with
`viewportPolicy: 'preserve'`, so that only your code moves it:

```ts window
plot.streaming.on('boundschange', () => {
  const { x } = plot.streaming.getColumns();
  const now = x[x.length - 1]!;
  const { viewport } = plot.commands.getStateSnapshot();
  plot.commands.setViewport({ ...viewport, x: { min: now - 60_000, max: now } });
});
```

Take the end of the window from the last row and not from `bounds`. The room at the edges of `bounds` is a share of the whole
range, so that after a while it would be longer than your window. The code is for rows in the order of their time, all with a time in milliseconds, without a
[client data view](/guides/filter-and-style/) that calculates X. Otherwise keep the latest time yourself.
Leave out `domain`, because `boundschange` does not come with it.

That only uploads the new rows. `plot.update({ columns })` with the rows of each window uploads
all of them every time. When such updates come faster than the chart can draw them, it finishes the picture
that it has begun and goes on with the newest rows. The ones in between never appear.
With WebGL2, a scatter plot only does this for arrays in plain objects. With getters, classes or a
[client data view](/guides/filter-and-style/) that styles rows by rule, it can stand still until the updates pause.

Older rows stay in memory, on the graphics card too, until you remove the chart. If a page runs for days, create the chart
again from time to time with the rows that you still need.

## End and stop

```ts end
plot.streaming.done.then(
  () => console.log(`${plot.streaming.getProgress().loadedCount} rows`),
  (error) => console.log('The connection broke or was stopped', error),
);
loading.abort(); // closes the connection and keeps the rows so far
plot.dispose(); // removes the chart
```

`plot.streaming.abort()` stops loading as well, but cannot wake a source that is waiting.

`done` also rejects when your iterable throws. The rows so far stay visible.

## From your server

The fastest way is binary: the numbers of the columns, without JSON. `readColumnBatches` reads them while
they arrive:

```ts server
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

## From JSON

For a long JSON response of the form `{ "records": [ … ] }`, the library reads the rows
while they arrive. It needs a schema that names the columns:

```ts json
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

## Filter, compute and style live rows

A live chart makes its own [client data view](/guides/filter-and-style/) if you pass `clientView`. New
rows go through the same filters, formulas and styles as the ones before them:

```ts view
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

## Link live charts

Create a [link](/guides/linked-plots/) without `rowCount`, and it follows the streams of its charts. Each of them needs a
`clientView`, which may be empty:

```ts link
const link = createPlotLink();
link.connect('points', scatter);
link.connect('histogram', histogram);
```

Row `i` must be the same record in every stream. New rows wait for the slowest stream, so that all charts
show the same ones. While someone drags a selection, they come once per second at most. A brush on a parallel
axis and selected histogram bars also select among the new rows. Any other selection keeps the rows it had.

When loading is done, `plot.streaming.getColumns()` returns all rows, or `getBuffers()` for parallel
coordinates. On a page that [uses all processor cores](/guides/speed/#use-all-processor-cores), columns of 32 MB
and more are in shared memory, which a `Blob` does not take. Copy them with `slice()` for a download.
