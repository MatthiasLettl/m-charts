import { useEffect, type RefObject } from 'react';

import type { LinePlotInstance } from '@matthiaslettl/m-charts';

import type { Sky } from './skyPlot.ts';

/** What the keyboard can do with a picture. */
export interface Steering {
  readonly home: () => void;
  /** Goes a share of what is visible to the right and up. */
  readonly pan: (right: number, up: number) => void;
  /** Shows more than before with factors above 1. */
  readonly zoom: (factor: number) => void;
}

/** How far one press goes. */
const STEP = 0.12;
const ZOOM = 1.25;

export const steerSky = (sky: Sky): Steering => ({
  home: () => sky.show(sky.home()),
  pan(right, up) {
    const { span, x, y } = sky.getPlace();
    sky.steer({ span, x: x + right * span, y: y + up * span });
  },
  zoom(factor) {
    const { span, x, y } = sky.getPlace();
    sky.steer({ span: span * factor, x, y });
  },
});

interface Range { readonly max: number; readonly min: number }
interface Limits extends Range { readonly shortest?: number }
/** Moves and stretches a range around its middle. With limits it never shows more than those, or less than the shortest. */
export function moveRange({ max, min }: Range, { by = 0, factor = 1, limits = { max: Infinity, min: -Infinity } }: { by?: number; factor?: number; limits?: Limits }): Range {
  const span = Math.min(Math.max((max - min) * factor, limits.shortest ?? 0), limits.max - limits.min);
  const middle = (min + max) / 2 + by * (max - min);
  const start = Math.max(limits.min, Math.min(limits.max - span, middle - span / 2));
  return { max: start + span, min: start };
}

/** Nobody can drag, pinch or scroll a chart to where nothing is. */
export function stayInside(plot: Pick<LinePlotInstance, 'commands' | 'on'>, plotId: string, getLimits: (x: Range) => { readonly x: Limits; readonly y: Limits }) {
  let last: { readonly x: Range; readonly y: Range } | null = null;
  /** At the shortest, a zoom around the pointer would go on to the side. */
  const stay = (now: Range, before: Range | undefined, limits: Limits) => (
    before !== undefined && limits.shortest !== undefined && now.max - now.min < limits.shortest * 0.999 && before.max - before.min < limits.shortest * 1.001 ? before : moveRange(now, { limits })
  );
  plot.on('viewportchange', ({ phase, reason, viewport }) => {
    const y = viewport.yByPlot[plotId]!;
    const before = last;
    last = { x: viewport.x, y };
    if (reason === 'programmatic' || reason === 'stream') return;
    const limits = getLimits(viewport.x);
    const next = { x: stay(viewport.x, before?.x, limits.x), y: stay(y, before?.y, limits.y) };
    const isInside = [[next.x, viewport.x], [next.y, y]].every(([to, from]) => Math.abs(to!.min - from!.min) + Math.abs(to!.max - from!.max) < 1e-9 * (from!.max - from!.min) + 1e-12);
    if (!isInside) plot.commands.setViewport({ x: next.x, yByPlot: { [plotId]: next.y } }, 'programmatic', phase);
  });
}

/** Only as many times below a chart as have room, also after a phone was turned. */
export function fitTicks(host: HTMLElement, axes: { readonly update: (options: { xTickCount: number }) => void }, most: number): () => void {
  const fit = () => axes.update({ xTickCount: host.clientWidth < 600 ? 3 : most });
  const resizing = new ResizeObserver(fit);
  resizing.observe(host);
  fit();
  return () => resizing.disconnect();
}

/** Moves through the picture with the keyboard: arrows, plus and minus, and 0 for all of it. */
export function useSteeringKeys(hostRef: RefObject<HTMLElement | null>, steering: Steering | null, onSteer?: () => void) {
  useEffect(() => {
    const host = hostRef.current;
    if (steering === null || host === null) return;
    const { home, pan, zoom } = steering;
    const actions: Readonly<Record<string, () => void>> = {
      '+': () => zoom(1 / ZOOM), '-': () => zoom(ZOOM), '0': home, '=': () => zoom(1 / ZOOM),
      ArrowDown: () => pan(0, -STEP), ArrowLeft: () => pan(-STEP, 0), ArrowRight: () => pan(STEP, 0), ArrowUp: () => pan(0, STEP),
    };
    const steer = (event: KeyboardEvent) => {
      const action = actions[event.key];
      if (action === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      onSteer?.();
      action();
    };
    host.addEventListener('keydown', steer);
    return () => host.removeEventListener('keydown', steer);
  }, [hostRef, onSteer, steering]);
}
