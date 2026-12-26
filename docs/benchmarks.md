# Benchmarks

How fluid the charts are, how fast they start, and how long selections take. All
numbers are from December 2026. "Before" is version 1.4.0, and "now" the version after it.

- **M4 Pro:** Apple M4 Pro, 24 GB, macOS 26, 120 pictures per second.
- **Office laptop:** Intel Core of 2016 with HD Graphics 520, 8 GB, Linux, 60 pictures per second.
- Headless browsers of Playwright, plots of 1200 × 800 pixels at one pixel per CSS pixel,
  random data in no order.

Results depend on the device, the browser and other load, and vary by some percent
between runs. Only compare runs on the same computer. To test your own, open the
[device test](https://m-charts.matthiaslettl.com/lab).

## Dragging and zooming

The view moves for three seconds. Four numbers describe how that feels:

- **Pictures per second** in which the chart moved. 120 on the Mac, and 60 in WebKit and on
  the laptop, are the limits of the browsers.
- **New pictures per second** of scatter plots. In between, the plot moves its last picture,
  which shows new places at the edges a moment later. Before, WebGPU did nothing else during
  a gesture, and drew a sample of a million points.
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

### 25 million rows on an M4 Pro

Chromium, before → now. Parallel coordinates have 10 million rows.

| | Pictures/s, WebGL2 | Pictures/s, WebGPU | Start, WebGL2 | Start, WebGPU |
| --- | ---: | ---: | ---: | ---: |
| Scatter plot | 120 → 120 | 119 → 119 | 611 → 114 | 357 → 217 |
| Heatmap | 97 → 117 | 120 → 104 | 602 → 106 | 517 → 250 |
| Bubbles | 100 → 119 | 120 → 120 | 605 → 110 | 697 → 1,081 |
| 1 line | 120 → 120 | 119 → 120 | 236 → 105 | 372 → 195 |
| 1,000 lines | 69 → 120 | 65 → 120 | 714 → 592 | 1,307 → 944 |
| 10,000 lines | 12 → 120 | 8 → 120 | 717 → 572 | 1,365 → 946 |
| Map, points | 119 → 117 | 119 → 117 | 1,680 → 87 | 1,839 → 121 |
| Map, 10,000 paths | 120 → 120 | 119 → 119 | 699 → 434 | 756 → 459 |
| Histogram | 2 → 113 | 2 → 113 | 4,899 → 83 | 4,703 → 98 |
| Parallel coordinates, 8 axes | 10 → 120 | 45 → 119 | 1,275 → 716 | 2,874 → 686 |

The exact picture is there 9 to 37 ms after the gesture in all of these cases, before after up to
472 ms. With 1 million rows, every chart reaches 117 to 120 pictures per second.

Bubbles with WebGPU take longer to start since they no longer block the page while they count.
A sample is visible meanwhile, after about 0.2 seconds.

| New pictures per second of scatter plots | 1M | 10M | 25M |
| --- | ---: | ---: | ---: |
| Points, WebGL2 | 120 → 120 | 0 → 120 | 0 → 5 |
| Points, WebGPU | 0 → 120 | 0 → 120 | 0 → 88 |
| Heatmap, WebGL2 | 120 → 120 | 6 → 119 | 2 → 117 |
| Heatmap, WebGPU | 0 → 120 | 0 → 80 | 0 → 104 |
| Bubbles, WebGL2 | 7 → 42 | 2 → 11 | 1 → 5 |
| Bubbles, WebGPU | 0 → 82 | 0 → 70 | 0 → 69 |

### 100 million rows

| M4 Pro, Chromium | Pictures/s, WebGL2 | Pictures/s, WebGPU | Start, WebGL2 | Start, WebGPU |
| --- | ---: | ---: | ---: | ---: |
| Scatter plot | 120 | 93 | 325 | 705 |
| Heatmap | 111 | 115 | 336 | 890 |
| Bubbles | 118 | 120 | 354 | 5,108 |
| 1 line | 120 | 120 | 326 | 629 |
| 1,000 lines | 120 | 120 | 2,028 | 3,287 |
| Map, points | 120 | 120 | 112 | 167 |
| Map, 10,000 paths | 120 | 119 | 1,409 | 1,454 |
| Histogram | 82 | 83 | 248 | 254 |
| Parallel coordinates, 4 axes | 120 | 119 | 2,740 | 2,703 |

Memory is the limit here: two `Float32` columns of 100 million rows are 800 MB in the page,
and as much again on the graphics card. A scatter plot with 500 million points in one color started
in 3.7 (WebGL2) and 3.4 seconds (WebGPU), and moved with 36 and 69 pictures per second.

### Office laptop

Chromium, before → now, pictures per second.

| | WebGL2, 1M | WebGL2, 5M | WebGPU, 1M | WebGPU, 5M |
| --- | ---: | ---: | ---: | ---: |
| Scatter plot | 27 → 59 | 44 → 56 | 59 → 56 | 58 → 58 |
| Heatmap | 56 → 50 | 51 → 58 | 59 → 57 | 59 → 58 |
| Bubbles | 41 → 49 | 49 → 55 | 59 → 58 | 59 → 58 |
| 1 line | 59 → 60 | 60 → 59 | 60 → 60 | 59 → 59 |
| 1,000 lines | 4 → 44 | 2 → 45 | 5 → 59 | 4 → 60 |
| Map, points | 40 → 55 | 13 → 55 | 58 → 59 | 59 → 57 |
| Map, 10,000 paths | 6 → 54 | 8 → 55 | 5 → 54 | 8 → 56 |
| Histogram | 21 → 58 | 3 → 54 | 29 → 60 | 3 → 56 |
| Parallel coordinates, 4 axes | 2 → 45 | 3 → 41 | 6 → 59 | 6 → 58 |

Before, plots of bubbles mostly moved their last picture during a gesture, so new places at the
edges stayed empty until its end.

### Other browsers

M4 Pro, WebGL2, before → now, pictures per second. Playwright's Firefox offers no WebGPU on
macOS, and its WebKit offers none at all. Headless Firefox on Linux has no GPU, so pass
`--headed` there and run it with a display.

| | Firefox, 1M | Firefox, 10M | WebKit, 1M | WebKit, 10M |
| --- | ---: | ---: | ---: | ---: |
| Scatter plot | 120 → 120 | 120 → 120 | 60 → 60 | 60 → 60 |
| Heatmap | 96 → 120 | 96 → 104 | 60 → 60 | 53 → 60 |
| Bubbles | 94 → 119 | 120 → 115 | 48 → 57 | 46 → 60 |
| 1,000 lines | 80 → 120 | 62 → 119 | 60 → 60 | 59 → 60 |
| Map, points | 120 → 117 | 118 → 104 | 60 → 60 | 60 → 60 |
| Histogram | 13 → 119 | 1 → 100 | 60 → 60 | 11 → 60 |
| Parallel coordinates, 4 axes | 45 → 120 | 9 → 120 | 41 → 60 | 12 → 60 |

With 10 million rows, Firefox showed no new pictures of heatmaps and bubbles before while the
view moved. The plot then stood still for 0.6 and 1.1 seconds.

### Maps

Flat maps without a basemap. Paths are 10,000 tracks that slowly turn, points are the same rows
without their connections. The tables above have the frames.

```sh
pnpm benchmark:interaction --browsers chromium --charts map --lines 0,10000 --rows 1000000,100000000
```

While the view moves, a map shows a part of its points first, and the rest once it rests: after
0.1 to 0.26 seconds with 25 million rows, and 0.4 to 1.1 seconds with 100 million. In views up to
the horizon, single frames can take longer while the plot prepares another scale. On a slow
graphics card a flat map moves its last picture, which keeps the laptop at 54 to 59 pictures per second.

### Tables

A table with seven columns scrolls 2,000 rows a second, so every cell changes in every frame.
Then the overview zooms in and out. Tables are as fast as before.

```sh
pnpm benchmark:interaction --charts table --looks text,colors,elements,overview --rows 1000000,25000000
```

| Pictures per second | Text | Colors for rows and cells | Column with elements | Overview |
| --- | ---: | ---: | ---: | ---: |
| M4 Pro, Chromium, 1M to 25M rows | 120 | 120 | 120 | 120 |
| M4 Pro, Firefox, 25M rows | 120 | 120 | 119 | 112 |
| M4 Pro, WebKit, 25M rows | 60 | 60 | 60 | 60 |
| Office laptop, Chromium, 10M rows | 60 | 60 | 60 | 59 |
| Office laptop, Firefox, 10M rows | 60 | 60 | 60 | 48 |

Sorting a column of random numbers takes this long, in seconds. The page stays
usable, and shows the old order until then.

| Sort | 1M rows | 10M rows | 25M rows | 100M rows |
| --- | ---: | ---: | ---: | ---: |
| M4 Pro, Chromium | 0.02 | 0.13 | 0.25 | 0.9 to 1.2 |
| M4 Pro, Firefox | | | 0.4 | |
| M4 Pro, WebKit | | 0.12 | 0.4 | |
| Office laptop, Chromium | 0.1 | 0.9 | | |
| Office laptop, Firefox | 0.1 | 1.2 | | |

A table starts in 0.02 to 0.09 seconds at any size, since it only reads the rows that it shows.

## Selecting and linking

Times of [linked plots](../packages/m-charts/LINKED_PLOTS.md), background
selection and the density overview. The command takes about a minute, needs a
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

| | WebGPU 1M | WebGL2 1M | WebGPU 10M | WebGL2 10M |
| --- | ---: | ---: | ---: | ---: |
| Lasso, blocking | 34 → 7 | 37 → 7 | 221 → 57 | 223 → 55 |
| Lasso in the background | 11 → 8 | 37 → 9 | 79 → 45 | 223 → 60 |
| — longest time the page is blocked | 7 → 4 | 11 → 9 | 60 → 29 | 52 → 34 |
| Linked plots: first preview step | 48 → 17 | 50 → 18 | 201 → 38 | 184 → 39 |
| Linked plots: next preview steps | 21 → 6 | 21 → 6 | 5 → 6 | 1 → 4 |
| Linked plots: end of the gesture | 24 → 8 | 38 → 19 | 358 → 27 | 562 → 75 |
| Overview as points, one frame | 22 → 10 | 13 → 12 | 16 → 22 | 162 → 10 |
| Overview as density, one frame | | | 40 → 28 | 37 → 31 |

- The lasso has 200 corners and selects about three quarters of the points.
  Linked plots are a scatter plot, a histogram and parallel coordinates, all of
  which a brush on one parallel axis filters.
- A linked preview step includes the wait for the next animation frame. All plots
  follow the brush up to 10 million rows. Before, only the histogram did above 1 million,
  see `previewRowLimit`.
- WebGPU drew a sample of up to one million points before, and draws every point now.
- With 100 million rows, a rectangle or a lasso selects 16 to 28 million points in 0.09 to 0.43
  seconds in the background, and in 0.3 to 0.4 seconds with the blocking commands.
- Four WebGPU scatter plots of the same columns use 80 MB of column data at 10M
  rows with `sharedGpu`, and 320 MB without.

## Where it gets slow

- **Without a graphics card.** Remote desktops and virtual machines often draw with the
  processor. `plot.getDiagnostics().software` tells.
- **Large windows.** Four times the pixels are four times the work for the graphics card. The
  numbers above are for one pixel per CSS pixel. On a screen with two, bubbles at 10 million
  rows get 52 instead of 70 new pictures per second.
- **WebGL2 above 10 million points.** The page then draws few new pictures of points and bubbles
  during a gesture, and moves the last one instead.
- **Starting very large charts.** Bubbles, thousands of lines and parallel coordinates look at every
  row before their first exact picture, which takes 1 to 5 seconds with 100 million rows.
