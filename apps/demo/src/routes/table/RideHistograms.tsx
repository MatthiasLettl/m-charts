import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  createDefaultHistogramAxes, createDefaultHistogramBindings, createHistogramClientDataView, createHistogramPlot, selectRowMask,
  type HistogramPlotInstance, type PlotLink, type RowMask, type SharedGpu,
} from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { createLazyIndexedArray } from '../../data/identity.ts';
import { COMPACT_STEP, hasCompactColumns, type RideRows } from '../../data/rideTable.ts';
import { cn } from '../../lib/utils.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getTableTexts } from '../../intl/texts/table.ts';
import type { DemoRenderer } from '../../state/demoRenderer.ts';
import { noteDrawing } from '../../state/liveNumbers.ts';
import { NO_ROWS } from '../../state/selectedRows.ts';
import { createHistogramRendererTheme } from '../../theme/plotTheme.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import type { HistogramColumn } from './rideFilters.ts';

/** What the bars and the table have in common. */
export interface HistogramGroup {
  readonly link: PlotLink;
  readonly renderer: DemoRenderer;
  readonly rides: RideRows;
  readonly sharedGpu: SharedGpu;
}

interface DragBox {
  /** Selects instead of filtering. */
  readonly isRight: boolean;
  readonly rect: { readonly heightCssPx: number; readonly widthCssPx: number; readonly xCssPx: number; readonly yCssPx: number };
}

const RANGE = { action: 'brush', axisMode: 'x' } as const;

