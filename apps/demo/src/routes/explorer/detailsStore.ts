import type { PlotDetails } from './plots.ts';

interface ShownDetails {
  readonly details: PlotDetails;
  readonly id: string;
  /** In the charts, in CSS pixels. */
  readonly x: number;
  readonly y: number;
}

/** Kept outside of React state, as details can change with every pointer move. */
export interface DetailsStore {
  get(): ShownDetails | null;
  /** Follows the pointer, so that the details open next to it. */
  moveTo(x: number, y: number): void;
  show(id: string, details: PlotDetails | null): void;
  subscribe(listener: () => void): () => void;
}

export function createDetailsStore(): DetailsStore {
  const listeners = new Set<() => void>();
  let pointer = { x: 0, y: 0 };
  let shown: ShownDetails | null = null;
  return {
    get: () => shown,
    moveTo(x, y) { pointer = { x, y }; },
    show(id, details) {
      if (details === null && shown?.id !== id) return;
      shown = details === null ? null : { details, id, ...pointer };
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
