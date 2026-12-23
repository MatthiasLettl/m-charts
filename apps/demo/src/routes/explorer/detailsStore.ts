import type { PlotDetails } from './plots.ts';

interface ShownDetails {
  readonly details: PlotDetails;
  /** Tells the plot, so that it can report the same place again. */
  readonly forget: () => void;
  readonly id: string;
  /** In the charts, in CSS pixels. */
  readonly x: number;
  readonly y: number;
}

/** Kept outside of React state, as details can change with every pointer move. */
export interface DetailsStore {
  /** The rows, or how they are drawn, are others now. */
  clear(): void;
  get(): ShownDetails | null;
  /** Follows the pointer, so that the details open next to it. */
  moveTo(x: number, y: number): void;
  show(id: string, details: PlotDetails | null, forget?: () => void): void;
  subscribe(listener: () => void): () => void;
}

export function createDetailsStore(): DetailsStore {
  const listeners = new Set<() => void>();
  let pointer = { x: 0, y: 0 };
  let shown: ShownDetails | null = null;
  const set = (next: ShownDetails | null) => {
    shown = next;
    for (const listener of listeners) listener();
  };
  return {
    clear() {
      const before = shown;
      if (before === null) return;
      set(null);
      before.forget();
    },
    get: () => shown,
    moveTo(x, y) { pointer = { x, y }; },
    show(id, details, forget = () => {}) {
      if (details === null && shown?.id !== id) return;
      set(details === null ? null : { details, forget, id, ...pointer });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
