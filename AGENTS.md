# Agent Notes

- Keep changes focused and do not revert unrelated user or agent edits.
- This repo contains the `m-charts` WebGL2 and WebGPU library, its demo app,
  docs, tests, and benchmark helpers. Keep additions within that scope; do not
  add alternate charting libraries, local env files, generated datasets, or
  unrelated demo routes.
- Treat `.env`, `.env.local`, generated datasets, reports, `dist`, and
  `node_modules` as local artifacts.

## Boundaries

- `packages/m-charts/src/*/core` and `packages/m-charts/src/*/engine` must not
  import React, React Router, demo routes, demo data/state/theme modules,
  generated fixtures, environment setup, or app-only code.
- Demo routes in `apps/demo` may import `m-charts` package APIs and local
  demo-only data/state/theme modules.
- The demo's Tailwind CSS only scans the files listed with `@source` in
  `apps/demo/src/index.css`; add new Tailwind-styled files there.
- Preserve public API compatibility. Prefer compatibility exports over
  renaming exported types, commands, events, option fields, payload fields,
  binding names, adapter names, or constants.

## Validation

In each fresh checkout or worktree, run `pnpm run setup` from the repository
root to install dependencies and generate the local demo data. For browser
tests, install the matching Chromium once per Playwright revision with
`pnpm exec playwright install chromium` if missing.

On a WebGPU-capable machine, use `pnpm test:e2e:gpu` for WebGL2 and WebGPU
coverage. Keep automated runs headless. Use `--headed` only on explicit request.
For interactive checks, prefer an available in-app browser. Use headless
Playwright when the check requires hardware rendering the preview cannot provide.
To check the adapter first, run
`pnpm test:e2e:gpu tests/e2e/gpuAdapter.spec.ts`. Set `M_CHARTS_E2E_PORT` to
a free port when testing multiple worktrees concurrently.

Use the narrowest useful check while iterating, then run broader validation for
shared behavior:

```sh
pnpm typecheck
pnpm lint
pnpm test:unit
pnpm test:e2e
pnpm build
pnpm check:package
```

`pnpm check:package` installs the packed npm tarball into a temporary consumer
and enforces the bundle budgets. Releases follow `RELEASING.md`.

Update `README.md`, `packages/m-charts/llms.md`, package notes, and
`CHANGELOG.md` when public API, interactions, commands, events, validation
commands, routes, or migration behavior change.

`packages/m-charts/README.md` is the npm page. Sections between
`<!-- shared:name -->` markers repeat `README.md` word for word; edit them in
`README.md` and copy the block into the package README. `pnpm check:package`
fails when they differ and type-checks every `ts` example in the package
README, `GESTURES.md` and `LINKED_PLOTS.md` against the packed package. Keep repository-only topics (source copy,
demo setup, validation, benchmarks) out of the package README.
