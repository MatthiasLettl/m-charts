/** What a chart tells about the last frame it drew. */
export interface LastFrame {
  readonly detail?: string;
  readonly drawCalls?: number;
  readonly durationMs?: number;
}

/** Keeps the last frame out of the state of a page, which would render everything on it again for each frame. */
export function createLastFrame() {
  const listeners = new Set<() => void>();
  let last: LastFrame | null = null;
  return {
    get: () => last,
    set(next: LastFrame) {
      last = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
