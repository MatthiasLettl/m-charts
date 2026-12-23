import { createDefaultXyAxes, type DefaultXyAxes, type DefaultXyAxesOptions } from '../../xy-plot/engine/axes.js';

export type {
  DefaultXyAxes as DefaultLineAxes,
  DefaultXyAxesOptions as DefaultLineAxesOptions,
  DefaultXyAxesTickContext as DefaultLineAxesTickContext,
} from '../../xy-plot/engine/axes.js';

/**
 * Framework-free SVG axes for line plots on either renderer, with the same
 * options as `createDefaultScatterAxes`. Class names start with `line-plot-overlay`.
 */
export function createDefaultLineAxes(options?: DefaultXyAxesOptions): DefaultXyAxes {
  return createDefaultXyAxes(options, 'line-plot');
}
