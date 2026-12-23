import { RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PlotLink } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { cn } from '../../lib/utils.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { Boxes } from './Boxes.tsx';
import type { DetailsStore } from './detailsStore.ts';
import type { DragBoxes } from './dragBoxes.ts';
import type { Controls } from './gestures.ts';
import type { ScatterMode } from './looks.ts';
import type { ExplorerPlot, PlotSetup } from './plots.ts';

export type PlotState = 'failed' | 'ready';

/** What all plots of one table share. */
export interface PlotGroup {
  readonly details: DetailsStore;
  readonly link: PlotLink;
  /** Starts the plots one after the other, so that the first one shows early. */
  readonly queue: (job: () => Promise<void>) => void;
  readonly report: (id: string, state: PlotState | null, plot?: ExplorerPlot) => void;
  readonly setup: Pick<PlotSetup, 'ids' | 'renderer' | 'selection' | 'sharedGpu' | 'table'>;
}

export type CreatePlot<View> = (host: HTMLElement, setup: PlotSetup, view?: View) => Promise<ExplorerPlot<View>>;

/** Time for the browser to restore a WebGL2 context before the plot starts again. */
const RESTORE_MS = 1000;

/** One plot, created again whenever `create` or `colors` change, or when the browser drops it. */
export function PlotHost<View>({ colors, columnsKey, controls, create, group, id, mode = 'points', onStep, resetClassName, resetSlot, steps }: {
  colors: Uint8Array | null;
  /** The zoom and what was selected here stay as long as this does. */
  columnsKey: string;
  controls: Controls;
  create: CreatePlot<View>;
  group: PlotGroup;
  id: string;
  mode?: ScatterMode;
  /** The wheel asks for the next larger or smaller size. */
  onStep: (change: -1 | 1) => void;
  /** Where the button to zoom out goes. */
  resetClassName?: string;
  /** Takes the button instead, next to other buttons. */
  resetSlot?: HTMLElement | null;
  steps: number;
}) {
  const { themeMode } = useThemeMode();
  const themeRef = useRef(themeMode);
  const hostRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef({ controls, look: { mode, steps }, onStep });
  const beforeRef = useRef<{ columnsKey: string; view: View | undefined } | null>(null);
  const [plot, setPlot] = useState<ExplorerPlot | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [boxes, setBoxes] = useState<DragBoxes | null>(null);
  const [restarts, setRestarts] = useState(0);

  useEffect(() => {
    themeRef.current = themeMode;
    plot?.setTheme(themeMode);
  }, [plot, themeMode]);

  useEffect(() => { latestRef.current = { controls, look: { mode, steps }, onStep }; }, [controls, mode, onStep, steps]);
  useEffect(() => { plot?.setControls(controls); }, [controls, plot]);
  useEffect(() => { plot?.setLook({ mode, steps }); }, [mode, plot, steps]);

  useEffect(() => {
    const creation = new AbortController();
    const { details, link, queue, report, setup } = group;
    let created: ExplorerPlot<View> | null = null;
    // Safari drops the contexts that rested longest when a page has used more than 16, also those of
    // removed plots, and never restores them.
    let restoring = 0;
    const listener = { capture: true, signal: creation.signal };
    hostRef.current!.addEventListener('webglcontextlost', () => {
      clearTimeout(restoring);
      restoring = window.setTimeout(() => setRestarts((count) => count + 1), RESTORE_MS);
    }, listener);
    hostRef.current!.addEventListener('webglcontextrestored', () => clearTimeout(restoring), listener);
    queue(async () => {
      if (creation.signal.aborted) return;
      const before = beforeRef.current?.columnsKey === columnsKey ? beforeRef.current : null;
      // Without its columns a selection would mean something else.
      if (before === null) setup.selection.drop(id);
      try {
        const next = await create(hostRef.current!, {
          ...setup,
          colors,
          controls: latestRef.current.controls,
          id,
          look: latestRef.current.look,
          onBoxes: setBoxes,
          onDetails: (shown) => details.show(id, shown),
          onStep: (change) => latestRef.current.onStep(change),
          onZoom: setZoomed,
          signal: creation.signal,
          themeMode: themeRef.current,
        }, before?.view);
        if (creation.signal.aborted) {
          next.dispose();
          return;
        }
        created = next;
        next.connect(link);
        setPlot(next);
        report(id, 'ready', next);
      } catch (error) {
        if (creation.signal.aborted) return;
        console.error(error);
        setFailed(true);
        report(id, 'failed');
      }
    });
    return () => {
      creation.abort();
      clearTimeout(restoring);
      if (created !== null) beforeRef.current = { columnsKey, view: created.getView() };
      created?.dispose();
      details.show(id, null);
      report(id, null);
      setPlot(null);
      setFailed(false);
      setZoomed(false);
      setBoxes(null);
    };
  }, [colors, columnsKey, create, group, id, restarts]);

  const resetButton = !zoomed ? null : (
    <Button
      aria-label="Reset zoom"
      className={cn('h-7 bg-card/90 px-2 text-xs', resetSlot ? 'pointer-coarse:h-9' : 'absolute z-10', resetClassName)}
      onClick={() => plot?.resetZoom()}
      size="sm"
      title="Reset zoom"
      variant="outline"
    >
      <RotateCcw aria-hidden="true" className="size-3" />
      {/* Next to other buttons there is not always room. */}
      <span className={cn(resetSlot && 'max-xl:hidden')}>Reset zoom</span>
    </Button>
  );
  return (
    <div className="relative min-h-0 w-full flex-1">
      {/* The plots listen on the parent of their host, which must not hold the button. */}
      <div className="size-full cursor-crosshair"><div className="size-full" ref={hostRef} /></div>
      {boxes === null ? null : <Boxes boxes={boxes} />}
      {plot !== null ? null : (
        <p className="absolute inset-0 m-0 grid place-items-center p-4 text-center text-sm text-muted-foreground">
          {failed ? 'This chart could not start in this browser.' : 'Drawing…'}
        </p>
      )}
      {resetSlot ? createPortal(resetButton, resetSlot) : resetButton}
    </div>
  );
}
