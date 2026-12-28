# Benchmarks

How long changes of a chart take, how fluid the charts are, and how fast they start. All
numbers are from December 2026. "Before" is version 1.5.0, and "now" the version after it.

- **M4 Pro:** Apple M4 Pro, 24 GB, macOS 26, 120 pictures per second.
- **Office laptop:** Intel Core of 2016 with HD Graphics 520, 8 GB, Linux, 60 pictures per second.
- Headless browsers, plots of 1200 × 800 pixels at one pixel per CSS pixel.

Results depend on the device, the browser and other load, and vary by some percent
between runs. Only compare runs on the same computer. To test your own, open the
[device test](https://m-charts.matthiaslettl.com/lab).

## Changing what a chart shows

The hardest case: every row has its own color, size, shape, opacity and direction. They come from rules
and two formulas, and three filters apply. The numbers are milliseconds until the exact picture is there:

- **Start:** the chart is created with all of that.
- **Zoom:** another view, in one step.
- **Rectangle** and **lasso** select many of the rows in view.
- **Filter:** one of the three filters changes.
- **Color:** the colors get another scale.

```sh
pnpm exec playwright install chromium
pnpm benchmark:operations --shared --styled --charts scatter,histogram --rows 10000000
```

The command prints one JSON line per chart. `doneMs` is the number in the tables, `firstMs` the time until the
first picture, which is often a sample, and `blockedMs` the longest time in which the page did not answer.

### 100 million rows on an M4 Pro

Chromium, before → now, in milliseconds. All columns are in
[shared memory](https://m-charts.matthiaslettl.com/docs/guides/speed/#use-all-processor-cores), so that all
processor cores take part. A dash means that version 1.5.0 ran out of memory.

| WebGPU | Start | Zoom | Rectangle | Lasso | Filter | Color |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Scatter plot | 9,784 → 458 | 59 → 40 | 438 → 67 | 696 → 92 | 6,882 → 52 | – → 76 |
| Heatmap | 11,825 → 168 | 709 → 42 | 1,551 → 58 | 2,276 → 68 | 7,810 → 46 | – → 3 |
| Bubbles | 13,635 → 374 | 805 → 129 | 1,202 → 160 | 1,485 → 170 | 7,020 → 210 | – → 4 |
| Line | 5,865 → 136 | 3 → 10 | 148 → 31 | 631 → 62 | 5,864 → 72 | – → 17 |
| Line, rows in no order | 9,784 → 907 | 4 → 20 | 442 → 66 | 777 → 92 | – → 68 | 4,960 → 10 |
| Histogram | 16,955 → 296 | 1,386 → 73 | 172 → 7 | | 10,200 → 68 | 7,693 → 76 |
| Parallel coordinates | 5,380 → 343 | 68 → 42 | 596 → 39 | | 6,549 → 50 | 4,710 → 57 |
| Map, points | 18,938 → 908 | 278 → 335 | 1,244 → 581 | 2,282 → 886 | 6,018 → 246 | – → 340 |
| Map, 10,000 paths | 6,019 → 1,361 | 145 → 134 | 3,160 → 56 | 1,788 → 349 | 3,470 → 509 | – → 318 |
| Linked | 33,987 → 891 | | 4,083 → 151 | 4,415 → 151 | |  |

| WebGL2 | Start | Zoom | Rectangle | Lasso | Filter | Color |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Scatter plot | 9,042 → 682 | 54 → 83 | 543 → 148 | 824 → 182 | 6,825 → 92 | 4,514 → 164 |
| Heatmap | 10,455 → 241 | 577 → 56 | 1,399 → 51 | 1,761 → 91 | 7,862 → 56 | 5,031 → 2 |
| Bubbles | 9,217 → 2,148 | 705 → 286 | 1,103 → 364 | 1,433 → 401 | 7,383 → 387 | 5,183 → 2 |
| Line | 6,006 → 141 | 3 → 9 | 153 → 32 | 643 → 59 | 7,843 → 64 | – → 22 |
| Line, rows in no order | 9,661 → 905 | 4 → 15 | 450 → 55 | 887 → 89 | – → 65 | 4,569 → 9 |
| Histogram | 17,043 → 277 | 1,376 → 70 | 165 → 2 | | 9,953 → 67 | 7,647 → 74 |
| Parallel coordinates | 6,003 → 352 | 1,809 → 200 | 1,005 → 1 | | 9,918 → 198 | 6,499 → 230 |
| Map, points | 18,019 → 1,006 | 120 → 356 | 1,143 → 620 | 2,110 → 900 | 5,918 → 240 | – → 349 |
| Map, 10,000 paths | 6,278 → 1,439 | 131 → 134 | 3,353 → 50 | 2,016 → 363 | 3,560 → 498 | – → 285 |
| Linked | 32,998 → 923 | | 3,666 → 179 | 3,272 → 304 | |  |

"Linked" is a scatter plot, a histogram and parallel coordinates. A brush on one axis takes the place of the
rectangle.

- **The page answers all the time.** Its longest pause is 44 milliseconds for a new filter, 28 for new colors, and 145 for a
  rectangle, which is that of the map with points. A start blocks it for 49 to 172 milliseconds, and the linked charts with
  WebGL2 for 338. Before, starts blocked it for 5 to 21 seconds, and new filters for 3 to 10.
- **As fast as a million rows were.** With one million rows and WebGPU, version 1.5.0 took 95 to 124 milliseconds for a new
  filter. Scatter plots, lines, histograms and parallel coordinates now take 50 to 72 with 100 million.
- The exact picture of a new view takes longer than before on a map with so many points: up to 0.36 seconds instead of 0.12 to
  0.28. For lines, it is some milliseconds. Both show a part of the rows within 20 milliseconds.
- With 10 million rows, starts take 0.06 to 0.5 seconds, before 0.6 to 3.3, and new filters 4 to 113 milliseconds, before
  608 to 1,552.

### 5 million rows on the office laptop

Chromium, before → now, in milliseconds. The page is not isolated, so one processor core does the work.

| WebGPU | Start | Zoom | Rectangle | Lasso | Filter | Color |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Scatter plot | 3,135 → 1,113 | 85 → 61 | 291 → 141 | 393 → 183 | 2,430 → 93 | 2,170 → 99 |
| Heatmap | 3,043 → 454 | 120 → 101 | 300 → 73 | 404 → 150 | 2,442 → 44 | 2,138 → 3 |
| Bubbles | 4,276 → 1,158 | 677 → 443 | 946 → 706 | 1,074 → 693 | 3,824 → 894 | 2,674 → 3 |
| Line | 2,006 → 393 | 13 → 41 | 102 → 38 | 263 → 111 | 1,969 → 61 | 1,814 → 36 |
| 100 lines | 3,806 → 3,535 | 3,510 → 1,567 | 780 → 787 | 3,032 → 2,425 | 3,738 → 1,510 | 4,167 → 1,814 |
| Histogram | 3,616 → 608 | 176 → 106 | 112 → 10 | | 2,329 → 91 | 2,334 → 121 |
| Parallel coordinates | 2,170 → 1,000 | 269 → 248 | 431 → 84 | | 2,356 → 196 | 2,376 → 352 |
| Map, points | 5,132 → 1,478 | 193 → 369 | 308 → 772 | 862 → 751 | 3,511 → 294 | 3,612 → 544 |
| Map, 10,000 paths | 2,274 → 812 | 48 → 81 | 838 → 58 | 1,127 → 233 | 1,567 → 167 | 1,947 → 68 |
| Linked | 8,936 → 2,264 | | 799 → 218 | 907 → 758 | |  |

With WebGL2, the times are similar. Starts block the page for at most 0.6 seconds, before 1.6 to 5.3, and new filters for at
most 0.11 seconds, before 1.6 to 3.5. After a rectangle on the map with points, the first picture comes after 0.2 seconds, and
all points follow. 100 lines with a look for each of 5 million rows are more than this graphics card draws quickly.

## Dragging and zooming

The view moves for three seconds. Four numbers describe how that feels:

- **Pictures per second** in which the chart moved. 120 on the Mac, and 60 in WebKit and on
  the laptop, are the limits of the browsers.
- **New pictures per second** of scatter plots. In between, the plot moves its last picture,
  which shows new places at the edges a moment later.
- **After the gesture:** milliseconds until the exact picture of all rows is there.
- **Start:** milliseconds until the plot is created. With WebGPU the first picture is part of that,
  with WebGL2 it follows in one of the next frames.

```sh
pnpm exec playwright install chromium firefox webkit
pnpm benchmark:interaction --charts scatter,histogram --rows 1000000,5000000
```

`--browsers`, `--charts`, `--looks`, `--renderers`, `--rows`, `--lines`, `--axes` and `--motion` take
lists. The command prints one JSON line per combination: `framesPerSecond`, `drawnPerSecond` for new
pictures of scatter plots, `endMs` and `startupMs`. `gapP95Ms` is the 95th percentile of the time
between two pictures, and `browserFramesPerSecond` the limit the browser set by itself.

The rows are random and in no order, in one color, and not in shared memory.

### 100 million rows on an M4 Pro

Chromium, before → now. Parallel coordinates have four axes.

| | Pictures/s, WebGPU | Pictures/s, WebGL2 | Start, WebGPU | Start, WebGL2 |
| --- | ---: | ---: | ---: | ---: |
| Scatter plot | 110 → 120 | 120 → 115 | 753 → 184 | 338 → 71 |
| Heatmap | 115 → 120 | 111 → 111 | 867 → 178 | 337 → 50 |
| Bubbles | 120 → 119 | 120 → 114 | 5,032 → 485 | 309 → 45 |
| 1 line | 120 → 120 | 120 → 119 | 649 → 78 | 333 → 15 |
| 1,000 lines | 120 → 120 | 120 → 118 | 3,428 → 2,067 | 2,209 → 1,881 |
| 10,000 lines | 120 → 114 | 120 → 110 | 3,897 → 2,071 | 2,249 → 1,878 |
| Map, points | 120 → 120 | 120 → 120 | 163 → 132 | 136 → 107 |
| Map, 10,000 paths | 120 → 120 | 120 → 120 | 1,440 → 155 | 1,370 → 124 |
| Histogram | 84 → 120 | 83 → 120 | 252 → 145 | 237 → 127 |
| Parallel coordinates | 119 → 119 | 120 → 119 | 2,706 → 2,170 | 2,739 → 1,808 |

The exact picture is there 14 to 62 milliseconds after the gesture. With 25 million rows and fewer, every
chart reaches 114 to 120 pictures per second, about as before. With 25 million rows, charts start in 0.03 to 0.25 seconds,
and thousands of lines in 0.5 to 0.7.

New pictures per second of scatter plots while the view zooms in and out:

| New pictures per second | 1M | 10M | 25M | 100M |
| --- | ---: | ---: | ---: | ---: |
| Points, WebGPU | 120 → 120 | 119 → 120 | 110 → 119 | 42 → 120 |
| Points, WebGL2 | 120 → 120 | 120 → 117 | 90 → 113 | 29 → 29 |
| Heatmap, WebGPU | 119 → 120 | 69 → 120 | 94 → 119 | 112 → 120 |
| Heatmap, WebGL2 | 120 → 120 | 114 → 119 | 117 → 118 | 111 → 110 |
| Bubbles, WebGPU | 21 → 46 | 17 → 14 | 18 → 12 | 16 → 10 |
| Bubbles, WebGL2 | 44 → 35 | 12 → 22 | 7 → 29 | 0 → 1 |

With WebGL2, points and bubbles of more than 25 million rows mostly move their last picture during a gesture. While you
drag, that picture reaches past the edges of the plot, so it only needs a new one now and then.

### Office laptop

Chromium, before → now.

| 5 million rows | Pictures/s, WebGPU | Pictures/s, WebGL2 | Start, WebGPU | Start, WebGL2 |
| --- | ---: | ---: | ---: | ---: |
| Scatter plot | 57 → 59 | 59 → 56 | 610 → 560 | 253 → 123 |
| Heatmap | 54 → 57 | 58 → 57 | 506 → 458 | 205 → 232 |
| Bubbles | 57 → 46 | 59 → 56 | 1,741 → 1,242 | 213 → 181 |
| 1 line | 59 → 60 | 59 → 58 | 408 → 367 | 179 → 67 |
| 1,000 lines | 60 → 58 | 59 → 56 | 1,332 → 948 | 526 → 515 |
| Map, points | 54 → 57 | 57 → 57 | 430 → 482 | 213 → 229 |
| Map, 10,000 paths | 56 → 58 | 56 → 57 | 1,135 → 651 | 866 → 334 |
| Histogram | 56 → 60 | 55 → 59 | 287 → 274 | 184 → 154 |
| Parallel coordinates | 59 → 59 | 60 → 60 | 1,104 → 1,102 | 871 → 917 |

### Other browsers

M4 Pro, WebGL2, before → now, pictures per second. Firefox is the one that Mozilla ships, since the
one of Playwright runs WebAssembly much slower. WebKit is the engine of Safari, and stops at 60.

| | Firefox, 1M | Firefox, 10M | WebKit, 1M | WebKit, 10M |
| --- | ---: | ---: | ---: | ---: |
| Scatter plot | 120 → 120 | 120 → 116 | 60 → 60 | 60 → 60 |
| Heatmap | 120 → 120 | 114 → 119 | 60 → 60 | 59 → 60 |
| Bubbles | 118 → 118 | 117 → 114 | 60 → 59 | 60 → 59 |
| 1,000 lines | 120 → 120 | 120 → 117 | 60 → 60 | 61 → 60 |
| Map, points | 118 → 119 | 103 → 118 | 60 → 60 | 60 → 59 |
| Histogram | 120 → 120 | 118 → 120 | 61 → 61 | 60 → 61 |
| Parallel coordinates | 120 → 120 | 120 → 119 | 60 → 60 | 60 → 60 |

### Maps

Flat maps without a basemap. Paths are 10,000 tracks that slowly turn, points are the same rows
without their connections. The tables above have the frames.

```sh
pnpm benchmark:interaction --browsers chromium --charts map --lines 0,10000 --rows 1000000,100000000
```

At rest, a map shows every row in view. While the view moves, it shows a part of the points first if they are many.
The exact picture is there 9 to 58 milliseconds after the gesture, with 25 and with 100 million rows. In views up to the
horizon, single frames can take longer while the plot prepares another scale. On a slow graphics card a flat map moves its
last picture, which keeps the laptop at 53 to 59 pictures per second.

### Tables

A table with seven columns scrolls 2,000 rows a second, so every cell changes in every frame.
Then the overview zooms in and out.

```sh
pnpm benchmark:interaction --charts table --looks text,colors,elements,overview --rows 1000000,25000000
```

With 25 million rows on the M4 Pro, that takes 120 pictures per second in Chromium and Firefox, and 60 in WebKit, for text
only, colors for rows and cells, a column with elements, and the overview. On the laptop, 10 million rows
scroll with 58 to 59 pictures per second, like before.

A column of 25 million random numbers is sorted while the page stays usable. The rows in view show their new order after this
time, in milliseconds:

| | Before | Now |
| --- | ---: | ---: |
| Chromium | 249 to 259 | 1 to 2 |
| Firefox | 295 to 359 | 0 to 1 |
| WebKit | 304 to 310 | 1 to 3 |
| Chromium on the laptop, 10 million rows | 757 to 1,025 | 3 to 4 |

A table starts in 0.02 to 0.03 seconds at any size, and in 0.1 on the laptop, since it only reads the rows that it shows.

## Live data

25 million rows arrive in batches of 262,144, as fast as the chart takes them. The page has them already, so the network plays
no part here. The number is how many rows a second show, before → now, on the M4 Pro in Chromium:

```sh
pnpm benchmark:streaming --charts scatter,line --rows 25000000 --batch 262144
```

| Million rows per second | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Scatter plot | 72 → 130 | 45 → 175 |
| Heatmap | 43 → 148 | 22 → 153 |
| Bubbles | 24 → 88 | 22 → 91 |
| Line | 44 → 126 | 43 → 132 |
| Map, points | 9 → 51 | 11 → 51 |
| Histogram | 30 → 278 | 30 → 294 |
| Parallel coordinates | 42 → 129 | 31 → 104 |
| Table, draws without WebGL and WebGPU | | 57 → 581 |

The page answers after at most 71 milliseconds meanwhile. With `--styled` the rows get filters, formulas and a look of their own,
with `--gestures` someone zooms and hovers while they arrive, and with `--server` they come from a server on this computer.

## Files

A CSV file with 2 million rows and 87 MB opens in the [explorer](https://m-charts.matthiaslettl.com/explorer) of the demo,
which shows it in several linked charts. Milliseconds until all charts show all rows, and the longest time in which the page
did not answer, on the M4 Pro:

| | Before | Now |
| --- | ---: | ---: |
| Chromium | 1,952 to 1,970 | 221 to 256 |
| Chromium, longest pause | 122 to 156 | 48 to 77 |
| WebKit | 2,128 to 2,334 | 323 to 351 |
| WebKit, longest pause | 225 to 257 | 94 to 121 |

Several workers read the file, with and without shared memory.

```sh
pnpm build
pnpm benchmark:files --files rides.csv --browsers chromium,webkit
```

## A billion rows

A billion rows work under these conditions: WebGPU, a computer with much memory, columns of one or two bytes per value, and all of
them in [shared memory](https://m-charts.matthiaslettl.com/docs/guides/speed/#use-all-processor-cores). Here, X and Y have two bytes
and a third column one, which makes 5 GB. The colors come from that column. Measured on the M4 Pro in Chromium, in milliseconds
until the exact picture is there:

| | Start | Filter | Other steps |
| --- | ---: | ---: | --- |
| Scatter plot | 552 | 113 | Zoom 87, rectangle 234, lasso 455, colors 211 |
| Heatmap | 612 | 165 | Zoom 169, rectangle 268, lasso 360 |
| Histogram | 160 | 128 | Zoom 4, colors 233 |
| Line | 489 | 280 | Zoom 10, colors 11 |
| Parallel coordinates | 547 | 237 | Zoom of an axis 158, brush 94, colors 266 |
| Table | 24 | 25 | Sort 186, select half of the rows 181 |

The page never stops for longer than 96 milliseconds, except for a sort and a selection in the table, which take 187. In the demo,
the menu for the number of rows has a billion on computers with enough memory. Maps end at about 180 to 270 million rows, and WebGL2 at
what fits on the graphics card.

## Selecting and linking

Times of [linked plots](../packages/m-charts/LINKED_PLOTS.md), background
selection and the density overview, for columns that are not in shared memory. The command takes about a minute, needs a
computer with WebGPU, and prints one JSON line per renderer and row count:

```sh
pnpm run setup
pnpm exec playwright install chromium
pnpm benchmark:data-core
```

Set the sizes with `M_CHARTS_DATA_CORE_ROWS`:

```sh
M_CHARTS_DATA_CORE_ROWS=25000000 pnpm test:e2e:gpu tests/e2e/dataCorePerformance.spec.ts --workers=1
```

M4 Pro, Chromium, before → now, in milliseconds. Medians of 5 to 10 runs except for the first
preview step, which runs once.

| | WebGPU 1M | WebGL2 1M | WebGPU 10M | WebGL2 10M | WebGPU 100M | WebGL2 100M |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Lasso, blocking | 9 → 2 | 8 → 2 | 73 → 12 | 67 → 12 | 710 → 107 | 645 → 105 |
| Lasso in the background | 10 → 2 | 10 → 3 | 63 → 5 | 70 → 12 | 582 → 24 | 701 → 110 |
| — longest time the page is blocked | 5 → 1 | 10 → 3 | 44 → 1 | 41 → 10 | 412 → 6 | 370 → 11 |
| Linked plots: first preview step | 12 → 23 | 18 → 24 | 38 → 14 | 40 → 20 | – → 28 | – → 49 |
| Linked plots: next preview steps | 6 → 6 | 6 → 6 | 6 → 8 | 6 → 14 | – → 31 | – → 50 |
| Linked plots: end of the gesture | 7 → 5 | 19 → 6 | 23 → 7 | 75 → 19 | 148 → 35 | 650 → 51 |
| Overview as points, one frame | 12 → 9 | 14 → 7 | 16 → 9 | 12 → 8 | 40 → 12 | 24 → 24 |
| Overview as density, one frame | |  | 29 → 10 | 29 → 30 | 151 → 33 | 286 → 284 |

- With shared memory, all cores count the density for WebGL2. A new view, selection or filter of 100 million rows then takes
  41 to 66 milliseconds instead of 200 to 317. Without a graphics card, one with 5 million rows takes 2 to 30 instead of 410 to 450.
- The lasso has 200 corners and selects about three quarters of the points.
  Linked plots are a scatter plot, a histogram and parallel coordinates, all of
  which a brush on one parallel axis filters.
- A linked preview step includes the wait for the next animation frame. All plots follow the brush at any size.
- Four WebGPU scatter plots of the same columns use 80 MB of column data at 10M
  rows with `sharedGpu`, and 320 MB without.

## Where it gets slow

- **Without shared memory.** One processor core does all the work then. The page stays usable, but steps that read every row
  take longer. [Two headers](https://m-charts.matthiaslettl.com/docs/guides/speed/#use-all-processor-cores) change that.
- **Without a graphics card.** Remote desktops and virtual machines often draw with the
  processor. `plot.getDiagnostics().software` tells.
- **Large windows.** Four times the pixels are four times the work for the graphics card. The
  numbers above are for one pixel per CSS pixel.
- **WebGL2 above 25 million points.** The page then draws few new pictures of points and bubbles
  while the view zooms, and moves the last one instead.
- **Starting very large charts in no order.** Thousands of lines and parallel coordinates look at every
  row before their first exact picture, which takes 2 seconds with 100 million rows that are not in shared memory. A map
  with as many points takes about as long, and shows a part of them until then.
