import { Columns3 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPlotLink, createSharedGpu } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { Popover } from '../../components/ui/popover.tsx';
import {
  createLegend, createRowColors, formatCount, MAX_AXES, type ChartColumns, type ExplorerTable, type Range, type TableColumn,
} from '../../data/explorerTable.ts';
import { createLazyIndexedArray } from '../../data/identity.ts';
import { cn } from '../../lib/utils.ts';
import type { DemoGpu } from '../../state/demoGpu.ts';
import type { DemoRenderer, ResolvedDemoRenderer } from '../../state/demoRenderer.ts';
import { ColumnSelect } from './ColumnSelect.tsx';
import { Details } from './Details.tsx';
import { createDetailsStore } from './detailsStore.ts';
import { PlotHost, type CreatePlot, type PlotGroup, type PlotState } from './PlotHost.tsx';
import { createHistogram, createParallel, createScatter, type ExplorerPlot, type ParallelView, type ScatterView } from './plots.ts';

/** A filter that belongs to the page. The link treats it like a selection in a chart. */
export interface QuickFilter {
  readonly column: string;
  readonly id: string;
  readonly label: string;
  readonly test: (value: number) => boolean;
}

export interface DrawnBy { readonly gpu: DemoGpu; readonly renderer: ResolvedDemoRenderer }

function createQueue() {
  let last = Promise.resolve();
  return (job: () => Promise<void>) => {
    // The pause lets the browser show each plot before the next one starts.
    last = last.then(job).then(() => new Promise((done) => setTimeout(done)));
  };
}

