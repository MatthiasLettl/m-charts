---
title: Histograms and bars
description: Count millions of values into bars, select bars to get their rows, or show bars that you counted yourself.
---

`createHistogramPlot` counts your rows into bars. It counts again whenever someone
zooms or changes the bar width, so the bars always fit the visible range.

::example{name="histogram"}

## Data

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

```ts update
plot.update({
  columns: { ...columns, valuesByParameter: { ...columns.valuesByParameter, duration: newDurations } },
});
```

## Bar width

By default the wheel asks for another width, and your app decides:

```ts width
plot.on('binsizeadjustrequest', ({ binSize, delta }) => {
  if (binSize?.mode !== 'continuous') return;
  const width = Math.min(100, Math.max(1, binSize.binSize * (delta > 0 ? 1.25 : 0.8)));
  plot.commands.setBinSizes({ binSizes: [{ ...binSize, binSize: width }] });
});
```

The zoom stays, and only the axis with the counts adapts. To use one width for all
subplots of a parameter, pass `subplotId: ''`. A width for a certain subplot wins over it.

## Selection

Drag with the right button to select bars. A straight drag along the axis takes the bars it
crosses. The event contains the bars and, once they are looked up, the rows in them:

```ts selection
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

## Colors within the bars

`columns.color` splits each bar by the color of its rows. For colors by rule, use a
[client data view](/guides/filter-and-style/):

```ts colors
view.addStyle({
  id: 'by-server', channels: { color: { op: 'hashedColor', field: 'server' } },
});
```

## Bars that you counted yourself

If your database has already counted, pass the bars. The chart then skips the counting:

```ts bars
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

## Hover

```ts hover
plot.on('hoverchange', (hover) => {
  tooltip.textContent = hover ? `${hover.bin.count} rows` : '';
});
```

After new data or a filter, the chart clears the hover without an event, because the
same bar may mean other rows. Read `plot.commands.getStateSnapshot().hover` if you
keep a tooltip open.

## What to expect with many rows

- All rows count, always. From about 4 million rows on, the first image shows bars estimated from a
  sample, and the exact ones take their place a moment later. Whatever reads the counts, such as
  `commands.getRenderSnapshot()`, gets the exact ones at once.
- The numbers behind a bar, such as `sourceIndices` or the counts per color, are only worked out when
  you read them. Reading `sourceIndices` of a selection with millions of rows writes a list of that length.
- Counting is fastest with typed arrays, and in shared memory on
  [all processor cores](/guides/speed/#use-all-processor-cores). With WebGPU, the graphics card counts
  as well. [Who counts](/explanation/renderers/#who-counts) has the details.
