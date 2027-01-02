# Changelog

This changelog documents the standalone `m-charts` repository, beginning with
its initial migration. Entries are ordered newest first, and released entries
should remain unchanged.

## Unreleased

- Streamed lines in a moving window could lack the newest rows at their end, with WebGPU and
  WebGL2. On slow computers, most of the window could stay empty while the stream ran. The
  picture of a chart now waits for the new rows, up to about 30 ms, as long as the scale of the
  view stays the same.
- The guide for a [moving time window](https://m-charts.matthiaslettl.com/docs/guides/streaming/#show-a-moving-time-window)
  took the end of the window from `bounds`. These have room at the edges that grows with all
  rows, so that the window left the data behind in long streams. It now takes the last row. If you
  copied this code, change it.

## 1.8.4

- With WebGL2, scatter plots, heatmaps and bubbles could also stand still while
  `update({ columns })` brought rows faster than they could be drawn. As with WebGPU since
  1.8.3, the chart now finishes each picture that it has begun and then goes on with the newest
  rows. This is for plain objects with arrays. Columns from getters or classes, and client
  data views that style rows by rule, still replace the rows at once, as before. The pointer
  finds the cells of a heatmap also before the picture of up to 2 million new rows.
- Parallel coordinates with WebGL2 draw and report the rows that
  `update({ buffers, selectedSourceIndices })` selects. Before, the selection was lost.
- An array of `selectedSourceIndices` that an application fills again while a chart still
  looks for its rows could stop the page. That no longer happens.
- Scatter plots, heatmaps and bubbles that copied refilled arrays for a picture free the copies
  once the last picture is there.

## 1.8.3

- With WebGPU, scatter plots, heatmaps and bubbles stood still while `update({ columns })`
  brought rows faster than they could be drawn. Parallel coordinates were empty while
  `update({ buffers })` did. The last picture now stays until the next one is ready. The chart
  finishes each picture that it has begun and then goes on with the newest rows.
- Parallel coordinates with WebGPU report the rows that `update({ buffers, selectedSourceIndices })`
  selects. Before, they drew them, but reported none. Buffers without a selection no longer
  show the selected rows of the buffers before.
- With WebGPU and WebGL2, preselected rows that came with the buffers of parallel coordinates
  change together with them.
- The guides explain how to show a
  [moving time window](https://m-charts.matthiaslettl.com/docs/guides/streaming/#show-a-moving-time-window)
  without replacing all rows.

## 1.8.2

- A small globe, such as on a phone, grew when it was dragged towards a pole, and
  stayed large. It now keeps its size. For that, `minZoom` applies at the equator
  and falls towards the poles, like in MapLibre.
- A drag turns a small globe evenly, like MapLibre, and stops at the poles. Before, it
  could turn around at once, above all near a pole.

**Demo**

- The globe of the lab keeps its size with the arrow keys and on its way back, too.
- The footer of the start page uses the full width of a phone.

## 1.8.1

Only the package README changes. The library is the same as in 1.8.0.

- Describe the new preview picture for screen readers.
- Name the sources of its map: VersaTiles, OpenStreetMap contributors and ESA
  WorldCover.

## 1.8.0

Tables can [select and copy blocks of cells](https://m-charts.matthiaslettl.com/docs/guides/tables/#select-and-copy)
without changing the selected rows or linked charts. Both gesture presets keep
their defaults.

- Add `TABLE_CELL_GESTURES` to either preset. Drag to select a block, hold Ctrl
  or ⌘ while dragging to add another, and use Shift with the arrow keys to resize
  the active block.
- Use `selectCells` and `clearCellSelection` to change the blocks.
  `cellselectionchange` reports them and `selectedCellRanges` restores them.
- Move keyboard focus with `setFocusedCell` without changing either selection.
  Focus follows the same row through a sort and clears when a filter hides it.
- When both cells and rows are selected, `copySelection` and `getSelectionText`
  use the last selection you made in the table. Pass `target: 'cells'` or
  `target: 'rows'` to choose explicitly.
  The tab-separated text follows the table order. Overlapping cells appear once.
  Unselected cells within the copied rows and columns stay empty.
- Bind `{ action: 'select', range: true }` to a key to select a range of rows.
  The range starts at the same row as a Shift-click and ends at the focused row.

**Map demo**

- Open PMTiles from a local file or URL under **Your sources**. Local files stay
  in the browser. Try Zurich streets, aerial imagery and 3D terrain or choose
  worldwide examples. The world map remains the default.
- **Terrain** adds elevation colors and shading to street maps. Switch between
  2D and 3D next to the compass.
- Vector maps in the demo and the explorer no longer stay blank when the browser
  cannot fetch MapLibre's worker as a separate `.mjs` file.

## 1.7.0

Line and area charts can show [several Y axes](https://m-charts.matthiaslettl.com/docs/guides/lines/#several-y-axes)
in one subplot, so you can plot power in kW and wind speed in m/s together.
Existing single-axis charts and saved views work without changes.

- Declare `yAxes` and assign lines or series with `yAxisId`. Each axis has its own
  scale, ticks and title. You can place several axes on either side.
- Pan and zoom the scales together. The primary range stays in `viewport.yByPlot`.
  Set additional ranges in `viewport.yByAxis`. Hover values include the axis ID.
- Box and lasso selections pick points across all axes. Each row appears once in
  `selectionchange.sourceIndices` and can appear under several axes in `sourceIndicesByYAxis`.
- Fixed a missing fill in dense area charts after panning far to the left.
- When WebGL2 runs on the CPU, scatter and bubble charts now draw large images
  in smaller steps to keep dragging responsive.

## 1.6.0

Working with charts of many rows takes a fraction of the time, above all with filters, formulas, colors and shapes for
every row. Live data, linked charts and computers without a graphics card gain as much. On strong computers with WebGPU,
all charts but maps take up to a billion rows, if their columns are compact and in shared memory. Updating from 1.5.0
needs no code changes, since nothing was removed or renamed.

| 100 million rows, in seconds | 1.5.0 | 1.6.0 |
| --- | ---: | ---: |
| Start: scatter plot | 9.8 | 0.46 |
| Start: line chart | 5.9 | 0.14 |
| Start: histogram | 17 | 0.30 |
| Start: map with points | 19 | 0.91 |
| Start: three linked charts | 34 | 0.89 |
| Another filter: scatter plot, line chart, histogram | 6.9, 5.9, 10 | 0.05 to 0.07 |
| Another filter: map with points | 6.0 | 0.25 |
| End of a brush on linked charts | 4.1 | 0.15 |
| Sorting a table with 25 million rows, until you see it | 0.25 | 0.002 |

Measured on an Apple M4 Pro in Chromium with WebGPU, with columns in
[shared memory](https://m-charts.matthiaslettl.com/docs/guides/speed/#use-all-processor-cores). Every row has its own color,
size, shape, opacity and direction from rules with two formulas, and three filters apply. On an office laptop of 2016, whose
page has no shared memory, another filter of 5 million such rows takes 0.04 to 0.3 seconds in most charts, before 1.6 to 3.8.
All numbers are in the [benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md).

### Faster

- **Filters, formulas, colors, selections, sorting and counts** run in WebAssembly, which handles up to 16 values per
  instruction. If your columns are in shared memory, all processor cores take part from a million rows on. Without it,
  one core does the same work.
- **A change only costs what depends on it.** Another filter works out no colors again. While you drag one of several
  filters, the rows of the others are known. When you pass a new column to `updateFields`, only what follows from it is worked out.
  Filters on text compare each text once, however many rows have it.
- **Exact times** as texts or large integers are read once. After that, a formula or a comparison with them takes 0.5 ms per
  million rows instead of 150. Rows in the order of such times are sorted 10 times faster, also when some have no time.
  Differences between rows in the order of such times, or in groups by them, take 80 ms per million rows instead of about 2,000.
- **Colors, sizes and shapes by rules** take no memory per row in the page any more. The graphics card works them out, or the
  chart for the rows that it draws.
- **Scatter plots** with WebGPU draw 120 new pictures per second of 100 million points while you drag and zoom. Points that
  others cover are turned away in tiles, and the rows are drawn in a mixed order. The order follows an idea of
  [Schütz and others](https://arxiv.org/abs/2104.07526) (2021). Hovering needs no preparation.
- **A billion points** work with WebGPU, if they have a color by one value, and columns of one or two bytes in shared memory.
- **Large points** are only drawn where they show. No chart stops any more while you change their size, also in Firefox and
  Safari, which do not tell when the graphics card falls behind. A scatter plot measures that itself.
- **Heatmaps and bubbles** count on the graphics card or on all cores. With WebGPU, bubbles keep their size while you zoom in.
- **The density view** of a scatter plot with WebGL2 is counted by all cores as well, and keeps its counts while only the selection
  changes. Without a graphics card, a change of 5 million rows takes about 15 ms instead of 430.
- **Selections** list their rows only when you read `sourceIndices`, also if your `sourceIndex` just numbers the rows. To mark
  15 of 20 million points takes a few milliseconds instead of 50 to 160. Among a million rows with numbers of your own in
  `sourceIndex`, 100,000 selected ones are found in 7 ms instead of 110.
- **Histograms** count bars, colors and the selection in one pass. They need about 400 MB less memory with 100 million rows. On
  a page without threads, they still put the rows of a column in order, but only once more views of them follow.
- **Parallel coordinates** count colored lines for each pair of axes on all cores or on the graphics card, and keep the counts
  of earlier zooms and orders of the axes. Axes with times start 5 times
  faster, are ready for filters 100 times faster, and need a fifth of the memory.
- **Lines and maps** leave out what others cover before it reaches the graphics card, and work out styles only for what shows.
  Globes with millions of points keep moving, also in Firefox and Safari. All cores put the points of a map in order.
  At rest, a map shows every visible way and every direction, where 1.5.0 drew an even sample of more than 4 million rows of
  paths or 500,000 directions.
- **Rays on a map** find their ends in WebAssembly. 4 million of them appear in 0.1 seconds instead of 0.4, and the view that shows
  all rows is known several times faster.
- **Tables** show sorted and filtered rows at once, since they only look for the rows in view. The rest is sorted on all cores.
  Millions of different texts are sorted 20 times faster. A selection in a sorted table shows its
  marks without a list of all rows, which also takes less memory.
- **Routes, segments and rays that start at the same few places**, such as flights between airports, answer the pointer many times
  faster: 300,000 rays from one place in about 15 ms instead of 580.
- **Linked charts** follow a brush at any size.
- **Live data** is taken in up to ten times faster, in batches of any size. A new batch only costs what it brings, also with
  filters, formulas and styles, and for paths on a map: a batch of 1,000 rows on top of 4 million takes 0.5 ms.
- **Without a graphics card**, for example on remote desktops, charts draw in WebAssembly or with fewer, larger calls.
  A million rows stay usable there.

### Added

- **Filters, formulas and styles for live charts:** `clientView` in the functions with `Streaming` in their name, and
  `plot.streaming.view` to change them while rows arrive. Batches can bring more columns as `fields`.
- **Linked live charts:** `createPlotLink()` without `rowCount` follows the streams of its charts, and all charts show the same rows
  at any moment.
- **`readColumnBatches`** reads the columns of a binary response while it arrives.
- `idAt` for streams of histograms and parallel coordinates, as in the other charts.
- With a client view, `plot.update({ buffers: { ...buffers, axisOrder } })` moves the axes of parallel coordinates and keeps
  filters, colors and brushes.
- `getSelectedRowMask(event, rowCount)` reads a selection as a mask with one bit per row, and `plot.update(selectRowMask(mask, rowCount))`
  marks its rows in any chart. With millions of selected rows, both are much faster than lists.
- `link.hasSelection(id)` tells whether there is a selection, without a list of its rows.
- Scatter plots, lines and maps accept `Int8Array`, `Int16Array` and `Int32Array` columns. The type
  `FastScatterTypedNumericArray` includes them, so a function of yours that takes columns from the options of a chart may
  need this type as well. With WebGPU, columns of one or two bytes stay that small on the graphics card, also those of a
  client view.
- `buildHistogramRendererBuffers` takes a `devicePixelRatio`.
- New types: `ScatterStreamClientView`, `LineStreamClientView`, `MapStreamClientView`, `HistogramStreamClientView`,
  `ParallelStreamClientView`, `TableStreamClientView`, `ColumnBatch`, `ColumnBatchOptions`.

### Changed

- **Size.** The kernels, shaders and thread code make charts larger. Compressed, a scatter plot adds 267 KiB to your page instead of
  124, a line chart 173 instead of 71, a map 224 instead of 94, a table 140 instead of 40, a histogram 165 instead of 108, and parallel
  coordinates 187 instead of 128. All charts share about 80 KiB of it, and take 626 together instead of 422.
  There are still no dependencies apart from types.
- **Threads** start only if your columns are in shared memory, which needs a cross-origin isolated page. If such a page sets a
  content security policy, allow `blob:` in `worker-src`, or the charts stay on one core.
- With many rows, the first picture after a start, new data, a filter or a color can come from an even sample. The exact one
  replaces it a moment later.
- A client view remembers which rows a filter shows and what formulas and styles read. If you write other values into the arrays of its
  fields, pass all of them to `updateFields`, or it can show the rows of before. `updateFields({})` works everything out again. Inside the view, such an array of numbers then has another
  object for the same memory, and a list a copy. The selected bars of a histogram look for their rows when
  somebody asks, so they are the ones with the new values then.
- The selected bars of a histogram stay when a formula changes that the histogram does not use. Before, the selection was cleared.
- Colors by rules can differ by one of 256 steps in 0.1 to 3 % of the rows. Which rule colors a row stays exact.
- Means in the summaries of a scatter plot can differ in their last digits, since the sum is now exact until its end.
- `previewRowLimit` of linked plots has no limit by default, before 10 million rows. Setting it works as before.
- `selectedVisualUpdateDelayMs` of parallel coordinates is 0 by default instead of 100, so a new selection shows at once.
- `isOrdering` of a table is false sooner after a sort.
- A second `layoutchange` of a histogram can follow once all rows are counted, if its range comes from the data.
- `candidateCount` in hover events of scatter plots and maps can be smaller, since fewer rows are compared.
- With more than a million rows that are sorted by X and have their own colors, another order decides which point lies on top. Up to
  a million rows, the last row still does.
- With WebGPU, the smoothed edges of points look like with WebGL2, so they can differ slightly from 1.5.0.
- With more than a million bubbles, single rows and places with several rows follow the same rule for which of them stay at a pixel.
- With more than 4 million rows and no `dataDomain`, the overview below a scatter plot can appear shortly after the chart.
- With WebGPU, a scatter plot reports the state `error` when new rows or styles do not fit on the graphics card, and `ready` again
  with the next ones that do.
- When the graphics card fails three times in a row before a chart with WebGPU has its picture, the chart reports the state `error`
  and stops. After a picture, it starts again as before.
- Until the rows of a large table in no order are sorted, a line chart shows an even sample of them. `coarse` in the details of
  `onMetrics` says so.
  A pointer gets its answer once they are in order. `hoverAtPoint` and other commands answer at once.
- Where parts of the same dashed or translucent line overlap, the part further left always lies in front. Before, this depended on what else
  the chart shows.
- While you change filters or color rules of a large histogram, its bars are estimates until the exact counts arrive. Bars that a
  change does not touch keep their exact counts, and events and snapshots only have those.
- The first picture of a map with paths has the ways in front, and the rest follows. `coarse` in the details of `onMetrics` is
  false once all of them are there. Selected paths always show completely, where more than 250,000 selected rows could be a
  sample before.
- `onStreamProgress` can report several batches before a picture shows them. A histogram shows an estimate until many new rows are
  counted, and a map a sample while many rows rush in. New points, paths and directions of a map lie on top until the stream
  pauses for a few seconds.
- On cross-origin isolated pages, columns of 32 MB and more that `getColumns()` of a stream returns are in shared memory, and so
  can be the results of `evaluate()` of a view from 1,048,576 rows on. Copy them with `slice()` before you put them into a `Blob` or
  transfer them to a worker.
- From 32,768 rows on, `renderColumns` of a view has values of formulas for hidden rows as well.
- `getAggregationDiagnostics` of parallel coordinates says `rust-wasm` from the start and for any number of rows.

### Fixed

- After you wrote other values into the arrays of a client view and called `updateFields`, charts still showed the old positions, bars
  or order of columns that the view maps to them, or of columns with an encoding. A new chart for such arrays could connect the points of a
  line in the old order.
- Tables put times without a value last, also those in a `Float32Array`. They stood between the others.
- Tables show an infinite number in a column of encoded times as empty and put it last, unless `epochNsValues` has its time. It
  ended in an error before.
- The marks of selected rows at the vertical scrollbar of a table were blurred after a horizontal one appeared or went away.
- Differences take `true` and `1` in a boolean column for the same part, as filters do.
- Charts let go of the rows they started with when others replace them. They kept them in memory before.
- In Safari with WebGL2, a chart could go blank after some 15 others had come and gone.
- With WebGPU, a scatter plot wider or higher than about 5,460 device pixels stayed empty, for example on a 6K screen.
- With WebGPU, `update({ columns })` with many more rows than before could end in an uncaught error, and a chart whose styles did
  not fit on the graphics card showed nothing without telling.
- With WebGPU, a chart started again and again without end when the graphics card failed each time before the first picture.
- With WebGPU, a live scatter plot could lose new rows when the graphics card was reset while they arrived.
- Lines whose values reach millions of times further than the visible range had wrong or missing pieces.
- With WebGPU, scatter plots, lines and maps that start in a hidden element no longer cause an error or a warning of the graphics card.
- Streams of parallel coordinates drew times and new categories of later batches in wrong places when the batches came as times or
  category values, and filters missed them. Every batch counted from its own first time and numbered its own categories. Codes
  whose names only a later batch has in `axes` showed as numbers.
- A live chart with categories on X lost the space beside the first and the last one when later batches came without `axisByColumn`.
- A map kept the ends of its rays in memory for every `length` that your app had tried.
- With WebGL2, parallel coordinates show rows that your app writes into the same array of visible rows, as they did with WebGPU.
- With WebGL2, a scatter plot or map still showed points behind the end of an `activeMask` that is shorter than the one before.
- In Firefox with WebGL2, parallel coordinates no longer write a warning to the console for each draw.
- With WebGL2, a histogram could draw the wrong number of bars when a `metrics` listener changed it during an upload.
- Paths on a map had patches of coarser lines next to busy places, if they had more rows than fit into a frame.
- A map with a million flights could freeze the page for up to 30 seconds without a graphics card.
- A selection on a map up to the horizon could miss a few paths in the outermost copies of the world. When a filter changed while a
  map was still looking for the selected rows of paths, some could be missing as well.
- A drag that selects on a map did nothing while the map was linked with other charts.
- Rays on a map that start at a pole pointed in a wrong direction, and rays that end beyond 540 degrees of longitude did not show.
- Colors of a scatter plot with many points could change by one of 256 steps, depending on how busy the graphics card was.
- With many transparent points, the colors of a map could change by one or two of 256 steps each time it was drawn.
- With WebGPU and more than 200,000 bubbles, the ones of new places only appeared at the end of a drag.
- With WebGL2, the density view of a scatter plot left out points exactly on the lower and left edge of the view.
- Charts notice that the processor draws also where the browser hides the name of the graphics card.
- The letters of Y titles were stretched, although the title had enough room.
- With the gesture `move: 'inspect'`, scatter plots, lines and histograms kept showing details after the pointer had left the chart.

### Demo

- **Up to a billion rows.** Every page makes its rows with all cores when it opens, without a Generate button.
- **Formulas for every row:** the button "Everything at once" gives each row its own color, size, shape and rotation, with calculated
  columns and filters whose sliders the chart follows.
- **Explorer:** up to 100 million rows, before 5 million. "Play through" moves a window through the time and filters all charts with it.
  CSV and Parquet files with up to 100 million rows are read by several workers, and files from a server show their first rows
  while the rest arrives.
- **Search while typing** in a table of 5 million different names.
- **Live numbers:** a button on all chart pages shows how long the last step took, and how many pictures per second you get.
- **Lab:** a ninth experiment flies through a billion stars, and the others take up to ten times more rows.
- Links to a size work with every number, such as `?points=3000000`.
- The second table of the scatter plot shows the real times of its records with WebGPU and in streams.

## 1.5.0

Scatter plots with WebGPU and maps with points now show every row instead of a sample. Most charts
start faster, and they stay fluid with many more rows, also on laptops without a separate graphics
card. Maps still show an even sample of more than 4 million visible rows of paths, or 500,000
directions. Updating from 1.4.0 needs no code changes, since nothing was removed or renamed.

| Pictures per second with 25 million rows | 1.4.0 | 1.5.0 |
| --- | ---: | ---: |
| 1,000 lines | 65 to 69 | 120 |
| 10,000 lines | 8 to 12 | 120 |
| Histogram | 2 | 113 |
| Parallel coordinates, 8 axes, 10 million rows | 10 to 45 | 120 |
| New pictures of a scatter plot while dragging, WebGPU | 0 | 88 |
| **Until the first picture, in seconds** | | |
| Scatter plot | 0.4 to 0.6 | 0.1 to 0.2 |
| Map with points | 1.7 to 1.8 | 0.1 |
| Histogram | 4.7 to 4.9 | 0.1 |

Measured on an Apple M4 Pro in Chromium. On an office laptop from 2016 with 5 million rows,
histograms went from 3 to 54 pictures per second, 1,000 lines from 2 to 45, and paths on a map
from 8 to 55. All numbers are in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md).

### Faster

- **Scatter plots** show every point, however many there are. WebGPU drew a sample of up to a
  million before. Points that others cover completely are left out while drawing, which changes
  nothing in the picture. The idea comes from
  [Hierarchical Occlusion Maps](https://doi.org/10.1145/258734.258781) (Zhang and others, 1997).
- **Moving views** no longer wait for the picture. The chart moves the last one and prepares the next
  one beside it, for gestures and for views that your app sets.
- **Heatmaps and bubbles** count in short slices, so no gesture waits for them. Until a million or more
  rows are counted for the first time, bubbles of a sample are visible.
- **Lines** draw from front to back and leave out what others hide. A plot with thousands of lines is
  as fluid as one with a single line, new rows only change their own line, and hovering is instant.
- **Maps** show every point and every selected point once the view rests. Before, more than 3 million
  points were an even sample. This takes 8 to 16 bytes of graphics memory per row. On a slow graphics
  card, a gesture moves the last picture while the next one is drawn in steps.
- **Histograms** count all rows once, then put them in order in the background. After that, zooming
  and selecting need no pass over the rows.
- **Parallel coordinates** count on the graphics card how many rows go from each pixel to each other
  pixel between two axes. Dragging an axis draws from these counts.
- **Linked plots** follow a brush up to 10 million rows by default, before up to 1 million, and look
  only at the rows that it adds or removes. `previewRowLimit` changes the limit, as before.
- **Client views** filter, style and calculate in blocks of rows, several times faster.
- **Hovering** in a scatter plot of unsorted rows no longer blocks the page. The first time took
  0.6 seconds with 25 million rows.
- Charts need less memory in the page and on the graphics card. A scatter plot adds 124 KiB instead of
  165 to your page, compressed, histograms and parallel coordinates about as much as before, lines 71
  instead of 54, and maps 94 instead of 70. `@matthiaslettl/m-charts` still has no dependencies apart
  from types.

### Changed

- Large scatter plots with WebGPU look fuller, since all points show, and their marks have sharp edges
  like with WebGL2.
- With more than a million visible rows that are sorted by X and have their own colors, a fixed mixed
  order decides which point lies on top. In the order of the rows, the points on the right would
  cover those on the left.
- `overviewMode: 'density'` draws points without neighbors as large as before, so outliers stay easy
  to see.
- With more than a million bubbles, up to four stay per pixel instead of a random sample, so no place
  with data looks empty. Rows between bubbles no longer count as hovered.
- Parallel coordinates with many rows count one bin per row of pixels by default, not 256.
  Lines that many rows share are drawn as lines. Where colored groups cross, a pixel shows the mean
  color of all its rows, not the rows that come last. `representativeRecordLimit` only matters where
  WebGL2 cannot count.
- `calculateFastScatterWebgpuLodPointIndex` and the sample behind `representativeRecordLimit` still pick
  one row from each group, but another one.
- On maps with more than 100,000 points, an even sample lies on top, the same at every zoom. Before,
  neighbors covered each other like scales, which hid the shapes and colors of most points.
- Rows selected in a heatmap are listed in the order of the data, not cell by cell.
- `aggregationBackend` has no effect in scatter plots anymore, since counting without WebAssembly is as
  fast. Histograms use it as before.
- `THIRD_PARTY_NOTICES.md` also names where the colors of the heatmap palettes come from, and their licenses.

### Fixed

- Points were up to 10 pixels off in deep views of a wide range, such as seconds within a year of
  milliseconds.
- Pages with more than 32 WebGPU charts work.
- Histograms with very narrow bars in a wide range lost rows past the 2^32nd bar.
- Parallel coordinates have no gap at an axis between two columns anymore, and selected lines cover
  the ones below exactly.
- WebGPU draws selected cells of heatmaps and their borders like WebGL2.
- Bubbles at 0 and -0 are one bubble. `buildFastScatterWebgpuBubbleAggregation` returns the colors of the
  first rows as `representativeColor`, like `buildFastScatterBubbleAggregation`. It was always white.
- WebGPU scatter plots drew points in the wrong places in views that show less than a 10^12th of the
  range of all values.
- `createParallelPlotBuffers` rounded times to about two minutes, so the rows of an hour were in the
  wrong places. Columns whose values are that far from zero now keep all digits.
- Charts were empty while their size changed, such as when someone drags the edge of a window or a
  panel. Scatter plots, lines and parallel coordinates now keep their canvas as it is until they draw
  the next picture, which is one frame later.
- With WebGL2, histograms and parallel coordinates stayed empty after the graphics card had started
  again, for example after a crash of its driver. Now they draw their picture again like all others.
- Scatter plots with WebGL2 ignored `rotationRadians`. Only `rotation` turned their marks. On both renderers,
  the labels of pinned points did not follow it either.
- After a scatter plot with WebGL2 had changed from a heatmap to points, a rectangle or lasso still selected
  whole cells of the heatmap. `commands.getAggregation()` and `getRenderSnapshot().aggregation` still
  returned its counts. They are `null` now until something of the current mode is counted.
- With WebGPU, rows that your app selected in parallel coordinates right after a brush could be replaced by
  those of the brush.
- With WebGL2, a brush without any rows did not dim the density of parallel coordinates until the next change.
- `createParallelBuffers` returned an infinite domain for an axis without any values. It goes from 0 to 0 now, as
  with `createParallelPlotBuffers`.
- Scatter streams that paused while the GPU was busy did not show their last rows until the next change.
- Streams of parallel coordinates drew all values of an axis as 0 when its batches came as
  `Float64Array`.

### Demo

- The explorer marks the rows of a drag in all charts up to 5 million rows, before up to 1 million.
- The pages of the scatter plot and the histogram answer while they load. With 10 million rows, they stood
  still for 23 and 10 seconds before.
- A lab at https://m-charts.matthiaslettl.com/lab with eight experiments: fly into a galaxy
  of up to 25 million stars, style millions of rows with a rule of your own, link up to 48
  charts, write with a million points, follow half a million new rows per second, turn a
  globe with thousands of planes, and compare up to 50,000 lines. Every experiment tells how
  fast it draws, what it draws with, and what slows it down.
- The lab tests your device with 1 to 25 million points, or up to 250 million on request. It
  says where the limit is and why, and the result is text to copy.

### Logo

- m-charts has a new logo, in the demo, the documentation and the link previews.

## 1.4.0

A drag over rows of a table now zooms like in the charts. Updating from 1.3.0 needs no
code changes, since nothing was removed or renamed.

### Changed

- A drag over rows of a table, or with `Shift` in the preset `tables`, fills the height with
  these rows. The others stay above and below, and you can scroll to them. Before, they were
  hidden until the zoom was undone. `gestures: { drag: 'isolate' }` brings that back, and
  `zoomToRows` works as before.

### New

- The action `isolate` for drags over the rows of a table.

### Fixed

- A straight drag along the axis of a histogram selects the bars it crosses. Before, a drag
  less than 4 pixels high did nothing.

### Demo

- The table has the panel for filters, transformations and styles of the other charts. Its
  filters also apply to the bars above the table.
- `Only selected rows` keeps the selected rows as a filter, also in the bars.
- `Clear all filters` removes every filter of the page and keeps transformations and styles.
- The pages of the charts link to the documentation, which opens in the same language and theme.

### Documentation

- The documentation has its own site at https://m-charts.matthiaslettl.com/docs/, in English
  and German: tutorials, recipes with running examples, background, and a reference of
  every option, command and event. Its header matches the demo on every screen, and links
  between the two keep the language and the theme.
- For coding agents, the site offers the whole documentation as one file, and every page as
  Markdown. `llms.md` in the package is that file. The guides in the package, such as
  `SCATTER.md`, are now made from the site.
- `STREAMING.md` and `FIXED_RENDERERS.md` are new. `SCATTER_WEBGPU.md`,
  `HISTOGRAM_WEBGPU.md` and `PARALLEL_WEBGPU.md` point to the guides that replace them.
- Editors show a description for every option, command and event.
- The README is much shorter. How the repository works is described in `docs/development.md`.

## 1.3.0

Tables join the charts. Updating from 1.2.0 needs no code changes, since nothing was
removed or renamed.

### New

- `createTablePlot` shows rows and columns with the values of the other charts, and
  stays fluid with 25 million rows. It has their columns, commands, events, client
  views and links, needs neither WebGPU nor WebGL2, and adds no dependency.
- Zoom out until all rows fit: numbers turn into bars and texts into colors. A drag
  shows only some rows, and undo works as in the charts.
- Sort by one or several columns, in the background. Move, resize, pin and hide columns.
  Events report the result, and your application stores it.
- Color rows and cells, choose fonts for the table, the numbers and each column, and
  fill cells with elements of your own. Header slots take filters and menus.
- `createDefaultTableBindings` has two sets of gestures: like the other charts, the
  default, and like usual tables with `preset: 'tables'`. Every gesture can change, also
  in the header and on the optional checkboxes.
- `createTableStreamingPlot`, `createTableClientDataView` and `createTableColumns`
  complete it. See `TABLE.md`.
- `createPlotLink().connect(id, plot, { filters: false })` links a plot whose selection
  only marks rows.
- `pnpm benchmark:interaction --charts table` measures it.

### Fixed

- Filters of a client view find times without an exact `epochNsValues` entry when only
  some rows have one. They counted as missing.

### Demo

- A page for tables at `/m-table` with 1, 10 or 25 million made-up taxi rides,
  histograms that filter and select, a menu for cells, and rows that arrive live.
- The explorer shows the rows of its charts as a table.
- The whole demo also speaks German. English stays the default; the button next to
  the theme switches, and a chosen `?lang=de` stays in the URL and in its links.
  Charts keep their data, zoom and selection. Documentation, code examples and
  link previews stay English.
- Escape closes an open menu on every page, also where the chart uses Escape.
- A scatter plot that follows a live stream no longer stops following when rows
  arrive faster than the page updates its URL. Undo right after a zoom works too.

## 1.2.0

Maps are the fifth chart. Updating from 1.1.0 needs no code changes, since nothing
was removed or renamed.

### New

- `createMapPlot` draws points, paths, rays and segments over longitude and latitude
  on WebGPU and WebGL2, flat or as a globe, turned, tilted and with altitudes. It
  has the columns, commands, events, client views and links of the other charts.
  Millions of rows stay fluid: paths leave out what is smaller than a pixel, and
  dense points become an even sample that zooming in resolves. Hover and selection
  always use all rows, and a selection also finds paths that only cross it.
- A basemap goes below the data. `createMapLibreBasemap` connects a map of MapLibre
  GL JS, which stays a dependency of your application. The small `MapBasemap`
  contract connects any other, and no map at all works too.
- `createDefaultMapBindings` has two sets of gestures: like the other charts, the
  default, and like usual maps with `preset: 'maps'`. Every gesture can change.
  `createDefaultMapOverlays` draws drag boxes, distances in meters, draggable pins
  and arrows towards selected rows out of view.
- `createMapStreamingPlot`, `createMapClientDataView`, `calculateMapDomain`,
  `measureMapDistance`, `measureMapBearing` and `moveMapPosition` complete it. See
  `MAP.md`.
- `pnpm benchmark:interaction --charts map` measures it.

### Demo

- A page for maps at `/m-map` with up to 25 million positions of made-up flights,
  street maps from VersaTiles and OpenFreeMap, satellite pictures, mountains in 3D,
  and a view without any map service.
- The explorer shows tables with longitudes and latitudes on a map, and has a third
  sample with flights.
- Links to a page show a picture of its own chart, and links to the start page and
  the explorer show the explorer.

## 1.1.0

Lines and areas are the fourth chart. Updating from 1.0.0 needs no code changes,
since nothing was removed or renamed.

### New

- `createLinePlot` draws lines and filled areas on WebGPU and WebGL2, with
  the columns, gestures, commands and events of the scatter plot. Lines come from
  several columns or from a series column. Where many rows share a pixel, it draws
  the first, lowest, highest and last of them, so peaks stay visible. Color,
  opacity and width can differ per line and per row, and each line can be dashed.
  Missing and filtered rows leave a gap. Hovering reports the values of all lines.
  `createLineStreamingPlot`, `createLineClientDataView`, `createDefaultLineBindings`
  and `createDefaultLineAxes` complete it, and `createPlotLink` links it. See
  `LINE.md`.
- Scatter: `theme.selectedPointGrowth` sets how much larger the marks of selected
  points are, from `0` for the size of the points to the default `1`.
- `GESTURES.md` explains how buttons on top of a plot get their clicks.

### Changed behavior

- Default axes of scatter plots: the labels of stacked subplots no longer overlap
  where two of them meet.
- Source copies: scatter plots now also need the folder `xy-plot`, which holds
  what they share with lines. Imports from the package stay the same.

### Demo

- A page for lines at `/m-line`. The explorer draws lines too, and has a second
  sample with readings of wind turbines.
- The theme follows the light or dark mode of the device by default. The theme
  menu offers System, Light and Dark. A chosen `?theme=light` or `?theme=dark`
  stays in the URL and wins over the device.
- The explorer has one way to work with rows in all charts. Zooming changes one
  chart, a selection marks the same rows in all of them, and filters hide rows
  everywhere. "Show only these" turns a selection into a filter.
- The explorer shows the box of every drag, draws free shapes with the space bar,
  and lets a plain drag select. The scatter plot can switch to bubbles and a heat
  map. The wheel, or a slider on phones, changes the size of points, cells and
  bars and the opacity of lines. "Controls" lists all of it.
- The explorer uses less room on phones. Zoom, selection and filters stay in reach
  while the page scrolls.
- A new layout for the start page, with pictures that play through a tour of the
  explorer, a first example to copy, and one renderer switch for all cards.

## 1.0.0

First stable release. The public API follows semantic versioning: 1.x releases
add to it, and do not remove or rename anything. Rendering details and defaults
can still improve, and this changelog names them.

Updating from 0.2.0 needs no code changes, since nothing was removed or renamed.
Only TypeScript code that implements or mocks `ClientDataView` or the plot
commands needs the new members, and classes that extend a renderer inherit new
methods. "Changed behavior" lists what can look or feel different.

### New

- Linked plots: `createPlotLink` lets selections in scatter plots, histograms
  and parallel coordinates filter each other (`crossfilter`, `intersect`,
  `union` or `single`), with live previews. Applications add their own
  selections with `setSelection`. See `LINKED_PLOTS.md`.
- All plots work with fingers: one finger zooms into an area, two fingers zoom
  and pan, a tap shows the details, and holding before the drag selects. With
  `pageScroll: true` vertical swipes scroll the page.
- The new option `gestures` of the default bindings assigns every mouse,
  keyboard and touch gesture to an action, to the new `gesture` event, or to
  nothing. The defaults for mouse and keyboard stay as they were. See
  `GESTURES.md`.
- Scatter: `overviewMode: 'density'` shows the density of every point above
  about a million visible points, on both renderers. The default stays
  `'points'`.
- Scatter: `selectLassoAsync` and `selectRectangleAsync` select without
  blocking the page, on the GPU with WebGPU. The default bindings use them with
  `asyncSelection: true`. Both take an `AbortSignal`.
- `createSharedGpu` and the creation option `sharedGpu` let several WebGPU
  plots use one device. Scatter plots of the same typed arrays share the
  uploaded columns.
- Client data views: `setRowMask` filters by row next to the rules of the view.
  `createRowMask`, `rowMaskToIndices` and `countRowMask` help with the masks.
- `getDiagnostics()` names the GPU (`gpu`) and tells whether the CPU draws
  instead (`software`).
- Brush events can carry `selectionKind`, and scatter lasso ranges their
  `points`.
- Parallel coordinates: `commands.cancelBrushPreview()` and the event
  `brushcancel` for bindings of your own.

### Changed behavior

- Touch: before, a finger acted like the left mouse button.
- WebGL2 scatter plots with more than a million points, or on a slow GPU, now
  move a finished image while dragging and zooming, as WebGPU does. The next
  image is drawn meanwhile, with at most a million rows per subplot and frame.
  At rest every point is drawn as before.
- `renderer: 'auto'` takes WebGL2 when WebGPU only runs in software while WebGL2
  uses a GPU. An explicit renderer still applies.
- Parallel coordinates: a cancelled pointer gesture (`pointercancel`) now drops
  the brush preview and emits `brushcancel`. Before, it committed the preview.
- WebGPU devices also request `float32-blendable` where the adapter has it.
- Bundles grow by 8 to 20 KiB per chart (minified, gzip), most for scatter plots.
- Copied source: `plots` now also needs the folder `plot-link`.

### Fixed

- `dispose()` frees the WebGL2 context of a plot at once. Before, replacing plots
  a few times could blank the ones still visible, first on Android, where Chrome
  keeps only 8 contexts. Safari still counts them until garbage collection and
  never restores a context it dropped: create the plot again when
  `contextrestored` does not follow `contextlost`.
- WebGPU plots no longer drop to 10 frames per second in Firefox, which reports
  finished GPU work only every 100 ms (Mozilla bug 1870699).
- WebGPU scatter plots now draw `Uint8Array` and `Uint16Array` columns on x
  correctly. WebGL2 always did.
- Scatter: blocking lasso selections with many corners are several times
  faster.
- Scatter and histogram: `rectangleBrushGestures` with `button: 2` now work as
  documented. With `shiftKey` they replace the measurement.
- Parallel coordinates: on keyboard layouts where `.` shares a key with `;`,
  `.` now raises the line opacity as documented. It lowered it before.

### Demo and repository

- Demo: `/explorer` links charts of up to five million rows and opens your own
  CSV and Parquet files in the browser. `/linked` redirects there. The start
  page leads there, and says what m-charts does and what it leaves to your
  application. The README and the package description say the same.
- Demo: every chart page ships its own title, description, canonical link and
  link preview in its HTML instead of the overview's. The hosted demo adds
  `robots.txt` and `sitemap.xml`, answers unknown URLs with a 404 page and
  keeps the fixture pages out of search results. The charts name the GPU.
- `pnpm benchmark:data-core` and `pnpm benchmark:interaction` measure the new
  features, and frames per second in Chromium, Firefox and WebKit. Results are
  in `docs/benchmarks.md`.
- Build and check the repository with TypeScript 6.0. The compiled files are
  unchanged, and the package is still tested with TypeScript 5.9, 6.0 and 7.1.
- Docs: copied WebGPU source needs `@webgpu/types` before TypeScript 7.1.
  TypeScript 6.0 and 7.0 declare the WebGPU interfaces, but not constants such
  as `GPUBufferUsage`.

## 0.2.0

No API was removed or renamed. Parallel coordinates on both renderers and
scatter plots on WebGPU can look different without code changes, most visibly
large parallel datasets on WebGL2 and scatter points above 8 px on WebGPU.

- Parallel coordinates: the WebGL2 renderer now switches to the same pairwise
  density as WebGPU for large datasets, so a renderer switch keeps the picture.
  Above `directSegmentLimit` (default 2,000,000 adjacent-axis segments),
  `renderMode: 'auto'` draws density over every record plus exact-style
  representatives. Smaller datasets keep the previous line drawing unchanged.
- Parallel coordinates: the WebGL2 factories accept the creation-only options
  `renderMode`, `binResolution`, `directSegmentLimit` and
  `representativeRecordLimit` with the WebGPU meaning. Root
  `createParallelPlot` applies them on either renderer. Set
  `renderMode: 'direct'` to keep drawing every line.
- Parallel coordinates: `getDiagnostics()` on root parallel plots reports
  `renderMode`, `densityVisible` and `binCount`. WebGL2 plots add
  `getDensityDiagnostics()`, which also names why density fell back to direct
  drawing, for example without float-blend support.
- WebGPU parallel density keeps nearly transparent records (below about 7%
  opacity) visible at its lowest opacity step instead of dropping them, and
  leaves fully transparent records out of the bin colors. Values equal to an
  axis viewport bound, such as the last visible category, no longer fall into
  the out-of-range lane, and constant axes draw at the axis center.
- WebGPU scatter draws size columns and 8/12-byte packed styles at their exact
  size, as WebGL2 does, instead of capping points at 8 px. Only datasets whose
  styles need two storage bindings and use more than eight distinct sizes
  round to the nearest of eight table sizes. Unrotated glyphs
  stand exactly upright; the 6-bit rotation tilted them by about 3 degrees.

## 0.1.2

- Point the package `homepage` at the live demo,
  https://m-charts.matthiaslettl.com. The npm page keeps linking the GitHub
  repository separately.
- Demo: add link previews (Open Graph and Twitter tags with a 1200×630
  image of the three charts in dark mode), an Apple touch icon, a
  `theme-color` that follows the light/dark switch, and a title and canonical
  link per chart page.

## 0.1.1

- Leave the internal test helpers (`*/testing/*`) out of the npm package. No
  entry point exported or imported them.
- Rewrite the npm README for package users: live demo link, quick start
  with root imports, features, renderer selection, data views, architecture,
  lifecycle, streaming and docs links. Source-copy setup and repository checks
  moved to the root README and `docs/`. The shared sections of both READMEs
  must stay identical, and `pnpm check:package` type-checks the package
  README examples.
- Stage releases on npm instead of publishing them directly: a `v*` tag stages
  the version through Trusted Publishing, and a maintainer approves it with
  two-factor authentication. See `RELEASING.md`.

## 0.1.0

First npm release of `@matthiaslettl/m-charts`. It contains every entry below.

## One route per chart, default axes and a single import

- Import everything from the root `@matthiaslettl/m-charts`. It now exports
  the renderer-neutral factories, default bindings, data helpers, client data
  views and all types flat, next to the existing namespaces. Where modules
  share a name, the root keeps the renderer-neutral API, for example the async
  `createScatterPlot`. Bundlers still keep only what you import. All subpath
  entries remain.
- Add opt-in, framework-free default axes for all three charts:
  `plot.use(createDefaultScatterAxes())`, `createDefaultHistogramAxes()` and
  `createDefaultParallelAxes()`. The scatter binding also has
  `update(options)` and `redraw()`, and its `layoutchange` event reports
  `reason: 'data'` when streamed batches change axis metadata. A new
  `viewportrender` event reports the viewport of each drawn frame; the
  default axes follow it during drags so they stay in step with WebGPU frames. They work on both renderers, take options for
  ticks, labels and titles, and can be styled with CSS. Without them the plots
  draw only data, as before, so hosts can keep their own axes. The parallel
  axes render the guide and brush DOM that `createParallelDomBrushHitTest()`
  reads: pass `brushHitTest: createParallelDomBrushHitTest()` to the default
  bindings and pointer brushing works without host axis code.
- Add `commands.getLayout()` and a `layoutchange` event to all three engines,
  and `commands.getSpec()` to the histogram. Export the histogram helpers
  `createHistogramCountTicks`, `formatHistogramAxisTitle` and
  `formatHistogramCountAxisTitle`.
- Datetime ticks on all three charts (`createFastScatterAxisTicks`,
  `createHistogramAxisTicks`, `createParallelFastAxisTicks`) gain precision
  instead of repeating a label, e.g. `06-02 03:46` instead of a second
  `2024-06-02`. The default axes also drop interior ticks that repeat a shown
  label, for example from a custom `formatTick`.
- WebGPU scatter draws triangle, pin and arrow glyphs pointing the same way as
  WebGL2. They were upside down, and rotations turned the opposite way.
- The neutral `createHistogramPlot` now also sets `getAggregationDiagnostics()`
  on WebGPU.
- Scatter numeric tick labels from `createFastScatterAxisTicks` (and the
  default axes) show decoded values for axes with `encodedScale` or
  `encodedOffset`, as `formatFastScatterAxisValue` does. Positions stay
  encoded.
- Parallel brush bands list the maximum above the minimum, matching the axis.
- Scatter and histogram numeric tick labels add digits when a narrow zoom
  would repeat a label, e.g. `1000.0 … 1000.4` instead of `1000` five times.
- Histogram `update()` and `commands.setBinSizes()` draw the new frame before
  emitting `layoutchange`, so default axes never sit over stale bars. Hosts no
  longer need a `commands.render()` call after them; an extra one is harmless.
- Histograms without a color column draw bars in the theme's
  `defaultBarColor` instead of white, also for rows a client view style
  leaves unstyled. `applyHistogramAggregationColorRules` colors such bars as
  one segment. WebGL2 histograms draw their first frame
  and redraw after a resize without a host `commands.render()` call; before,
  the canvas stayed black until the host rendered.
- WebGPU parallel coordinates draw selected lines above unselected ones, as
  WebGL2 does. Brushed bundles no longer show dark gray streaks: the dark
  outline drawn around "sparse" selected bins stacked into hatching wherever
  many selected lines ran close together, so WebGPU now draws selected and
  preselected paths without that outline, like WebGL2.
- Scatter points stay inside the plot rects that `commands.getLayout()`, hit
  testing and the default axes use. `update({ focusedPlotId: undefined })` now
  clears the focus in both renderers as `null` does; before, WebGL2 kept the
  focused layout and WebGPU did not redraw. Both renderers now also apply
  `navigatorCssPx` at mount and on update instead of the default 36 px.
- Breaking: remove the React `FastScatterOverlay` component and the
  `@matthiaslettl/m-charts/m-scatter/react` entry before the first npm release.
  Use `createDefaultScatterAxes()` instead. The package no longer declares a
  React peer dependency and contains no React code.
- Demo: each chart has one route with an Auto/WebGPU/WebGL2 switch in the top
  bar (`?renderer=auto|webgpu|webgl2`, default Auto). The old `-webgpu` routes
  redirect with `renderer=webgpu` and keep their default 1M dataset. Bare
  routes open the sample dataset on either renderer; `points` or `webgpuData`
  select the large dataset. All demo
  charts use the default axes and import only from the root entry. Switching
  the renderer, the scatter X axis or X mode no longer reloads the page.

## npm package preparation

- Rename the package to `@matthiaslettl/m-charts` and prepare it for npm. All
  subpaths stay the same, for example `@matthiaslettl/m-charts/plots`. Update
  imports from `m-charts/...` to `@matthiaslettl/m-charts/...`.
- Breaking: move the React `FastScatterOverlay` component from
  `m-charts/m-scatter` (and the root `MScatter` namespace) to
  `@matthiaslettl/m-charts/m-scatter/react`. No other entry loads React.
- Make the declarations compile under strict TypeScript 5.7+, 6 and 7 without
  `skipLibCheck` (tested with 5.9, 6.0 and 7.1). A types-only `./webgpu-types` entry loads the `@webgpu/types`
  dependency on TypeScript 5 only; TypeScript 6 and later declare WebGPU in
  their DOM library.
- Publish only built files and docs without source maps, plus
  `THIRD_PARTY_NOTICES.md` for the Rust code in the embedded WASM module
  (smallvec, the Rust standard library, hashbrown and dlmalloc).
- Add `pnpm check:package`, which installs the packed tarball into a consumer
  without React and checks files, export targets, runtime imports, strict
  types on TypeScript 5, 6 and 7 and gzip budgets for the `/plots` imports.
- Add GitHub Actions CI and a tag-triggered release workflow that publishes
  with npm Trusted Publishing and provenance. See `RELEASING.md`.

## Renderer selection and WebGL2 parity

- Add the React-free `m-charts/plots` entry. Its async resident and streaming
  factories prefer WebGPU and retry startup with WebGL2. Explicit renderer
  choices are strict. Existing fixed imports and aliases keep their signatures.
- Support resident client views on WebGL2, compact parallel buffers, axis
  viewports and overlapping paths. Keep the legacy expanded-buffer hover
  behavior and all three fixed WebGL2 TypeScript defaults. Keep the hover
  overlay aligned with the visible segments at missing endpoints.
- Export `normalizeHistogramBarSeries` from `m-charts/plots` and report
  supplied bars as `external` in the neutral diagnostics.
- Share Rust/WASM computation and TypeScript fallback across renderers.
  Preserve selection for sparse scatter source IDs and retain parallel
  zoom history and selection across streaming batches on both renderers.
  Fix React-free parallel WebGPU source copies, decimal bin boundaries
  and scatter picking on unordered coordinates. Preserve spacing at large
  time coordinates when uploading scatter points, bubbles and heat maps.
  Keep sparse IDs consistent across hover modes and refresh indexes when
  replacing columns or remounting with reused arrays. Respect explicit
  scatter visibility masks on both renderers. Resolve large histogram
  selections and numeric row filters without running into JavaScript
  argument or Set size limits. Keep pending histogram selections tied to
  the rows brushed before zoom, rebinning or a stream append. Resolve
  programmatic raw bins immediately and return samples from the combined
  selection. Highlight exactly the brushed rows when a clipped bin grows
  or changes width. Keep drag previews separate from committed binning
  when the host updates other plot options. Refit count axes for inherited
  widths, preserve named overrides, and report the current request even
  when WASM reuses the same bins. Resolve sparse sample IDs for histogram
  selection and hover. Preserve deferred rows with custom aggregation
  providers and support an optional `binSizeScope` hint on those providers.
  Refit count axes even without provider resolution metadata and use the
  current subplot width for wheel and command events. Clear stale histogram
  hover counts and samples on data replacement, stream growth or horizontal
  zoom. After client filters or transforms reset a hover, the next miss or
  `clearHover()` dismisses the previous tooltip once. Preserve that dismissal
  when a host resets `hoverSourceIndex` together with a new X range, bin
  width or bar series.
  Restore all matching parallel rows when a visibility mask is removed.
- A new raw histogram `columns` object rebuilds the index on both renderers
  to account for refilled arrays. This includes color-only replacements on
  WebGPU. Client views can reuse the sorted index across filter and style
  edits. On fixed WebGL2, set `aggregationBackend` explicitly to enable reuse.
- Append streamed WebGL2 scatter rows into reusable buffers and refresh
  previews during steady input, even when initial coordinates are missing.
  Derive stream bounds from unpadded extrema, including single timestamps.
  Keep category codes and fallback IDs stable across record batches.
  Release stalled JSON readers on cancellation or disposal, including
  before the first live batch and in the known-count loader. Return completed
  JSON results and parse errors even if transport cleanup stalls.
  Establish each nanosecond axis at its first nonmissing timestamp.
  Expand supplied viewports only on axes with observed coordinates.
  Cancel stale parallel inspection work and skip empty WebGPU density
  lines so they do not delay hover after zoom. Keep histogram axes aligned
  on resize and distinguish histogram counts and numeric parallel ticks
  at high zoom.
  Restore the latest parallel data and zoom after a WebGL2 context loss.
  Release pending WebGL2 timing queries when a plot is disposed.
- Expose the same pipeline, stream and scatter reference-line controls on
  both demo variants. Preserve existing links and sample datasets. Avoid
  expanding million-row buffers and hover results in React development
  timings and keep the reference-line editor above the mobile keyboard.
  Keep histogram hover and measurement labels within the chart on narrow screens
  and show the category pair once when comparing bars.
- Check the built public surface, source copies, startup failures and
  interactions on both backends. Include `pnpm benchmark:renderers` in
  `pnpm test:release`.

## Headless GPU tests

- Run macOS GPU tests in full Chromium's headless mode by default.
  Use `pnpm test:e2e:gpu --headed` for visible debugging.

## Worktree setup and GPU validation

- Add `pnpm run setup` for fresh worktrees and `pnpm test:e2e:gpu:ui` for
  Playwright UI. Allow an optional clone-local GPU worker count.
- Check browser hardware acceleration, keep smoke tests independent and
  report hover failures directly. Wait for worker updates and delayed streams.
- Check parallel hover against the full search population and account for
  per-page mask alignment in the client-view benchmark.
- Normalize Cargo registry paths in the shared aggregation WASM so the binary
  check is reproducible across user directories.

## Hosted demo storage

- Generate large demo samples in a Web Worker on first use and cache them in
  IndexedDB when available. Keep local benchmark generation and HTTP streaming
  intact. Limit the static Vercel build to 20 MB.

## Demo design refresh

- Restyle the demo app with a neutral shadcn/ui-style design system: Geist
  type, matched light and dark themes, and zinc plot colors. The red-black dark
  chrome is replaced. The demo now uses Tailwind CSS v4 (without preflight) and
  shadcn-style Button and segmented-control (Radix radio group) components;
  the existing route styles sit in a lower cascade layer. The `m-charts`
  package is unaffected.
- Rebuild the overview as a compact hero plus a three-card chart gallery
  (scatter, histogram, parallel coordinates) that is visible on first load. Each
  card has a generated preview and a WebGPU/WebGL2 renderer switch with the
  existing route links. WebGPU is preselected once the browser confirms an
  adapter; while the check runs, or when it fails, WebGL2 stays selected and
  WebGPU is shown as checking or unavailable. Arrow keys switch the renderer.
  The hero shortcut follows the scatter card's renderer.
- Overview links to the 1M WebGPU scatter and parallel routes add
  `?generate=auto`: a missing 1M dataset is generated right away behind a
  progress screen, so every overview link lands on a chart. The parameter is
  removed once used; direct visits and 10M/25M keep the explicit Generate step.
  Progress reads in points or rows, both routes show their loading state right
  after generation, and Cancel returns to the setup (or, when the dataset was
  already stored, to the chart). Where the browser supports Web Locks,
  generating and deleting one dataset share a lock, so two tabs never generate
  it twice or delete pages another tab writes.
- Give every chart route a compact top bar with the route title, renderer badge,
  data variant, Overview and GitHub links, and the theme switch. The inspector
  leads with dataset, viewport, and interaction help. The client data pipeline
  is now a collapsed disclosure; aggregation-backend controls on WebGPU scatter
  appear only in aggregate modes. WebGPU dataset setup is a focused empty state.
- No package API or route changes; existing URLs keep working. The only new
  URL state is the one-shot `?generate=auto` above.

## Histogram inspection anchors after zoom

- Keep hover and measurement anchors at the center of each bar's visible
  portion after zooming or panning. Fix tooltips appearing over neighboring
  subplots in WebGPU/Rust-WASM and WebGL2 histograms.

## Parallel WebGPU interaction and startup performance

- Fuse picking and highlight projection into one compute pass. Reuse GPU geometry
  for the latest result, reduce match counts on the GPU, batch uniform uploads,
  and cache bind groups. Decode IDs directly from mapped memory; only older or
  resized results reconstruct a membership mask for reprojection.
- Add a real 25M-row four-axis crossing benchmark with sustained pointer movement,
  plus concurrent-result and resize pixel checks. Preserve all matched IDs and
  existing picking tolerance.

- Project and merge dense hover groups on the GPU, using resident coordinates,
  a screen-sized segment occupancy mask, and indirect drawing. Preserve all
  matched source IDs and the public Canvas 2D overlay; bound geometry to 64 MiB.
- Avoid main-thread comparisons of millions of identical group IDs on every
  pointer update. Validate overlay rendering, clearing and complete interaction
  timing in addition to picking at 1M, 10M and 25M rows.
- Preserve worker-packed pages for unchanged client coordinates/styles, decode
  semantic fields lazily, cache compact page views, and use deterministic demo
  manifest versions and prepared filter ranges instead of scanning every row
  during React rendering. Yield between fallback packing chunks of 250k rows.

## Parallel WebGPU overlap inspection

- Highlight every active record within 3 CSS pixels of the pointer, including
  full-population matches hidden underneath representative lines. Return all
  matches without a cap, with source-order deduplication and viewport/filter support.
- Add optional `sourceIndices` and `hitRadiusPx` to inspection payloads while
  preserving nearest-record fields. Support group overlays through optional
  `setHoverSourceIndices`; WebGL2 retains its existing behavior.
- Show the match count and tolerance in the demo, dim the background, and show
  individual axis values only for a single match. Clear the group on hover exit.

## Directional parallel range reset

- Add keyboard-accessible ↑/↓ pills to the shared WebGPU and WebGL2 demo axis
  overlay. Restore only one axis bound, preserving other bounds and brushes,
  using the existing viewport command and URL persistence.
- Keep missing-value ∅ rails inert and spatially separate from the reset
  pills, with light/dark styling and tooltips distinguishing both meanings.
- Label the pills “↑ Reset” / “↓ Reset” and center them directly on their blue
  rails without elbow connectors; use matching rounded styles for endpoint labels.
  Place the lower control above overflow, label the separate rail “∅ Missing”,
  and align endpoint values away from the controls. Truncate long endpoint
  labels with their full values available on hover.

## Parallel zoom preserves the population

- Keep the same hybrid representative source rows across axis zoom, pan, and
  reset. Zoom changes only scales; brushes and explicit filters retain their
  separate selection/filtering roles.
- Keep untouched density pairs visible while affected pairs recompute. Preserve
  Float32 representative and hover precision, missing values, and overflow rails
  without viewport-qualified compaction or source-index readback.
- Retain legacy refinement diagnostics with zero counts and stride one, and
  clarify zoom behavior in demo guidance and package documentation.

## Resumable streaming viewport following

- Add full-data bounds/following events and fit-once, pause, and resume controls
  to all three WebGPU streaming adapters; preserve expand/preserve options.
- Identify stream/fit viewport changes and offer an opt-out interaction binding
  so applications retain policy ownership. Keep controls alive after streaming
  completes and preserve preview viewports during parallel updates.
- Fit histograms from full data even when the displayed bins are zoomed;
  support both TypeScript and Rust/WASM aggregation without changing backends.
- Add demo following status, fit/pause/resume controls, reset-to-latest behavior,
  paced-stream browser test controls, and policy/full-data fitting regressions.

## Deployment type resolution

- Add the missing `m-charts/client-data-view` source mapping to the demo and
  tooling TypeScript configurations, matching Vite and the other chart entries.
  Demo builds no longer depend on existing package output to resolve client-view
  types, preventing missing-module and cascading type errors in deployment.

## Responsive parallel hover after zoom

- Bound default parallel hover to one lookup in flight with the latest pointer
  queued, preventing slow GPU readbacks from starving updates during movement.
- Invalidate pending inspection on Shift release, pointer leave, viewport changes
  and disposal. Preserve synchronous WebGL2 inspection behavior.
- Replace per-record global atomic picking with workgroup distance/source-index
  reductions and a final winner reduction. Reuse leased GPU scratch buffers;
  preserve full-population fallback, tolerances and deterministic source IDs.
- Add scheduler regressions and an in-app browser fixture covering 1M/10M rows,
  zoom, missing/overflow lanes, filtering, exact selection and concurrent queries.

## Consistent WebGPU demo pipelines

- Shared the scatter-based pipeline panel, summaries, rule lists, diagnostics,
  and state import/download across all three resident WebGPU demos.
- Made histogram/parallel preset filters and affine/difference transforms update
  existing rules, while keeping numeric-field and difference-order controls.
- Aligned selection actions, Alt+I / Alt+O shortcuts, reset behavior, and transform
  viewport fitting; fixed histogram fitting after large transformed value shifts.
- Resolve deferred histogram selection membership when a pipeline keep action
  needs source indices, so bin selections enable keep-inside/outside immediately.
- Added browser regressions for repeated edits, rule order, invalid imports,
  transformed ranges, reset, and theme changes. The E2E server port can now be
  overridden with `M_CHARTS_E2E_PORT`.

## Client pipeline documentation

- Added a dedicated README overview and architecture diagram explaining the
  optional client pipeline, large-dataset use cases, and CPU/WASM versus GPU
  residency and update costs.
- Added a complete source-copy example for filters, calculations, styles,
  updates, state persistence/reset, worker setup, and disposal, with links from
  chart guides and an agent integration checklist.
- Corrected source-copy dependency instructions and clarified field mappings,
  complete-item updates, streaming/bar-mode limits, and dataset lifecycle.

## Client pipeline residency and validation

- Kept scatter GPU source buffers resident during theme updates and added cumulative
  source-upload/resource-build diagnostics for scatter and parallel.
- Replaced scatter interaction copies with visibility-mask checks, including exact
  selection, hover and TypeScript/WASM bubble/heatmap aggregation.
- Retained histogram columns and sorted indexes across mask-only filters in both
  TypeScript and Rust/WASM; rebuilt only derived coordinates when necessary.
- Normalized difference overflow and tightened unknown calculation-operator validation;
  documented and tested the application-independent predicate contract.
- Aligned demo import/export, enable/reorder controls and additive style presets.
- Added submitted-GPU-work fences, in-app GPU regression fixtures, 1M/10M/25M
  latency/allocation/upload benchmarks, and a mandatory `pnpm test:release` gate.

## WebGPU Parallel and Histogram Client Data Views

- Pinned Rust 1.98.1 with the WASM target, rustfmt, and Clippy, documented local
  toolchain setup, and regenerated the aggregation binary with that compiler.

- Added client expression calculations (arithmetic, math, text, coalesce, case),
  field/expression comparisons, text predicates, transformed-stage filters and
  direct field style channels. Extended state uses version 2; legacy state and
  synchronous APIs remain compatible.
- Added optional bounded module-worker evaluation, atomic async batches, same-row
  field updates, precommit chart validators, disposal and content fingerprints.
  Demos use workers and content identity and expose the extended controls.
- Fixed semantic category/boolean/datetime decoding, transformed axis metadata,
  indexed scatter style inheritance, histogram unmatched colors and style-only
  selection preservation, and parallel mask-only coordinate reuse. Histogram
  specs can update resident subplots/parameters with a client view attached.
- Added real-worker unit regressions and an in-app-compatible actual WebGPU/WASM
  browser fixture, covered by the opt-in GPU E2E suite and TypeScript checks.

- Added optional creation-bound parallel and raw histogram client-view bindings,
  dataset/projection helpers, shared state/events, filtering, ordered numeric
  transformations, and color/opacity composition with source-style opt-out.
- Preserve row IDs and source indices through filtering, GPU visibility, exact
  TypeScript/WASM selection and histogram membership. Recalculate transformed
  domains; exclude filtered parallel rows from its missing-value lane and hover.
- Reuse the parallel GPU device and unchanged coordinate/style buffers; coalesce
  rapid revisions and expose pending/upload diagnostics. Histogram style edits
  reuse sorted WASM and TypeScript coordinate indexes.
- Fixed direct parallel draws interpreting paired density styles as full RGBA
  colors. They now decode the existing packed style representation correctly.
- Added resident demo controls, exact selection filters, reset and JSON import/
  export. Parallel waits for immutable decoded CPU columns before attaching its
  view. Streaming and pre-aggregated bar demos keep their existing behavior.
- Added unit and actual-WebGPU regression coverage for optionality, mixed fields,
  source identity, empty/sparse filters, all parallel modes, histogram backends,
  styles, transformations, rapid updates, reset and demo interactions.
- Updated package guides, API notes and source-copy migration instructions.
  No client binding is required by existing chart integrations.

## WebGPU Scatter Client Data Views

- Full-suite validation also fixed the parallel streaming controller returning
  stale `getBuffers()` results after a packed-page append. Progress callbacks
  now expose the same resident prefix as the renderer; the demo snapshots that
  prefix's metadata so subsequent in-place GPU appends cannot race its progress UI.

- Added applied-revision/pending diagnostics, prevented stale exact frames while
  a projection uploads, and exercised paged-style composition, sparse filters,
  LOD, and reset on ten million GPU-resident rows.

- Fixed streaming capacity growth to resize visibility storage without a client
  view, client-view culling for unsorted/nonfinite X, and conditional color rules
  losing the theme fallback. Source hover indexes are bypassed after coordinate
  transforms and restored when transforms are removed.
- Reuse unchanged evaluator stages, masked interaction columns, and derived GPU
  buffers. Constant styles encode once; ordered differences avoid redundant
  sorting. Rapid GPU revisions coalesce without retaining every intermediate
  projection, and canceled uploads release their temporary buffers.
- Isolate subscriber failures through optional `onListenerError(error, event)`
  (default: console.error), freeze configuration snapshots, and preserve event
  order during reentrant edits. Reject streaming append with an attached,
  creation-bound client view before mutation.
- Added CPU caching/error/order regressions and real-GPU pixel comparisons for
  source compatibility, theme updates, streaming growth, rapid resets, and hover.

- Expanded the demo with finite scale/offset controls, difference direction,
  missing-neighbor and grouping options, independent style channels, all five
  glyphs, category/gradient colors, and a glyph inspection zoom. Added a
  dismissible selection popup and bounded state previews with full JSON downloads.
  Reset viewport now retains the domain of active transformations.
- Selection filters now freeze selected source rows, work after transformations,
  and compose across successive selections. Large membership filters use set
  lookups; disabled transforms no longer expose nonexistent derived fields.
- Added transformed-selection and configurable-control regressions, native
  macOS GPU test flags, and composited WebGPU screenshot comparisons.

- Added an additive, chart-independent typed client data-view API with a
  JSON-serializable predicate AST, numeric/datetime/categorical/boolean fields,
  filter-first affine and ordered/partitioned difference transforms, and
  computed color/opacity/rotation/shape/size rules.
- Integrated the controller with WebGPU scatter while retaining immutable
  source coordinate/style buffers. View changes replace only visibility and
  derived buffers, expose state/change callbacks and diagnostics, preserve or
  ignore embedded, static-packed, and paged-packed base styles, and never
  initiate network work. Paged styles remain GPU-resident and compose with
  per-channel client overrides without expanded CPU copies.
- Added host-wired inside/outside multi-region selection filters, keyboard
  actions, presets, inspection/removal/reset controls, and state/performance
  diagnostics to `/m-scatter-webgpu`, plus unit/E2E coverage and a detailed host
  integration/persistence/query-adapter guide.
- Fixed sorted-X draw-range culling after a client filter. The renderer now
  derives the draw span from resident/render coordinates and gives an ordered
  active-index list the full LOD budget, so sparse box/lasso filters no longer
  render an empty chart, an unrelated contiguous X prefix, or a biased
  source-stride sample above one million rows.
- Hardened client-view interaction ordering, imported-state operator and typed
  operand validation, detached nested state, preserved RGBA8 style metadata,
  and bigint-first nanosecond differences. Source-column replacement is now
  rejected while a view is attached instead of desynchronizing CPU and GPU
  state.

## Scatter X Reference Lines

- Added application-owned, multi-line X reference annotations to the shared
  scatter engine and WebGPU entry point. Lines use arbitrary finite encoded X
  coordinates, can span all or selected subplots, retain point/bubble/heat-map
  compatibility, and remain distinct from double-click source-index point
  markers.
- Added overlay-only commands, typed create/change/hover events and callbacks,
  programmatic video-playhead updates, configurable create/drag/hover gestures,
  proximity highlighting, `col-resize` feedback, RAF-coalesced live dragging,
  and customizable stroke/dash/opacity/width presentation. Reference-line
  interaction never scans points, rebuilds aggregation, uploads GPU buffers, or
  schedules WebGL2/WebGPU drawing.
- Added the WebGPU scatter demo workflow: `Alt`/`Option` + double-click creates
  an optimistic line through a host-owned naming dialog, direct line dragging
  moves it, `Shift` + hover shows its formatted value, and the sidebar supports
  rename, individual deletion, and clear-all. Canonical datetime reference
  records persist for the browser session, re-encode across compatible time X
  columns, and remain stored but hidden on incompatible axes. The naming dialog
  supports `Escape` cancellation with opener-focus restoration and preserves
  create-versus-rename cancellation semantics.
- Reference-line replacement and plot updates now reconcile active hover state,
  publishing changed labels/values and clearing removed, out-of-range, or
  no-longer-scoped hovered lines. Added engine/binding/projection/E2E coverage
  and updated the scatter, WebGPU, README, migration, and LLM API documentation.

## Vercel Function Streaming Demonstration

- Added a real, opt-in `/api/webgpu-stream` Vercel Function that returns one
  chunked Web `ReadableStream` containing a deterministic, hard-capped
  5,000-record JSON sample. Query parameters cannot increase its size; it uses
  `no-store`, protocol/count headers, route-level request cancellation, Fluid
  Compute, and an explicit 10-second maximum duration.
- Added `?webgpuData=stream-function` to the scatter, histogram, and
  parallel-coordinate WebGPU routes. All three pass `response.body` through the
  public incremental JSON-record decoder and their typed streaming adapters;
  none calls `response.json()` or materializes the complete HTTP payload first.
- Added a Vite development middleware backed by the same exported handler,
  endpoint/protocol and three-chart integration tests, overview links, and a
  deployment/verification guide. Large 1M/10M/25M modes remain browser-local
  and never invoke the function.
- Explicitly opted the plain Vercel Function into the Web API handler interface,
  fixing production `FUNCTION_INVOCATION_FAILED` responses caused by the legacy
  Node request/response bridge.
- Made the function's traced TypeScript protocol import use the emitted `.js`
  runtime suffix, preventing a startup failure in Vercel's compiled function.

## WebGPU Histogram And Parallel Streaming

- Added non-breaking live typed-batch constructors for WebGPU histograms and
  parallel-coordinate plots, matching scatter's first-batch startup, optional
  count/capacity hints, progress, completion, cancellation, and loaded-prefix
  controller shape while retaining all static constructors.
- Preserved histogram selections and user viewports while rebuilding exact
  aggregation for each prefix. Parallel streams require prepared full-stream
  domains, retain brushes/axis viewports, append decoder-prepared pages to the
  resident renderer, and backpressure producers until each batch is visible.
- Added scatter-aligned `Streaming` actions to the overview and three-way
  dataset controls to both existing WebGPU demo routes. The live routes now
  page the same browser-generated IndexedDB datasets used by all-at-once mode
  (with the identical seeded local worker as the missing-cache fallback),
  report loaded-prefix progress, and support both single- and multiple-table
  inputs through the public streaming constructors.
- Kept histogram aggregation snapshots synchronized with geometrically growing
  streamed prefixes so subplot count axes grow without quadratic per-batch
  full-prefix copies/rebuilds, and explicitly render every published
  aggregation so canvas bars and color stacks match those axes.
  The seeded demo stream also uses the normal-table signal domains so continuous
  bin boundaries and axis labels remain identical between loading modes.
  Parallel streams append decoder-prepared GPU pages and increment only the new
  page's density contribution while capacity is available, grow unknown-count
  resident resources geometrically, retain CPU columns as zero-copy segmented
  views, refresh active brush membership, and maintain a bounded representative
  layer for smooth final interaction. Non-packed sources retain the sparse
  replacement fallback.

## WebGPU Scatter Streaming

- Added non-breaking live typed-batch ingestion for WebGPU scatter plots. The
  first batch creates an interactive plot and later batches append to persistent
  coordinate/style buffers while draws remain animation-frame coalesced.
- Made final stream size optional. Known counts preallocate typed CPU and GPU
  storage; unknown streams grow both stores geometrically with GPU-to-GPU copies
  of the loaded prefix.
- Added progress, completion, abort, prepared-domain/viewport policies, an HTTP
  JSON record-batch bridge, compact packed-style batches, and lazy global IDs.
- Allowed the live JSON/record bridge to omit its final count; known counts still
  preallocate and validate, while the legacy materializing loader remains
  explicitly known-count-only.
- Integrated IndexedDB-backed local and small paged-HTTP streaming samples
  into the regular `/m-scatter-webgpu` demo route so they share its axes,
  interactions, display modes, and sidebar. The former standalone URL now
  redirects there.
- Kept the last completed GPU frame interactive during appends, bounded
  in-progress stream previews to representative point draws, and deferred the
  exact full-population frame until explicit stream completion. Streaming now
  retains lazy IDs and batch-only packed styles, coalesces cached submissions,
  drops superseded in-flight previews, periodically drains bounded upload
  staging, and avoids redundant sortedness scans and compact upload copies. Demo
  progress state, navigator, and overflow bookkeeping no longer perform large
  unused work on the interaction thread. IndexedDB page deliveries stay within
  short interaction-friendly slices, prepared streams reuse their first page,
  and stream completion drains staged GPU work before the settled draw. The demo retains
  completed columns behind a ref instead of republishing the full typed-column
  graph through React state.
- Matched local and HTTP stream viewports to static scatter datasets by
  applying the shared axis-aware domain padding before the first streamed frame.
- Made first-batch waits abortable, cancelled released HTTP readers, and ensured
  failed or aborted streams leave their loaded prefix in the normal settled
  render mode. Automatic growing-domain viewports now stop following after the
  first user viewport interaction.
- Kept lazy streamed ID arrays iterable and compatible with standard array
  methods/JSON serialization, and accepted the shared `rotationRadians` alias in
  typed stream batches.
- Reported an explicit recreate requirement when device loss occurs after
  memory-bounded packed-style stream pages have been released, instead of
  surfacing a misleading packed-style length mismatch during recovery.

## WebGPU Parallel Coordinates

- Added `m-charts/m-parallel-webgpu` as a public export/type superset of
  `m-parallel`, retaining buffers, bindings, commands, events, overlays,
  selection filters, styling, themes, factory aliases, and controlled updates.
- Added paged record-major WebGPU storage, pairwise adjacent-axis compute
  binning, continuous random-color aggregation, analytic density alpha,
  selected/preselected density, direct rendering for small datasets, and an
  exact-style representative overlay for large data.
- Made the bounded exact-style overlay representative across axes and source
  order by retaining categorical values and numeric extrema, adding local
  block coverage, deduplicating must-keep records, and filling remaining
  capacity with deterministic pseudo-randomized bucket samples.
- Added asynchronous readiness, device-loss recovery, diagnostics,
  creation-only render/bin/LOD options, and compact
  `createParallelWebgpuBuffers` construction without WebGL expansion.
- Added exact worker-to-GPU packed-page streaming with prepared-domain buffer
  construction and fused representative collection. Hybrid `interactive` now
  resolves for the representative frame while `ready` retains the exact
  full-population density gate.
- Reduced exact aggregation overhead by skipping inactive membership/style
  reads, using a count-only uniform-style path, and combining categorical-pair
  integer bin updates per workgroup before applying identical global totals.
- Added scatter-compatible viewport refinement for hybrid parallel plots.
  Committed density passes now fuse a bounded GPU compaction of records inside
  every active axis viewport, lower a deterministic detail stride as the view
  narrows, and render every qualifying line at stride one without a CPU scan or
  second full-data pass. Preview remains immediate and hover follows the exact
  currently drawn population.
- Promoted the bounded viewport-refined detail layer to raw-derived,
  viewport-relative Float32 coordinates after a bounded GPU source-index
  readback. Refined rendering, hit testing, and the exact hover overlay now
  share one geometry at deep zoom, while the full-population density path keeps
  its compact 16-bit storage and single-pass performance. Inspection pauses
  during the transient representative preview until matching refined geometry
  is published.
- Added two-pass GPU hover reduction and exact hovered-line overlays. Direct
  and density-only modes search all records; hybrid mode searches its rendered
  representative population and maps the winner back to the exact public
  source index, preventing inspection from introducing unseen polylines.
- Made hybrid hover cover the complete visible rendering model. Exact detail
  lines retain a bounded fast path; density-only and overflow segments use a
  coalesced full-population GPU fallback whose winner is checked against raw
  viewport geometry. Axis-boundary hit tests now search both adjacent pairs,
  making lines arriving from either side reachable.
- Added Rust/Wasm multi-axis, multi-interval exact selection for memory-safe
  datasets with an exact TypeScript fallback for larger inputs.
- Deferred WebGPU brush membership until pointer release; drag previews now
  update only the lightweight brush overlay. Commits reuse background density,
  compute only selected bins and a compact candidate mask, validate exact raw
  values only for candidates, and avoid redundant streamed aggregation passes.
- Increased committed parallel-selection contrast by removing selected records
  from the background density count, mildly desaturating but preserving 62% of
  unselected density, retaining 42% of exact-color representatives, and drawing
  dense selected bundles as clean bright-yellow paths while reserving a subtle
  viewport-aware halo for sparse selected bins. Demo brush styling matches
  selection, and edge-axis brushes move inward so their values remain readable.
- Added axis viewport state and commands, single-axis left-drag box zoom,
  middle-drag pan, middle-click undo, reset, preview/commit events, and
  viewport-aware density. Pointer zoom/pan now uses lightweight drag feedback
  and recomputes the viewport and lines only once on pointer release.
- Aligned zoom and pan calculations and their feedback box with the reserved
  4%-to-92% normal-axis lane. The box no longer starts above or spans beyond
  the axis, and small committed drags use the complete visible axis height.
- Fixed brush creation and editing on zoomed axes so pointer positions are
  converted through the visible viewport domain, keeping the committed range,
  selection, and brush overlay aligned with the dragged area.
- Routed values outside a zoomed axis to fixed above/below overflow rails and
  kept missing values on a separate neutral rail. Rail positions are always
  reserved to avoid layout shifts, while labels appear only for active
  overflow or axes that actually contain missing values.
- Fixed inspection projection markers on segments connecting overflow or
  missing-value rails to normal axes by interpolating in rendered display
  space. The demo now persists committed per-axis zoom/pan ranges in
  `pf.<axis>.min`/`pf.<axis>.max` URL parameters and restores them on reload.
- Added `/m-parallel-webgpu` and its fixture with shared IndexedDB-backed
  1M/10M/25M datasets, single/multiple-table modes, controls, diagnostics,
  unit/Wasm tests, opt-in Playwright coverage, and a WebGPU benchmark.
- Reduced large parallel-coordinate startup memory by reusing compatible raw
  typed columns and packed RGBA styling, deriving normalized values page by
  page, and replacing large sparse identity arrays with lazy views.
- Moved paged dataset decoding off the chart thread, retained paged source
  views without full-column copies, quantized normalized GPU coordinates to
  16 bits, retained compact RGBA4444 density styles on the GPU, and kept RGBA8
  only for the bounded representative style layer on large inputs. Viewport
  commits now avoid per-page repacking/uploads, publish density only after a
  complete pass, and recompute only pairs adjacent to changed axes.
- Fixed large-data density color/opacity by decoding the shared dataset's
  packed RGB565/opacity records before RGBA compaction. Retained 16-bit
  coordinate precision for the full-population density path; bounded refined
  detail now uses viewport-relative Float32 coordinates for hover alignment.
- Aligned the parallel WebGPU dataset sidebar and lifecycle with scatter and
  histogram: segmented size/table controls use full-document navigation, while
  local generation, progress, cancellation, reuse, and deletion are explicit.
- Routed WebGPU device-loss/restoration and renderer metrics through the shared
  typed engine events and option callback, preserved custom hover dependencies
  and current diagnostics across renderer replacement, retained command-driven
  brush/viewport/inspection state across controlled buffer updates, kept
  asynchronous selection payloads tied to their committed brush snapshot, and
  added the source-copy migration guide with WebGL2 fallback and compact-buffer
  compatibility guidance.

## WebGPU Histogram

- Added `m-charts/m-histogram-webgpu` as a compatibility-superset entry point
  with the same histogram options, bindings, commands, events, callbacks,
  overlays, styling, raw-data mode, and pre-aggregated bar mode.
- Extracted a renderer- and aggregation-neutral histogram engine. The existing
  `m-histogram` WebGL2 constructor remains compatible and retains its TypeScript
  aggregation behavior.
- Added asynchronous WebGPU instanced-bar rendering with readiness gates,
  device-loss/error lifecycle reporting, diagnostics, and exact rendering of
  every resulting bin/stack segment.
- Added selectable `auto`, `rust-wasm`, and `typescript` aggregation.
  Rust/WASM is preferred for compatible typed continuous, unsigned-integer
  categorical/boolean, and packed-rgba32 color data; unsupported shapes and
  custom out-of-row-range selection shapes use the exact TypeScript path.
  Scatter and histogram now consume one reproducibly generated shared
  aggregation binary.
- Added persistent sorted row-order indexes for continuous Rust/WASM histogram
  parameters. Viewport and bin-size rebuilds binary-search the visible window,
  reuse unchanged subplot results, report deterministic visited-row/reuse
  diagnostics, and materialize exact membership without a TypeScript fallback.
- Removed the redundant second aggregation pass after bin-size changes when
  viewport normalization only changes the count-axis range.
- Added `pnpm benchmark:histogram:webgpu`, including deterministic visited-row
  and unchanged-subplot reuse gates plus reported setup/full/zoomed timings.
- Deferred-membership selections now report the exact sum of selected bin
  counts immediately while leaving the source-index array pending.
- Fixed histogram viewport reset so one action restores the complete
  full-dataset ranges for every subplot, including viewport-bound WebGPU
  aggregation, instead of expanding the current visible bin window in steps.
- Updated the shared pre-aggregated histogram demo payload so every parameter,
  including Signal value, demonstrates four-color stacked bars consistently in
  both the WebGL2 and WebGPU routes.
- Added `/m-histogram-webgpu` with the same browser-generated, paged 1M, 10M,
  and 25M dataset, three parameters, palette, and secondary-table fixture used
  by the WebGPU scatter demo, plus pre-aggregated bars, full-refresh heavy
  controls, and aggregation-backend comparison.
- Added package/export compatibility, detailed Rust/WASM equivalence, fallback,
  route, exact-frame, and reset-viewport tests.
- Added WebGPU histogram API, architecture, source-copy migration/fallback,
  lifecycle, diagnostics, validation, README, `llms.md`, and troubleshooting
  documentation consistent with the WebGPU scatter release.

## WebGPU Scatter

- Added `m-charts/plot-engine-webgpu` and `m-charts/m-scatter-webgpu` as an
  alternative WebGPU renderer for point, bubble, and heat-map scatter plots.
  The existing scatter, histogram, and parallel-coordinate renderers remain on
  WebGL2.
- Kept the WebGPU entry point compatible with the public `m-scatter` contract,
  including columns, options, bindings, commands, events, overlays, callback
  payloads, factory aliases, and shared host/canvas CSS hooks. Existing scatter
  integrations can adopt WebGPU primarily by switching the renderer import.
- Preserved scatter styling and interaction behavior across both renderers,
  including zoom, pan, hover, measurement, rectangle/lasso selection, point
  markers, navigator controls, palettes, themes, and controlled updates.
- Added bounded high-density point rendering. Settled views draw every visible
  point through one million points per subplot and otherwise use a deterministic
  sample capped at one million representatives. Rectangle/lasso selection
  payloads remain exact over the complete source data; hover and selected
  overlays follow the rendered sample and refine as the visible range narrows.
- Added bounded bubble and heat-map aggregation. Supported sorted-X inputs use
  Rust/WebAssembly by default, with the exact TypeScript implementation as a
  safe fallback. The WebGPU-only `aggregationBackend` creation option selects
  `auto`, `rust-wasm`, or `typescript`, and diagnostics report the requested and
  active backend.
- Added known-count record-batch and incremental JSON streaming ingestion
  adapters that encode bounded batches into preallocated typed columns, report
  progress, support cancellation, and avoid retaining a complete JSON object
  graph.
- Added the WebGPU-only creation options `aggregationBackend`, `indexedStyle`,
  `packedStyles`, and `requestTimestampQuery`. The WebGPU factory accepts the
  WebGL2-only `forceWebglUnavailable`, `preserveDrawingBuffer`, and
  `rendererFactory` fields so applications can reuse shared option objects.
- Added asynchronous `interactive` and `ready` startup gates,
  `diagnoseWebgpuSupport()`, `getWebgpuDiagnostics()`, lifecycle error reporting,
  and device-loss recovery. WebGPU requires a secure context and a compatible
  adapter/device; applications can retain the WebGL2 factory as a
  host-controlled fallback when WebGPU or dataset initialization is unavailable.
- Added `/m-scatter-webgpu` and `/m-scatter-webgpu-fixture` demo routes with 1M,
  10M, and 25M browser-generated datasets, IndexedDB reuse, full-refresh
  dataset-size and single-/multiple-table controls, aggregation-backend
  controls, compact dataset details, and live diagnostics.
- Added WebGPU migration, source-copy, API, architecture, validation, benchmark,
  and troubleshooting documentation.

## Initial Migration

### Required Compatibility Changes

- Reusable chart source now lives under `packages/m-charts/src`.
- Shared plot-engine imports moved from the previous direct source layout to:

  ```text
  packages/m-charts/src/plot-engine
  ```

- Scatter imports moved to:

  ```text
  packages/m-charts/src/m-scatter
  ```

- Histogram imports moved to:

  ```text
  packages/m-charts/src/m-histogram
  ```

- Parallel-coordinate imports moved to:

  ```text
  packages/m-charts/src/m-parallel
  ```

- Demo-only application code, routes, generated-data loaders, URL state, theme
  state, panels, and CSS now live under `apps/demo`.
- Demo route paths changed to the `m-*` names:

  ```text
  /m-scatter
  /m-parallel
  /m-histogram
  ```

- Source-copy integrations should copy the needed `packages/m-charts/src`
  folders into the host application and rewrite imports to local copied module
  paths.
- `m-charts` is not published to npm yet, so `npm install m-charts` is not a
  supported consumer path.

### Preserved Compatibility

- The chart engines preserve the public command, event, update, binding, and
  dispose lifecycle shape as far as possible.
- Local workspace imports are available for the intended package boundary:

  ```ts
  import { createEmitter } from 'm-charts/plot-engine';
  import { createScatterPlot } from 'm-charts/m-scatter';
  import { createHistogramPlot } from 'm-charts/m-histogram';
  import { createParallelPlot } from 'm-charts/m-parallel';
  ```

- Compatibility aliases are available inside the workspace for older package
  import names:

  ```ts
  import { createScatterPlot } from 'm-charts/scatter';
  import { createHistogramPlot } from 'm-charts/histogram';
  import { createParallelPlot } from 'm-charts/parallel';
  ```

### Validation

Use the current repository commands after migrating imports:

```sh
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm test:e2e
pnpm build
```
