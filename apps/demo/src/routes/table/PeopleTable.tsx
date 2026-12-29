import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  createDefaultTableBindings, createTableClientDataView, createTablePlot,
  type ClientDataPredicate, type ClientDataViewInstance, type TablePlotInstance, type TablePlotSpec,
} from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { createPeopleColumns, loadPeople, type PeopleRows } from '../../data/people.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getTableTexts, type TableTexts } from '../../intl/texts/table.ts';
import { translateAll } from '../../intl/translateAll.ts';
import { ROWS_PARAM } from '../../state/demoRows.ts';
import { noteDrawing } from '../../state/liveNumbers.ts';
import { createThemeAwareTo } from '../../state/themeMode.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { DemoTopBar, InteractionCheatSheet } from '../DemoRouteChrome.tsx';
import { SHORTCUT_GROUPS } from './shortcuts.ts';
import { TableDatasetChoices } from './TableDataset.tsx';

const SIZES = [1_000_000, 5_000_000, 10_000_000];
/** Without shared memory only one core can search. Phones have no room for so many texts. */
const getSizes = () => (globalThis.crossOriginIsolated && !matchMedia('(pointer: coarse)').matches ? SIZES : SIZES.slice(0, 1));
const EXAMPLES = ['anna berg', 'frost', 'zoe z. win'] as const;
const TRY_ITEMS = [
  { detail: 'Click on a header first, for example Spent. The rows stay in that order while you type.', label: 'Sort while you search' },
] as const;

/** The columns fill the table where they have room to grow. */
function createSpec(t: TableTexts, tableWidth: number): TablePlotSpec {
  const growth = Math.min(1.5, Math.max(1, tableWidth / 700));
  return {
    columns: ([
      { key: 'name', label: t('Name'), pinned: true, width: 170 },
      { key: 'city', label: t('City'), width: 120 },
      { key: 'joined', label: t('Joined'), width: 130 },
      { bar: true, key: 'visits', label: t('Visits'), width: 110 },
      { bar: true, key: 'spent', label: t('Spent'), unit: '€', width: 130 },
    ] as const).map((column) => ({ ...column, width: Math.round(column.width * growth) })),
  };
}

/** A name has to contain every word. */
function createPredicate(text: string): ClientDataPredicate | null {
  const words = text.trim().split(/\s+/u).filter((word) => word !== '');
  return words.length === 0 ? null : { args: words.map((value) => ({ caseSensitive: false, field: 'name', op: 'contains', value })), op: 'and' };
}
const filterRows = (view: ClientDataViewInstance, predicate: ClientDataPredicate | null) =>
  view.replaceState({ ...view.exportState(), filters: predicate === null ? [] : [{ id: 'search', predicate }] });

/** The first search prepares the names for all cores. This one finds nobody, so it is over at once. */
function prepareSearch(view: ClientDataViewInstance) {
  filterRows(view, { args: [{ field: 'visits', op: 'lt', value: 0 }, { field: 'name', op: 'contains', value: 'a' }], op: 'and' });
  view.evaluate();
  filterRows(view, null);
}

