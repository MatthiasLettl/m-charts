---
title: Speed
description: What makes a chart fast or slow, how many rows are realistic, and how to find the cause when it stutters.
---

With the defaults, 5 million rows are fluid even on an office laptop from 2016, and 25 million on
any good computer. This page is for the cases where that is not enough.

## How many rows

| | Realistic |
| --- | --- |
| Phones | 1 million |
| Office laptops without a separate graphics card | 5 million |
| Current laptops and desktop computers | 25 million, and up to 100 million with enough memory |
| Strong computers with WebGPU | [Up to a billion](#hundreds-of-millions-of-rows) |

Two numbers decide. **Memory:** each row takes 4 bytes per `Float32` column in your page, and
about the same on the graphics card. Smaller types take less, and colors and sizes from
[rules](/guides/filter-and-style/) take almost nothing in the page. **Pixels:** a large window on a high-resolution screen
costs more than more rows do. Measured numbers are in the
[benchmarks](https://github.com/MatthiasLettl/m-charts/blob/main/docs/benchmarks.md), and the
[device test](https://m-charts.matthiaslettl.com/lab) of the demo finds the limit of your own
computer.

## Is the graphics card used at all?

This is the most common reason for slow charts on otherwise good computers: remote desktops,
virtual machines and some company laptops draw with the processor.

```ts software
const { gpu, renderer, software } = plot.getDiagnostics();
if (software) element.textContent = 'Your browser draws without a graphics card. Very large data will be slow.';
console.log(renderer, gpu);
```

The charts work there too, up to about a million rows. While the view moves, lines and maps move their last
picture, and the exact one follows a moment later.

In Chrome and Edge, `chrome://gpu` shows the same. Often the setting "Use graphics
acceleration when available" is off.

## Create once, then update

- Keep the chart and call `plot.update(…)`. Creating one again uploads everything again.
- Pass a new `columns` object only when values changed. For looks and filters, use a
  [client data view](/guides/filter-and-style/).
- For live data, [add the new rows](/guides/streaming/) instead of replacing all of them, also for a
  [moving time window](/guides/streaming/#show-a-moving-time-window).
- Hide a chart with CSS instead of removing it, if it comes back soon.

## Prepare the data

- **Sort by X.** Lines start faster then, and scatter plots find the point under the pointer at
  once.
- **Use the smallest type that fits:** `Float32Array` where seven digits are enough, and `Uint8Array`,
  `Uint16Array` or `Int16Array` for small whole numbers. They take less memory, also on the graphics card
  with WebGPU, and filters and counts read them faster. A browser gives one array 2 to 4 GB at most, so a
  billion rows need columns of one or two bytes.
- **Pass what you know.** `dataDomain` in scatter plots and lines and `domain` for the bars of a table
  save a scan over all rows. With `domain`, the first bars of a histogram do not wait for one.
- **Prepare in a worker,** so that the page stays usable while loading. See
  [Large files](/guides/loading-data/#large-files).

## Use all processor cores

Filters, selections, colors and sorting go through all rows. From a million rows on, the charts
share this work between all processor cores, if the columns are in memory that every core can read:

```ts cores
const byteLength = rowCount * Float32Array.BYTES_PER_ELEMENT;
const fare = new Float32Array(globalThis.crossOriginIsolated ? new SharedArrayBuffer(byteLength) : new ArrayBuffer(byteLength));
```

On an Apple M4 Pro, a filter on a column with 25 million rows then takes 1 millisecond instead of 6. Without
shared memory everything works the same, on one core.

Browsers only allow it on pages that are
[cross-origin isolated](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated).
Your server sends two headers for that:

```http headers
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

They also keep out images, frames and scripts from other sites that do not agree to it, so try the page
afterwards. If they do keep something out that you need, browsers like Chrome and Edge take one other header instead,
on computers from [version 137](https://chromestatus.com/feature/5141940204208128) and on Android from 146. It
[isolates the page alone](https://github.com/WICG/document-isolation-policy#document-isolation-policy-in-a-nutshell), so windows
and frames of other sites keep working, and their images load without cookies. Other browsers ignore it and use one core:

```http isolation
Document-Isolation-Policy: isolate-and-credentialless
```

If your site sets a content security policy, it needs `blob:` in
[`worker-src`](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/worker-src).

## Hundreds of millions of rows

A billion rows work in every chart but maps, which end at about 200 million. On an Apple M4 Pro, a scatter plot
with a billion points and a color by one value starts in about 0.6 seconds in Chrome, and then answers a new filter in
about 0.1. That needs a few things:

- **Columns of one or two bytes** in shared memory. Two `Uint16Array` for the position and one `Uint8Array` for the
  color are 5 GB for a billion rows.
- **Simple styles in a scatter plot**, such as a color by one value. Several rules for the same rows, or sizes and
  shapes from formulas, take up to 8 more bytes per point on the graphics card. The values that they read stay there
  too, up to 1 GB altogether if there is room, so that the next change is fast. In parallel coordinates, mixed colors
  take 4 bytes. Lines and histograms need no memory per row for them.
- **WebGPU**, and a graphics card with room for the same columns. WebGL2 needs 4 bytes for each value.
- **No list of all rows.** Do not read `sourceIndices` of a large selection, which takes 4 bytes per row.
  `selectedCount` has the number, and a mask of a [link](/guides/linked-plots/) takes one bit per row.

## Memory

Text needs the most. A million ids are around 50 MB, while a million numbers are 4 MB. For
many millions of rows, let the ids be created when they are read:

```ts ids
const count = 10_000_000;
const ids = new Proxy([] as string[], {
  get: (target, key) => key === 'length' ? count
    : typeof key === 'string' && /^\d+$/u.test(key) ? `row-${key}` : Reflect.get(target, key),
});
```

Tables need no `ids` at all. For several WebGPU charts of the same rows, share the graphics
memory with [one device](/guides/linked-plots/#share-one-gpu-device).

A map keeps 16 bytes on the graphics card for each point that it has drawn, whatever the types of its columns
are, and 12 bytes per row in your page for their order.

`plot.dispose()` frees the memory of the graphics card at once. Without it, a browser may
keep it for long.

## Your own code in the way

If the picture stutters and `software` is `false`, the reason is often in the app:

- **Work in `viewportchange` or `hoverchange`.** They fire many times per second. Skip
  `phase: 'preview'`, or wait for the next frame.
- **State in a framework.** Setting state on every hover draws the whole page again. Write
  the tooltip directly into its element.
- **Large selections.** `sourceIndices` can hold millions of rows. Create objects only for the
  rows that you show.

The performance panel of the browser tells the two apart. In Chrome, long yellow blocks
[are JavaScript](https://developer.chrome.com/docs/devtools/performance/reference).

## Settings that help on slow computers

- `visualizationMode: 'heatmap'` or `overviewMode: 'density'` in scatter plots.
- Fewer rows for phones. The number of processor cores in
  [`navigator.hardwareConcurrency`](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/hardwareConcurrency)
  and the width of the screen are good enough signs.

`renderer: 'webgl2'` is worth a try as well. Which one is faster depends on the browser and
the driver, see [WebGPU and WebGL2](/explanation/renderers/).
