import { FileUp, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';

import { Button } from '../components/ui/button.tsx';
import { findPlaces, sampleRows, suggestCharts, suitsLines, type ChartColumns, type ExplorerTable } from '../data/explorerTable.ts';
import {
  isSmallDevice, loadSampleTable, loadTableAddress, loadTableFile, nameAddress, parseAddress, TableReadError, type FileTable,
} from '../data/loadTable.ts';
import { createSampleTable, SAMPLE_CHARTS, type SampleId } from '../data/sampleTables.ts';
import { useDemoRenderer } from '../state/demoRenderer.ts';
import { getDemoSizes, useLargeSizes } from '../state/demoRows.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { AddressButton } from './explorer/AddressButton.tsx';
import { ExplorerCharts, type ChartsKeeper, type DrawnBy, type QuickFilter } from './explorer/ExplorerCharts.tsx';
import { ExplorerHeader } from './explorer/ExplorerHeader.tsx';
import type { XyMode } from './explorer/looks.ts';
import { translateFile, translateSample } from './explorer/translateTable.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getExplorerTexts, type ExplorerText, type ExplorerTexts } from '../intl/texts/explorer.ts';

const ROW_COUNTS = [200_000, 1_000_000, 5_000_000] as const;
/** Every row has a place on the graphics card in each chart, so these are only for devices with enough memory. */
const listRowCounts = (isStrong: boolean): readonly number[] => [
  ...ROW_COUNTS, ...getDemoSizes(isStrong ? 100_000_000 : 25_000_000).filter((size) => size >= 25_000_000),
];

const SAMPLE_IDS: readonly SampleId[] = ['rides', 'wind', 'flights'];
/** App logic that no chart knows about. */
const SAMPLES: Readonly<Record<SampleId, { readonly filters: readonly (QuickFilter & { readonly label: ExplorerText })[]; readonly mode: XyMode }>> = {
  flights: {
    filters: [
      { id: 'low', label: 'Below 3 km', predicate: { field: 'altitude', op: 'lt', value: 3000 } },
      { id: 'fast', label: 'Over 850 km/h', predicate: { field: 'speed', op: 'gt', value: 850 } },
      { id: 'arctic', label: 'North of the Arctic Circle', predicate: { field: 'latitude', op: 'gt', value: 66.57 } },
    ],
    mode: 'map',
  },
  rides: {
    filters: [
      { id: 'night', label: 'Night rides', predicate: { args: [{ field: 'hour', op: 'gte', value: 22 }, { field: 'hour', op: 'lt', value: 5 }], op: 'or' } },
      { id: 'long', label: 'Over 20 km', predicate: { field: 'distance', op: 'gt', value: 20 } },
      { id: 'no-tip', label: 'No tip', predicate: { field: 'tip', op: 'eq', value: 0 } },
    ],
    mode: 'points',
  },
  wind: {
    filters: [
      { id: 'strong', label: 'Strong wind', predicate: { field: 'wind', op: 'gt', value: 12 } },
      { id: 'no-power', label: 'No power', predicate: { field: 'power', op: 'eq', value: 0 } },
      { id: 'hot', label: 'Hot gearbox', predicate: { field: 'gearbox', op: 'gt', value: 70 } },
    ],
    mode: 'line',
  },
};
const NO_FILTERS: readonly QuickFilter[] = [];
/** Without types Android asks for the camera. With them iPhones gray out Parquet files, a type they do not know. */
const FILE_TYPES = /Android/u.test(navigator.userAgent) ? 'text/*,application/*' : undefined;
/** Lay out the page while the first rows are on their way. */
const EMPTY: Readonly<Record<SampleId, ExplorerTable>> = {
  flights: createSampleTable('flights', 0), rides: createSampleTable('rides', 0), wind: createSampleTable('wind', 0),
};

/** Later rows can move the start of a time or add a name, and then the same number means something else. */
const hasSameUnits = (before: FileTable, after: FileTable) => before.columns.every(({ categories, key, origin }) => {
  const column = after.columns.find((candidate) => candidate.key === key);
  return column !== undefined && column.origin === origin && column.categories?.join('\n') === categories?.join('\n');
});

/** What the charts of a file show and how. */
interface Look { readonly charts: ChartColumns; readonly mode: XyMode }

function suggestLook(table: FileTable): Look {
  const charts = suggestCharts(table);
  const [x, y, color] = [charts.x, charts.y, charts.color].map((key) => table.columns.find((column) => column.key === key));
  return { charts, mode: suitsLines(x!, y!, color ?? null) ? 'line' : 'points' };
}

function hasColumns({ columns }: FileTable, { axes, color, histograms, x, y }: ChartColumns): boolean {
  const keys = new Set(columns.map(({ key }) => key));
  return [...axes, ...histograms, x, y, ...(color === null ? [] : [color])].every((key) => keys.has(key));
}

/** Charts of many rows take a while. Until they are ready, charts of fewer rows cover them. */
interface Layer extends Look {
  readonly id: number;
  /** Whether nobody needs to use the charts, as all rows follow in a moment. */
  readonly isSample: boolean;
  /** What somebody did with the charts. Layers whose values mean the same share it. */
  readonly keeper: ChartsKeeper;
  readonly table: FileTable;
}
interface Opened {
  /** Null for a file of the visitor. */
  readonly address: string | null;
  /** The one on top, and the next one, which takes its place when its charts are ready. */
  readonly layers: readonly [Layer] | readonly [Layer, Layer];
  /** All rows so far. */
  readonly table: FileTable;
}
interface Sample { readonly id: SampleId; readonly table: ExplorerTable }
interface Reading { readonly name: string; readonly share: number | null }

export function ExplorerPage() {
  const t = useTexts(getExplorerTexts);
  const { search } = useLocation();
  const { themePreference } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [searchParams, setSearchParams] = useSearchParams();
  const [defaultCount] = useState(() => (isSmallDevice() ? ROW_COUNTS[0] : ROW_COUNTS[1]));
  const isStrong = useLargeSizes(renderer !== 'webgl2').length > 0;
  const rowCounts = useMemo(() => listRowCounts(isStrong), [isStrong]);
  const points = Number(searchParams.get('points'));
  const rowCount = Number.isInteger(points) && points > 0 ? Math.min(points, rowCounts.at(-1)!) : defaultCount;
  const sampleId = SAMPLE_IDS.find((id) => id === searchParams.get('sample')) ?? 'rides';

  const [loaded, setLoaded] = useState<Sample>({ id: sampleId, table: EMPTY[sampleId] });
  const [sampleFailed, setSampleFailed] = useState(false);
  const [sampleCharts, setSampleCharts] = useState(SAMPLE_CHARTS);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [problem, setProblem] = useState<ExplorerText | null>(null);
  const [drawn, setDrawn] = useState<DrawnBy | null>(null);
  /** The address of a file on a server. */
  const address = searchParams.get('file');
  /** Reads the same address again. */
  const [attempt, setAttempt] = useState(0);
  const readerRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // The charts of another sample would not find their columns.
  const sample = loaded.id === sampleId ? loaded.table : EMPTY[sampleId];
  const lacksSample = opened === null && sample.rowCount !== rowCount;
  const isOpening = reading !== null || (opened === null && problem === null && parseAddress(address) !== null);
  const waits = lacksSample && !isOpening;
  useEffect(() => {
    if (!waits) return;
    const loading = new AbortController();
    loadSampleTable(sampleId, rowCount, loading.signal).then((table) => {
      setDrawn(null);
      setLoaded({ id: sampleId, table });
      setSampleFailed(false);
    }, (error: unknown) => {
      if (loading.signal.aborted) return;
      console.error(error);
      setSampleFailed(true);
    });
    return () => loading.abort();
  }, [rowCount, sampleId, waits]);
  useEffect(() => () => readerRef.current?.abort(), []);

  /** Shows the rows of a file, or more of them. */
  const show = useCallback((table: FileTable, address: string | null, isFirst: boolean) => {
    setOpened((before) => {
      const id = (before?.layers.at(-1)!.id ?? 0) + 1;
      if (!isFirst && before !== null) {
        const [top] = before.layers;
        // Later rows can turn a column into one that no chart can show.
        const { charts, mode } = hasColumns(table, top.charts) ? top : suggestLook(table);
        const keeper = hasSameUnits(top.table, table) ? top.keeper : new Map();
        return { ...before, layers: [top, { charts, id, isSample: false, keeper, mode, table }], table };
      }
      const sample = sampleRows(table);
      return { address, layers: [{ ...suggestLook(table), id, isSample: sample !== null, keeper: new Map(), table: sample ?? table }], table };
    });
    if (!isFirst) return;
    setDrawn(null);
    // The page keeps one table in memory.
    setLoaded(({ id }) => ({ id, table: EMPTY[id] }));
  }, []);

  /** Reads a file in place of the one before. */
  const read = useCallback((name: string, load: (signal: AbortSignal, onProgress: (share: number) => void) => Promise<void>) => {
    readerRef.current?.abort();
    const reader = new AbortController();
    const { signal } = reader;
    readerRef.current = reader;
    const run = async () => {
      // React starts effects twice in development. Only the second one gets here.
      await Promise.resolve();
      if (signal.aborted) return;
      setProblem(null);
      setReading({ name, share: null });
      await load(signal, (share) => { if (!signal.aborted) setReading({ name, share }); });
      setReading(null);
    };
    run().catch((error: unknown) => {
      if (signal.aborted) return;
      if (!(error instanceof TableReadError)) console.error(error);
      setReading(null);
      setProblem(error instanceof TableReadError ? error.problem : 'This file could not be read.');
    });
    return reader;
  }, []);

  const setAddress = (next: string | null) => setSearchParams((params) => {
    if (next === null) params.delete('file');
    else params.set('file', next);
    return params;
  });
  const openFile = (file: File) => {
    read(file.name, async (signal, onProgress) => {
      const table = await loadTableFile(file, signal, onProgress);
      show(table, null, true);
      if (address !== null) setAddress(null);
    });
  };
  const openAddress = (next: URL) => {
    setProblem(null);
    if (next.href === address) setAttempt((count) => count + 1);
    else setAddress(next.href);
  };
  useEffect(() => {
    const url = parseAddress(address);
    if (url === null) return;
    const reader = read(nameAddress(url), async (signal, onProgress) => {
      let isFirst = true;
      const add = (table: FileTable) => {
        show(table, address, isFirst);
        isFirst = false;
      };
      add(await loadTableAddress(url, signal, onProgress, add));
    });
    return () => {
      // Another file may be on its way by now.
      if (readerRef.current === reader) setReading(null);
      reader.abort();
      setProblem(null);
      setOpened((before) => (before?.address === address ? null : before));
    };
  }, [address, attempt, read, show]);
  const cancelReading = () => {
    readerRef.current?.abort();
    setReading(null);
    if (opened === null && address !== null) setAddress(null);
  };
  const closeFile = () => {
    setDrawn(null);
    setOpened(null);
    if (address !== null) setAddress(null);
  };
  const isDragging = useFileDrop(openFile);
  const finishLayer = useCallback((done: Layer) => setOpened((before) => {
    if (before === null) return before;
    const [top, next] = before.layers;
    if (next?.id === done.id) return { ...before, layers: [next] };
    return top.id === done.id && top.isSample && next === undefined ? { ...before, layers: [top, { ...top, id: top.id + 1, isSample: false, table: before.table }] } : before;
  }), []);
  /** What somebody picks also counts for the rows on their way, if these have the columns. */
  const changeLook = (look: Partial<Look>) => setOpened((before) => {
    if (before === null) return null;
    const [top, next] = before.layers;
    const changed = { ...top, ...look };
    return { ...before, layers: next === undefined ? [changed] : [changed, hasColumns(next.table, changed.charts) ? { ...next, ...look } : next] };
  });

  const table = useMemo(() => translateSample(sample, t), [sample, t]);
  const { mode } = SAMPLES[sampleId];
  const filters = useMemo(() => SAMPLES[sampleId].filters.map((filter) => ({ ...filter, label: t(filter.label) })), [sampleId, t]);
  const openButton = (
    <div className="flex">
      <Button className="rounded-r-none" onClick={() => inputRef.current?.click()} size="sm" title={t('CSV or Parquet. The file stays in this browser.')}>
        <FileUp aria-hidden="true" />
        {opened === null ? t('Open your file') : t('Open another file')}
      </Button>
      <AddressButton onOpen={openAddress} />
    </div>
  );
  const progress = reading === null ? null : (
    <>
      {/* The rows so far already say the name. */}
      <span className={opened?.table.name === reading.name ? 'sr-only' : 'truncate'}>{t('Reading {$name}…', { name: reading.name })}</span>
      <progress
        aria-label={t('Reading {$name}…', { name: reading.name })}
        className="h-1.5 w-32 shrink-0 appearance-none overflow-hidden rounded-full bg-border indeterminate:animate-pulse [&::-moz-progress-bar]:bg-brand [&::-webkit-progress-bar]:bg-border [&::-webkit-progress-value]:bg-brand"
        max={1}
        value={reading.share ?? undefined}
      />
      {reading.share === null ? null : <span className="tabular-nums">{t.number(Math.round(reading.share * 100) / 100, { style: 'percent' })}</span>}
    </>
  );
  const notice = (
    <>
      {problem === null ? null : (
        <Notice closeLabel={t('Close')} onClose={() => setProblem(null)} role="alert">{t(problem)}</Notice>
      )}
      {opened === null ? progress === null ? null : <Notice closeLabel={t('Cancel')} onClose={cancelReading} role="status">{progress}</Notice> : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <FileNotes table={opened.table} />
          {/* In the same row, so that the charts stay where they are at the end. */}
          {progress === null ? null : (
            <div className="flex min-w-0 items-center gap-3 text-sm" role="status">
              {progress}
              <Button onClick={cancelReading} size="sm" variant="ghost"><X aria-hidden="true" />{t('Cancel')}</Button>
            </div>
          )}
          <Button onClick={closeFile} size="sm" variant="outline">{t('Back to the sample')}</Button>
        </div>
      )}
    </>
  );

  const shared = { notice, onDrawn: setDrawn, renderer };
  const charts = opened === null ? (
    <div key="sample">
      <ExplorerCharts
        {...shared}
        charts={sampleCharts[sampleId]}
        key={`${sampleId}-${sample.rowCount} ${renderer}`}
        onChartsChange={(next) => setSampleCharts((all) => ({ ...all, [sampleId]: next }))}
        quickFilters={filters}
        size={sample.rowCount === 0 ? null : (
          <select
            aria-label={t('Sample')}
            className="-ml-1 min-h-0 min-w-0 shrink text-ellipsis border-transparent bg-transparent py-0.5 pr-7 pl-1 text-lg text-muted-foreground shadow-none hover:border-transparent hover:bg-muted max-md:text-base"
            onChange={({ target: { value } }) => setSearchParams((params) => {
              const [id, count] = value.split(' ');
              if (id === 'rides') params.delete('sample');
              else params.set('sample', id!);
              if (count === String(defaultCount)) params.delete('points');
              else params.set('points', count!);
              return params;
            })}
            value={`${sampleId} ${rowCount}`}
          >
            {SAMPLE_IDS.map((id) => (
              <optgroup key={id} label={t.known(EMPTY[id].name)}>
                {[...new Set([...rowCounts, rowCount])].sort((a, b) => a - b).map((count) => (
                  <option key={count} value={`${id} ${count}`}>{t('{$count :number} {$rows}', { count, rows: t.known(EMPTY[id].rowsLabel) })}</option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        startMode={mode}
        status={!lacksSample ? null : isOpening ? t('Starting…') : sampleFailed ? t('The sample could not be prepared in this browser.')
          : t('Preparing {$count :number} {$rows}…', { count: rowCount, rows: table.rowsLabel })}
        table={table}
      />
    </div>
  ) : opened.layers.map((layer, index) => (
    <div className={index === 0 && opened.layers.length > 1 ? 'z-10 bg-background' : undefined} inert={index > 0 || layer.isSample} key={layer.id}>
      <FileCharts
        {...shared}
        charts={layer.charts}
        isOnTop={index === 0}
        keeper={layer.keeper}
        key={renderer}
        layer={layer}
        onChartsChange={(charts) => changeLook({ charts })}
        onModeChange={(mode) => changeLook({ mode })}
        onReady={finishLayer}
        startMode={layer.mode}
        status={layer.isSample ? t('Drawing all {$count :number} {$rows}…', { count: opened.table.rowCount, rows: t.known(opened.table.rowsLabel) }) : null}
      />
    </div>
  ));

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:h-dvh lg:min-h-[60rem] xl:min-h-[48rem]">
      <ExplorerHeader
        gpu={drawn?.gpu ?? null}
        links={<Button asChild size="sm" variant="ghost"><Link to={createThemeAwareTo('/lab', search, themePreference, { preserveKeys: ['renderer'] })}>{t('Lab')}</Link></Button>}
        openButton={openButton}
        overviewTo={createThemeAwareTo('/', search, themePreference)}
        renderer={drawn?.renderer ?? null}
        rows={(opened?.table ?? sample).rowCount || null}
        sentence={opened !== null ? null : (
          <>
            <span className="xl:hidden">{t('Charts for millions of points')}</span>
            <span className="hidden xl:inline">
              {t('Charts for millions of points in the browser. m-charts draws and selects. Your app decides the rest.')}
            </span>
          </>
        )}
      />
      {/* Layers lie on top of each other, so that nothing flickers when more rows take the place of the first ones. */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] *:col-start-1 *:row-start-1 *:flex *:min-h-0 *:flex-col">
        {charts}
      </div>
      <input
        accept={FILE_TYPES}
        aria-label={t('CSV or Parquet file')}
        hidden
        onChange={({ target }) => {
          const file = target.files?.[0];
          // The same file can be picked again after an error.
          target.value = '';
          if (file !== undefined) openFile(file);
        }}
        ref={inputRef}
        type="file"
      />
      {isDragging ? (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-background/80 p-6">
          <p className="m-0 rounded-xl border-2 border-dashed border-border-strong bg-card px-8 py-10 text-center text-lg font-semibold">
            {t('Drop a CSV or Parquet file')}
            <span className="block text-sm font-normal text-muted-foreground">{t('It stays in this browser.')}</span>
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** The charts of one layer. They keep running when it gets to the top. */
function FileCharts({ layer, onReady, ...props }: Omit<ComponentProps<typeof ExplorerCharts>, 'onReady' | 'quickFilters' | 'size' | 'table'> & {
  layer: Layer;
  onReady: (layer: Layer) => void;
}) {
  const t = useTexts(getExplorerTexts);
  const table = useMemo(() => translateFile(layer.table, t), [layer.table, t]);
  const finish = useCallback(() => onReady(layer), [layer, onReady]);
  return <ExplorerCharts {...props} onReady={finish} quickFilters={NO_FILTERS} size={null} table={table} />;
}

/** Files can be dropped anywhere on the page. */
function useFileDrop(onFile: (file: File) => void): boolean {
  const [isDragging, setIsDragging] = useState(false);
  const onFileRef = useRef(onFile);
  useEffect(() => { onFileRef.current = onFile; });
  useEffect(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    const hasFile = (event: DragEvent) => event.dataTransfer?.types.includes('Files') === true;
    window.addEventListener('dragover', (event) => {
      if (!hasFile(event)) return;
      // Without this the browser opens the file instead of the page.
      event.preventDefault();
      setIsDragging(true);
    }, { signal });
    window.addEventListener('dragleave', (event) => {
      if (event.relatedTarget === null) setIsDragging(false);
    }, { signal });
    window.addEventListener('drop', (event) => {
      if (!hasFile(event)) return;
      event.preventDefault();
      setIsDragging(false);
      const file = event.dataTransfer?.files[0];
      if (file !== undefined) onFileRef.current(file);
    }, { signal });
    return () => listeners.abort();
  }, []);
  return isDragging;
}

function Notice({ children, closeLabel, onClose, role }: {
  children: ReactNode;
  closeLabel: string;
  onClose: () => void;
  role: 'alert' | 'status';
}) {
  return (
    <div
      className={`flex items-center gap-3 rounded-lg border px-3 py-1.5 text-sm ${
        role === 'alert' ? 'border-red-500/40 bg-red-500/10' : 'border-border bg-card'}`}
      role={role}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">{children}</div>
      <Button className="h-7 px-2" onClick={onClose} size="sm" variant="ghost"><X aria-hidden="true" />{closeLabel}</Button>
    </div>
  );
}

/** Says which file is open and what of it is missing in the charts. */
function FileNotes({ table }: { table: FileTable }) {
  const t = useTexts(getExplorerTexts);
  const {
    ambiguousDates, ambiguousNumbers, columns, leftOut, longRows, name, origin, rowCount, shortRows, skippedLines, totalRows, unnamedFirst, unreadable,
  } = table;
  const number = ambiguousNumbers[0];
  const list = (names: readonly string[]) => listNames(names, t);
  const notes = [
    totalRows === rowCount ? null
      : totalRows === null ? t('Shows the first {$shown :number} rows.', { shown: rowCount })
        : t('Shows the first {$shown :number} of {$total :number} rows.', { shown: rowCount, total: totalRows }),
    leftOut.length === 0 ? null
      : t('Left out, because the charts need numbers, dates or a few repeated values: {$names}.', { names: list(leftOut) }),
    skippedLines === 0 ? null
      : skippedLines === 1 ? t('Skipped 1 line above the table.') : t('Skipped {$count :number} lines above the table.', { count: skippedLines }),
    unnamedFirst ? t('The first column has no name in the file.') : null,
    longRows === 0 ? null
      : longRows === 1 ? t('Left out 1 row with more cells than columns.') : t('Left out {$count :number} rows with more cells than columns.', { count: longRows }),
    shortRows === 0 ? null
      : shortRows === 1 ? t('1 row with fewer cells than columns: the rest counts as missing.')
        : t('{$count :number} rows with fewer cells than columns: the rest counts as missing.', { count: shortRows }),
    unreadable === 0 ? null
      : unreadable === 1 ? t('1 value could not be read and counts as missing.')
        : t('{$count :number} values could not be read and count as missing.', { count: unreadable }),
    ambiguousDates.length === 0 ? null : t('Dates such as 1/2/2024 were read as month/day in: {$names}.', { names: list(ambiguousDates) }),
    number === undefined ? null
      : t('Numbers such as {$text} were read as {$value} in: {$names}.', {
        names: list(ambiguousNumbers.map(({ label }) => label)), text: number.text, value: t.number(number.value, { maximumFractionDigits: 12, useGrouping: false }),
      }),
    findPlaces(columns) === null ? null
      : t('Choose Map to see the places on a map. Its background loads from VersaTiles, which learns the area you look at but none of your rows.'),
  ].filter((note) => note !== null);
  return (
    <p className="m-0 text-sm text-muted-foreground" data-testid="explorer-file">
      <strong className="font-semibold break-all text-foreground">{name}</strong>
      {' '}{'host' in origin ? t('from {$host}.', { host: origin.host }) : t('({$size}) stays in this browser.', { size: formatBytes(origin.size, t) })} {notes.join(' ')}
    </p>
  );
}

function listNames(names: readonly string[], t: ExplorerTexts): string {
  return names.length <= 4 ? names.join(', ') : t('{$names} and {$count :number} more', { count: names.length - 3, names: names.slice(0, 3).join(', ') });
}

function formatBytes(bytes: number, t: ExplorerTexts): string {
  if (bytes < 1000) return t('{$count :number} bytes', { count: bytes });
  return bytes < 1e6 ? `${t.fixed(bytes / 1000, 0)} KB` : bytes < 1e9 ? `${t.fixed(bytes / 1e6, 1)} MB` : `${t.fixed(bytes / 1e9, 2)} GB`;
}
