# Benchmarks

## Data core

Times of [linked plots](../packages/m-charts/LINKED_PLOTS.md), background
selection and the density overview. Run them yourself on a computer with
WebGPU:

```sh
pnpm run setup
pnpm exec playwright install chromium
pnpm benchmark:data-core
```

The command takes about a minute and prints one JSON line per renderer and row
count. Set the sizes with `M_CHARTS_DATA_CORE_ROWS`:

```sh
M_CHARTS_DATA_CORE_ROWS=25000000 pnpm test:e2e:gpu tests/e2e/dataCorePerformance.spec.ts --workers=1
```

### Results

Apple M4 Pro with 24 GB, macOS 26, headless Chromium of Playwright, December
2026. All times are in milliseconds, and medians of 5 to 10 runs except for
the first preview step, which runs once.

| | WebGPU 1M | WebGL2 1M | WebGPU 10M | WebGL2 10M |
| --- | ---: | ---: | ---: | ---: |
| Lasso, blocking | 41 | 38 | 265 | 247 |
| Lasso in the background | 16 | 41 | 90 | 271 |
| — longest time the page is blocked | 10 | 13 | 72 | 65 |
| Linked plots: first preview step | 63 | 58 | 237 | 254 |
| Linked plots: next preview steps | 23 | 22 | 5 | 1 |
| Linked plots: end of the gesture | 31 | 45 | 440 | 657 |
| Overview as glyphs, one frame | 22 | 14 | 18 | 197 |
| Overview as density, one frame | – | – | 39 | 56 |

Four WebGPU scatter plots of the same columns use 80 MB of column data at 10M
rows with `sharedGpu`, and 320 MB without.

### How to read them

- The lasso has 200 corners and selects about three quarters of the points.
  Linked plots are a scatter plot, a histogram and parallel coordinates, all of
  which a brush on one parallel axis filters.
- A linked preview step includes the wait for the next animation frame. At 1M
  rows all plots follow the brush. At 10M only the histogram does, which is why
  the steps are faster there, see `previewRowLimit`.
- The end of a gesture filters all plots on the main thread. At 10M rows that
  is a visible pause. About half of it counts the histogram bars again.
- WebGPU draws a sample of up to one million glyphs, so its glyph frame is
  faster than its density frame, which counts every point. WebGL2 draws every
  glyph.
- At 1M rows the overview shows glyphs in both modes, as density starts above
  one million visible points.
- Results depend on the device, the browser and other load. Compare runs on the
  same computer only.

## Dragging and zooming

Frames per second while a view moves for three seconds, in every browser of
Playwright:

```sh
pnpm exec playwright install chromium firefox webkit
pnpm benchmark:interaction --charts scatter,histogram --rows 1000000,5000000
```

`--browsers`, `--charts`, `--renderers`, `--rows` and `--lines` take lists. The command
prints one JSON line per combination. `gapP95Ms` is the 95th percentile of the
time between two frames, `drainMs` the work the GPU still had to do at the end,
and `browserFramesPerSecond` the limit the browser set by itself.

"Before" is version 0.2.0 with the data core, December 2026. The browsers cap
the rate at 120 frames per second on the Mac, 60 in WebKit and about 40 in
Firefox on the Linux computer.

| Scatter, frames per second | Before | After |
| --- | ---: | ---: |
| M4 Pro, Chromium, WebGL2, 5M | 51 | 120 |
| M4 Pro, Firefox, WebGL2, 5M | 45 | 119 |
| M4 Pro, WebKit, WebGL2, 5M | 48 | 59 |
| M4 Pro, all three, WebGL2, 1M | at the cap | at the cap |
| M4 Pro, Chromium, WebGPU, 5M | 120 | 120 |
| Intel HD 520, Firefox, WebGL2, 1M | 28 | 32 |
| Intel HD 520, Firefox, WebGL2, 3M | 11 | 38 |
| Intel HD 520, Firefox, WebGPU, 1M | 10 | 39 |
| Intel HD 520, Firefox, WebGPU, 3M | 10 | 38 |

### Lines

