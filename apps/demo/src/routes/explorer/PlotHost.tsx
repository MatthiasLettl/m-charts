import { RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PlotLink, ScatterPlotInstance } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { cn } from '../../lib/utils.ts';
import { noteDrawing } from '../../state/liveNumbers.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { Boxes } from './Boxes.tsx';
import type { DetailsStore } from './detailsStore.ts';
import type { DragBoxes } from './dragBoxes.ts';
import type { Controls } from './gestures.ts';
import type { XyMode } from './looks.ts';
import type { ExplorerPlot, PlotSetup } from './plots.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';

export type PlotState = 'failed' | 'ready';

/** What a plot showed. The zoom and what was selected in it stay as long as `columnsKey` does. */
export interface KeptView { readonly columnsKey: string; readonly view: unknown }

/** What all plots of one table share. */
export interface PlotGroup {
  readonly details: DetailsStore;
  readonly link: PlotLink;
  /** Starts the plots one after the other, so that the first one shows early. */
  readonly queue: (job: () => Promise<void>) => void;
  readonly report: (id: string, state: PlotState | null, plot?: ExplorerPlot) => void;
  readonly setup: Pick<PlotSetup, 'ids' | 'renderer' | 'selection' | 'sharedGpu' | 'table'>;
  /** What each plot shows now. A new one starts with what is here. */
  readonly views: Map<string, () => KeptView | null>;
}

export type CreatePlot<View> = (host: HTMLElement, setup: Omit<PlotSetup, 't'>, view?: View) => Promise<ExplorerPlot<View>>;

/** Time for the browser to restore a WebGL2 context before the plot starts again. */
const RESTORE_MS = 1000;

/** One plot, created again whenever `create` or `colors` change, or when the browser drops it. */
export function PlotHost<View>({ colors, columnsKey, controls, create, cursor = 'cursor-crosshair', group, id, mode = 'points', onStep, resetSlot, steps }: {
  /** Undefined while the first ones are on their way. */
  colors: Uint8Array | null | undefined;
  /** See `KeptView`. */
  columnsKey: string;
  controls: Controls;
  create: CreatePlot<View>;
  cursor?: string;
  group: PlotGroup;
  id: string;
  mode?: XyMode;
  /** The wheel asks for the next larger or smaller size. */
  onStep: (change: -1 | 1) => void;
  /** Takes the button to zoom out, which is on the plot otherwise. */
  resetSlot?: HTMLElement | null;
  steps: number;
}) {
  const t = useTexts(getExplorerTexts);
  const { themeMode } = useThemeMode();
  const themeRef = useRef(themeMode);
  const hostRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef({ controls, look: { mode, steps }, onStep });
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
  useEffect(() => {
    plot?.setLook({ mode, steps });
    group.details.clear();
  }, [group, mode, plot, steps]);

  useEffect(() => {
    if (colors === undefined) return;
    const creation = new AbortController();
    const { details, link, queue, report, setup, views } = group;
    let created: ExplorerPlot<View> | null = null;
    const shown = views.get(id)?.() ?? null;
    const before = shown?.columnsKey === columnsKey ? shown : null;
    views.set(id, () => (created === null ? before : { columnsKey, view: created.getView() }));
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
          onDetails: (shown) => details.show(id, shown, () => created?.forgetDetails()),
          onStep: (change) => latestRef.current.onStep(change),
          onZoom: setZoomed,
          signal: creation.signal,
          themeMode: themeRef.current,
        }, before?.view as View | undefined);
        if (creation.signal.aborted) {
          next.dispose();
          return;
        }
        created = next;
        next.connect(link);
        // TypeScript cannot call a union of their types.
        (next.instance as ScatterPlotInstance).on('metrics', (event) => noteDrawing(event, id));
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
      const last = views.get(id)?.() ?? null;
      views.set(id, () => last);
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
      aria-label={t('Reset zoom')}
      className={cn('h-7 bg-card/90 px-2 text-xs', resetSlot ? 'pointer-coarse:h-9' : 'absolute top-2 right-2 z-10')}
      onClick={() => plot?.resetZoom()}
      size="sm"
      title={t('Reset zoom')}
      variant="outline"
    >
      <RotateCcw aria-hidden="true" className="size-3" />
      {/* Next to other buttons there is not always room. */}
      <span className={cn(resetSlot && 'max-xl:hidden')}>{t('Reset zoom')}</span>
    </Button>
  );
  return (
    <div className="relative min-h-0 w-full flex-1">
      {/* The plots listen on the parent of their host, which must not hold the button. */}
      <div className={cn('size-full', cursor)}><div className="size-full" ref={hostRef} /></div>
      {boxes === null ? null : <Boxes boxes={boxes} />}
      {plot !== null ? null : (
        <p className="absolute inset-0 m-0 grid place-items-center p-4 text-center text-sm text-muted-foreground">
          {failed ? t('This chart could not start in this browser.') : t('Drawing…')}
        </p>
      )}
      {resetSlot ? createPortal(resetButton, resetSlot) : resetButton}
    </div>
  );
}
