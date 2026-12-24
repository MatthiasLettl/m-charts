# Source-Copy Examples

These examples are small TypeScript snippets for hosts that copied the required
`packages/m-charts/src` slices into their own app. They intentionally avoid npm
package imports and demo app imports.

Assumed host layout:

```text
src/vendor/m-charts/plot-engine
src/vendor/m-charts/client-data-view
src/vendor/m-charts/plot-engine-webgpu
src/vendor/m-charts/xy-plot
src/vendor/m-charts/m-scatter/core
src/vendor/m-charts/m-scatter/engine
src/vendor/m-charts/m-scatter-webgpu/core
src/vendor/m-charts/m-scatter-webgpu/engine
src/vendor/m-charts/m-line/core
src/vendor/m-charts/m-line/engine
src/vendor/m-charts/m-line-webgpu/core
src/vendor/m-charts/m-line-webgpu/engine
src/vendor/m-charts/m-map/core
src/vendor/m-charts/m-map/engine
src/vendor/m-charts/m-map/adapters
src/vendor/m-charts/m-map-webgpu/core
src/vendor/m-charts/m-map-webgpu/engine
src/vendor/m-charts/m-histogram/core
src/vendor/m-charts/m-histogram/engine
src/vendor/m-charts/m-histogram-webgpu/core
src/vendor/m-charts/m-histogram-webgpu/engine
src/vendor/m-charts/m-parallel/core
src/vendor/m-charts/m-parallel/engine
src/vendor/m-charts/m-parallel-webgpu/core
src/vendor/m-charts/m-parallel-webgpu/engine
src/vendor/m-charts/m-table/core
src/vendor/m-charts/m-table/engine
```

Each example imports from `./vendor/m-charts/...` as a placeholder. Rewrite the
relative prefix to match the file location in your app after copying.
Copy chart `adapters`, scatter `workers`, or chart `react` folders only when
the host uses those optional helpers.

Copy the entire `client-data-view` folder (including its root `index.ts`):
current chart core exports depend on it even when the optional pipeline is not
used. The module worker only needs bundling when explicitly configured.

Examples:

- [Optional client data views: filters, calculations, styles, and persistence](client-data-view-source-copy.md)
- [Scatter WebGL2](scatter-source-copy.md)
- [Migrate scatter from WebGL2 to WebGPU](scatter-webgpu-migration.md)
- [Lines and areas](line-source-copy.md)
- [Map](map-source-copy.md)
- [Histogram](histogram-source-copy.md)
- [Migrate histogram from WebGL2 to WebGPU](histogram-webgpu-migration.md)
- [Parallel coordinates](parallel-source-copy.md)
- [Migrate parallel coordinates from WebGL2 to WebGPU](parallel-webgpu-migration.md)
- [Table](table-source-copy.md)

## Validation

These are documentation snippets, not an executable app in this repository, and
the fenced TypeScript blocks are not compiled by the repository TypeScript
project. They are kept small enough to paste into a host app after import-path
rewrites.

Repository validation checks the surrounding project and docs hygiene:

```sh
pnpm typecheck
pnpm lint
pnpm build
```

After copying into a host app, validate there too:

```sh
pnpm typecheck
pnpm lint
pnpm build
```

Then verify in browsers that support each selected backend. The host element
must have nonzero size, the chart must render, interactions must work, and
cleanup must dispose subscriptions, bindings, plots, and any externally created
worker controllers. For WebGPU, also verify a secure context, asynchronous
startup, representative device limits, and the host's WebGL2 fallback policy.
