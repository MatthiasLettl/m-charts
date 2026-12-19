export type OverviewRenderer = 'webgpu' | 'webgl2';
export type OverviewRendererChoices = Readonly<Record<string, OverviewRenderer>>;

// Explicit per-card renderer choices on the overview, kept for the session so
// they survive in-app navigation back to the overview.
let choices: OverviewRendererChoices = {};

export function getOverviewRendererChoices(): OverviewRendererChoices {
  return choices;
}

export function setOverviewRendererChoice(
  chartId: string,
  renderer: OverviewRenderer,
): OverviewRendererChoices {
  choices = { ...choices, [chartId]: renderer };
  return choices;
}
