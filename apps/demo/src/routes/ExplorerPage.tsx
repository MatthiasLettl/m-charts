import { FileUp, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

import { Button } from '../components/ui/button.tsx';
import { findPlaces, formatCount, suggestCharts, suitsLines, type ChartColumns, type ExplorerTable } from '../data/explorerTable.ts';
import { isSmallDevice, loadSampleTable, loadTableFile, TableReadError, type FileTable } from '../data/loadTable.ts';
import { createSampleTable, SAMPLE_CHARTS, type SampleId } from '../data/sampleTables.ts';
import { useDemoRenderer } from '../state/demoRenderer.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { ExplorerCharts, type DrawnBy, type QuickFilter } from './explorer/ExplorerCharts.tsx';
import { ExplorerHeader } from './explorer/ExplorerHeader.tsx';
import type { XyMode } from './explorer/looks.ts';

const ROW_COUNTS = [200_000, 1_000_000, 5_000_000] as const;

const SAMPLE_IDS: readonly SampleId[] = ['rides', 'wind', 'flights'];
/** App logic that no chart knows about. */
const SAMPLES: Readonly<Record<SampleId, { readonly filters: readonly QuickFilter[]; readonly mode: XyMode }>> = {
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

interface Opened { readonly charts: ChartColumns; readonly id: number; readonly mode: XyMode; readonly table: FileTable }
interface Sample { readonly id: SampleId; readonly table: ExplorerTable }
interface Reading { readonly name: string; readonly share: number }

export function ExplorerPage() {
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
  const [problem, setProblem] = useState<string | null>(null);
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
      setOpened((before) => ({ charts, id: (before?.id ?? 0) + 1, mode, table }));
      setReading(null);
      // The page keeps one table in memory.
      setLoaded({ id: sampleId, table: EMPTY[sampleId] });
    }, (error: unknown) => {
      if (reader.signal.aborted) return;
      if (!(error instanceof TableReadError)) console.error(error);
      setReading(null);
      setProblem(error instanceof TableReadError ? error.message : 'This file could not be read.');
    });
  };
  const cancelReading = () => {
    readerRef.current?.abort();
    setReading(null);
  };
  const isDragging = useFileDrop(openFile);

  const table = opened?.table ?? sample;
  const { filters, mode } = SAMPLES[sampleId];
  const openButton = (
    <Button onClick={() => inputRef.current?.click()} size="sm" title="CSV or Parquet. The file stays in this browser.">
      <FileUp aria-hidden="true" />
      {opened === null ? 'Open your file' : 'Open another file'}
    </Button>
  );
  const notice = (
    <>
      {reading === null ? null : (
        <Notice onClose={cancelReading} closeLabel="Cancel" role="status">
          <span className="truncate">Reading {reading.name}…</span>
          <progress aria-label={`Reading ${reading.name}`} className="h-2 w-32 shrink-0" max={1} value={reading.share} />
          <span className="tabular-nums">{Math.round(reading.share * 100)}%</span>
        </Notice>
      )}
      {problem === null ? null : (
        <Notice closeLabel="Close" onClose={() => setProblem(null)} role="alert">{problem}</Notice>
      )}
      {opened === null ? null : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <FileNotes table={opened.table} />
          <Button onClick={() => { setDrawn(null); setOpened(null); }} size="sm" variant="outline">Back to the sample</Button>
        </div>
      )}
    </>
  );

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground lg:h-dvh lg:min-h-[60rem] xl:min-h-[48rem]">
      <ExplorerHeader
        gpu={drawn?.gpu ?? null}
        openButton={openButton}
        overviewTo={createThemeAwareTo('/', search, themePreference)}
        renderer={drawn?.renderer ?? null}
        showSentence={opened === null}
      />
      <ExplorerCharts
        charts={opened?.charts ?? sampleCharts[sampleId]}
        key={`${opened === null ? `${sampleId}-${sample.rowCount}` : `file-${opened.id}`} ${renderer}`}
        notice={notice}
        onChartsChange={(charts) => (opened === null ? setSampleCharts((all) => ({ ...all, [sampleId]: charts })) : setOpened({ ...opened, charts }))}
        onDrawn={setDrawn}
        quickFilters={opened === null ? filters : NO_FILTERS}
        renderer={renderer}
        size={opened !== null || sample.rowCount === 0 ? null : (
          <select
            aria-label="Sample"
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
              <optgroup key={id} label={EMPTY[id].name}>
                {[...new Set([...ROW_COUNTS, rowCount])].sort((a, b) => a - b).map((count) => (
                  <option key={count} value={`${id} ${count}`}>{formatCount(count)} {EMPTY[id].rowsLabel}</option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        startMode={opened?.mode ?? mode}
        status={!waits ? null : sampleFailed ? 'The sample could not be prepared in this browser.' : `Preparing ${formatCount(rowCount)} ${sample.rowsLabel}…`}
        table={table}
      />
      <input
        accept={FILE_TYPES}
        aria-label="CSV or Parquet file"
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
            Drop a CSV or Parquet file
            <span className="block text-sm font-normal text-muted-foreground">It stays in this browser.</span>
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
function FileNotes({ table }: { table: FileTable }) {
  const {
    ambiguousDates, ambiguousNumbers, fileSize, leftOut, longRows, name, rowCount, shortRows, skippedLines, totalRows, unnamedFirst, unreadable,
  } = table;
  const number = ambiguousNumbers[0];
  const notes = [
    totalRows === rowCount ? null
      : `Shows the first ${formatCount(rowCount)}${totalRows === null ? '' : ` of ${formatCount(totalRows)}`} rows.`,
    leftOut.length === 0 ? null
      : `Left out, because the charts need numbers, dates or a few repeated values: ${listNames(leftOut)}.`,
    skippedLines === 0 ? null : `Skipped ${countOf(skippedLines, 'line')} above the table.`,
    unnamedFirst ? 'The first column has no name in the file.' : null,
    longRows === 0 ? null : `Left out ${countOf(longRows, 'row')} with more cells than columns.`,
    shortRows === 0 ? null : `${countOf(shortRows, 'row')} with fewer cells than columns: the rest counts as missing.`,
    unreadable === 0 ? null : `${countOf(unreadable, 'value')} could not be read and ${unreadable === 1 ? 'counts' : 'count'} as missing.`,
    ambiguousDates.length === 0 ? null : `Dates such as 1/2/2024 were read as month/day in: ${listNames(ambiguousDates)}.`,
    number === undefined ? null
      : `Numbers such as ${number.text} were read as ${number.value} in: ${listNames(ambiguousNumbers.map(({ label }) => label))}.`,
    findPlaces(table.columns) === null ? null
      : 'Choose Map to see the places on a map. Its background loads from VersaTiles, which learns the area you look at but none of your rows.',
  ].filter((note) => note !== null);
  return (
    <p className="m-0 text-sm text-muted-foreground" data-testid="explorer-file">
      <strong className="font-semibold break-all text-foreground">{name}</strong>
      {' '}({formatBytes(fileSize)}) stays in this browser. {notes.join(' ')}
    </p>
  );
}

const countOf = (count: number, noun: string) => `${formatCount(count)} ${noun}${count === 1 ? '' : 's'}`;

function listNames(names: readonly string[]): string {
  return names.length <= 4 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  return bytes < 1e6 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
}
