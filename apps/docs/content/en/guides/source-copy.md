---
title: Copy the source
description: Use the TypeScript source in your project instead of the npm package, for example to change it.
---

You can copy the source into your project instead of installing the package. This makes
sense if you want to change the library itself, or if your company does not allow packages
from npm. Otherwise use the package: you get updates with one command, and bundlers leave
out what you do not use.

The code has the MIT license. Keep the `LICENSE` file, and `THIRD_PARTY_NOTICES.md` for the
WebAssembly part and the colors of the heatmap.

## Copy

Copy the whole folder
[`packages/m-charts/src`](https://github.com/MatthiasLettl/m-charts/tree/main/packages/m-charts/src).
Its parts import each other, and bundlers leave out the charts that you do not use.

Then import from the copy:

```js import
import { createScatterPlot } from './vendor/m-charts/index.js';
```

## Settings

- TypeScript needs `module: "ESNext"` or newer, `moduleResolution: "bundler"` and `strict`.
- The files import each other with `.js` at the end, as
  [TypeScript describes](https://www.typescriptlang.org/docs/handbook/modules/theory.html). Vite, esbuild
  and Rspack resolve this on their own.
- Up to TypeScript 7.0, install `@webgpu/types` and add it to `types`.
- The WebAssembly module is inside of a TypeScript file. Nothing has to be served.
- The `react` folders contain no React. They only hold helpers for color rules.

## Update

Note the version that you copied from. For an update, replace the whole folder and look into the
[changelog](https://github.com/MatthiasLettl/m-charts/blob/main/CHANGELOG.md).

If you need a change that others could use as well, an
[issue](https://github.com/MatthiasLettl/m-charts/issues) is welcome.
