---
title: Live data
description: Show a chart after the first rows, add more while they arrive, and follow the newest ones.
---

Each chart has a second function for data that arrives in pieces, such as
`createScatterStreamingPlot` and `createLineStreamingPlot`. It shows the first batch
and then only uploads what is new.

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

- **Collect values.** A batch every 100 to 500 milliseconds is better than one per row.
- **Keep the types.** Every batch needs the same columns with the same kinds of arrays.
- **`expectedCount`** is optional and saves memory copies. Scatter plots, lines, maps and
  tables may receive more. Histograms and parallel coordinates check the number at the end.
- **`idAt`** makes the ids of scatter plots, lines and maps from the row number:
  `idAt: (row) => String(row)`. This saves memory. Every batch still needs a list with one entry
  per row, which may be empty: `ids: new Array(count).fill('')`.
- **Pass a signal to your source.** A function that waits for the next message cannot be stopped
  from outside. Without the signal, the socket above would stay open after `dispose()`.

| Chart | Special |
| --- | --- |
| Scatter, lines | `domain` sets the full range in advance, if you know it. |
| Map | Over a basemap the view stays where it is, unless you set `viewportPolicy: 'expand'`. `domain` holds the area as `{ x, y }`, each with `min` and `max`. |
| Histogram | Takes raw rows, not bars. |
| Parallel coordinates | Needs `domainsByAxis` with the range of each axis from the start. `getBuffers()` returns the rows, and `axisviewportchange` reports the visible range. |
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
all rows, and `boundschange` reports when it grows.

If you pass a `viewport` at the start, the view stays there. `viewportPolicy: 'expand'`
lets it follow anyway, and `'preserve'` never does. With
`pauseViewportFollowingOnInteraction: false`, gestures no longer pause.

When you store the visible range, skip the automatic changes. `viewportchange` marks them
with `reason: 'stream'`.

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
rules at any time, and only that goes through all rows. A new batch only costs what it brings, except for
differences between rows, which follow the order of all of them.

## Link the charts afterwards

A live chart cannot be [linked](/guides/linked-plots/) to others. When loading is done,
`plot.streaming.getColumns()` returns all rows, or `getBuffers()` for parallel coordinates. Create
normal charts with them.
