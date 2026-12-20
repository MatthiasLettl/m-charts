import assert from 'node:assert/strict';

import { PlotEngine, MScatter, MParallel, MHistogram } from '@matthiaslettl/m-charts';
import { createEmitter, type TypedEmitter } from '@matthiaslettl/m-charts/plot-engine';
import {
  applyScatterColorRules,
  createDefaultScatterBindings,
  createScatterPlot,
  type FastScatterDisplayColumns,
  type FastScatterPlotInstance,
  type FastScatterPlotSpec,
  type ScatterBrushEvent,
} from '@matthiaslettl/m-charts/m-scatter';
import { createScatterPlot as createScatterPlotAlias } from '@matthiaslettl/m-charts/scatter';
import {
  applyParallelColorRules,
  createDefaultParallelBindings,
  createParallelPlot,
  type ParallelBuffers,
  type ParallelFastPlotSpec,
  type ParallelPlotInstance,
} from '@matthiaslettl/m-charts/m-parallel';
import { createParallelPlot as createParallelPlotAlias } from '@matthiaslettl/m-charts/parallel';
import {
  applyHistogramColorRules,
  createDefaultHistogramBindings,
  createHistogramPlot,
  type HistogramColumns,
  type HistogramPlotInstance,
  type HistogramPlotSpec,
} from '@matthiaslettl/m-charts/m-histogram';
import { createHistogramPlot as createHistogramPlotAlias } from '@matthiaslettl/m-charts/histogram';
import { createScatterPlot as createGpuScatter } from '@matthiaslettl/m-charts/m-scatter-webgpu';
import { createParallelPlot as createGpuParallel } from '@matthiaslettl/m-charts/m-parallel-webgpu';
import { createHistogramPlot as createGpuHistogram } from '@matthiaslettl/m-charts/m-histogram-webgpu';
import type { FastScatterPointColumns, FastScatterViewport } from '@matthiaslettl/m-charts/m-scatter';

type CompatibilitySurface = {
  emitter: TypedEmitter<{ brush: ScatterBrushEvent }>;
  histogram: HistogramPlotInstance;
  histogramSpec: HistogramPlotSpec;
  parallel: ParallelPlotInstance;
  parallelSpec: ParallelFastPlotSpec;
  scatter: FastScatterPlotInstance;
  scatterSpec: FastScatterPlotSpec;
};

export function compilePackageCompatibilitySmoke(surface: CompatibilitySurface): void {
  const emitter = createEmitter<{ brush: ScatterBrushEvent }>();
  void emitter;
  void surface;
  void createScatterPlot;
  void createDefaultScatterBindings;
  void applyScatterColorRules({} as FastScatterDisplayColumns, []);
  void createParallelPlot;
  void createDefaultParallelBindings;
  void applyParallelColorRules({ recordCount: 0 } as ParallelBuffers, []);
  void createHistogramPlot;
  void createDefaultHistogramBindings;
  void applyHistogramColorRules({ ids: [] } as unknown as HistogramColumns, []);
}

// Compile unchanged consumer calls, including synchronous creation, callbacks,
// bindings, updates and the WebGPU-specific readiness and diagnostic methods.
export function compileExistingApplication(
  host: HTMLElement, columns: FastScatterPointColumns, spec: FastScatterPlotSpec, viewport: FastScatterViewport,
  buffers: ParallelBuffers, histogramColumns: HistogramColumns, histogramSpec: HistogramPlotSpec,
) {
  const scatter = { columns, spec, viewport, axisMode: 'xy' as const, mode: 'select' as const };
  const histogram = { columns: histogramColumns, spec: histogramSpec };
  const countRows = (rows: Uint32Array) => rows.length;
  const points: FastScatterPlotInstance = createScatterPlotAlias(host, {
    ...scatter, onSelectionChange: ({ sourceIndices }) => countRows(sourceIndices),
    onViewportChange: (next, reason, phase) => void [next.x, reason, phase],
  });
  points.on('brushcommit', (event: ScatterBrushEvent) => void event.phase);
  points.commands.setViewport(viewport);
  points.update({ viewport });
  points.use(createDefaultScatterBindings());
  const axes: ParallelPlotInstance = createParallelPlotAlias(host, { buffers });
  axes.on('selectionchange', ({ sourceIndices }) => countRows(sourceIndices));
  axes.commands.commitBrushIntervals({ x: { min: 0, max: 1 } });
  axes.use(createDefaultParallelBindings());
  const bins: HistogramPlotInstance = createHistogramPlot(host, {
    ...histogram, onSelectionChange: (event) => void event.selectedSourceCount,
  });
  bins.update({ selectedSourceIndices: [0] });
  bins.use(createDefaultHistogramBindings());
  const gpu = [createGpuScatter(host, scatter), createGpuParallel(host, { buffers }), createGpuHistogram(host, histogram)];
  for (const plot of gpu) {
    void plot.interactive;
    void plot.ready;
    void plot.getWebgpuDiagnostics();
    void plot.waitForGpuIdle();
  }
  for (const plot of [points, axes, bins, ...gpu]) plot.dispose();
}

assert.equal(typeof PlotEngine.createEmitter, 'function');
assert.equal(typeof MScatter.createScatterPlot, 'function');
assert.equal(typeof MParallel.createParallelPlot, 'function');
assert.equal(typeof MHistogram.createHistogramPlot, 'function');
assert.equal(createScatterPlotAlias, createScatterPlot);
assert.equal(createParallelPlotAlias, createParallelPlot);
assert.equal(createHistogramPlotAlias, createHistogramPlot);
compilePackageCompatibilitySmoke({} as CompatibilitySurface);

console.log('m-charts compatibility smoke tests passed');
