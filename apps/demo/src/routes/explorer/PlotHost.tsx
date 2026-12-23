import { RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PlotLink } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { cn } from '../../lib/utils.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import type { DetailsStore } from './detailsStore.ts';
import type { ExplorerPlot, PlotSetup } from './plots.ts';

export type PlotState = 'failed' | 'ready';

/** What all plots of one table share. */
export interface PlotGroup {
  readonly details: DetailsStore;
  readonly link: PlotLink;
  /** Starts the plots one after the other, so that the first one shows early. */
  readonly queue: (job: () => Promise<void>) => void;
  readonly report: (id: string, state: PlotState | null, plot?: ExplorerPlot) => void;
  readonly setup: Omit<PlotSetup, 'colors' | 'onDetails' | 'onZoom' | 'signal' | 'themeMode'>;
}

export type CreatePlot<View> = (host: HTMLElement, setup: PlotSetup, view?: View) => Promise<ExplorerPlot<View>>;

/** Time for the browser to restore a WebGL2 context before the plot starts again. */
const RESTORE_MS = 1000;

/** One plot, created again whenever `create` or `colors` change, or when the browser drops it. */
export function PlotHost<View>({ colors, columnsKey, create, group, id, resetClassName }: {
  colors: Uint8Array | null;
  /** Zoom and selection stay as long as this does. */
  columnsKey: string;
  create: CreatePlot<View>;
  group: PlotGroup;
  id: string;
  /** Where the button to zoom out goes. */
  resetClassName?: string;
}) {
  const { themeMode } = useThemeMode();
  const themeRef = useRef(themeMode);
  const hostRef = useRef<HTMLDivElement>(null);
  const beforeRef = useRef<{ columnsKey: string; rows: Uint32Array | null; view: View | undefined } | null>(null);
  const [plot, setPlot] = useState<ExplorerPlot | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [restarts, setRestarts] = useState(0);

  useEffect(() => {
    themeRef.current = themeMode;
    plot?.setTheme(themeMode);
  }, [plot, themeMode]);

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
      try {
        const next = await create(hostRef.current!, {
          ...setup,
          colors,
          onDetails: (shown) => details.show(id, shown),
          onZoom: setZoomed,
          signal: creation.signal,
          themeMode: themeRef.current,
        }, before?.view);
        if (creation.signal.aborted) {
          next.dispose();
          return;
        }
        created = next;
        next.connect(id, link);
        if (before?.rows) link.setSelection(id, before.rows, { keepEmpty: true });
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
      if (created !== null) beforeRef.current = { columnsKey, rows: link.getSelection(id), view: created.getView() };
      created?.dispose();
      details.show(id, null);
      report(id, null);
      setPlot(null);
      setFailed(false);
      setZoomed(false);
    };
  }, [colors, columnsKey, create, group, id, restarts]);

  return (
    <div className="relative min-h-0 w-full flex-1">
      {/* The plots listen on the parent of their host, which must not hold the button. */}
      <div className="size-full"><div className="size-full" ref={hostRef} /></div>
      {plot !== null ? null : (
        <p className="absolute inset-0 m-0 grid place-items-center p-4 text-center text-sm text-muted-foreground">
          {failed ? 'This chart could not start in this browser.' : 'Drawing…'}
        </p>
      )}
      {zoomed ? (
        <Button
          className={cn('absolute z-10 h-7 bg-card/90 px-2 text-xs', resetClassName)}
          onClick={() => plot?.resetZoom()}
          size="sm"
          variant="outline"
        >
          <RotateCcw aria-hidden="true" className="size-3" />
          Reset zoom
        </Button>
      ) : null}
    </div>
  );
}
