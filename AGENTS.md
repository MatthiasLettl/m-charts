# Agent Notes

- Keep changes focused and do not revert unrelated user or agent edits.
- This repo contains the `m-charts` WebGPU and WebGL2 library, its demo app,
  documentation site, tests, and benchmark helpers. Keep additions within that scope; do not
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
- Visible texts of the demo always go through `t()`, and new ones need German in
  `apps/demo/src/intl/texts`.
- The demo's Tailwind CSS only scans the files listed with `@source` in
  `apps/demo/src/index.css`; add new Tailwind-styled files there.
- In visible texts and documentation, name WebGPU before WebGL2, without a slash
  between them: "WebGPU or WebGL2" for one chart, "WebGPU and WebGL2" for both.
  Sentences that are about WebGL2 may start with it.
- Preserve public API compatibility. Prefer compatibility exports over
  renaming exported types, commands, events, option fields, payload fields,
  binding names, adapter names, or constants.

## Validation

In each fresh checkout or worktree, run `pnpm run setup` from the repository
root to install dependencies and generate the local demo data. For browser
tests, install the matching Chromium once per Playwright revision with
`pnpm exec playwright install chromium` if missing.

On a WebGPU-capable machine, use `pnpm test:e2e:gpu` for WebGPU and WebGL2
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
pnpm docs:check
pnpm test:docs
pnpm test:e2e
pnpm build
pnpm check:package
```

`pnpm check:package` installs the packed npm tarball into a temporary consumer
and enforces the bundle budgets. Releases follow `RELEASING.md`.

## Documentation

`apps/docs/content` is the only source of the documentation, one Markdown file per page
in `en` and `de`. `docs/development.md` describes its directives and scripts.

- A change of public API, defaults, interactions, commands or events belongs in the same
  pull request as its documentation: the comments in the types, which become the tables
  of the reference, the English and the German page, and `CHANGELOG.md`.
- After changing an English page, change the German one, then run
  `pnpm docs:translated <page>`. The tables of the reference stay English.
- Run `pnpm docs:generate` and commit the result. It writes `llms.md`, `SCATTER.md`,
  `TABLE.md` and the other guides in `packages/m-charts`. Never edit those by hand.
- Name every code block of an English page. The German page shows it with
  `::code{name="…"}`. `pnpm docs:check` compares all of them with the library.
- Link a source where a page states something that is not ours, such as a browser API, a
  standard or a paper, and read it before you link it. Leave out links that only decorate.

The READMEs are short and written by hand. `packages/m-charts/README.md` is the npm page.
Sections between `<!-- shared:name -->` markers repeat `README.md` word for word; edit
them there and copy them. `pnpm check:package` fails when they differ, and checks the
code of the README and of the documentation against the packed package. Notes for people
who work on this repository belong in `docs/development.md`.
