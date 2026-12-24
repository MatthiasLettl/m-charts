---
title: Fixed renderers
description: Imports that always use WebGL2 or always WebGPU, without waiting for the choice.
---

The functions on the other pages choose between WebGPU and WebGL2 and are asynchronous. The
functions here belong to one renderer and return the chart at once. You need them only in
special cases: for code from before version 0.2, or to reach details of a renderer.
Otherwise pass [`renderer`](/explanation/renderers/#choose-yourself).

```ts fixed
import { MScatter, MScatterWebgpu } from '@matthiaslettl/m-charts';

const webgl2 = MScatter.createScatterPlot(host, options); // not asynchronous
const webgpu = MScatterWebgpu.createScatterPlot(host, options);
await webgpu.ready; // rejects if WebGPU does not start
console.log(webgpu.getWebgpuDiagnostics());
```

| Namespace | Same as import path |
| --- | --- |
| `MScatter`, `MScatterWebgpu` | `/m-scatter`, `/m-scatter-webgpu` |
| `MLine`, `MLineWebgpu` | `/m-line`, `/m-line-webgpu` |
| `MMap`, `MMapWebgpu` | `/m-map`, `/m-map-webgpu` |
| `MHistogram`, `MHistogramWebgpu` | `/m-histogram`, `/m-histogram-webgpu` |
| `MParallel`, `MParallelWebgpu` | `/m-parallel`, `/m-parallel-webgpu` |
| `MTable` | `/m-table` |
| `PlotEngine`, `PlotEngineWebgpu` | `/plot-engine`, `/plot-engine-webgpu` |

The paths follow `@matthiaslettl/m-charts`, as in `@matthiaslettl/m-charts/m-scatter`. Options,
commands, events and gestures are those of the normal charts.

## What is different

- **Nothing falls back.** Listen to `renderstatechange` and `contextlost`, or wait for `ready`
  with WebGPU.
- **WebGL2 counts in JavaScript**, unless you set `aggregationBackend: 'auto'`.
- **Histograms with WebGL2** apply a bar width to all subplots of a parameter, unless you set
  `aggregationBackend`.
- **WebGPU** has more: `interactive` resolves with the first image, `ready` with the complete
  one, `getWebgpuDiagnostics()` shows times and memory, and `waitForGpuIdle()` waits for all
  work so far.
- **Parallel coordinates with WebGL2** draw every line faster if you create the buffers with
  `includeWebglSegmentBuffers: true`.
