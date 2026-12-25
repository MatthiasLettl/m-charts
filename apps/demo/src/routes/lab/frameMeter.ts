/** What a chart reports about one drawing. */
export interface DrawMetrics {
  readonly detail?: string;
  /** What stands for the points. Not all charts have a choice. */
  readonly displayMode?: string;
  readonly durationMs?: number;
  readonly gpuDurationMs?: number;
  readonly gpuTimerSupported?: boolean;
  readonly phase: string;
  readonly visiblePointCount?: number;
}

export interface FrameStats {
  /** Milliseconds of JavaScript for one picture, of all charts together. */
  readonly cpuMs: number | null;
  /** Fewer than the visible ones when the chart draws a sample. */
  readonly drawnPoints: number | null;
  readonly fps: number;
  /** Null when the browser does not tell. Undefined while it is not known, and with several charts, as their times overlap and do not add up. */
  readonly gpuMs: number | null | undefined;
  /** Whether the chart drew a moment ago. At rest it draws nothing. */
  readonly isMoving: boolean;
  /** Only one frame in twenty took longer. */
  readonly slowestMs: number;
  readonly visiblePoints: number | null;
}

export interface FrameMeter {
  /** Times between the last frames, the newest one last. */
  readonly gaps: readonly number[];
  readonly draw: () => void;
  readonly getStats: () => FrameStats;
  /** Several charts on one page need a name each. */
  readonly metrics: (event: DrawMetrics, chart?: string) => void;
  /** A picture that is no movement, as when new rows arrive. */
  readonly note: (event: DrawMetrics, chart?: string) => void;
  readonly reset: () => void;
  /** Until this time, pictures are part of the start and no movement. */
  readonly settle: (until: number) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export const MAX_GAPS = 180;
const REST_MS = 400;
const PUBLISH_MS = 250;
const WINDOW_MS = 1000;
/** Two drawings of a chart that starts are no movement. */
const SHORTEST_MS = 100;
const IDLE: FrameStats = {
  cpuMs: null, drawnPoints: null, fps: 0, gpuMs: undefined, isMoving: false, slowestMs: 0, visiblePoints: null,
};

/** Only WebGPU tells how many points it drew. WebGL2 draws all of them, and a heatmap counts all of them. */
export function readDrawnPoints({ detail, displayMode = 'points', visiblePointCount = null }: Pick<DrawMetrics, 'detail' | 'displayMode'> & { readonly visiblePointCount?: number | null | undefined }): number | null {
  if (detail === undefined || displayMode !== 'points') return visiblePointCount;
  const { lodPointCount } = JSON.parse(detail) as { lodPointCount?: number };
  return lodPointCount ?? visiblePointCount;
}

/** While the points of the next picture are on their way, the chart moves the last one. */
const isOldPicture = ({ detail }: DrawMetrics) => detail?.includes('"cachedInteractionFrame":true') === true;
/** WebGPU reports the same picture once more when it knows how long the graphics card took. */
const isLaterReport = ({ detail }: DrawMetrics) => detail?.includes('"profileOnly":true') === true;
export const isPicture = (event: DrawMetrics) => event.phase === 'render' && !isLaterReport(event);
/** Whether the chart drew its points anew. */
export const isNewPicture = (event: DrawMetrics) => isPicture(event) && !isOldPicture(event);

/** Times between pictures. Also counts how long nothing came before the first and after the last one, if that was the longest wait. */
export function getGaps(times: readonly number[], from: number, until: number): readonly number[] {
  const first = times[0];
  if (first === undefined) return [until - from];
  const gaps = times.slice(1).map((time, index) => time - times[index]!);
  const longest = Math.max(0, ...gaps);
  return [...gaps, ...[first - from, until - times.at(-1)!].filter((gap) => gap > longest)];
}

/** The value that a share of all others stays below. */
export function quantile(values: readonly number[], share: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * share) - 1))]!;
}
export const median = (values: readonly number[]) => quantile(values, 0.5);

