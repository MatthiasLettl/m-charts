import { mountTableStream, type TableStream, type TableStreamingOptions } from '../m-table/adapters/streaming.js';
import { createTablePlot as createTable } from '../m-table/engine/createTablePlot.js';
import type { TablePlotInstance as TableInstance, TablePlotOptions as TableOptions } from '../m-table/engine/types.js';

export interface TablePlotOptions extends TableOptions {
  /** Cancels creation. */
  signal?: AbortSignal;
}

/** A table draws text, which browsers do best without WebGPU and WebGL2. */
export interface TableRendererInfo {
  readonly interactive: Promise<void>;
  readonly ready: Promise<void>;
  readonly renderer: 'canvas2d';
  getDiagnostics(): { readonly renderer: 'canvas2d' };
}

export type TablePlotInstance = TableInstance & TableRendererInfo;
export type TableStreamingPlotOptions = TableStreamingOptions;
export type TableStreamingPlotInstance = TableStream<TablePlotInstance>;

/** Rows and columns with the values of the other charts. */
export async function createTablePlot(host: HTMLElement, options: TablePlotOptions): Promise<TablePlotInstance> {
  const { signal, ...settings } = options;
  signal?.throwIfAborted();
  const plot = createTable(host, settings);
  const { renderState, renderStateMessage } = plot.commands.getRenderSnapshot();
  if (renderState === 'error') {
    plot.dispose();
    throw new Error(renderStateMessage ?? 'The table could not start.');
  }
  const ready = Promise.resolve();
  return Object.assign(plot, { getDiagnostics, interactive: ready, ready, renderer: 'canvas2d' as const });
}

// Inside of the function above, Safari and Firefox would keep the first columns together with this one.
const getDiagnostics = () => ({ renderer: 'canvas2d' as const });

/** Shows a table after the first batch and appends the later ones. */
export async function createTableStreamingPlot(host: HTMLElement, options: TableStreamingPlotOptions): Promise<TableStreamingPlotInstance> {
  return mountTableStream(host, options, createTablePlot);
}