/** All charts of one table. The link keeps their rows in step, the page decides which columns they show. */
export function ExplorerCharts({ charts, controls, notice, onChartsChange, onDrawn, quickFilters, renderer, status, table }: {
  charts: ChartColumns;
  /** Buttons next to the count. */
  controls: ReactNode;
  /** Messages above the charts. */
  notice: ReactNode;
  onChartsChange: (charts: ChartColumns) => void;
  onDrawn: (by: DrawnBy | null) => void;
  quickFilters: readonly QuickFilter[];
  renderer: DemoRenderer;
  /** Replaces the count while the table has no rows yet. */
  status: string | null;
  table: ExplorerTable;
}) {
  const { columns, rowCount, rowsLabel } = table;
  const [link] = useState(() => createPlotLink({ rowCount }));
  const [details] = useState(createDetailsStore);
  const [states, setStates] = useState<Readonly<Record<string, PlotState | null>>>({});
  const [matches, setMatches] = useState(rowCount);
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  const [group] = useState<PlotGroup>(() => ({
    details,
    link,
    queue: createQueue(),
    report(id, state, plot?: ExplorerPlot) {
      setStates((current) => ({ ...current, [id]: state }));
      if (plot !== undefined) onDrawn({ gpu: plot.instance.getDiagnostics(), renderer: plot.instance.renderer });
    },
    setup: { ids: createLazyIndexedArray(rowCount, String), renderer, sharedGpu: createSharedGpu(), table },
  }));

  const plotIds = ['scatter', ...charts.histograms.map((_, index) => `histogram-${index}`), 'parallel'];
  useEffect(() => link.on('change', () => {
    setMatches(link.getCount());
    setActive(new Set(['scatter', 'parallel', 'histogram-0', 'histogram-1', 'histogram-2', ...quickFilters.map(({ id }) => id)]
      .filter((id) => link.getSelection(id) !== null)));
  }), [link, quickFilters]);

  const byKey = useMemo(() => new Map(columns.map((column) => [column.key, column])), [columns]);
  const x = byKey.get(charts.x)!;
  const y = byKey.get(charts.y)!;
  const color = charts.color === null ? null : byKey.get(charts.color)!;
  const axes = useMemo(() => charts.axes.map((key) => byKey.get(key)!), [byKey, charts.axes]);
  const colors = useMemo(() => (color === null ? null : createRowColors(color, rowCount)), [color, rowCount]);
  const createScatterPlot = useCallback<CreatePlot<ScatterView>>((host, setup, view) => createScatter(host, setup, x, y, view), [x, y]);
  const createParallelPlot = useCallback<CreatePlot<ParallelView>>((host, setup, view) => createParallel(host, setup, axes, view), [axes]);
  const shown = [...new Set([y, x, ...(color === null ? [] : [color]), ...axes, ...charts.histograms.map((key) => byKey.get(key)!)])];

  const toggleQuickFilter = ({ column, id, test }: QuickFilter) => {
    if (active.has(id)) {
      link.clear(id);
      return;
    }
    const { values } = byKey.get(column)!;
    const mask = new Uint32Array(Math.ceil(rowCount / 32));
    for (let row = 0; row < rowCount; row += 1) if (test(values[row]!)) mask[row >>> 5]! |= 1 << (row & 31);
    link.setSelection(id, { mask }, { keepEmpty: true });
  };

  const isEmpty = rowCount === 0;
  const ready = !isEmpty && plotIds.every((id) => states[id] === 'ready');
  return (
    <main
      className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:p-4"
      data-charts={ready ? 'ready' : 'pending'}
    >
      <h1 className="sr-only">Explore data with m-charts</h1>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <div className="min-w-0">
          <p aria-live="polite" className="m-0 text-lg font-semibold tracking-tight tabular-nums" data-testid="linked-count">
            {status !== null ? <span className="font-normal text-muted-foreground">{status}</span> : (
              <>
                {formatCount(matches)}
                <span className="font-normal text-muted-foreground"> of {formatCount(rowCount)} {rowsLabel}</span>
              </>
            )}
          </p>
          <p className="m-0 mt-0.5 text-sm text-muted-foreground">
            <span className="pointer-coarse:hidden">
              Drag to zoom, right-drag to select in all charts, hold Shift for details.
            </span>
            <span className="hidden pointer-coarse:inline">
              Pinch to zoom, hold and drag to select in all charts, tap for details.
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {quickFilters.length === 0 ? null : (
            <div
              aria-label="Quick filters"
              className="flex flex-wrap gap-2"
              role="group"
              title="These filters are code of this page. m-charts combines them with the selections in the charts."
            >
              {quickFilters.map((filter) => (
                <Button
                  aria-pressed={active.has(filter.id)}
                  className="aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground"
                  disabled={isEmpty}
                  key={filter.id}
                  onClick={() => toggleQuickFilter(filter)}
                  size="sm"
                  variant="outline"
                >
                  {filter.label}
                </Button>
              ))}
            </div>
          )}
          <Button className="text-foreground" disabled={active.size === 0} onClick={() => link.clear()} size="sm" variant="ghost">
            Clear all
          </Button>
          {controls}
        </div>
      </div>
      {notice}
      <div
        className="relative grid min-h-0 flex-1 gap-3 lg:grid-cols-[3fr_2fr] lg:grid-rows-[3fr_2fr]"
        onPointerDownCapture={(event) => trackPointer(event, details.moveTo)}
        onPointerMoveCapture={(event) => trackPointer(event, details.moveTo)}
      >
        <Panel
          header={(
            <>
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
                <ColumnSelect columns={columns} label="Vertical axis" onChange={(key) => onChartsChange({ ...charts, y: key })} value={charts.y} />
                by
                <ColumnSelect columns={columns} label="Horizontal axis" onChange={(key) => onChartsChange({ ...charts, x: key })} value={charts.x} />
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {color === null ? null : <Legend column={color} />}
                <ColumnSelect<string | null>
                  columns={columns}
                  label="Color"
                  noneLabel="No color"
                  onChange={(key) => onChartsChange({ ...charts, color: key })}
                  value={charts.color}
                />
              </div>
            </>
          )}
          label={`${y.label} by ${x.label}`}
        >
          {isEmpty ? null : (
            <div className="flex h-96 pr-2 pb-2 lg:h-full">
              <PlotHost
                colors={colors}
                columnsKey={`${charts.x} ${charts.y}`}
                create={createScatterPlot}
                group={group}
                id="scatter"
                resetClassName="top-2 right-2"
              />
            </div>
          )}
        </Panel>
        <Panel label="Distributions">
          <div className="flex h-[30rem] flex-col gap-1 pt-2 pr-2 pb-2 lg:h-full">
            {charts.histograms.map((key, index) => (
              <Histogram
                column={byKey.get(key)!}
                columns={columns}
                group={isEmpty ? null : group}
                id={`histogram-${index}`}
                // The place in the panel stays the same plot.
                key={index}
                onChange={(next) => onChartsChange({ ...charts, histograms: charts.histograms.map((old, at) => (at === index ? next : old)) })}
              />
            ))}
          </div>
        </Panel>
        <Panel
          className="lg:col-span-2"
          header={(
            <>
              <h2 className="m-0 text-sm font-semibold">All values of a row</h2>
              <Popover
                className="h-7 pointer-coarse:h-9"
                content={<AxisChoice axes={charts.axes} columns={columns} onChange={(next) => onChartsChange({ ...charts, axes: next })} />}
                size="sm"
                variant="outline"
              >
                <Columns3 aria-hidden="true" />
                Columns
              </Popover>
            </>
          )}
          label="All values of a row"
        >
          {isEmpty ? null : (
            <div className="flex h-96 px-5 pt-3 pb-8 lg:h-full [&_.parallel-fast-axis-label]:-bottom-5! [&_.parallel-fast-axis-value-min]:bottom-[calc(var(--parallel-fast-normal-axis-bottom,8%)+0.4rem)]!">
              <PlotHost
                colors={colors}
                columnsKey={charts.axes.join(' ')}
                create={createParallelPlot}
                group={group}
                id="parallel"
                resetClassName="-top-10 right-24 lg:-top-11"
              />
            </div>
          )}
        </Panel>
        <Details columns={shown} store={details} table={table} />
      </div>
    </main>
  );
}

