export type OverviewRenderer = 'webgpu' | 'webgl2';

// The explicit choice on the overview, kept for the session so it survives
// in-app navigation back to the overview.
let choice: OverviewRenderer | null = null;

export const getOverviewRendererChoice = (): OverviewRenderer | null => choice;
export const setOverviewRendererChoice = (renderer: OverviewRenderer): void => { choice = renderer; };