/** A search over millions of different names, with a result for every key. */
export function PeopleTable() {
  const t = useTexts(getTableTexts);
  const [searchParams] = useSearchParams();
  const { themePreference } = useThemeMode();
  const [sizes] = useState(getSizes);
  const [rows] = useState(() => {
    const asked = Number(searchParams.get(ROWS_PARAM));
    return Number.isSafeInteger(asked) && asked > 0 ? Math.min(asked, sizes.at(-1)!) : sizes[1] ?? sizes[0]!;
  });
  const hostRef = useRef<HTMLDivElement>(null);
  const [people, setPeople] = useState<PeopleRows | null>(null);
  const [table, setTable] = useState<TablePlotInstance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ readonly count: number; readonly ms: number | null }>({ count: rows, ms: null });
  const [selectedCount, setSelectedCount] = useState(0);
  const searchedAt = useRef<number | null>(null);

  useEffect(() => {
    const loading = new AbortController();
    const { signal } = loading;
    loadPeople(rows, signal).then((next) => { if (!signal.aborted) setPeople(next); }, (reason: unknown) => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => loading.abort();
  }, [rows]);

  const data = useMemo(() => {
    if (people === null) return null;
    const columns = createPeopleColumns(people);
    const view = createTableClientDataView({ columns });
    prepareSearch(view);
    return { columns, view };
  }, [people]);
  const latestTexts = useRef(t);
  useEffect(() => { latestTexts.current = t; });
  /** The texts that the table has. */
  const shownTexts = useRef(t);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || data === null) return;
    const texts = shownTexts.current = latestTexts.current;
    const creation = new AbortController();
    const { signal } = creation;
    let plot: TablePlotInstance | null = null;
    createTablePlot(host, {
      clientView: { view: data.view }, columns: data.columns, label: texts('Table of names'), locale: texts.locale, signal, spec: createSpec(texts, host.clientWidth),
    }).then((created) => {
      if (signal.aborted) {
        created.dispose();
        return;
      }
      plot = created;
      created.use(createDefaultTableBindings());
      created.on('rowschange', ({ rowCount }) => {
        const at = searchedAt.current;
        searchedAt.current = null;
        setFound((before) => ({ count: rowCount, ms: at === null ? before.ms : performance.now() - at }));
      });
      created.on('selectionchange', (event) => setSelectedCount(event.selectedCount));
      created.on('metrics', (event) => noteDrawing(event, 'table'));
      setTable(created);
    }, (reason: unknown) => {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      creation.abort();
      plot?.dispose();
      setTable(null);
    };
  }, [data]);
  // Another language leaves the search, the order and the selection as they are.
  useEffect(() => {
    if (table === null || shownTexts.current === t) return;
    shownTexts.current = t;
    table.update({ label: t('Table of names'), locale: t.locale, spec: createSpec(t, table.hostElement.clientWidth) });
  }, [t, table]);

  const search = (next: string) => {
    setText(next);
    searchedAt.current = performance.now();
    filterRows(data!.view, createPredicate(next));
  };

  return (
    <main className="prototype-shell">
      <DemoTopBar
        gpu={null} overviewTo={createThemeAwareTo('/', searchParams, themePreference)} renderer="canvas2d"
        rows={people === null ? null : rows} title="m-table" variant={t('Search')}
      />
      <section className="workspace">
        <div className="workspace-grid histogram-fast-workspace-grid">
          <section aria-label={t('Table panel')} className="parallel-main-panel">
            <div className="chart-region gap-2!">
              <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2">
                <label className="relative min-w-60 flex-1">
                  <span className="sr-only">{t('Search')}</span>
                  <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    autoComplete="off" className="h-11 w-full pl-9 text-base" data-testid="people-search" disabled={table === null}
                    onChange={({ target }) => search(target.value)}
                    placeholder={t('Search {$count :number} different names', { count: rows })} spellCheck={false} type="search" value={text}
                  />
                </label>
                <div className="flex items-center gap-1.5 text-[0.8125rem] text-muted-foreground">
                  {t('Try')}
                  {EXAMPLES.map((example) => (
                    <Button className="h-7 px-2.5" disabled={table === null} key={example} onClick={() => search(example)} size="sm" variant="outline">{example}</Button>
                  ))}
                </div>
              </div>
              <p aria-live="polite" className="m-0 min-h-6 shrink-0 text-[0.8125rem] tabular-nums" data-testid="table-visible-count">
                {table === null ? t('Loading {$count :number} rows', { count: rows }) : t('{$count :number} of {$total :number} names', { count: found.count, total: rows })}
                {found.ms === null || text.trim() === '' ? null : (
                  <span className="text-muted-foreground" data-testid="people-search-ms"> · {t('found in {$ms} ms', { ms: t.fixed(found.ms, found.ms < 10 ? 1 : 0) })}</span>
                )}
              </p>
              <div className="histogram-fast-chart-shell">
                <div
                  className="histogram-fast-webgl-host" data-record-count={people === null ? 0 : rows}
                  data-render-state={error !== null ? 'error' : table === null ? 'loading' : 'ready'} data-testid="table-route-host" ref={hostRef}
                />
                {table === null && error === null ? <div className="histogram-fast-render-status" role="status">{t('Loading {$count :number} rows', { count: rows })}</div> : null}
                {error === null ? null : <div className="histogram-fast-render-error" role="alert">{t('The table could not start.')} {t.known(error)}</div>}
              </div>
            </div>
          </section>
          <aside className="control-panel">
            <section className="control-section">
              <h2>{t('Dataset')}</h2>
              <TableDatasetChoices rows={rows} sizes={sizes} />
              <p className="compact-note">{t('Made-up people. No name comes twice, so there is no short list to look them up in.')}</p>
            </section>
            <InteractionCheatSheet groups={translateAll(SHORTCUT_GROUPS.charts, t)} tryItems={translateAll(TRY_ITEMS, t)} />
            <section className="control-section">
              <h2>{t('Current selection')}</h2>
              <dl className="selection-grid">
                <div><dt>{t('Selected rows')}</dt><dd data-testid="table-selected-count">{selectedCount === 0 ? t('none') : t.number(selectedCount)}</dd></div>
              </dl>
              <button className="secondary-link" disabled={selectedCount === 0} onClick={() => void table?.commands.copySelection({ headers: true })} type="button">{t('Copy selected rows')}</button>
              <button className="secondary-link" disabled={selectedCount === 0} onClick={() => table?.commands.clearSelection()} type="button">{t('Clear selection')}</button>
            </section>
          </aside>
        </div>
      </section>
    </main>
  );
}
