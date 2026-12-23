# Lines And Areas Source-Copy Example

Copy `plot-engine`, `client-data-view`, `xy-plot`, `m-line/core` and
`m-line/engine` from `packages/m-charts/src` to `src/vendor/m-charts`, with their
relative layout. Rewrite the import prefix to match your host file.

```ts
import {
  calculateLineDomain,
  createDefaultLineViewport,
  stepLineWidthScale,
  type LineColumns,
  type LinePlotSpec,
} from './vendor/m-charts/m-line/core/index.js';
import {
  createDefaultLineAxes,
  createDefaultLineBindings,
  createLinePlot,
} from './vendor/m-charts/m-line/engine/index.js';

export function mountLineExample(host: HTMLDivElement): () => void {
  const columns: LineColumns = {
    ids: ['row-1', 'row-2', 'row-3', 'row-4'],
    x: new Float64Array([0, 1, 2, 3]),
    y: {
      indoor: new Float32Array([20.5, 21, 21.4, 21.2]),
      outdoor: new Float32Array([4, Number.NaN, 9, 7.5]), // a gap
    },
  };
  const spec: LinePlotSpec = {
    xLabel: 'Hour',
    plots: [{
      id: 'temperature',
      label: 'Temperature',
      lines: [{ yKey: 'indoor' }, { yKey: 'outdoor', dash: 'dashed' }],
    }],
  };

  const plot = createLinePlot(host, {
    axisMode: 'xy',
    columns,
    mode: 'select',
    spec,
    viewport: createDefaultLineViewport(calculateLineDomain(columns, spec)),
  });
  plot.use(createDefaultLineBindings());
  plot.use(createDefaultLineAxes());
  plot.on('hoverchange', (hover) => {
    console.log(hover?.values.map(({ label, y }) => `${label}: ${y}`));
  });
  plot.on('linewidthadjustrequest', ({ delta, lineWidthScale }) => {
    plot.update({ lineWidthScale: stepLineWidthScale(lineWidthScale, delta) });
  });

  return () => plot.dispose();
}
```

For WebGPU also copy `plot-engine-webgpu`, `m-line-webgpu/core` and
`m-line-webgpu/engine`, import `createLinePlot` from
`m-line-webgpu/engine/index.js`, and await `plot.ready`. The options, bindings
and events stay the same. See [LINE.md](../../packages/m-charts/LINE.md) for the
API.