/** Bars above the table. A left drag filters the table, a right drag selects its rows. */
export function RideHistogram({ column, group: { link, renderer, rides, sharedGpu }, onReady, onSelect, selected }: {
  column: HistogramColumn;
  group: HistogramGroup;
  onReady: (plot: HistogramPlotInstance) => void;
  /** Rows between two values, the last one included. */
  onSelect: (field: string, range: { readonly max: number; readonly min: number }, isAppended: boolean) => void;
  selected: RowMask | null;
}) {
  const t = useTexts(getTableTexts);
  const { themeMode } = useThemeMode();
  const { key, label, max, unit } = column;
  const step = hasCompactColumns(rides) ? COMPACT_STEP : 1;
  const hostRef = useRef<HTMLDivElement>(null);
  const [plot, setPlot] = useState<HistogramPlotInstance | null>(null);
  const [isFiltered, setIsFiltered] = useState(false);
  const [rowCount, setRowCount] = useState(rides.pickup.length);
  const [drag, setDrag] = useState<DragBox | null>(null);
  const latest = useRef({ onReady, onSelect, themeMode });
  useEffect(() => { latest.current = { onReady, onSelect, themeMode }; });

  useEffect(() => {
    const host = hostRef.current!;
    const creation = new AbortController();
    let isRight = false;
    let fitting = 0;
    host.addEventListener('pointerdown', ({ button }) => { isRight = button === 2; }, { capture: true, signal: creation.signal });
    let created: HistogramPlotInstance | null = null;
    const values = rides[key]!;
    const parameters = [{ domain: { max: max / step, min: 0 }, key, kind: 'numeric' as const, label }];
    const columns = { ids: createLazyIndexedArray(values.length, String), parameters, valuesByParameter: { [key]: values } };
    const view = createHistogramClientDataView({ columns });
    createHistogramPlot(host, {
      clientView: { view }, columns, renderer, sharedGpu, signal: creation.signal,
      spec: { mode: 'histogram', parameters, subplots: [{ id: key, label, parameterKey: key }] }, theme: getTheme(latest.current.themeMode),
    }).then((next) => {
      if (creation.signal.aborted) {
        next.dispose();
        return;
      }
      created = next;
      next.on('metrics', (event) => noteDrawing(event, key));
      // The link would list all rows of the filter.
      next.on('selectionchange', ({ binDescriptors }) => setIsFiltered(binDescriptors.length > 0));
      next.use(createDefaultHistogramBindings({
        gestures: {
          'ctrl+drag': RANGE, 'ctrl+right-drag': RANGE, 'double-click': 'clear', drag: RANGE, 'meta+drag': RANGE, move: 'inspect', 'right-drag': RANGE,
          'touch-drag': RANGE, wheel: false,
        },
        pageScroll: true,
      }));
      next.on('brushpreview', ({ cssGeometry }) => setDrag(cssGeometry?.shape === 'rectangle' ? { isRight, rect: cssGeometry.rect } : null));
      next.on('brushcancel', () => setDrag(null));
      next.on('brushcommit', ({ cssGeometry, modifiers, range }) => {
        setDrag(null);
        if (cssGeometry?.shape !== 'rectangle' || range?.x === undefined) return;
        const isAppended = modifiers.ctrlKey || modifiers.metaKey;
        if (isRight) latest.current.onSelect(key, { max: range.x.max * step, min: range.x.min * step }, isAppended);
        else {
          // The link turns what is selected here into a filter.
          const { heightCssPx, widthCssPx, xCssPx, yCssPx } = cssGeometry.rect;
          next.commands.selectRectangle({
            bounds: { maxX: xCssPx + widthCssPx, maxY: yCssPx + heightCssPx, minX: xCssPx, minY: yCssPx }, kind: isAppended ? 'append' : 'replace', subplotId: key,
          });
        }
      });
      const home = next.commands.getStateSnapshot().viewport.subplotById[key]!;
      // The bars keep their scale, so that a filter shows how much is left. Below about a pixel nothing would show.
      const fitBars = () => {
        const highest = next.commands.getRenderSnapshot().aggregation.subplots[0]!.bins.reduce((max, { totalCount }) => Math.max(max, totalCount), 0);
        const y = highest > 0 && highest < home.y.max * 0.015 ? { max: Math.ceil(highest * 1.1), min: 0 } : home.y;
        const shown = next.commands.getStateSnapshot().viewport.subplotById[key]!;
        if (shown.y.max !== y.max) next.commands.setViewport({ subplotById: { [key]: { ...shown, y } } });
      };
      view.on('change', () => {
        setRowCount(view.evaluate().metrics.activeRowCount);
        // The plot counts millions of rows bit by bit. Whoever reads the bars before that has to wait for all of them.
        clearTimeout(fitting);
        fitting = window.setTimeout(fitBars, values.length > 4_000_000 ? 200 : 0);
      });
      link.connect(key, next);
      setPlot(next);
      latest.current.onReady(next);
    }, (error: unknown) => {
      if (!creation.signal.aborted) console.error(error);
    });
    return () => {
      creation.abort();
      clearTimeout(fitting);
      created?.dispose();
      setPlot(null);
      setIsFiltered(false);
    };
  }, [key, label, link, max, renderer, rides, sharedGpu, step]);
  useEffect(() => { plot?.update({ theme: getTheme(themeMode) }); }, [plot, themeMode]);
  useEffect(() => {
    const axes = plot?.use(createDefaultHistogramAxes({
      // The bars are centered at round numbers, so the axis begins half a bar before zero.
      formatTick: ({ axis, value }) => (axis === 'y' ? (value < 1000 ? t.number(Math.round(value)) : t.compact(value)) : t.number(Math.abs(Math.round(value * step / 5) * 5))), title: false, xTickCount: 3, yTickCount: 2,
    }));
    return () => axes?.dispose();
  }, [plot, step, t]);
  // The bars of a filter are already marked.
  useEffect(() => {
    if (!isFiltered) plot?.update(selected === null ? { selectedSourceIndices: NO_ROWS } : selectRowMask(selected, rides.pickup.length));
  }, [isFiltered, plot, rides, selected]);
  useEffect(() => () => plot?.update({ selectedSourceIndices: NO_ROWS }), [plot]);

  return (
    <section aria-label={t('Distribution of {$name}', { name: t(label) })} className="flex min-w-0 flex-col overflow-clip rounded-lg border border-border bg-card">
      <div className="relative z-1 flex h-7 items-center justify-between gap-1 pr-1 pl-2.5 text-xs">
        <h2 className="m-0 truncate text-xs font-semibold">{t(label)} <span className="font-normal text-muted-foreground">{unit}</span></h2>
        {isFiltered ? (
          <Button className="h-6 gap-1 px-1.5 text-xs" onClick={() => link.clear(key)} size="sm" variant="ghost">
            <X aria-hidden="true" />{t('Remove filter')}
          </Button>
        ) : null}
      </div>
      {/* The plot keeps more room free around its bars than the short labels here need. */}
      <div className="relative -mt-1.5 -mb-3.5 -ml-8 h-28">
        <div className="relative h-full w-full" data-filtered={isFiltered} data-row-count={rowCount} data-testid={`table-histogram-${key}`} ref={hostRef} />
        {drag === null ? null : (
          <div
            className={cn('pointer-events-none absolute border-[1.5px]', drag.isRight ? 'border-selection bg-selection/15' : 'border-zoom bg-zoom/12')}
            data-testid="table-histogram-drag"
            style={{ height: drag.rect.heightCssPx, left: drag.rect.xCssPx, top: drag.rect.yCssPx, width: drag.rect.widthCssPx }}
          />
        )}
      </div>
    </section>
  );
}

const getTheme = (themeMode: Parameters<typeof createHistogramRendererTheme>[0]) => ({
  ...createHistogramRendererTheme(themeMode), defaultBarColor: [0.47, 0.53, 0.62, 1] as const,
});
