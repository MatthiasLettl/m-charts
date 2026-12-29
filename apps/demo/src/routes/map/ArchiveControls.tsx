import { useEffect, useRef, useState } from 'react';
import { Download, FileCheck, FolderOpen, X } from 'lucide-react';

import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getMapTexts } from '../../intl/texts/map.ts';
import { Choice } from '../RouteControls.tsx';
import type { Archive, Archives } from './archives.ts';
import { ZURICH, type ArchiveKind } from './zurich.ts';

const NAMES = { map: 'Basemap', aerial: 'Aerial imagery', terrain: 'Elevation' } as const;
const FORMATS = {
  map: 'Protomaps v4 · MVT',
  aerial: 'PNG, JPEG or WebP',
  terrain: 'Terrarium · PNG or lossless WebP',
} as const;
const FORMAT_ERRORS = {
  map: 'Choose a Protomaps v4 archive with vector tiles (MVT).',
  aerial: 'Choose imagery with PNG, JPEG or WebP tiles.',
  terrain: 'Choose Terrarium heights in PNG or lossless WebP tiles.',
} as const;
const KINDS = Object.keys(NAMES) as ArchiveKind[];

function FileChoice({ kind, archive, onFile }: {
  kind: ArchiveKind;
  archive?: Archive;
  onFile: (value: Archive | undefined) => void;
}) {
  const t = useTexts(getMapTexts);
  const input = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);
  const [state, setState] = useState<'idle' | 'reading' | 'archive' | 'format'>('idle');
  useEffect(() => () => { ticket.current++; }, []);
  const choose = async (file: File) => {
    const current = ++ticket.current;
    setState('reading');
    try {
      const { openArchive } = await import('./localArchive.ts');
      const opened = await openArchive(file, kind);
      if (ticket.current !== current) return;
      if (!opened) {
        setState('format');
        return;
      }
      onFile(opened);
      setState('idle');
    } catch {
      if (ticket.current === current) setState('archive');
    }
  };
  const label = t(NAMES[kind]);
  const error = state === 'format' || state === 'archive';
  return (
    <div className="grid min-w-0 gap-1">
      <input
        accept=".pmtiles" aria-label={label} data-testid={`local-${kind}`} hidden ref={input} type="file"
        onChange={({ currentTarget }) => {
          const file = currentTarget.files?.[0];
          currentTarget.value = '';
          if (file) void choose(file);
        }}
      />
      <div className="flex items-center gap-1">
        <button
          aria-label={t('Choose file for {$layer}', { layer: label })} className="secondary-link min-w-0 flex-1 pointer-coarse:min-h-10"
          onClick={() => input.current?.click()} type="button"
        >
          {archive ? <FileCheck aria-hidden size={15} /> : <FolderOpen aria-hidden size={15} />}
          {label}
        </button>
        {!archive ? null : (
          <button
            aria-label={t('Remove file for {$layer}', { layer: label })} className="secondary-link shrink-0 pointer-coarse:min-h-10"
            onClick={() => { ticket.current++; setState('idle'); onFile(undefined); }} type="button"
          >
            <X aria-hidden size={15} />
          </button>
        )}
      </div>
      {error && !archive ? null : (
        <p className="m-0 text-xs wrap-anywhere text-muted-foreground" role="status">
          {state === 'reading' ? t('Reading file…') : archive?.local?.name ?? t(FORMATS[kind])}
        </p>
      )}
      {error ? (
        <p className="m-0 text-xs leading-snug text-red-700 dark:text-red-300" role="alert">
          {state === 'format' ? t(FORMAT_ERRORS[kind]) : t('Cannot read this file. Choose a valid PMTiles v3 archive.')}
        </p>
      ) : null}
    </div>
  );
}

export function Downloads() {
  const t = useTexts(getMapTexts);
  return (
    <details className="control-disclosure border-t border-border pt-1.5">
      <summary>{t('Download demo files')}</summary>
      <div className="grid gap-1">
        <p className="compact-note text-pretty">{t('Download a full archive and open it under “{$source}”.', { source: t('Your files') })}</p>
        {KINDS.map((kind) => (
          <a
            className="flex min-h-7 items-center gap-2 text-[0.8125rem] text-foreground no-underline hover:underline pointer-coarse:min-h-10"
            data-testid={`download-${kind}`} download href={ZURICH[kind].path} key={kind}
          >
            <Download aria-hidden size={14} />
            <span>{t(NAMES[kind])}</span>
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{t('{$size} MB', { size: t.fixed(ZURICH[kind].bytes / 1e6, 2) })}</span>
          </a>
        ))}
      </div>
    </details>
  );
}

export function ArchiveControls({ aerial, files, local, onAerial, onFile }: {
  aerial: boolean;
  files: Archives;
  local: boolean;
  onAerial: (value: boolean) => void;
  onFile: (kind: ArchiveKind, value: Archive | undefined) => void;
}) {
  const t = useTexts(getMapTexts);
  return (
    <>
      {local ? (
        <>
          <p className="compact-note">{t('The browser opens your .pmtiles files without uploading them. Elevation is optional.')}</p>
          {KINDS.map((kind) => (
            <FileChoice archive={files[kind]} key={kind} kind={kind} onFile={(file) => onFile(kind, file)} />
          ))}
          <details className="control-disclosure">
            <summary>{t('Supported files')}</summary>
            <div className="control-disclosure-body">
              <p className="compact-note">{t('PMTiles v3, uncompressed or gzip. Protomaps v4 layers must include roads, places and water with a kind field.')}</p>
              <p className="compact-note">{t('Raster tiles must be 256 or 512 px square. Elevation files must specify Terrarium or credit Mapterhorn.')}</p>
              {KINDS.map((kind) => {
                const credit = files[kind]?.local?.credit;
                return credit ? <p className="compact-note wrap-anywhere" key={kind}>{t(NAMES[kind])} · {credit}</p> : null;
              })}
            </div>
          </details>
        </>
      ) : (
        <p className="compact-note text-pretty">{t('This site hosts the PMTiles archives for Zurich. The map loads only the data needed for the current view.')}</p>
      )}
      {files.map && files.aerial ? (
        <Choice
          label={t('Basemap')} onChange={(value) => onAerial(value === 'aerial')}
          options={[[ 'map', t('Protomaps') ], ['aerial', t('Aerial imagery')]]}
          testId="archive-basemap" value={aerial ? 'aerial' : 'map'}
        />
      ) : null}
      {local && KINDS.some((kind) => files[kind]?.sample) ? <ExampleSources /> : null}
    </>
  );
}

export function ExampleSources() {
  const t = useTexts(getMapTexts);
  return (
    <a className="text-xs text-muted-foreground hover:text-foreground" href="/zurich-sources.txt" rel="noreferrer" target="_blank">
      {t('Sources and licences for the demo files')}
    </a>
  );
}
