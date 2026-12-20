import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { PlotRenderer } from '@matthiaslettl/m-charts';

/** Renderer request kept in the `renderer` URL parameter. Auto is the default. */
export type DemoRenderer = PlotRenderer;
export type ResolvedDemoRenderer = Exclude<DemoRenderer, 'auto'>;

export const DEMO_RENDERERS: readonly DemoRenderer[] = ['auto', 'webgpu', 'webgl2'];

export function parseDemoRenderer(params: URLSearchParams): DemoRenderer {
  const value = params.get('renderer');
  return value === 'webgpu' || value === 'webgl2' ? value : 'auto';
}

/** Reads and changes the requested renderer. Auto removes the parameter. */
export function useDemoRenderer(): [DemoRenderer, (next: DemoRenderer) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const renderer = parseDemoRenderer(searchParams);
  const setRenderer = useCallback((next: DemoRenderer) => {
    setSearchParams(() => {
      // Routes write some state (e.g. the scatter visualization mode) straight to
      // history to avoid re-rendering, so start from the live URL, not the router copy.
      const params = new URLSearchParams(window.location.search);
      if (next === 'auto') params.delete('renderer');
      else params.set('renderer', next);
      return params;
    });
  }, [setSearchParams]);
  return [renderer, setRenderer];
}
