---
title: Load data
description: Turn JSON, CSV, Parquet or a database result into the columns that a chart reads.
---

The charts load nothing themselves. They read typed arrays, one per column, and any
format can become that. This page shows the usual ways.

## From a list of objects

This works for up to about a million rows. Fill the arrays in one loop:

```ts objects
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

## From Parquet, Arrow or DuckDB

These formats already store columns, so little work is left. This is how a query in
[DuckDB-Wasm](https://duckdb.org/docs/stable/clients/wasm/overview) becomes a chart:

```js duckdb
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

## From CSV

Use a parser that you like, in a [web worker](#large-files) for large files. Then fill the
arrays as above. The [explorer of the demo](https://m-charts.matthiaslettl.com/explorer)
opens CSV and Parquet files, and
[its source](https://github.com/MatthiasLettl/m-charts/blob/main/apps/demo/src/data/readTableFile.ts)
shows how to detect dates, categories and decimal commas.

## Which array for which value

| Value | Array |
| --- | --- |
| Measurements | `Float32Array`. It has about seven digits, which is more than a screen shows. |
| Times in milliseconds, coordinates | `Float64Array`. `Float32Array` would round times to minutes. |
| Categories, up to 256 | `Uint8Array` with codes, and the names separately. |
| Yes or no | `Uint8Array` with 0 and 1. |
| Missing | `NaN` in the float arrays. |

How to name categories and times on an axis is described under
[Categories and dates](/guides/axes-and-overlays/#categories-and-dates).

## Large files

- **Parse in a [worker](https://developer.mozilla.org/en-US/docs/Web/API/Worker)** and send the arrays
  as [transferable objects](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects),
  which copies nothing:
  `postMessage(columns, [columns.x.buffer, columns.y.fare.buffer])`.
- **Send columns, not JSON.** Ten million rows with two `Float32` columns are 80 MB as
  binary data, and several times that as JSON.
- **Show the first rows early.** With [live data](/guides/streaming/), the chart starts with
  the first batch.
- **Keep the ids short.** Strings use more memory than all numbers of a row. If a row
  number is enough, create the ids when you need them, see
  [Speed](/guides/speed/#memory).

## From a server, only what is needed

A chart takes tens of millions of rows, and a database may have more. Then load the aggregate or
the range that people look at. `viewportchange` with `phase: 'commit'` tells you the
visible range, and the `filters` in `selectionchange` describe a selection as conditions
for your query:

```ts server
let latest = 0;
plot.on('viewportchange', async ({ viewport, phase }) => {
  if (phase !== 'commit') return;
  const request = latest += 1;
  const next = await loadRange(viewport.x.min, viewport.x.max);
  // A slow answer must not replace a newer one.
  if (request === latest) plot.update({ columns: next });
});
```
