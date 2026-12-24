---
title: Live data
description: Sources, options and the controller of charts that grow.
---

How to use it is described in [Live data](/guides/streaming/).

## Options

The functions with `Streaming` in their name take the options of the normal chart. Left out is what
the source brings: `columns`, `spec`, `dataDomain`, `buffers` of parallel coordinates, `aggregation` of
histograms, and `clientView`. In addition:

::api{name="LineStreamingPlotOptions" only="dataSource,viewportPolicy,pauseViewportFollowingOnInteraction,onStreamProgress,signal"}

## The source

Scatter plots and lines:

::api{name="LineStreamSource"}

The others differ in what they know in advance:

| Chart | Fields |
| --- | --- |
| Map | As above. `domain` is an area with `x` and `y`, each with `min` and `max`. |
| Histogram | `batches`, `spec`, `expectedCount`, `initialCapacity` |
| Parallel coordinates | `batches`, `domainsByAxis`, `expectedCount`, `initialCapacity`, `missingValueCountByAxis` |
| Table | `batches`, `spec`, `expectedCount`, `initialCapacity` |

## The controller

`plot.streaming` controls loading and the visible range:

::api{name="LineStreamingController"}

For parallel coordinates, `getBuffers()` replaces `getColumns()`.

| Event of `plot.streaming` | Payload |
| --- | --- |
| `boundschange` | `bounds`, the full range of the data so far |
| `followingchange` | `following`, and `reason`: `'interaction'` or `'command'` |

Automatic changes of the visible range emit the normal `viewportchange` with `reason: 'stream'`,
or `axisviewportchange` in parallel coordinates.

`viewportPolicy` starts as `'preserve'` for tables, for maps with a `basemap`, and when you pass a
`viewport`, or `axisViewports` for parallel coordinates. Otherwise it is `'expand'`.

## Helpers

| Function | Result |
| --- | --- |
| `createScatterJsonRecordBatchSource(stream, { schema })` | Batches of rows from `{ "records": [ … ] }` |
| `createScatterStreamSourceFromRecordBatches(batches)` | A source for `createScatterStreamingPlot` |