Frames per second while the view moves, with random values that go up and down
in every pixel. The rows of a table are divided equally among its lines, and
follow each other in time, so each line has its rows spread over the whole table.

```sh
pnpm benchmark:interaction --browsers chromium --charts line --lines 1,50,1000,10000 --rows 10000000
```

| Lines on an M4 Pro in Chromium | WebGPU | WebGL2 |
| --- | ---: | ---: |
| 1 line, 25M rows | 118 | 119 |
| 1 line, 10M rows | 120 | 120 |
| 50 lines, 10M rows | 118 | 87 |
| 1,000 lines, 10M rows | 78 | 92 |
| 10,000 lines, 10M rows | 12 | 15 |

With many lines, WebGL2 varies between runs: 50 lines reached 84 to 119, and 1,000
lines 72 to 95.

The first image of 25M rows appears after 0.25 seconds with WebGL2 and 0.35
seconds with WebGPU. While a view moves, many lines share wider pixel columns. At
rest they show their peaks for every pixel column again, as long as all lines
together need no more than 1.5 million points.

### Maps

Frames per second while a flat map without a basemap moves. The rows belong to
10,000 tracks that slowly turn.

```sh
pnpm benchmark:interaction --browsers chromium --charts map --lines 0,10000 --rows 1000000,25000000
```

| Map on an M4 Pro in Chromium | WebGPU | WebGL2 |
| --- | ---: | ---: |
| Points, 1M rows | 119 | 120 |
| Points, 10M rows | 118 | 120 |
| Points, 25M rows | 117 | 119 |
| 10,000 paths, 1M rows | 120 | 120 |
| 10,000 paths, 10M rows | 119 | 120 |
| 10,000 paths, 25M rows | 119 | 120 |

The first image of 25M rows appears after 0.6 seconds as paths, and after 1.5
(WebGL2) or 1.7 seconds (WebGPU) as points. Where very many points lie on top of
each other, the GPU is the limit: 1M rows on a single narrow track reached 85 to 99
frames per second. In views up to the horizon single frames can take longer while
the plot prepares another scale.

### Tables

Frames per second while a table with seven columns scrolls 2,000 rows a second, so
every cell changes in every frame, and while the overview zooms in and out.

```sh
pnpm benchmark:interaction --charts table --looks text,colors,elements,overview --rows 1000000,25000000
```

| Table | Text | Colors for rows and cells | Column with elements | Overview |
| --- | ---: | ---: | ---: | ---: |
| M4 Pro, Chromium, 1M to 25M rows | 120 | 120 | 120 | 120 |
| M4 Pro, Firefox, 25M rows | 120 | 120 | 119 | 106 |
| M4 Pro, WebKit, 25M rows | 60 | 60 | 60 | 60 |
| Intel HD 520, Chromium, 10M rows | 60 | 60 | 60 | 59 |
| Intel HD 520, Firefox, 10M rows | 60 | 60 | 60 | 48 |

120, and 60 in WebKit and on the Linux computer, are the limits of the browsers. The
overview prepares its summaries during these three seconds and is faster afterwards.

Sorting a column of random numbers takes this long, in seconds. The page stays
usable, and shows the old order until then.

| Sort | 1M rows | 10M rows | 25M rows |
| --- | ---: | ---: | ---: |
| M4 Pro, Chromium | 0.02 | 0.13 | 0.3 |
| M4 Pro, Firefox | | | 0.4 |
| M4 Pro, WebKit | | | 0.4 |
| Intel HD 520, Chromium | 0.1 | 0.9 | |
| Intel HD 520, Firefox | 0.1 | 1.2 | |

The first image appears after 0.03 to 0.09 seconds at any size, since the table only reads the
rows that it shows. The 25M rows were not measured on the Linux computer, which
has 8 GB of memory.

### Other charts

Histograms with 1M rows and parallel coordinates with 100,000 records run as
before. Playwright's Firefox offers no WebGPU on macOS, and its WebKit offers
none at all, so these combinations are not measured. Headless Firefox on Linux
has no GPU, so pass `--headed` there and run it with a display.
