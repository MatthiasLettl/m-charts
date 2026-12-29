import { useEffect, useId, useRef, useState } from 'react';
import { Download, Earth, FileCheck, FolderOpen, Link2, X } from 'lucide-react';

import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getMapTexts } from '../../intl/texts/map.ts';
import { Choice } from '../RouteControls.tsx';
import { ArchiveError, WORLD_URLS, type Archive, type Archives } from './archives.ts';
import { ZURICH, type ArchiveKind } from './zurich.ts';

const NAMES = { map: 'Basemap', aerial: 'Aerial imagery', terrain: 'Elevation' } as const;
const PROVIDERS = { map: 'Protomaps · Jason Tally', aerial: 'Mapterhorn Imagery', terrain: 'Mapterhorn Terrain' } as const;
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
const ERRORS = {
  address: 'Enter the direct HTTPS address of a PMTiles archive.',
  document: 'This URL returned a document. Enter a direct link to a PMTiles archive.',
  archive: 'Cannot read this archive. Choose a valid PMTiles v3 archive.',
  network: 'Cannot reach the archive. Check the URL, connection and CORS settings on the server.',
  unavailable: 'The server could not provide this file. Check the URL and read permissions.',
  range: 'This server must support HTTP range requests (206) for PMTiles.',
  changed: 'The archive changed. Open the URL again.',
} as const;
const KINDS = Object.keys(NAMES) as ArchiveKind[];

function ArchiveChoice({ kind, archive, onFile }: {
  kind: ArchiveKind;
  archive?: Archive;
  onFile: (value: Archive | undefined) => void;
}) {
  const t = useTexts(getMapTexts);
  const input = useRef<HTMLInputElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const urlButton = useRef<HTMLButtonElement>(null);
  const fileButton = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<'idle' | 'reading' | 'format' | keyof typeof ERRORS>('idle');
  const id = useId();
  useEffect(() => () => pending.current?.abort(), []);
  const cancel = () => {
    pending.current?.abort();
    pending.current = null;
    setState('idle');
  };
  const choose = async (value: File | URL) => {
    cancel();
    const request = new AbortController();
    pending.current = request;
    setState('reading');
    try {
      const { openArchive } = await import('./openArchive.ts');
      const opened = await openArchive(value, kind, request.signal);
      if (request.signal.aborted) return;
      if (!opened) {
        setState('format');
        return;
      }
      onFile(opened);
      setState('idle');
      if (value instanceof URL) {
        setEditing(false);
        if (document.activeElement === address.current || document.activeElement === document.body) {
          urlButton.current?.focus({ preventScroll: true });
        }
      }
    } catch (error) {
      if (!request.signal.aborted) setState(error instanceof ArchiveError ? error.reason : 'archive');
    } finally {
      if (pending.current === request) pending.current = null;
    }
  };

  const label = t(NAMES[kind]);
  const selected = archive?.custom;
  const error = state === 'idle' || state === 'reading' ? null : t(state === 'format' ? FORMAT_ERRORS[kind] : ERRORS[state]);
  // Keep the address and suggestion above the keyboard. In addition to the
  // app header, reserve the space the browser toolbar reclaims on focus.
  useEffect(() => {
    if (editing || error) {
      const touch = editing && matchMedia('(pointer: coarse)').matches;
      row.current?.scrollIntoView({ block: touch ? 'start' : 'nearest' });
    }
  }, [editing, error]);
  return (
    <div className="grid min-w-0 scroll-mb-3 gap-1.5 max-[860px]:scroll-mt-[calc(4rem+100dvh-100svh)]" ref={row} role="group" aria-label={label}>
      <input
        accept=".pmtiles" aria-label={label} data-testid={`local-${kind}`} hidden ref={input} type="file"
        onChange={({ currentTarget }) => {
          const file = currentTarget.files?.[0];
          currentTarget.value = '';
          if (file) { setEditing(false); void choose(file); }
        }}
      />
      <div className="flex items-center gap-1">
        <span className="mr-auto text-[0.8125rem] font-medium">{label}</span>
        <Button
          aria-label={t('Choose file for {$layer}', { layer: label })} className="h-8 px-2 pointer-coarse:h-10"
          onClick={() => input.current?.click()} ref={fileButton} size="sm" type="button" variant="outline"
        >
          <FolderOpen aria-hidden className="size-3.5" />{t('File')}
        </Button>
        <Button
          aria-expanded={editing} aria-label={t('Enter URL for {$layer}', { layer: label })}
          className="h-8 px-2 aria-expanded:bg-accent pointer-coarse:h-10" ref={urlButton}
          onClick={() => { cancel(); setEditing(!editing); }} size="sm" type="button" variant="outline"
        >
          <Link2 aria-hidden className="size-3.5" />{t('URL')}
        </Button>
      </div>
      {editing ? (
        <form
          className="grid min-w-0 gap-1.5" noValidate
          onKeyDown={(event) => {
            if (event.key === 'Escape') { cancel(); setEditing(false); urlButton.current?.focus(); }
          }}
          onSubmit={(event) => {
            event.preventDefault();
            const text = address.current!.value.trim();
            const url = URL.canParse(text) ? new URL(text) : null;
            if (!url || url.username || url.password ||
              (url.protocol !== 'https:' && !(url.protocol === 'http:' && location.protocol === 'http:'))) {
              setState('address');
              return;
            }
            void choose(url);
          }}
        >
          <div className="flex min-w-0 gap-1.5">
            <input
              aria-label={t('URL for {$layer}', { layer: label })} aria-describedby={error ? id : undefined} aria-invalid={!!error}
              autoComplete="off" autoFocus autoCapitalize="none" ref={address} spellCheck={false} type="url" required
              className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-[0.8125rem] text-foreground placeholder:text-muted-foreground pointer-coarse:h-10 pointer-coarse:text-base"
              data-testid={`url-${kind}`} defaultValue={selected?.url?.href} onChange={cancel} placeholder={t('https://…/map.pmtiles')}
            />
            <Button className="h-9 pointer-coarse:h-10" disabled={state === 'reading'} size="sm" type="submit">{t('Open')}</Button>
          </div>
          <Button
            type="button" variant="ghost" size="sm"
            className="h-auto min-w-0 gap-2 bg-muted/60 px-2 py-1.5 text-left text-xs whitespace-normal"
            onClick={() => {
              cancel();
              const field = address.current!;
              field.value = WORLD_URLS[kind];
              field.focus({ preventScroll: true });
              field.setSelectionRange(0, 0);
              field.scrollLeft = 0;
              row.current?.scrollIntoView({ block: 'nearest' });
            }}
          >
            <Earth aria-hidden />
            <span className="mr-auto grid gap-0.5">
              <span className="text-foreground">{t(PROVIDERS[kind])}</span>
              <span className="font-normal">{t('Worldwide · external provider')}</span>
            </span>
            <span className="shrink-0 text-foreground">{t('Insert URL')}</span>
          </Button>
        </form>
      ) : null}
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {selected ? selected.url ? <Link2 className="size-3.5 shrink-0" aria-hidden /> : <FileCheck className="size-3.5 shrink-0" aria-hidden /> : null}
        <span className="min-w-0 wrap-anywhere" role="status">
          {state === 'reading' ? t('Opening…') : selected?.name ?? t(FORMATS[kind])}
        </span>
        {selected ? (
          <Button
            aria-label={t(selected.url ? 'Remove URL for {$layer}' : 'Remove file for {$layer}', { layer: label })}
            className="ml-auto size-7 pointer-coarse:size-10" size="icon" type="button" variant="ghost"
            onClick={() => {
              cancel();
              setEditing(false);
              onFile(undefined);
              (selected.url ? urlButton : fileButton).current?.focus({ preventScroll: true });
            }}
          >
            <X aria-hidden />
          </Button>
        ) : null}
      </div>
      {error ? <p id={id} className="m-0 text-xs leading-snug text-red-700 dark:text-red-300" role="alert">{error}</p> : null}
    </div>
  );
}

