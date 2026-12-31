# Development

How this repository works. What the library does and how to use it is described in the
[documentation](https://m-charts.matthiaslettl.com/docs/).

## Demo App

In each fresh checkout or worktree, use the pnpm version pinned in
`package.json`. Run these commands from the repository root. The setup script
installs the locked dependencies and writes the samples, including the three
[Zurich map archives](#map-archives), in
`apps/demo/public/data`. Use `pnpm run setup` with the explicit `run` because
`pnpm setup` configures pnpm itself.

```sh
pnpm run setup
pnpm dev
```

Run `pnpm build:vercel` to build the hosted site: the demo with the documentation below
`/docs/`. It skips local public data and limits the static output of the demo to 25 MB.
The build also writes one HTML file per page with its title, description,
canonical link and link preview from `apps/demo/src/pageMeta.ts`, plus
`sitemap.xml`, `robots.txt` and `404.html`. A new demo route needs an entry there,
and unknown URLs return status 404. `scripts/capture-start-page.ts` takes the
pictures of the link previews. Run it when the charts look different, and add new
charts to it. `apps/demo/src/capture/flightCharts.ts` draws the general picture, which
the start page, the READMEs and the documentation share. `docs/pictures/charts-wide.webp`
is the same picture in full size and `charts-tall.webp` an upright one for phones, both for
pages elsewhere. The upright one does not name the sources of the map, and in the other one
they are too small to read in a narrow place. Such a page has to name them next to the picture:
[VersaTiles](https://versatiles.org),
[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and
[ESA WorldCover 2021](https://doi.org/10.5281/zenodo.7254221)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).

The demo routes are:

- `/`: what m-charts does and what it leaves to the application, one card per chart,
  a card each for the explorer and the lab, and a first example.
  `scripts/capture-start-page.ts` takes the pictures of the page, and
  `scripts/capture-clips.ts` films the clips at the top. Run it when the explorer or
  these experiments of the lab look different. `clipScenes.ts` draws the clips of the lab.
- `/explorer`: a scatter plot or lines, histograms and parallel
  coordinates of the same rows, linked with `createPlotLink`. It starts with a
  million made-up taxi rides, or 200,000 on phones and computers with up to four
  cores or without a GPU. `?points=` sets the number of rows, up to 25,000,000, or
  100,000,000 with WebGPU and shared memory on strong computers.
  `?sample=wind` opens made-up readings of three wind turbines as lines, and
  `?sample=flights` made-up flights on a map.
  The last panel shows the rows as lines between axes, or as a table.
  Zooming changes one chart, a selection marks the same rows in all of them, and
  filters hide rows everywhere. For that the page keeps the selection itself,
  draws it with `selectedSourceIndices`, and gives only filters to the link.
  A second client data view finds the rows of filters and selections on all cores
  (`rowFinder.ts`). "Play through" moves a window through the time or another column and
  filters all charts with it for every picture. The
  first chart draws points, bubbles, a heat map or lines, and a map if the table
  has longitudes and latitudes. Files whose values follow each other in time start
  with lines. Files with places start with points, because the pictures of a map
  come from a service that learns the area in view.
  "Open your file" or dropping a file reads CSV and Parquet in a worker, without
  uploading it.
  It shows up to 100 million rows and 600 million values of a file on strong computers, 25
  and 150 million on others, and 1 and 10 million on those smaller devices. It leaves out columns that are neither
  numbers, dates nor a few repeated values. Every chart can show any column.
  The first rows of a file on a server show while the rest is on its way. Live charts cannot
  be linked, so charts of more rows start behind the running ones, take over their zoom,
  selection, filters and sizes (`ChartsState`), and then take their place.
  Old `/linked` URLs redirect here
- `/lab`: nine experiments with up to a billion rows, one of them a test of the device,
  one per file in `apps/demo/src/routes/lab`. `?experiment=` opens one of
  them. The workers of the other pages (`data/rows.worker.ts`) make all rows in the
  browser in shared memory, see the makers in `apps/demo/src/data/lab`, so nothing is
  loaded and nothing is sent. The rows of the stream come from a worker of their own.
  Only one experiment exists at a time: `useLabRun`
  starts it, ends it, and starts it again after a lost graphics card. `frameMeter.ts`
  counts the pictures a chart really draws. The device test in `deviceTest` raises the
  number of points until two runs in a row are too slow, then looks for the reason with
  a quarter of the pixels, a quarter of the points and the other renderer. Its points take
  five bytes each: two for each coordinate, on a grid, and one that tells the color. The
  test never starts by itself. It goes to 100 million points, or to 25 million on small
  devices. A button goes on to a billion, or to 250 million with WebGL2, after the graphics
  card was asked for the memory. Computers that are not known to be strong go one level at a
  time. `crashGuard.ts` keeps the results in case that the browser closes the page.
- `/m-scatter`, `/m-line`, `/m-map`, `/m-histogram`, `/m-parallel` and `/m-table`, one route per chart, plus
  `/m-scatter-fixture`, `/m-histogram-fixture` and `/m-parallel-fixture`.
  `?renderer=auto|webgpu|webgl2` (Auto by default) and the switch in the top
  bar pick the renderer; switching recreates the plot with the same data
  without a page reload. All charts draw their axes with the package's default
  axes bindings. Old `-webgpu`, `-webgpu-fixture` and
  `/m-scatter-webgpu-streaming` URLs redirect with `renderer=webgpu` and keep
  the 1M dataset those routes opened by default
- Data parameters work the same on both renderers:
  - `?points=1000000|10000000|25000000|100000000` sets the number of rows, a million without
    it. The controls offer what the device has memory for. Every other number works in a link.
    On strong computers with WebGPU and shared memory, the map can have 250 million rows,
    and all other pages a billion. These have compact columns
    (`data/largeRows.ts`, `useLargeSizes`) and three filters. Chrome allows about 2.1 GB for
    one shared array, so a billion rows have at most two bytes per value, and the table then
    has no row colors and formulas. A page whose chart keeps the rows on the graphics card asks
    it for the memory before it makes them. With so many rows, no page reads `sourceIndices` of
    a selection or `getSelection` of a link, which could take 4 GB.
  - `?formulas=1` turns on "Everything at once": every row gets its look, filters and own
    columns from formulas, which `data/formulas` turns into rules of the client data view.
    One kernel of the library runs up to 64 steps, and longer formulas are slow, so
    `demoFormulas.test.ts` keeps the presets below that.
  - `?tables=multi` adds the secondary tables; `/m-histogram?histMode=bar`
    shows pre-aggregated bars.
  - `/m-line` shows the measurements of a wind turbine. `?turbines=50`
    draws 50 lines from a series column, and `?viz=area` fills them.
  - `/m-map` shows a day of flights.
    `?basemap=versatiles|satellite|openfreemap|none`, `?projection=globe`,
    `?terrain=true`, `?heights=ground|real|raised` and `?gestures=charts|maps` set the
    look, and `?map=` holds longitude, latitude, zoom, bearing and pitch. With
    `basemap=none` the page asks no map service for anything. The default source
    is `online`. With `?source=zurich` or `?source=local` the map is flat and
    stays within the archive bounds. Use `basemap=satellite` for aerial imagery.
    Local file names, contents and view coordinates stay out of the address.
  - `/m-table` shows taxi rides and has histograms above the table
    that filter it with a left drag and select rows with a right drag. `?sort=`,
    `?columns=`, `?gestures=charts|tables`, `?cells=on`, `?rowColor=mark|background|text`,
    `?checkboxes=off` and `?view=overview` set its look, and `?webgpuData=stream-local`
    appends rows live. `?table=people` searches up to 10 million different names, one filter
    for every key.
  - `?webgpuData=stream-local` shows the same rows while the workers make them, also with
    `tables=multi`. `?webgpuData=stream-http` fetches 100,000 rows in four files without
    telling the chart how many come. `?webgpuData=stream-function` reads the
    response of a Vercel Function.
- Scatter also demonstrates multiple draggable X reference lines:
  `Alt`/`Option` + double-click creates one through a host-owned naming flow,
  `Escape` cancels naming or renaming, `Shift` + hover inspects it, and the
  sidebar supports rename, individual deletion, and clear-all. Canonical
  timestamp references survive compatible time-axis changes and remain stored
  but hidden on incompatible X axes.
- Parallel committed axis ranges use `pf.<axis>.min`/`pf.<axis>.max` and
  survive reload.
- The pulse button in the top bar shows live numbers: the rows, the renderer, the cores, and
  how long the last step took (`state/liveNumbers.ts`). A step starts with an input and ends
  with the frame after the next picture of a chart. Off, they measure nothing.
- `?theme=light|dark` works on demo routes. Without it, the demo follows the
  light or dark mode of the device
- `?lang=de` shows the demo in German. Without it, the demo is English

Each single-chart route shows the plot beside an inspector: dataset and viewport
controls and a short "How to interact" guide come first. The client data
pipeline, advanced gestures, and diagnostics stay collapsed until opened. A top
bar holds the renderer switch and links back to the overview, the
repository, the language, and the theme choice (system, light or dark). On
`/m-table` the switch is in the inspector and selects the renderer of the histograms.

The English text in the code is also the key of its translation. The German texts
are in `apps/demo/src/intl/texts`, one file per page, and `t('English text')` shows
them with [`@ccssmnn/intl`](https://github.com/carlassmann/intl). TypeScript reports
a text that has no translation.

### Where the rows come from

The pages make their rows themselves, in up to ten workers at the same time. Nothing is
loaded, stored or sent.

| File in `apps/demo/src/data` | What it does |
| --- | --- |
| `rowMaker.ts` | What a maker of rows is, and random numbers and angles that are the same in every browser |
| `benchmarkRows.ts`, `windTurbines.ts`, `flights.ts`, `rideTable.ts`, `taxiRides.ts` | The makers |
| `rows.worker.ts`, `loadRows.ts` | The workers, and what a page calls: `loadRows` for all rows, `makeRowChunks` for a stream |
| `scatterData.ts`, `histogramData.ts`, `parallelData.ts` | The rows of `benchmarkRows.ts` for these three charts, at once or as a stream |

- A maker fills chunks of 65,536 rows. A chunk only depends on its number, so any number of
  workers makes the same rows. `tests/unit/rowMaker.test.ts` keeps a checksum of them.
- The workers write into one `SharedArrayBuffer`. Browsers only allow that for pages with the
  headers `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.
  `vercel.json` sends them for everything but `/docs`, and `vite.config.ts` in development. Such a
  page only loads files from other sites if they allow it, as the map services do. Without the
  headers, the workers send copies.
- Makers use neither objects per row nor `Math.sin` and the like, which browsers may round
  differently. One loop per column and flat arrays make them fast.
- Row ids and table names are made when somebody asks for them, see `createLazyIndexedArray`.
- `routes/pages.tsx` loads the code of a page and starts the workers before React renders. If
  React itself had to wait for the code, it would hold back the page for 300 ms.
- Another size, table mode or stream starts the plot anew inside the same document,
  see [DataPage](../apps/demo/src/routes/DataPage.tsx). The map page keeps local
  files across these changes and releases them when the visitor leaves the route.

`pnpm generate:data:local` writes the ready-made bars, HTTP stream and map archives
to `apps/demo/public/data`. That folder is ignored by git.
`pnpm generate:data` writes files of records for tests, which make them on their own, and
`pnpm generate:data:benchmark` the large ones for `pnpm benchmark:histogram:custom` and
`pnpm benchmark:parallel:custom`.

For a real server-response integration example, all charts but the map and the table
support `?webgpuData=stream-function`. This opt-in mode fetches a fixed
5,000-record JSON `ReadableStream` from `/api/webgpu-stream`, validates its
protocol, and incrementally maps `response.body` to typed chart
batches. Query parameters cannot increase the function payload. See the
[server-function streaming guide](server-function-streaming.md) for the
protocol, cost boundary, local development, Vercel configuration, and
post-deployment checks.

### Map archives

`pnpm --filter @m-charts/demo prepare:maps` prepares just the Zurich samples.
Setup runs it for `public/data`. A regular `pnpm build` copies the samples
present there and never needs a map provider. CI and package releases can
build without sample data. `pnpm build:vercel` always prepares and verifies
all three archives in `dist/data` before checking the hosting budget.

The extractor looks for the expected SHA-256 digests in
`node_modules/.cache/m-charts` and `apps/demo/public/data`. Keep a copy of
the three downloads from a verified build in either directory for offline use.
For a fresh build you can also set `M_CHARTS_MAP_ORIGIN` to an HTTP(S) origin
serving those exact files under `/data/`, for example a running preview of
that build. This is a build setting only. For each file still missing, the
extractor requests the indexes and selected tiles from the original providers
over HTTPS using byte ranges. It never downloads the planet files.

If extraction fails or the result has changed, a Vercel production build can
recover that file from the last published demo. This requires the
[system variables](https://vercel.com/docs/environment-variables/system-environment-variables)
`VERCEL_ENV=production` and `VERCEL_PROJECT_PRODUCTION_URL`. Local builds and
PR previews have no automatic fallback to production. Every copy must match
the expected size, SHA-256 and embedded notices. Until the first release,
only local copies, an explicit mirror and the original providers are available.
If this last setup step fails, the dependencies and other demo data are
already installed. Once a verified copy is available, rerun just
`pnpm --filter @m-charts/demo prepare:maps`.

| PMTiles file | Zoom | Tiles | Bytes |
| --- | --- | ---: | ---: |
| `zurich-map.pmtiles` | 11–13 | 51 | 3,045,357 |
| `zurich-aerial.pmtiles` | 11–13 | 51 | 2,913,102 |
| `zurich-terrain.pmtiles` | 11–12 | 16 | 1,352,945 |

The box from the airport to the lake fits the 3D approach. The files take
7,311,404 bytes of the 25 MB demo budget. Serve them as static files with byte ranges.
In the browser, check for `206 Partial Content` and `Content-Range` in the
network panel. A full file download is a separate action. Requests and bytes
count towards the site's [Hobby allowances](https://vercel.com/docs/plans/hobby)
of 1 million CDN requests, 100 GB of data transfer and 10 GB of origin transfer
per month. The [CLI upload limit](https://vercel.com/docs/limits) applies to
source files. Vercel builds these archives after checkout.

[prepare-maps.ts](../apps/demo/scripts/prepare-maps.ts) reads the original
tile bytes with [PMTiles](https://pmtiles.io/typedoc/classes/PMTiles.html)
and the [VersaTiles container reader](https://github.com/versatiles-org/node-versatiles-container).
It writes one small [PMTiles v3 directory](https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md)
per archive. The build needs no native converter.

[Protomaps](https://docs.protomaps.com/basemaps/downloads) retains the last
build of each patch. [VersaTiles](https://docs.versatiles.org/guides/download_tiles.html)
and [Mapterhorn](https://mapterhorn.com/data-access/) can replace their files in
place. Review any changed extract before publication. Before updating hashes
in the extractor and sizes in `zurich.ts`, check the imagery at each zoom and the
[Mapterhorn coverage index](https://mapterhorn.com/attribution/) for every
tile, including the edges. Review redistribution rights and update the
visible credits and [notices](../apps/demo/public/zurich-sources.txt).
Each archive carries those notices in its metadata. Even a notice-only
edit requires rebuilding all three. Move the old `zurich-*.pmtiles` files
out of both directories above, unset `M_CHARTS_MAP_ORIGIN` and run
`prepare:maps`. It reports the new size and digest at the first mismatch.
Update that entry after review, then repeat for the remaining files.

The demo loads the PMTiles protocol only on demand. Files and URLs must provide
PMTiles v3 with uncompressed or gzip data. The style uses the
[Protomaps v4 schema](https://docs.protomaps.com/basemaps/layers), including
`kind` in `roads`, `places` and `water`. Raster tiles are square, 256 or 512 px.
Images may be JPEG, PNG or WebP. Elevation uses lossless WebP or PNG with
`encoding: terrarium`, `tile_schema: dem/terrarium` or Mapterhorn attribution.
Use a direct HTTPS URL under **Your sources**. The browser requests byte
ranges without credentials or a referrer. The host must return `206` and
[allow the demo origin](https://docs.protomaps.com/pmtiles/cloud-storage).
Expose `Content-Range` and a strong `ETag` so the demo can check offsets and
detect a replacement. Prefer a versioned archive. The demo accepts HTTP
when served over HTTP for local testing. No URL is read from the page link.
The optional worldwide URLs in `archives.ts` only fill the form. When
changing one, verify range access and the visible credits, check the
[provider notices](../apps/demo/public/world-sources.txt) and update them.
Both [Mapterhorn archives](https://mapterhorn.com/data-access/) share the
same attribution. Imagery uses lossy WebP and terrain uses lossless WebP.
Test all three with `pnpm test:e2e:gpu tests/e2e/mapArchives.spec.ts`.

### Demo pipeline controls

The resident WebGPU and WebGL2 demos share the pipeline
panel, row/rule summary, rule controls, diagnostics, and state download/import.
Range/category/boolean/text presets and affine/difference transforms update their
existing rule; calculations and style presets append rules. Histogram and
parallel keep separate numeric-field controls, including source/result range
bounds and difference ordering. Scatter retains its glyph channels and selection
menu; histogram and parallel expose color and opacity.

Keep-inside/outside actions (Alt+I / Alt+O outside editable controls) freeze source
row identities and clear the selection after applying. Histograms resolve the
selected bins to exact source rows on demand, even for large categories.
Reset all clears pipeline rules and selection, restores dataset styling, and
resets the chart viewport.
Transform edits and successful imports fit the chart's projected values; histogram
fits the complete resident domain before calculating the visible bins.

Run the UI regression checks with:

```sh
M_CHARTS_ENABLE_WEBGPU_E2E=1 pnpm test:e2e tests/e2e/clientPipelineControls.spec.ts --workers=1
```

Set `M_CHARTS_E2E_PORT` to use a different test-server port when 5176 is occupied.

### Test streams by hand

The streaming demos show following/paused state, Fit once, Pause/Resume following,
and Show all / Resume following. The application wires those controls to the
library API. Saved URL zooms remain paused on load.

Development-only test controls (ignored by production builds):

- `__e2eStreamDelayMs=1000`: pace batches on all streaming demos (0–5000 ms).
- `__e2eStreamUnknownDomain=1`: use batch-derived scatter axis bounds to exercise
  unknown-domain growth while retaining axis labels/encoding.

Example: `/m-scatter?renderer=webgpu&points=1000000&webgpuData=stream-local&__e2eStreamDelayMs=1000&__e2eStreamUnknownDomain=1`.

Verify growth, zoom/pan while batches arrive, preservation of that viewport,
resumption to the newest bounds, fit-once remaining paused, and a saved zoom
surviving reload. Repeat histogram with `aggregationBackend=typescript` and the
Rust/WASM backend selected in the UI. Parallel uses its prepared full domains.

## Documentation

`apps/docs` holds the documentation, built with
[Astro Starlight](https://starlight.astro.build) and served below `/docs/`:

| Path | Content |
| --- | --- |
| `content/en`, `content/de` | The pages. English is the source, and every page has a German one. |
| `src/examples` | The running examples. Their code is also what the pages show. |
| `pages.ts` | The sidebar, and which pages become which guide of the npm package. |

```sh
pnpm docs:dev         # the site with live reload
pnpm docs:generate    # writes the guides in packages/m-charts, such as SCATTER.md and llms.md
pnpm docs:check       # what CI checks
pnpm test:docs        # builds the site and tests it in a browser
pnpm docs:translated guides/scatter   # marks a German page as up to date
```

`SCATTER.md`, `llms.md` and the other guides in `packages/m-charts` are made from the
English pages. Do not edit them. Only the READMEs, `LICENSE` and `THIRD_PARTY_NOTICES.md`
are written by hand.

Pages are Markdown with a few directives, each on a line of its own:

| Directive | Shows |
| --- | --- |
| `::example{name="lines" height="420"}` | A running example and its code, or only the chart with `code="false"` |
| `::api{name="LinePlotOptions"}` | The fields of a type, from the comments in the source. `only` and `omit` select some. |
| `::type{name="ClientDataFilter"}` | A type as code |
| `::code{name="hover"}` | A code block of the English page, so that a German page does not repeat it |
| `::source{name="drawOverlays"}` | A file from `src/examples/parts` |
| `::download{}` | The box for coding agents, with the download of everything and the prompt from `agentPrompt.ts`, which the start page of the demo shows too |

Every TypeScript block of an English page has a name, as in ` ```ts hover `. The check adds
imports and the variables that the text explains, and compares the block with the
library. The tables of the reference are English in both languages.

After a change of an English page, change the German one as well, then run
`pnpm docs:translated` with its name. Until then `pnpm docs:check` fails. It also finds
broken links, code that does not match the library, and guides in the package that are out
of date.

Link a source where a page states something that is not ours: a browser API, a standard, a
paper or a measurement by others. Read the source before you link it.

## Logo

`docs/logo` has one drawing per size, each in one color with its margin included:
`mark.svg` from 48 pixels, `small.svg` for 24 to 32, `tiny.svg` for 16. A tile behind it
is filled to its edges and has corners of 22 percent. The headers use `small`, the tab icons
`tiny`. `scripts/capture-start-page.ts` puts `mark` into the link previews and the icon for
phones.

## Repository structure

```text
packages/m-charts        the npm package
packages/m-charts-wasm   the counting code in Rust
apps/demo                the demo
apps/docs                the documentation
tests/unit, tests/e2e    tests
docs                     notes for people who work on this repository, and the logo
```

The engine keeps the state of a chart. The application talks to it through commands, updates
and events, and bindings turn input into commands.

![Data, engine, renderers and application of a chart](custom-plot-architecture.svg)

- `packages/m-charts/src/plot-engine/core` provides chart-agnostic browser
  primitives: typed emitters, disposables, normalized DOM input, brush metadata,
  resize lifecycle, WebGL2 context helpers, geometry, metrics, and RAF scheduling.
- `packages/m-charts/src/plot-engine-webgpu/core` provides WebGPU adapter/device
  setup, capability diagnostics, device-limit snapshots, and timestamp profiling.
- `packages/m-charts/src/<viz>/core` is pure visualization logic: typed data
  contracts, buffer builders, domains, transforms, hit testing, selection math,
  aggregation, formatting, and backend-specific renderer helpers.
- `packages/m-charts/src/<viz>/engine` is the reusable plot API. It takes a
  host element, creates its canvas or canvases, owns a backend-neutral renderer
  lifecycle, exposes
  `plot.commands`, emits typed events through `plot.on(...)`, accepts
  `plot.update(...)`, and supports attachable bindings with `plot.use(...)`.
- `packages/m-charts/src/<viz>/engine/default...Bindings.ts` translates
  normalized pointer, wheel, and keyboard input into engine commands. These
  bindings are optional; another product can replace or extend them without
  changing the renderer.
- Demo routes in `apps/demo` are app glue. They load datasets, adapt data, store
  URL/search state, render sidebars and overlays, materialize selected IDs,
  handle export policy, and subscribe to engine events.

Maps have a camera instead of axes, so `m-map` has an engine of its own. It shares
selection, client data views and streams with them through `xy-plot`. A table has
neither, so `m-table` has its own engine as well. It draws on a normal canvas, and
there is no WebGPU or WebGL2 version of it.

Scatter plots and lines share one engine, `packages/m-charts/src/xy-plot`: axes,
viewport, gestures, selection, reference lines, client data views and streams of
any chart with an X and a Y axis. The charts add what they draw and hover, and do
not import each other.

The shared engine accepts a backend adapter for renderer construction and
context/device lifecycle. `m-scatter-webgpu` supplies WebGPU and the existing
`m-scatter` factory WebGL2, without importing either renderer into the shared
engine. Lines and maps follow the same split with `m-line-webgpu` and `m-line`,
and `m-map-webgpu` and `m-map`.
Renderer implementations remain in their respective `core` packages.

The WebGPU entry point re-exports the WebGL2 scatter contract and keeps the same
factory aliases, shared option shape, bindings, overlays, commands, events,
callback payloads, and shared CSS hooks. Existing integrations can switch the
import from `@matthiaslettl/m-charts/m-scatter` to `@matthiaslettl/m-charts/m-scatter-webgpu`; WebGPU startup
and device recovery then report through the shared lifecycle events. Its
creation-only renderer options and asynchronous startup gates are the documented
backend-specific additions.
The histogram engine follows the same separation: `m-histogram-webgpu` brings the
asynchronous WebGPU renderer and is an export/type superset of `m-histogram`,
which remains the unchanged WebGL2-compatible entry point.
Both support the creation-only aggregation backend selector.
Parallel follows the same compatibility model: `m-parallel-webgpu` injects
asynchronous compute-shader density, exact selection finalization, rendered-line
hover, and axis viewport rendering, while `m-parallel` retains WebGL2 with
pairwise density aggregated in float textures. Both share the density bins,
colors, automatic mode choice and creation options.
Parallel Shift-hover through `@matthiaslettl/m-charts` highlights every active record within 3 CSS pixels
of the pointer (or a caller's tighter tolerance), including overlapping paths
that diverge on other axes. The demo shows the full match count and reserves
individual axis labels for a single match. Inspection adds optional
`sourceIndices` and `hitRadiusPx`; existing nearest-record fields remain compatible.
Dense hover groups combine GPU picking and segment projection in one pass with
screen-bounded geometry storage. Hover draws reuse this GPU result without
re-uploading membership or scanning the dataset again. Parallel client controls retain worker-packed upload pages and
lazy semantic columns to avoid blocking large-dataset startup.

### Drawing many rows

A picture stands for every row, and the work depends on the pixels. Each chart has its own way
there, in its `core` folder. The comments in the files name the papers behind them.

| Chart | How | Start reading at |
| --- | --- | --- |
| Scatter points, map points | Draws rows in phases and leaves out marks that others cover | `plot-engine/core/coverage.ts`, `webglCoverage.ts`, `plot-engine-webgpu/core/coverage.ts` |
| Heatmaps, bubbles | Count all rows in slices, then draw a few thousand marks | `m-scatter/core/heatmap.ts`, `bubbles.ts`, `bubblePlaces.ts` |
| Density overview | Adds up all points per block of pixels on the GPU | `m-scatter/core/densityOverview.ts` |
| Lines | Prepared peaks per pixel column, in pictures that the GPU moves | `m-line/core/lineLevels.ts`, `linePicture.ts`, `lineCover.ts` |
| Map paths | Prepared levels without details below a pixel | `m-map/core/pathDetail.ts` |
| Maps on a slow GPU | Move the last picture on its ground, and draw the next one in steps | `m-map/core/movingImages.ts` |
| Histograms | Order the values once, then look up each bin | `m-histogram/core/valueOrder.ts`, `orderedRanks.ts` |
| Parallel coordinates | Count the rows between two axes per pair of pixels, on the GPU | `m-parallel/core/lineField.ts`, `lineCounting.ts` |
| Linked plots | Look only at the rows that a brush adds or removes | `plot-link/previewFrames.ts` and the client views |

Some rules hold for all of them:

- A moving view never waits. The last picture moves, and a new view does not cancel the picture
  in work.
- Work on many rows is a generator that yields every few milliseconds. `workRun.ts` and
  `pauses.ts` run it between two frames. GPU work comes in parts as well, sized by its measured time.
- A picture at rest is exact, except for maps with more than 4 million rows of paths or 500,000
  directions. Tests compare it with a plain drawing of every row, in both renderers.

Keep reusable `core` and `engine` modules independent of React, React Router,
demo routes, generated fixtures, app state, theme modules, local environment
setup, and app-only code. This is the boundary that makes every chart copyable.

See [Adding a visualization type](adding-visualization-type.md) for a new chart.

## Validation

Install Rust with [rustup](https://rust-lang.org/tools/install/). The repository's
`rust-toolchain.toml` selects Rust 1.98.1, the `wasm32-unknown-unknown` target,
rustfmt, and Clippy automatically. Restart your terminal after installation, or
run `. "$HOME/.cargo/env"` in the current shell.

The exact compiler version matters because `pnpm build` compares the compiled
WASM binary with the checked-in artifact. The build maps Cargo registry source
paths to `/cargo/registry/src` so dependency panic messages are independent of
the developer's home directory. When intentionally upgrading Rust,
update the toolchain pin, run `pnpm build:aggregation-wasm`, and validate the
regenerated binary with `pnpm test:unit` and the WebGPU browser checks.

Use the narrowest useful check while iterating, then run broader validation for
shared behavior:

```sh
pnpm typecheck
pnpm lint
pnpm lint:rust
pnpm check:aggregation-wasm
pnpm test:unit
pnpm docs:check
pnpm test:docs
pnpm test:e2e
pnpm build
```

Task-specific documentation changes should at least pass:

```sh
pnpm typecheck
pnpm lint
```

### Browser tests

After `pnpm run setup`, install Chromium with `pnpm exec playwright install chromium`
if the matching Playwright browser is missing. Linked worktrees normally share
the browser cache. GPU validation requires a working graphics driver and a
hardware WebGPU adapter.

```sh
pnpm test:e2e:gpu tests/e2e/gpuAdapter.spec.ts
pnpm test:e2e:gpu
```

The first command reports the WebGPU adapter and WebGL2 renderer. The second
runs the full browser suite. Both start their own demo server and run headless.
On macOS, GPU tests use full Chromium in headless mode for WebGPU canvas
screenshots. Install the full browser with the command above even if you
already have the headless shell. To see the browser while debugging, run
`pnpm test:e2e:gpu --headed`. Set
`M_CHARTS_E2E_PORT` when another worktree is using port 5176.

Playwright chooses the worker count by default. To limit GPU memory use per
clone, set `git config --local mcharts.gpuWorkers <count>` to a positive integer.
Linked worktrees share this setting. Pass `--workers=N` to override it for one
run or use `git config --local --unset mcharts.gpuWorkers` to restore the default.

To exercise both scatter renderers through the last batch of a 10M-point stream
and include the 10M-row parallel memory test, run the following on a GPU host
with enough memory.

```sh
M_CHARTS_ENABLE_PARALLEL_10M_E2E=1 M_CHARTS_STREAM_E2E_POINTS=10000000 M_CHARTS_STREAM_E2E_FULL=1 pnpm test:e2e:gpu --workers=1
```

`tests/e2e/randomChanges.spec.ts` changes every chart at random, also with the mouse, and compares it with a new chart that gets the last
state at once. With a graphics card, both also have to tell the same about the same gestures. A chart with hidden rows is compared with
one that only gets the others, which finds faults that every chart has. The full suite runs a few of these sequences. After a change of what a chart keeps between two frames, run more of them:

```sh
SEEDS=50 pnpm test:e2e:gpu tests/e2e/randomChanges.spec.ts
```

For interactive testing, run `pnpm test:e2e:gpu:ui` and open
[Playwright UI](http://127.0.0.1:5187/). Playwright's Chromium renders the
charts even if the browser displaying the controls lacks WebGPU.
For a second UI, use a separate UI port as well as a separate demo server
port, for example `M_CHARTS_E2E_PORT=5177 pnpm test:e2e:gpu:ui --ui-port=5188`.

### Client pipeline release checks

Client filters remain a generic AST; application query parsing stays outside the
library. Scatter interaction filtering and histogram aggregation consume row masks
without copying source coordinate columns. Histogram client views reuse
unchanged sorted indexes across filter and style edits with `@matthiaslettl/m-charts`
and fixed WebGPU. On fixed WebGL2, set `aggregationBackend` explicitly to
enable reuse. Scatter theme changes retain GPU source buffers.
Difference overflow becomes a missing value. All three demos support
pipeline import/export, rule enable/reorder, and style presets over the selected base.

Before release run `pnpm test:release` on a WebGPU-capable machine. It includes
actual-GPU regression tests, `pnpm benchmark:renderers` and
`pnpm benchmark:client-view` at 1M/10M/25M rows.
GPU plots expose `waitForGpuIdle()` for submitted-work fencing. Scatter/parallel
client diagnostics include `totalSourceUploadBytes` and `sourceBufferBuildCount`.

### Pages for a single measurement

For direct access with WebGPU, start `pnpm dev --host 127.0.0.1 --port 5181` and open:

- `/@fs/<absolute-repository-path>/tests/browser/clientDataView.html`
- `/@fs/<absolute-repository-path>/tests/browser/clientViewPerformance.html?rows=1000000`

Repeat the performance page with `rows=10000000` and `rows=25000000`. It constructs
in-memory fixtures and disposes each plot/worker before the next chart. It reports
three samples per operation, p95 (the maximum with three samples), evaluator
time, longest frame gap, newly retained coordinate bytes, GPU uploads, and WASM
setup bytes. Timing covers worker evaluation, projection, GPU submission/fencing,
and presentation frames; it excludes startup/reset. Coordinate allocation counts
are not a measurement of all temporary JS/worker allocations or peak heap usage.

Conservative smoke budgets are 1000/5000/10000 ms for 1M/10M/25M rows. These detect
large regressions, not a product responsiveness guarantee. Set `budgetMs` and
`samples` in the page URL, or `M_CHARTS_CLIENT_PERF_BUDGET_MS` for
`pnpm benchmark:client-view`, to enforce your deployment device's latency SLO.
Run performance gates without other GPU workloads. Structural assertions always
require zero coordinate allocations for filter/style edits, no source rebuilds,
and mask-only histogram/parallel density filtering.

## Benchmarks

Benchmark helpers are separate from normal validation:

```sh
pnpm benchmark:scatter:custom
pnpm benchmark:scatter:webgpu
pnpm benchmark:histogram:custom
pnpm benchmark:histogram:webgpu
pnpm benchmark:parallel:custom
pnpm benchmark:parallel:webgpu
pnpm benchmark:renderers
pnpm benchmark:data-core
pnpm benchmark:interaction
pnpm benchmark:operations
pnpm benchmark:streaming
pnpm benchmark:files
pnpm benchmark:demo
```

`pnpm benchmark:operations` measures each step of working with a chart: starting, zooming, selecting,
filtering, coloring and linking. `--shared` lets all cores test rows, and `--styled` gives every row a look of
its own, three filters and two formulas. `--profile --step filter` lists the functions that take the most time in
one step.

`pnpm benchmark:streaming` measures how fast rows of a stream show and whether the page answers meanwhile. With
`--server`, they come from a server on this computer.

`pnpm benchmark:files --files rides.csv` measures how long the explorer of the built demo takes to open CSV and
Parquet files.

`pnpm benchmark:demo` measures what a visitor of the built demo waits for, per page and size.

The comment at the top of each of these four scripts lists its options. Run them one at a time, as everything
else that a computer does distorts the numbers.

`pnpm benchmark:data-core` measures linked plots, background selection and the
density overview at 1M and 10M rows. [docs/benchmarks.md](benchmarks.md)
has results and explains them.

`pnpm benchmark:interaction` measures frames per second while a view moves, in
Chromium, Firefox and WebKit. [docs/benchmarks.md](benchmarks.md) covers
its options and results as well.

`pnpm benchmark:renderers` runs one Chromium worker on a real GPU, with
100,000 rows per renderer and chart, at normal speed and with 4× CPU
throttling. It measures setup through a settled frame, the 95th percentile
of 20 viewport changes and sampled V8 plus backing-store growth. Each
interaction includes two animation frames and a GPU fence. The regression
limits are 8 s, 500 ms and 256 MiB. CPU throttling does not emulate a slower
GPU. CDP heap samples exclude GPU memory and can miss short-lived peaks.
