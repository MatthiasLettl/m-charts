import type { ResolvedPlotRenderer } from '@matthiaslettl/m-charts';
import { useSearchParams } from 'react-router-dom';

import {
  FAST_ROUTE_TABLES_PARAM,
  formatFastRouteTableMode,
  type FastRouteTableMode,
} from '../data/fastRouteDataMode.ts';
import type { BenchmarkStreamKind as StreamKind } from '../data/benchmarkStream.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getWorkbenchTexts } from '../intl/texts/workbench.ts';
import { getDemoSizes, MAX_HISTOGRAM_STREAM_ROWS, ROWS_PARAM } from '../state/demoRows.ts';

const SOURCES = {
  local: 'Browser local',
  http: 'Static HTTP pages',
  function: 'Server function',
} as const;

interface DatasetControlsProps {
  chart: 'histogram' | 'parallel' | 'scatter';
  /** Sizes beyond the ones that all charts have. */
  largeSizes?: readonly number[];
  /** Parameters that belong to the rows of before. */
  onChange?: (params: URLSearchParams) => void;
  pointCount: number;
  renderer: ResolvedPlotRenderer;
  streamKind: StreamKind | null;
  tableMode: FastRouteTableMode;
}

/** Keep the original URL parameters and test IDs on both renderers. */
export function DatasetControls({
  chart, largeSizes = [], onChange, pointCount, renderer, streamKind, tableMode,
}: DatasetControlsProps) {
  const t = useTexts(getWorkbenchTexts);
  const [, setSearchParams] = useSearchParams();
  const label = (renderer === 'webgpu' ? 'WebGPU' : 'WebGL2') +
    (chart === 'scatter' ? '' : ` ${t(chart)}`);
  const prefix = `${chart}-webgpu`;
  const currentMode = streamKind === null ? tableMode : 'stream';
  const sources: StreamKind[] = chart === 'scatter' ? ['local', 'http', 'function'] : ['local', 'function'];

  function open(change: (params: URLSearchParams) => void) {
    // The page may have written its view without a new render.
    const next = new URLSearchParams(window.location.search);
    change(next);
    setSearchParams(next);
  }
  const openStream = (kind: StreamKind) => open((params) => {
    params.set('webgpuData', `stream-${kind}`);
    onChange?.(params);
  });
  function selectMode(mode: FastRouteTableMode | 'stream') {
    if (mode === currentMode) return;
    if (mode === 'stream') {
      openStream('local');
      return;
    }
    open((params) => {
      if (streamKind !== null) params.delete('webgpuData');
      const value = formatFastRouteTableMode(mode);
      if (value === null) params.delete(FAST_ROUTE_TABLES_PARAM);
      else params.set(FAST_ROUTE_TABLES_PARAM, value);
    });
  }

  return (
    <>
      <div
        aria-label={t('{$chart} dataset mode', { chart: label })}
        className="segmented-control scatter-webgpu-table-mode-control"
        data-testid={`${prefix}-table-mode`}
        role="group"
      >
        {(['single', 'multi', 'stream'] as const).map((mode) => (
          <button
            aria-pressed={currentMode === mode}
            className={currentMode === mode ? 'is-active' : undefined}
            key={mode}
            onClick={() => selectMode(mode)}
            type="button"
          >
            {mode === 'single' ? t('Single table') : mode === 'multi' ? t('Multiple tables') : t('Streaming')}
          </button>
        ))}
      </div>
      {streamKind !== null ? (
        <div
          aria-label={t('{$chart} streaming source', { chart: label })}
          className="segmented-control scatter-webgpu-stream-source-control"
          data-testid={`${prefix}-stream-source`}
          role="group"
        >
          {sources.map((kind) => (
            <button
              aria-pressed={streamKind === kind}
              className={streamKind === kind ? 'is-active' : undefined}
                key={kind}
              onClick={() => { if (kind !== streamKind) openStream(kind); }}
              type="button"
            >
              {t(SOURCES[kind])}
            </button>
          ))}
        </div>
      ) : null}
      {streamKind === 'function' || streamKind === 'http' ? (
        <p className="compact-note" data-testid={`${prefix}-http-stream-size`}>
          {streamKind === 'function'
            ? t('The server sample is hard-capped at 5,000 records.')
            : t('The browser reads the HTTP sample in binary pages.')}
        </p>
      ) : (
        <div
          aria-label={t('{$chart} dataset size', { chart: label })}
          className="segmented-control dataset-size-control"
          data-testid={`${prefix}-${chart === 'scatter' ? 'dataset-size' : 'point-count'}`}
          role="group"
        >
          {[...getDemoSizes(chart === 'histogram' && streamKind !== null ? MAX_HISTOGRAM_STREAM_ROWS : undefined), ...largeSizes].map((count) => (
            <button
              aria-pressed={pointCount === count}
              className={pointCount === count ? 'is-active' : undefined}
                key={count}
              onClick={() => { if (count !== pointCount) open((params) => params.set(ROWS_PARAM, String(count))); }}
              type="button"
            >
              {t.compact(count)}
            </button>
          ))}
        </div>
      )}
      {streamKind === 'local' ? (
        <p className="compact-note">
          {tableMode === 'multi'
            ? t('Streams multiple tables. Workers make the rows in batches.')
            : t('Streams one table. Workers make the rows in batches.')}
        </p>
      ) : null}
    </>
  );
}
