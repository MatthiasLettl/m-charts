import { createDefaultXyBindings, type DefaultXyBindingsOptions } from '../../xy-plot/engine/bindings.js';
import type { XyPlotInstance } from '../../xy-plot/engine/types.js';
import type { LineBinding, LinePlotInstance } from './types.js';

export type {
  DefaultXyBindingsOptions as DefaultLineBindingsOptions,
  XyGestureMap as LineGestureMap,
} from '../../xy-plot/engine/bindings.js';

/** The gestures of a scatter plot. The wheel asks for wider or thinner lines. */
export function createDefaultLineBindings(options: DefaultXyBindingsOptions = {}): LineBinding {
  const bindings = createDefaultXyBindings<XyPlotInstance>(options, {
    adjust: (plot, delta) =>
      (plot as unknown as LinePlotInstance).commands.requestLineWidthAdjust({ delta, source: 'wheel' }),
  });
  return { attach: (plot) => bindings.attach(plot as unknown as XyPlotInstance) };
}
