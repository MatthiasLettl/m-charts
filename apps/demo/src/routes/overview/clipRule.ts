import { easeInOut } from '../lab/camera.ts';

/** The rule that the clip of the start page shows after a share of its time. The code below the clip follows it. */
export function getClipRule(share: number): { readonly above: number; readonly look: 'alone' | 'color' } {
  const way = easeInOut(Math.min(1, Math.max(0, (share - 0.05) / 0.57)));
  return { above: Math.round((15_000 - 9000 * way) / 100) * 100, look: share < 0.75 ? 'color' : 'alone' };
}
