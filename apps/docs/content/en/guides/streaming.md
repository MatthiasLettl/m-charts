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

async function* receive() {
  const socket = new WebSocket('wss://example.com/measurements');
  socket.binaryType = 'arraybuffer';
  const waiting: ArrayBuffer[] = [];
  let wake = () => {};
  let isOpen = true;
  socket.onmessage = ({ data }) => { waiting.push(data); wake(); };
  socket.onclose = () => { isOpen = false; wake(); };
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

const plot = await createScatterStreamingPlot(host, {
  dataSource: { batches: receive(), spec: { xLabel: 'Row', plots: [{ id: 'value', label: 'Value', yKey: 'value' }] } },
  mode: 'zoom', axisMode: 'xy',
});
plot.use(createDefaultScatterBindings());
```

- **Collect values.** A batch every 100 to 500 milliseconds is better than one per row.
- **Keep the types.** Every batch needs the same columns with the same kinds of arrays.
- **`expectedCount`** is optional and saves memory copies. Scatter plots, lines, maps and
  tables may receive more. Histograms and parallel coordinates check the number at the end.
- **`idAt`** replaces the list of ids: `idAt: (row) => String(row)`. Pass `ids: []` then.

| Chart | Special |
| --- | --- |
| Scatter, lines | `domain` sets the full range in advance, if you know it. |
| Map | Has no `domain`. The view follows the rows. |
| Histogram | Takes raw rows, not bars. |
| Parallel coordinates | Needs `domainsByAxis` with the range of each axis from the start. |
| Table | Shows the newest rows when following. |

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
plot.streaming.abort(); // stops loading and keeps what is there
plot.dispose(); // stops loading and removes the chart
```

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

## What does not work while rows arrive

A live chart takes no [client data view](/guides/filter-and-style/) and no link to other
charts. When loading is done, `plot.streaming.getColumns()` returns all rows. Create a
normal chart with them if you need filters.