export function Downloads() {
  const t = useTexts(getMapTexts);
  return (
    <details className="control-disclosure border-t border-border pt-1.5">
      <summary>{t('Download demo files')}</summary>
      <div className="grid gap-1">
        <p className="compact-note text-pretty">{t('Download a full archive and open it under “{$source}”.', { source: t('Your sources') })}</p>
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
          <p className="compact-note">{t('Local PMTiles files stay on your device. Only “Open” requests data from the provider.')}</p>
          {KINDS.map((kind) => (
            <ArchiveChoice archive={files[kind]} key={kind} kind={kind} onFile={(file) => onFile(kind, file)} />
          ))}
          <details className="control-disclosure">
            <summary>{t('Supported files and URLs')}</summary>
            <div className="control-disclosure-body">
              <p className="compact-note">{t('PMTiles v3, uncompressed or gzip. Protomaps v4 layers must include roads, places and water with a kind field.')}</p>
              <p className="compact-note">{t('Raster tiles must be 256 or 512 px square. Elevation files must specify Terrarium or credit Mapterhorn.')}</p>
              <p className="compact-note">{t('Use a direct PMTiles URL. The server sees the requested area and must allow range requests and cross-origin access (CORS).')}</p>
              {KINDS.map((kind) => {
                const credit = files[kind]?.custom?.credit;
                return credit ? <p className="compact-note wrap-anywhere" key={kind}>{t(NAMES[kind])} · {credit}</p> : null;
              })}
            </div>
          </details>
          <a className="text-xs text-muted-foreground hover:text-foreground" href="/world-sources.txt" rel="noreferrer" target="_blank">
            {t('Sources and licences for the suggested maps')}
          </a>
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
