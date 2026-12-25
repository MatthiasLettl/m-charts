import { useEffect, type RefObject } from 'react';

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
    sky.show({ span, x: x + right * span, y: y + up * span });
  },
  zoom(factor) {
    const { span, x, y } = sky.getPlace();
    // Farther out is only a small rectangle with nothing around it.
    sky.show({ span: Math.min(span * factor, Math.max(span, sky.home().span * 2.5)), x, y });
  },
});

interface Range { readonly max: number; readonly min: number }
/** Moves and stretches a range around its middle. With limits it never shows more than those. */
export function moveRange({ max, min }: Range, { by = 0, factor = 1, limits = { max: Infinity, min: -Infinity } }: { by?: number; factor?: number; limits?: Range }): Range {
  const span = Math.min((max - min) * factor, limits.max - limits.min);
  const middle = (min + max) / 2 + by * (max - min);
  const start = Math.max(limits.min, Math.min(limits.max - span, middle - span / 2));
  return { max: start + span, min: start };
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
