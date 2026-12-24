---
title: WebGPU and WebGL2
description: Which way of drawing a chart uses, how it decides, and when you should decide yourself.
---

Browsers offer two ways to use the graphics card.
[**WebGL2**](https://developer.mozilla.org/en-US/docs/Web/API/WebGL2RenderingContext) has worked in
every current browser for years.
[**WebGPU**](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) is newer, can also calculate on the graphics card, and is not available
everywhere. The library has both, and all functions work with both.

## The automatic choice

`renderer: 'auto'` is the default. It takes WebGPU, and changes to WebGL2 in these cases:

- The browser has no WebGPU, or it does not start.
- WebGPU would only run on the processor, while WebGL2 runs on the graphics card.

You find out what was chosen:

```ts which
console.log(plot.renderer, plot.fallbackReason, plot.getDiagnostics());
```

The choice is made once, when the chart is created. To change it, create a new chart.

## Choose yourself

```ts choose
const plot = await createScatterPlot(host, { ...options, renderer: 'webgl2' });
```

`'webgpu'` and `'webgl2'` are strict: if it does not work, creating the chart fails. That is
useful for tests, or if you have measured that one of them is faster for your users. If neither
works with `'auto'`, the promise rejects with an `AggregateError` that holds both reasons.

A table draws text on a normal canvas. It needs neither, takes no `renderer`, and
`plot.renderer` is `'canvas2d'`.

## Differences

| | WebGPU | WebGL2 |
| --- | --- | --- |
| Browsers | Current Chrome and Edge, Safari from macOS 26 and iOS 26, Firefox depending on the system ([list](https://caniuse.com/webgpu)) | All current ones ([list](https://caniuse.com/webgl2)) |
| Page | Only [over HTTPS and on `localhost`](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts) | Any |
| Scatter plot above a million visible points | A selection of a million | All, as soon as the view stands still |
| Several charts | Can [share one device](/guides/linked-plots/#share-one-gpu-device) and their columns | Each has its own |
| Rectangles and lassos in the background | On the graphics card in scatter plots from 100,000 rows on | In slices on the processor |
| Largest number of rows | Depends on the memory | Also on the largest texture, usually above 200 million |

Lines, maps, histograms and parallel coordinates look the same. Smoothed edges can differ
slightly.

## Who counts

Independent of the renderer, `aggregationBackend` decides who counts bars, bubbles and heatmaps:

- `'auto'`, the default, takes WebAssembly and otherwise JavaScript.
- `'typescript'` always takes JavaScript, for example if your security rules forbid WebAssembly.

Both give the same numbers. `plot.getDiagnostics().aggregationBackend` tells which one worked.

## Lost graphics card

A driver update, a sleeping laptop or too little memory can take the graphics card away. The
charts report that with `contextlost`, and draw again after `contextrestored`:

```ts lost
plot.on('contextlost', () => { element.textContent = 'The graphics card is busy. One moment, please.'; });
plot.on('contextrestored', () => { element.textContent = ''; });
```

## What it needs

- WebGL2 or WebGPU, except for tables. Browsers without both, from before about 2021, are not
  supported.
- An element with a height. Without one there is nothing to draw on.
- If your site sets a content security policy, WebAssembly needs
  [`'wasm-unsafe-eval'`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src)
  in `script-src`. Without it, counting falls back to JavaScript.
