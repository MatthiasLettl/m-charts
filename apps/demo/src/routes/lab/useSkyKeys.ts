import { useEffect, type RefObject } from 'react';

import type { Sky } from './skyPlot.ts';

/** How far one press goes, as a share of what is visible. */
const STEP = 0.12;
const ZOOM = 1.25;

/** Moves through the picture with the keyboard: arrows, plus and minus, and 0 for all of it. */
export function useSkyKeys(sky: Sky | null, hostRef: RefObject<HTMLElement | null>, onSteer: () => void) {
  useEffect(() => {
    const host = hostRef.current;
    if (sky === null || host === null) return;
    const steer = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const { span, x, y } = sky.getPlace();
      const next = {
        '+': { span: span / ZOOM, x, y }, '-': { span: span * ZOOM, x, y }, '0': sky.home(), '=': { span: span / ZOOM, x, y },
        ArrowDown: { span, x, y: y - span * STEP }, ArrowLeft: { span, x: x - span * STEP, y },
        ArrowRight: { span, x: x + span * STEP, y }, ArrowUp: { span, x, y: y + span * STEP },
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      onSteer();
      sky.show(next);
    };
    host.addEventListener('keydown', steer);
    return () => host.removeEventListener('keydown', steer);
  }, [hostRef, onSteer, sky]);
}
