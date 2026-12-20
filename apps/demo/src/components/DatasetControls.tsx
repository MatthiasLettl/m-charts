import type { ResolvedPlotRenderer } from '@matthiaslettl/m-charts/plots';
import {
  FAST_ROUTE_TABLES_PARAM,
  formatFastRouteTableMode,
  type FastRouteTableMode,
} from '../data/fastRouteDataMode.ts';
import { SCATTER_WEBGPU_DEMO_POINT_COUNTS } from '../data/scatterWebgpuDatasetStore.ts';

type StreamKind = 'local' | 'function' | 'http';
const SOURCES = {
  local: 'Browser local',
  http: 'Static HTTP pages',
  function: 'Server function',
} as const;

interface DatasetControlsProps {
  chart: 'histogram' | 'parallel' | 'scatter';
  disabled: boolean;
  onPointCount: (count: number) => void;
  onStreamKind?: (kind: StreamKind) => void;
  pointCount: number | null;
  renderer: ResolvedPlotRenderer;
  streamKind: StreamKind | null;
  tableMode: FastRouteTableMode;
}

function openStream(kind: StreamKind) {
  const next = new URL(window.location.href);
  next.searchParams.set('webgpuData', `stream-${kind}`);
  window.location.assign(next.href);
}

/** Keep the original URL parameters and test IDs on both renderers. */
export function DatasetControls({
  chart, disabled, onPointCount, onStreamKind = openStream, pointCount, renderer,
  streamKind, tableMode,
}: DatasetControlsProps) {
  const label = (renderer === 'webgpu' ? 'WebGPU' : 'WebGL2') +
    (chart === 'scatter' ? '' : ` ${chart}`);
  const prefix = `${chart}-webgpu`;
  const currentMode = streamKind === null ? tableMode : 'stream';
  const sources: StreamKind[] = chart === 'scatter' ? ['local', 'http', 'function'] : ['local', 'function'];

  function selectMode(mode: FastRouteTableMode | 'stream') {
    if (mode === currentMode) return;
    if (mode === 'stream') {
      onStreamKind('local');
      return;
    }
    const next = new URL(window.location.href);
    if (streamKind !== null) next.searchParams.delete('webgpuData');
    const value = formatFastRouteTableMode(mode);
    if (value === null) next.searchParams.delete(FAST_ROUTE_TABLES_PARAM);
    else next.searchParams.set(FAST_ROUTE_TABLES_PARAM, value);
    window.location.assign(next.href);
  }

  return (
    <>
      <div
        aria-label={`${label} dataset mode`}
        className="segmented-control scatter-webgpu-table-mode-control"
        data-testid={`${prefix}-table-mode`}
        role="group"
      >
        {(['single', 'multi', 'stream'] as const).map((mode) => (
          <button
            aria-pressed={currentMode === mode}
            className={currentMode === mode ? 'is-active' : undefined}
            disabled={disabled}
            key={mode}
            onClick={() => selectMode(mode)}
            type="button"
          >
            {mode === 'single' ? 'Single table' : mode === 'multi' ? 'Multiple tables' : 'Streaming'}
          </button>
        ))}
      </div>
      {streamKind !== null ? (
        <div
          aria-label={`${label} streaming source`}
          className="segmented-control scatter-webgpu-stream-source-control"
          data-testid={`${prefix}-stream-source`}
          role="group"
        >
          {sources.map((kind) => (
            <button
              aria-pressed={streamKind === kind}
              className={streamKind === kind ? 'is-active' : undefined}
              disabled={disabled}
              key={kind}
              onClick={() => { if (kind !== streamKind) onStreamKind(kind); }}
              type="button"
            >
              {SOURCES[kind]}
            </button>
          ))}
        </div>
      ) : null}
      {streamKind === 'function' || streamKind === 'http' ? (
        <p className="compact-note" data-testid={`${prefix}-http-stream-size`}>
          {streamKind === 'function'
            ? 'The server sample is hard-capped at 5,000 records.'
            : 'The browser reads the HTTP sample in binary pages.'}
        </p>
      ) : (
        <div
          aria-label={`${label} dataset size`}
          className="segmented-control dataset-size-control"
          data-testid={`${prefix}-${chart === 'scatter' ? 'dataset-size' : 'point-count'}`}
          role="group"
        >
          {SCATTER_WEBGPU_DEMO_POINT_COUNTS.map((count) => (
            <button
              aria-pressed={pointCount === count}
              className={pointCount === count ? 'is-active' : undefined}
              disabled={disabled}
              key={count}
              onClick={() => onPointCount(count)}
              type="button"
            >
              {count / 1_000_000}M
            </button>
          ))}
        </div>
      )}
      {streamKind === 'local' ? (
        <p className="compact-note">
          Streams {tableMode === 'multi' ? 'multiple tables' : 'one table'} from browser storage
          when available. Otherwise, a worker generates the data in batches.
        </p>
      ) : null}
    </>
  );
}
