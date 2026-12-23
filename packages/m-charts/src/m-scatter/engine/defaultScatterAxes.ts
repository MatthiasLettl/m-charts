import { createDefaultXyAxes, type DefaultXyAxes, type DefaultXyAxesOptions } from '../../xy-plot/engine/axes.js';
import type { FastScatterPlotInstance } from './types.js';

export { createXyAxesModel as createScatterAxesModel } from '../../xy-plot/engine/axes.js';
export type {
  DefaultXyAxesTickContext as DefaultScatterAxesTickContext,
  DefaultXyAxesOptions as DefaultScatterAxesOptions,
  XyAxesPlotModel as ScatterAxesPlotModel,
} from '../../xy-plot/engine/axes.js';

export type DefaultScatterAxes = DefaultXyAxes<FastScatterPlotInstance>;

/**
 * Framework-free SVG axes for scatter plots on either renderer. Draws a frame,
 * grid, ticks, tick labels and titles per subplot, follows resize, focus,
 * spec, column, appended data and live viewport changes, and removes its DOM
 * on dispose.
 *
 * ```ts
 * const axes = createDefaultScatterAxes({ yTickCount: 4 });
 * const attached = plot.use(axes);
 * axes.update({ xTitle: 'Time' });
 * attached.dispose();
 * ```
 */
export function createDefaultScatterAxes(options?: DefaultXyAxesOptions): DefaultScatterAxes {
  return createDefaultXyAxes(options, 'scatter-fast');
}
