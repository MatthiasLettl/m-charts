# Adding A Visualization Type

Follow the shape of the existing packages when adding a new chart family. For a
chart with an X and a Y axis, `m-line` is the shortest example.

## Renderer parity

Expose each new chart through the renderer-neutral `src/plots` factories, which the
root `@matthiaslettl/m-charts` entry re-exports. Keep one framework-neutral
engine for commands, bindings, overlays, events and row identities. Implement
the rendering paths for WebGPU and WebGL2. Keep renderer-specific resource
management and tuning inside each backend. Include the same interactions,
resident pipeline and stream controls on both renderers of the chart's demo
route, and offer framework-free default axes as an opt-in binding. `m-table` is the
exception: it draws text, which browsers do best on a normal canvas, so it has one
renderer and no `renderer` option.

Exercise the common contract on both backends in `rendererContracts.spec.ts`,
including automatic startup failure, explicit choice and disposal. Add the
chart to the source-copy test and renderer benchmark. The public API fixture
is a compatibility floor. Extend it for new public names and preserve existing
signatures and aliases. Run `pnpm test:release` on real GPU hardware.

## Package Shape

Create a new visualization subtree under `packages/m-charts/src`:

```text
packages/m-charts/src/m-<viz>/core
packages/m-charts/src/m-<viz>/engine
packages/m-charts/src/m-<viz>/adapters
packages/m-charts/src/m-<viz>/react
packages/m-charts/src/m-<viz>/testing
```

Only `core` and `engine` should be required for the reusable library. Add
`adapters`, `react`, `testing`, or worker folders only when the visualization
needs them.

## Core

Put framework-neutral visualization logic in `core`:

- Typed input contracts and normalized data shapes.
- Typed-array buffer builders.
- Domains, transforms, layout, and formatting.
- Hit testing, hover or inspection lookup, selection math, and aggregation.
- Backend-specific renderer helpers and renderer-owned draw data.

Do not import React, React Router, demo routes, generated fixtures, app state,
theme modules, environment setup, or app-only code from `core`.

## Engine

Put the reusable plot API in `engine`:

- `create<Viz>Plot(host, options)`.
- Public option, command, event, snapshot, and binding types.
- Canvas, resize, renderer context/device, render-loop, and dispose lifecycle.
- `plot.commands`, `plot.on(...)`, `plot.update(...)`, `plot.use(...)`, and
  `plot.dispose()`.
- Plain overlay descriptors for host-rendered UI.

Define the command/event/update contract before adding demo route glue. Decide
which state changes are semantic commands, which fields are controlled through
silent `update`, and which documented exceptions emit events from `update`.

## Bindings

Add default bindings only for reusable interaction behavior. Product shortcuts,
URL policy, export behavior, popovers, diagnostics, and persistence belong in
the host app or demo route.

Bindings should translate normalized pointer, wheel, and keyboard input into
commands or controlled updates. They should be replaceable or supplementable
through `plot.use(...)`.

## Adapters And Routes

Add adapters only when they translate a known source data shape into package
contracts. Do not let demo data shapes leak into `core`.

Add a demo route under `apps/demo` when the visualization needs a product-shell
example. A hidden fixture route is useful when it proves the engine can run from
direct typed inputs without route data loading.

Demo routes may own React state, URL/search params, generated data loading,
sidebars, overlays, export policy, theme state, diagnostics, and e2e hooks.
Those concerns must stay out of reusable `core` and `engine` modules.

## Shared Helpers

Keep `packages/m-charts/src/plot-engine/core` visualization-agnostic:
lifecycle, typed events, input normalization, RAF scheduling, disposables,
resize and WebGL2 helpers, brush metadata, metrics, and primitive geometry.
Keep WebGPU adapter/device lifecycle and profiling in
`packages/m-charts/src/plot-engine-webgpu/core`. A visualization that supports
multiple renderers should inject backend construction into a shared engine, as
scatter does, instead of importing both renderers into that engine.

Charts with an X and a Y axis build on `packages/m-charts/src/xy-plot`. It has the
engine, viewport math, default bindings and axes, selection, reference lines,
client data views and streams. A chart passes an `XyChart` with what is its own:
domains, hover, extra commands and names. It must not import another chart, which
`tests/unit/xyPlotBoundary.test.ts` checks, and `xy-plot` must not import any of
them. Add behavior there only when every such chart can use it.

Non-Cartesian visualizations should own their coordinate model in their own
`core` package. `m-map` is the example: it owns projection, longitude and latitude,
wrapping, zoom levels and projection-aware hit testing, and still reuses the shared
lifecycle, input, scheduling, events, and from `xy-plot` selection, client views
and streams.

## Validation And Documentation

Add boundary tests that prevent reusable `core` and `engine` code from importing
demo routes, React-only code, generated fixtures, environment setup, or app-only
modules.

Update documentation when the public API, interactions, commands, events,
validation commands, routes, or migration behavior changes:

- A guide and a reference page in `apps/docs/content/en` and `apps/docs/content/de`, listed
  in `apps/docs/pages.ts`, with a running example in `apps/docs/src/examples`.
  [Documentation](development.md#documentation) describes how.
- The table of charts in `README.md` and `packages/m-charts/README.md`.
- `CHANGELOG.md` for notable public changes.

Use the narrowest useful check while iterating, then run broader validation for
shared behavior:

```sh
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm docs:check
pnpm test:e2e
pnpm build
```
