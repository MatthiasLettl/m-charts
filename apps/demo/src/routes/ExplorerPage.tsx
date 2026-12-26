import { FileUp, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';

import { Button } from '../components/ui/button.tsx';
import { findPlaces, sampleRows, suggestCharts, suitsLines, type ChartColumns, type ExplorerTable } from '../data/explorerTable.ts';
import { isSmallDevice, loadSampleTable, loadTableFile, TableReadError, type FileTable } from '../data/loadTable.ts';
import { createSampleTable, SAMPLE_CHARTS, type SampleId } from '../data/sampleTables.ts';
import { useDemoRenderer } from '../state/demoRenderer.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { ExplorerCharts, type DrawnBy, type QuickFilter } from './explorer/ExplorerCharts.tsx';
import { ExplorerHeader } from './explorer/ExplorerHeader.tsx';
import type { XyMode } from './explorer/looks.ts';
import { translateFile, translateSample } from './explorer/translateTable.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getExplorerTexts, type ExplorerText, type ExplorerTexts } from '../intl/texts/explorer.ts';

const ROW_COUNTS = [200_000, 1_000_000, 5_000_000] as const;

const SAMPLE_IDS: readonly SampleId[] = ['rides', 'wind', 'flights'];
/** App logic that no chart knows about. */
const SAMPLES: Readonly<Record<SampleId, { readonly filters: readonly (QuickFilter & { readonly label: ExplorerText })[]; readonly mode: XyMode }>> = {
  flights: {
    filters: [
      { column: 'altitude', id: 'low', label: 'Below 3 km', test: (altitude) => altitude < 3000 },
      { column: 'speed', id: 'fast', label: 'Over 850 km/h', test: (speed) => speed > 850 },
      { column: 'latitude', id: 'arctic', label: 'North of the Arctic Circle', test: (latitude) => latitude > 66.57 },
    ],
    mode: 'map',
  },
  rides: {
    filters: [
      { column: 'hour', id: 'night', label: 'Night rides', test: (hour) => hour >= 22 || hour < 5 },
      { column: 'distance', id: 'long', label: 'Over 20 km', test: (distance) => distance > 20 },
      { column: 'tip', id: 'no-tip', label: 'No tip', test: (tip) => tip === 0 },
    ],
    mode: 'points',
  },
  wind: {
    filters: [
      { column: 'wind', id: 'strong', label: 'Strong wind', test: (wind) => wind > 12 },
      { column: 'power', id: 'no-power', label: 'No power', test: (power) => power === 0 },
      { column: 'gearbox', id: 'hot', label: 'Hot gearbox', test: (gearbox) => gearbox > 70 },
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

interface Opened {
  readonly charts: ChartColumns;
  readonly id: number;
  readonly mode: XyMode;
  /** Charts of so many rows take a while. Until they are ready, charts of a sample cover them. */
  readonly sample: FileTable | null;
  /** Whether the charts of all rows have started. The sample comes first. */
  readonly showsAll: boolean;
  readonly table: FileTable;
}
interface Sample { readonly id: SampleId; readonly table: ExplorerTable }
interface Reading { readonly name: string; readonly share: number }

export function ExplorerPage() {
  const t = useTexts(getExplorerTexts);
  const { search } = useLocation();
  const { themePreference } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [searchParams, setSearchParams] = useSearchParams();
  const [defaultCount] = useState(() => (isSmallDevice() ? ROW_COUNTS[0] : ROW_COUNTS[1]));
  const points = Number(searchParams.get('points'));
  const rowCount = Number.isInteger(points) && points > 0 && points <= ROW_COUNTS[2] ? points : defaultCount;
  const sampleId = SAMPLE_IDS.find((id) => id === searchParams.get('sample')) ?? 'rides';

  const [loaded, setLoaded] = useState<Sample>({ id: sampleId, table: EMPTY[sampleId] });
  const [sampleFailed, setSampleFailed] = useState(false);
  const [sampleCharts, setSampleCharts] = useState(SAMPLE_CHARTS);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [problem, setProblem] = useState<ExplorerText | null>(null);
  const [drawn, setDrawn] = useState<DrawnBy | null>(null);
  const readerRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // The charts of another sample would not find their columns.
  const sample = loaded.id === sampleId ? loaded.table : EMPTY[sampleId];
  const showsSample = opened === null;
  const waits = showsSample && sample.rowCount !== rowCount;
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

  const openFile = (file: File) => {
    readerRef.current?.abort();
    const reader = new AbortController();
    readerRef.current = reader;
    setProblem(null);
    setReading({ name: file.name, share: 0 });
    loadTableFile(file, reader.signal, (share) => {
      if (!reader.signal.aborted) setReading({ name: file.name, share });
    }).then((table) => {
      setDrawn(null);
      const charts = suggestCharts(table);
      const [x, y, color] = [charts.x, charts.y, charts.color].map((key) => table.columns.find((column) => column.key === key));
      const mode = suitsLines(x!, y!, color ?? null) ? 'line' : 'points';
      const sample = sampleRows(table);
      setOpened((before) => ({ charts, id: (before?.id ?? 0) + 1, mode, sample, showsAll: sample === null, table }));
      setReading(null);
      // The page keeps one table in memory.
      setLoaded({ id: sampleId, table: EMPTY[sampleId] });
    }, (error: unknown) => {
      if (reader.signal.aborted) return;
      if (!(error instanceof TableReadError)) console.error(error);
      setReading(null);
      setProblem(error instanceof TableReadError ? error.problem : 'This file could not be read.');
    });
  };
  const cancelReading = () => {
    readerRef.current?.abort();
    setReading(null);
  };
  const isDragging = useFileDrop(openFile);
  const showAll = useCallback(() => setOpened((before) => before && { ...before, showsAll: true }), []);
  const dropSample = useCallback(() => setOpened((before) => before && { ...before, sample: null }), []);

  const [fileTable, fileSample] = [opened?.table ?? null, opened?.sample ?? null];
  const table = useMemo(() => (fileTable === null ? translateSample(sample, t) : translateFile(fileTable, t)), [fileTable, sample, t]);
  const cover = useMemo(() => fileSample && translateFile(fileSample, t), [fileSample, t]);
  const { mode } = SAMPLES[sampleId];
  const filters = useMemo(() => SAMPLES[sampleId].filters.map((filter) => ({ ...filter, label: t(filter.label) })), [sampleId, t]);
  const openButton = (
    <Button onClick={() => inputRef.current?.click()} size="sm" title={t('CSV or Parquet. The file stays in this browser.')}>
      <FileUp aria-hidden="true" />
      {opened === null ? t('Open your file') : t('Open another file')}
    </Button>
  );
  const notice = (
    <>
      {reading === null ? null : (
        <Notice onClose={cancelReading} closeLabel={t('Cancel')} role="status">
          <span className="truncate">{t('Reading {$name}…', { name: reading.name })}</span>
          <progress aria-label={t('Reading {$name}…', { name: reading.name })} className="h-2 w-32 shrink-0" max={1} value={reading.share} />
          <span className="tabular-nums">{t.number(Math.round(reading.share * 100) / 100, { style: 'percent' })}</span>
        </Notice>
      )}
      {problem === null ? null : (
        <Notice closeLabel={t('Close')} onClose={() => setProblem(null)} role="alert">{t(problem)}</Notice>
      )}
      {opened === null ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <FileNotes columns={table.columns} table={opened.table} />
          <Button onClick={() => { setDrawn(null); setOpened(null); }} size="sm" variant="outline">{t('Back to the sample')}</Button>
        </div>
      )}
    </>
  );

  const getCharts = (shown: ExplorerTable, part: 'all' | 'sample') => (
    <ExplorerCharts
      charts={opened?.charts ?? sampleCharts[sampleId]}
      notice={notice}
      onChartsChange={(charts) => (opened === null ? setSampleCharts((all) => ({ ...all, [sampleId]: charts })) : setOpened({ ...opened, charts }))}
      onDrawn={setDrawn}
      quickFilters={opened === null ? filters : NO_FILTERS}
      renderer={renderer}
      size={opened !== null || sample.rowCount === 0 ? null : (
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
              {[...new Set([...ROW_COUNTS, rowCount])].sort((a, b) => a - b).map((count) => (
                <option key={count} value={`${id} ${count}`}>{t('{$count :number} {$rows}', { count, rows: t.known(EMPTY[id].rowsLabel) })}</option>
              ))}
            </optgroup>
          ))}
        </select>
      )}
      startMode={opened?.mode ?? mode}
      key={`${opened === null ? `${sampleId}-${sample.rowCount}` : `file-${opened.id}`} ${renderer} ${part}`}
      onReady={part === 'sample' ? showAll : cover === null ? undefined : dropSample}
      status={part === 'sample' ? t('Drawing all {$count :number} {$rows}…', { count: table.rowCount, rows: table.rowsLabel })
        : !waits ? null : sampleFailed ? t('The sample could not be prepared in this browser.') : t('Preparing {$count :number} {$rows}…', { count: rowCount, rows: table.rowsLabel })}
      table={shown}
    />
  );

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:h-dvh lg:min-h-[60rem] xl:min-h-[48rem]">
      <ExplorerHeader
        gpu={drawn?.gpu ?? null}
        links={<Button asChild size="sm" variant="ghost"><Link to={createThemeAwareTo('/lab', search, themePreference, { preserveKeys: ['renderer'] })}>{t('Lab')}</Link></Button>}
        openButton={openButton}
        overviewTo={createThemeAwareTo('/', search, themePreference)}
        renderer={drawn?.renderer ?? null}
        sentence={opened !== null ? null : (
          <>
            <span className="xl:hidden">{t('Charts for millions of points')}</span>
            <span className="hidden xl:inline">
              {t('Charts for millions of points in the browser. m-charts draws and selects. Your app decides the rest.')}
            </span>
          </>
        )}
      />
      {/* Both lie on top of each other, so that nothing flickers when all rows take the place of the sample. */}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] *:col-start-1 *:row-start-1 *:flex *:min-h-0 *:flex-col">
        {opened !== null && !opened.showsAll ? null : <div key="all">{getCharts(table, 'all')}</div>}
        {cover === null ? null : <div className="z-10 bg-background" inert key="sample">{getCharts(cover, 'sample')}</div>}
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
function FileNotes({ columns, table }: { columns: ExplorerTable['columns']; table: FileTable }) {
  const t = useTexts(getExplorerTexts);
  const {
    ambiguousDates, ambiguousNumbers, fileSize, leftOut, longRows, name, rowCount, shortRows, skippedLines, totalRows, unnamedFirst, unreadable,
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
      {' '}{t('({$size}) stays in this browser.', { size: formatBytes(fileSize, t) })} {notes.join(' ')}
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