/** Counts the pictures a chart really draws, not how often the browser could. */
export function createFrameMeter(): FrameMeter {
  const listeners = new Set<() => void>();
  const gaps: number[] = [];
  let times: number[] = [];
  let stats = IDLE;
  let timer = 0;
  let isDrawn = false;
  let cpu: number[] = [];
  let gpuMs: number | null | undefined;
  /** Whether the newest value of `cpu` belongs to the picture that is being drawn. */
  let isCounted = false;
  const pictures = new Map<string, DrawMetrics>();
  let settlesAt = 0;
  /** Whether several charts make up the picture, as they have names. */
  let isShared = false;
  const publish = () => {
    const now = performance.now();
    const last = times.at(-1);
    times = times.filter((time) => now - time < WINDOW_MS);
    // Two pictures may be the first rows and then all of them.
    const isMoving = last !== undefined && times.length > 2 && now - last < REST_MS && last - times[0]! >= SHORTEST_MS;
    const recent = times.slice(1).map((time, index) => time - times[index]!);
    /** All charts together. */
    const sum = (read: (event: DrawMetrics) => number | null | undefined) =>
      (pictures.size === 0 ? null : [...pictures.values()].reduce((total, event) => total + (read(event) ?? 0), 0));
    // At rest the last values stay, so that they can be read.
    stats = {
      cpuMs: cpu.length === 0 ? stats.cpuMs : median(cpu), drawnPoints: sum(readDrawnPoints), gpuMs: isShared ? undefined : gpuMs, isMoving,
      fps: isMoving ? Math.round((times.length - 1) / (times.at(-1)! - times[0]!) * 1000) : stats.fps,
      slowestMs: isMoving ? quantile(recent, 0.95) : stats.slowestMs,
      visiblePoints: sum(({ visiblePointCount }) => visiblePointCount),
    };
    cpu = [];
    isCounted = false;
    if (!isMoving) {
      clearInterval(timer);
      timer = 0;
    }
    for (const listener of listeners) listener();
  };
  const remember = (event: DrawMetrics, chart: string) => {
    isShared ||= chart !== '';
    if (event.gpuTimerSupported === false) gpuMs = null;
    if (event.gpuDurationMs !== undefined) gpuMs = event.gpuDurationMs;
    if (event.phase === 'render' && !isLaterReport(event) && event.visiblePointCount !== undefined && !isOldPicture(event)) pictures.set(chart, event);
  };
  const meter: FrameMeter = {
    draw() {
      const now = performance.now();
      const last = times.at(-1);
      if (now < settlesAt) return;
      // Several drawings within one frame of the screen are one picture.
      if (isDrawn) return;
      isDrawn = true;
      isCounted = false;
      requestAnimationFrame(() => { isDrawn = false; });
      if (last !== undefined && now - last < REST_MS) {
        gaps.push(now - last);
        if (gaps.length > MAX_GAPS) gaps.shift();
      } else {
        times = [];
      }
      times.push(now);
      if (timer === 0) timer = window.setInterval(publish, PUBLISH_MS);
    },
    gaps,
    getStats: () => stats,
    metrics(event, chart = '') {
      if (event.phase !== 'render' || isLaterReport(event) || performance.now() < settlesAt) {
        // The time of the graphics card may come long after the last picture.
        meter.note(event, chart);
        return;
      }
      remember(event, chart);
      meter.draw();
      if (event.durationMs === undefined) return;
      if (isCounted) cpu[cpu.length - 1]! += event.durationMs;
      else cpu.push(event.durationMs);
      isCounted = true;
    },
    note(event, chart = '') {
      remember(event, chart);
      if (timer === 0) publish();
    },
    reset() {
      clearInterval(timer);
      timer = 0;
      gaps.length = 0;
      times = [];
      cpu = [];
      isCounted = false;
      gpuMs = undefined;
      pictures.clear();
      isShared = false;
      settlesAt = 0;
      stats = IDLE;
      for (const listener of listeners) listener();
    },
    settle(until) { settlesAt = until; },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return meter;
}
