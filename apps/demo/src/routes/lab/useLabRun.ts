import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { RendererInfo } from '@matthiaslettl/m-charts';

import { createFrameMeter, type FrameMeter } from '../../state/frameMeter.ts';

export type PlotInfo = Pick<ReturnType<RendererInfo['getDiagnostics']>, 'fallbackReason' | 'gpu' | 'renderer' | 'software'>;

/** What an experiment has on its stage. */
export interface LabRun {
  readonly dispose: () => void;
  readonly info: PlotInfo;
}

export type Failure = 'memory' | 'other';

export interface LabSession<Run extends LabRun> {
  readonly failure: Failure | null;
  readonly hostRef: RefObject<HTMLDivElement | null>;
  readonly meter: FrameMeter;
  /** From 0 to 1 while rows are made, or null. */
  readonly progress: number | null;
  readonly restart: () => void;
  readonly run: Run | null;
}

export interface LabTools {
  /** Ends an experiment that already runs, and tells why. */
  readonly fail: (error: unknown) => void;
  readonly meter: FrameMeter;
  readonly onProgress: (share: number | null) => void;
  readonly signal: AbortSignal;
}

/** Time for the browser to restore a WebGL2 context before the experiment starts again. */
const RESTORE_MS = 1000;
/** The first pictures after the start still bring the rest of the rows, the colors and the size. */
const SETTLE_MS = 500;

/** Browsers name it differently, and workers only pass the text on. */
export const isMemoryError = (error: unknown): boolean => (error instanceof RangeError && !/call stack/iu.test(error.message))
  || (error instanceof Error && (/allocat|out of memory|array length|buffer length/iu.test(error.message)
    || (error instanceof AggregateError && error.errors.some(isMemoryError)) || (error.cause !== undefined && isMemoryError(error.cause))));

interface Drawing { readonly on: (event: 'renderstatechange', listener: (event: { readonly message?: string; readonly state: string }) => void) => unknown }
/** A chart that cannot come back after the graphics card was gone would stand still without a word. */
export const reportLoss = (plot: Drawing, fail: LabTools['fail']) => plot.on('renderstatechange', ({ message, state }) => { if (state === 'error') fail(new Error(message)); });

/** Runs an experiment on the stage, again whenever `create` changes, and leaves nothing behind. */
export function useLabRun<Run extends LabRun>(create: (host: HTMLElement, tools: LabTools) => Promise<Run>): LabSession<Run> {
  const hostRef = useRef<HTMLDivElement>(null);
  const [meter] = useState(createFrameMeter);
  const [run, setRun] = useState<Run | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [starts, setStarts] = useState(0);
  const restart = useCallback(() => setStarts((count) => count + 1), []);

  useEffect(() => {
    const running = new AbortController();
    const { signal } = running;
    const host = hostRef.current!;
    let created: Run | null = null;
    let hasFailed = false;
    let restoring = 0;
    host.addEventListener('webglcontextlost', () => {
      clearTimeout(restoring);
      restoring = window.setTimeout(restart, RESTORE_MS);
    }, { capture: true, signal });
    host.addEventListener('webglcontextrestored', () => clearTimeout(restoring), { capture: true, signal });
    const fail = (error: unknown) => {
      if (signal.aborted) return;
      console.warn(error);
      hasFailed = true;
      created?.dispose();
      created = null;
      setRun(null);
      setProgress(null);
      setFailure(isMemoryError(error) ? 'memory' : 'other');
    };
    meter.settle(Infinity);
    create(host, { fail, meter, onProgress: (share) => { if (!signal.aborted) setProgress(share); }, signal }).then((next) => {
      if (signal.aborted || hasFailed) {
        next.dispose();
        return;
      }
      created = next;
      meter.settle(performance.now() + SETTLE_MS);
      setProgress(null);
      setRun(next);
    }, fail);
    return () => {
      running.abort(new DOMException('The experiment ended.', 'AbortError'));
      clearTimeout(restoring);
      created?.dispose();
      meter.reset();
      setRun(null);
      setFailure(null);
      setProgress(null);
    };
  }, [create, meter, restart, starts]);

  return { failure, hostRef, meter, progress, restart, run };
}