function trackPointer(event: React.PointerEvent<HTMLElement>, moveTo: (x: number, y: number) => void) {
  const { left, top } = event.currentTarget.getBoundingClientRect();
  moveTo(event.clientX - left, event.clientY - top);
}

function Panel({ children, className, header, label }: {
  children: ReactNode;
  className?: string;
  header?: ReactNode;
  label: string;
}) {
  return (
    <section
      aria-label={label}
      className={cn('flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs', className)}
    >
      {header === undefined ? null : (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-3 pt-2.5 pb-1">{header}</div>
      )}
      <div className="min-h-0 flex-1 max-lg:flex-none">{children}</div>
    </section>
  );
}

function Histogram({ column, columns, group, id, onChange }: {
  column: TableColumn;
  columns: readonly TableColumn[];
  /** Null while there are no rows. */
  group: PlotGroup | null;
  id: string;
  onChange: (key: string) => void;
}) {
  const create = useCallback<CreatePlot<Range>>((host, setup, view) => createHistogram(host, setup, column, view), [column]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3">
        <ColumnSelect columns={columns} label={`Distribution ${Number(id.at(-1)) + 1}`} onChange={onChange} value={column.key} />
      </div>
      {group === null ? null : (
        <PlotHost colors={null} columnsKey={column.key} create={create} group={group} id={id} resetClassName="-top-7 right-1" />
      )}
    </div>
  );
}

function Legend({ column }: { column: TableColumn }) {
  const items = createLegend(column);
  if (column.kind !== 'category') {
    const [low, high] = items;
    return (
      <span className="flex items-center gap-1.5 tabular-nums">
        {low!.label}
        <span aria-hidden="true" className="h-2 w-16 rounded-full" style={{ background: `linear-gradient(90deg, ${low!.color}, ${high!.color})` }} />
        {high!.label}
      </span>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-0.5 p-0">
      {items.map(({ color, label }) => (
        <li className="flex items-center gap-1.5" key={label}>
          <span aria-hidden="true" className="size-2 rounded-full" style={{ background: color }} />
          <span className="max-w-32 truncate" title={label}>{label}</span>
        </li>
      ))}
    </ul>
  );
}

function AxisChoice({ axes, columns, onChange }: {
  axes: readonly string[];
  columns: readonly TableColumn[];
  onChange: (axes: readonly string[]) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-44 flex-col gap-0.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-xs text-muted-foreground">Two to {MAX_AXES} columns</legend>
      {columns.map(({ key, label }) => {
        const checked = axes.includes(key);
        return (
          <label className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent has-disabled:opacity-50 pointer-coarse:py-2" key={key}>
            <input
              checked={checked}
              disabled={checked ? axes.length <= 2 : axes.length >= MAX_AXES}
              // The axes keep the order of the table.
              onChange={() => onChange(columns.map((column) => column.key)
                .filter((candidate) => (candidate === key ? !checked : axes.includes(candidate))))}
              type="checkbox"
            />
            <span className="max-w-64 truncate">{label}</span>
          </label>
        );
      })}
    </fieldset>
  );
}
