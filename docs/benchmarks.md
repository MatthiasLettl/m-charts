# Data core benchmarks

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

## Results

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

## How to read them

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
