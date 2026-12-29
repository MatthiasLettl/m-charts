import { createLiveValue } from './liveValue.ts';

/** What a chart tells about the last frame it drew. */
export interface LastFrame {
  readonly detail?: string;
  readonly drawCalls?: number;
  readonly durationMs?: number;
}

/** Keeps the last frame out of the state of a page, which would render everything on it again for each frame. */
export const createLastFrame = () => createLiveValue<LastFrame | null>(null);
