import { createDefaultScatterAxes, type ScatterPlotInstance } from '@matthiaslettl/m-charts';

import { LOCALES } from './language.ts';

interface Words { readonly known: (text: string) => string; readonly locale: string }
type Layout = ReturnType<ScatterPlotInstance['commands']['getLayout']>;

/** Draws the axes of a scatter plot in the language of the page. Dispose them to draw them in another one. */
export function attachTranslatedAxes(plot: ScatterPlotInstance, t: Words): { dispose(): void } {
  if (t.locale === LOCALES.en) return plot.use(createDefaultScatterAxes());
  // The titles come from the spec. Another spec would send every point to the GPU again, so only the axes see the translated one.
  const translate = (layout: Layout): Layout => ({
    ...layout,
    spec: {
      ...layout.spec,
      plots: layout.spec.plots.map((item) => ({ ...item, label: t.known(item.label) })),
      xLabel: t.known(layout.spec.xLabel),
    },
  });
  return createDefaultScatterAxes({ formatTick: ({ label }) => t.known(label) }).attach({
    ...plot,
    commands: { ...plot.commands, getLayout: () => translate(plot.commands.getLayout()) },
    on: (name, handler) => plot.on(name, (event) => {
      handler(event !== null && 'layout' in event ? { ...event, layout: translate(event.layout) } : event);
    }),
  });
}
