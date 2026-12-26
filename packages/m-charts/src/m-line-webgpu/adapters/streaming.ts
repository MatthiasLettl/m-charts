import { getLineFields } from '../../m-line/core/clientView.js';
import type { LineColumns, LinePlotSpec } from '../../m-line/core/types.js';
import type { LinePlotInstance } from '../../m-line/engine/types.js';
import type { XyEngineOptions, XyPlotInstance } from '../../xy-plot/engine/types.js';
import {
  mountXyStream, type XyStreamBatch, type XyStreamOptions, type XyStreamProgress, type XyStreamSource, type XyStreamingController,
} from '../../xy-plot/engine/streaming.js';
import { getLineYKeys, resolveLineSpec, type ResolvedLineSubplotSpec } from '../../m-line/core/spec.js';
import { createLineWebgpuPlot } from '../engine/createLineWebgpuPlot.js';
import type { LineWebgpuPlotInstance, LineWebgpuPlotOptions } from '../engine/types.js';

export type LineStreamBatch = Pick<XyStreamBatch<LineColumns>, 'columns' | 'fields'>;
/** A scatter source works as well, as long as it has no packed styles. */
export type LineStreamSource = Omit<XyStreamSource<LineStreamBatch, LinePlotSpec>, 'maxPointSize'>;
export type LineStreamProgress = XyStreamProgress;
export type LineStreamingController = XyStreamingController<LineColumns>;

export type LineWebgpuStreamingPlotOptions = XyStreamOptions<LineStreamSource> &
  Omit<LineWebgpuPlotOptions, 'clientView' | 'columns' | 'dataDomain' | 'spec' | 'viewport'>;

export type LineStream<T> = Omit<T, 'update'> & {
  readonly streaming: LineStreamingController;
  update(options: Partial<Omit<LineWebgpuPlotOptions, 'clientView' | 'columns' | 'dataDomain' | 'spec'>>): void;
};
export type LineWebgpuStreamingPlotInstance = LineStream<LineWebgpuPlotInstance>;

/** Shows a line plot after the first batch and appends the later ones. */
export function createLineWebgpuStreamingPlot(
  hostElement: HTMLElement, options: LineWebgpuStreamingPlotOptions,
): Promise<LineWebgpuStreamingPlotInstance> {
  return mountLineStream(hostElement, options, createLineWebgpuPlot);
}

/** @internal Acquire the source exactly once, including on an automatic renderer retry. */
export async function mountLineStream<T extends LinePlotInstance & { readonly interactive: Promise<void> }>(
  hostElement: HTMLElement,
  { dataSource, ...options }: LineWebgpuStreamingPlotOptions,
  mount: (host: HTMLElement, settings: LineWebgpuPlotOptions) => T | Promise<T>,
): Promise<LineStream<T>> {
  // The shared stream reads the subplots of a resolved spec.
  const plot = await mountXyStream<XyEngineOptions, XyPlotInstance & { readonly interactive: Promise<void> }>(
    hostElement,
    { ...options, dataSource: { ...dataSource, spec: resolveLineSpec(dataSource.spec) } } as unknown as XyStreamOptions & XyEngineOptions,
    (host, settings) => mount(host, settings as unknown as LineWebgpuPlotOptions) as unknown as XyPlotInstance & T,
    {
      getFields: (columns) => getLineFields(columns as LineColumns), getYKeys: (subplot) => getLineYKeys(subplot as ResolvedLineSubplotSpec),
      name: 'line', needsX: true,
    },
  );
  return plot as unknown as LineStream<T>;
}
