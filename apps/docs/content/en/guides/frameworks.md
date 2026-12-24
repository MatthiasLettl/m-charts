---
title: React, Vue and Svelte
description: Use a chart in a component, pass new data to it, and clean up without leaks.
---

The library knows no framework. In each of them you do the same: create the chart when the
element exists, call `update` for changes, and `dispose` at the end.

Creating is asynchronous, and a component can disappear in the meantime. Therefore pass a
`signal`. It cancels a chart that is not ready yet.

## React

```tsx react
import { useEffect, useRef, useState } from 'react';
import {
  calculateScatterDomain, createDefaultScatterAxes, createDefaultScatterBindings, createDefaultScatterViewport,
  createScatterPlot, type ScatterPointColumns, type ScatterPlotInstance, type ScatterPlotSpec,
} from '@matthiaslettl/m-charts';

interface Props {
  columns: ScatterPointColumns;
  onSelect: (rows: Uint32Array) => void;
  spec: ScatterPlotSpec;
}

export function ScatterChart({ columns, onSelect, spec }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState<ScatterPlotInstance | null>(null);
  const first = useRef({ columns, spec });

  useEffect(() => {
    const abort = new AbortController();
    let created: ScatterPlotInstance | undefined;
    const { columns, spec } = first.current;
    const dataDomain = calculateScatterDomain(columns, spec);
    createScatterPlot(host.current!, {
      columns, spec, dataDomain, viewport: createDefaultScatterViewport(dataDomain),
      mode: 'zoom', axisMode: 'xy', signal: abort.signal,
    }).then((plot) => {
      created = plot;
      plot.use(createDefaultScatterBindings());
      plot.use(createDefaultScatterAxes());
      setPlot(plot);
    }, (error) => {
      if (!abort.signal.aborted) console.error(error);
    });
    return () => {
      abort.abort();
      created?.dispose();
      setPlot(null);
    };
  }, []);

  useEffect(() => plot?.update({ columns, spec }), [plot, columns, spec]);
  useEffect(() => plot?.on('selectionchange', (event) => onSelect(event.sourceIndices)), [plot, onSelect]);

  return <div ref={host} style={{ height: 420 }} />;
}
```

- **Keep `columns` stable.** Build it with `useMemo` or outside of the component. A new object
  on every render uploads all rows again.
- **Pass big arrays to few components.** Development builds of React
  [record changed props](https://react.dev/reference/dev-tools/react-performance-tracks) for its
  developer tools, which can take long with millions of values.
- In [strict mode](https://react.dev/reference/react/StrictMode), React runs each effect twice
  during development. That is fine here, because of the `signal`.

## Vue

```vue vue
<script setup lang="ts">
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import {
  calculateLineDomain, createDefaultLineAxes, createDefaultLineBindings, createDefaultLineViewport, createLinePlot,
  type LineColumns, type LinePlotInstance, type LinePlotSpec,
} from '@matthiaslettl/m-charts';

const props = defineProps<{ columns: LineColumns; spec: LinePlotSpec }>();
const host = useTemplateRef('host');
const plot = shallowRef<LinePlotInstance>(); // shallowRef, because a deep proxy would slow the chart down
const abort = new AbortController();

onMounted(() => {
  const dataDomain = calculateLineDomain(props.columns, props.spec);
  createLinePlot(host.value!, {
    columns: props.columns, spec: props.spec, dataDomain, viewport: createDefaultLineViewport(dataDomain),
    mode: 'zoom', axisMode: 'xy', signal: abort.signal,
  }).then((created) => {
    created.use(createDefaultLineBindings());
    created.use(createDefaultLineAxes());
    plot.value = created;
  }, (error) => {
    if (!abort.signal.aborted) console.error(error);
  });
});
// Also runs when the chart is ready, for changes in the meantime.
watch([plot, () => props.columns, () => props.spec], ([chart, columns, spec]) => chart?.update({ columns, spec }));
onBeforeUnmount(() => {
  abort.abort();
  plot.value?.dispose();
});
</script>

<template>
  <div ref="host" style="height: 420px"></div>
</template>
```

Hold the columns in a [`shallowRef`](https://vuejs.org/api/reactivity-advanced.html#shallowref) as
well. A normal `ref` would wrap every array.

## Svelte

```svelte svelte
<script lang="ts">
  import {
    createDefaultTableBindings, createTablePlot, type TableColumns, type TablePlotInstance,
  } from '@matthiaslettl/m-charts';

  let { columns }: { columns: TableColumns } = $props();
  let plot = $state.raw<TablePlotInstance>(); // raw, because a deep proxy would slow the chart down

  function chart(host: HTMLElement) {
    const abort = new AbortController();
    let created: TablePlotInstance | undefined;
    createTablePlot(host, { columns, signal: abort.signal }).then((table) => {
      created = table;
      table.use(createDefaultTableBindings());
      plot = table;
    }, (error) => {
      if (!abort.signal.aborted) console.error(error);
    });
    return { destroy() { abort.abort(); created?.dispose(); } };
  }
  $effect(() => plot?.update({ columns }));
</script>

<div use:chart style="height: 420px"></div>
```

[`$state.raw`](https://svelte.dev/docs/svelte/$state#$state.raw) is the right choice for the columns
as well.

## Subplots that come and go

An update keeps the visible range, so a subplot with a new `id` has no Y range yet and stays
empty. If your subplots change, pass their ranges in the same update. In the React
component above, this effect replaces the one with `update`:

```tsx subplots
useEffect(() => {
  if (!plot) return;
  const { x, yByPlot } = plot.commands.getStateSnapshot().viewport;
  const full = createDefaultScatterViewport(calculateScatterDomain(columns, spec));
  // Subplots that were there before keep their range.
  plot.update({ columns, spec, viewport: { x, yByPlot: { ...full.yByPlot, ...yByPlot } } });
}, [plot, columns, spec]);
```

In Vue, the same lines go into `watch`. Lines work the same way with `createDefaultLineViewport` and `calculateLineDomain`.

## Server rendering

Importing the library on a server is safe. Creating a chart needs a browser, so do it in an
effect or in `onMounted`, as above. In Next.js, the component needs
[`'use client'`](https://nextjs.org/docs/app/api-reference/directives/use-client).

## Plain HTML

Without a bundler, a CDN for modules such as [esm.sh](https://esm.sh) works:

```html plain
<div id="chart" style="height: 420px"></div>
<script type="module">
  import { createTablePlot } from 'https://esm.sh/@matthiaslettl/m-charts';
  await createTablePlot(document.querySelector('#chart'), {
    columns: { values: { name: ['Ada', 'Grace'], year: new Uint16Array([1815, 1906]) } },
  });
</script>
```
