import { useEffect, useState } from 'react';
import { Minus, Navigation, Plus } from 'lucide-react';
import type { MapColumns, MapGesturePreset, MapHoverEvent, MapPlotInstance } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { SegmentedControl, SegmentedControlItem } from '../../components/ui/segmented-control.tsx';
import { ALTITUDE_COLORS, type Flight, FLIGHTS_START_MS, MAX_ALTITUDE_METERS } from '../../data/flights.ts';
import { Tooltip, Value } from '../PlotTooltip.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getMapTexts } from '../../intl/texts/map.ts';

const PANEL = 'pointer-events-auto rounded-lg border border-border bg-card/92 text-foreground shadow-sm';
const ZOOM_MS = 250;
const PRESETS = [['charts', 'Like the other charts'], ['maps', 'Like usual maps']] as const;
const HINTS = {
  charts: {
    mouse: 'Drag to zoom into an area. The wheel changes the size, with Ctrl it zooms.',
    touch: 'Drag one finger to zoom into an area. Two fingers move the map.',
  },
  maps: {
    mouse: 'Drag to move the map. The wheel zooms, with Ctrl it changes the size.',
    touch: 'Drag one finger to move the map. Hold and drag to select.',
  },
} as const;

/** The library draws data, drag boxes, distances and pins. The rest belongs to the application. */
export function MapOverlays({ flights, getColumns, gestures, hasAltitudes, onGestures, on3D, plot }: {
  flights: readonly Flight[];
  getColumns: () => MapColumns | undefined;
  gestures: MapGesturePreset;
  /** Whether a layer shows the colors of the legend. */
  hasAltitudes: boolean;
  onGestures: (gestures: MapGesturePreset) => void;
  on3D?: () => void;
  plot: MapPlotInstance;
}) {
  const t = useTexts(getMapTexts);
  const { commands } = plot;
  const [hover, setHover] = useState<MapHoverEvent | null>(null);
  const [turn, setTurn] = useState(() => commands.getStateSnapshot().viewport);
  useEffect(() => {
    const stops = [
      plot.on('hoverchange', setHover),
      plot.on('viewportchange', ({ viewport }) => {
        setHover(null);
        setTurn(viewport);
      }),
      // A distance has its own label.
      plot.on('measurementchange', () => setHover(null)),
    ];
    return () => { for (const stop of stops) stop(); };
  }, [plot]);

  const move = (zoomDelta: number) => {
    const { viewport } = commands.getStateSnapshot();
    // Like a wheel, so that undo knows the step.
    commands.setViewport({ ...viewport, zoom: viewport.zoom + zoomDelta }, 'wheel', 'commit', { durationMs: ZOOM_MS });
  };
  const flatten = (north: boolean) => {
    const { viewport } = commands.getStateSnapshot();
    commands.setViewport({ ...viewport, pitch: 0, bearing: north ? 0 : viewport.bearing }, 'rotate', 'commit', { durationMs: ZOOM_MS });
  };
  const columns = getColumns();
  const tilted = turn.pitch > 0;
  const flight = hover === null ? undefined : flights[columns?.series?.[hover.sourcePointIndex] ?? -1];
  return (
    <>
      <div className="pointer-events-none absolute inset-x-2 top-2 z-3 flex items-start justify-between gap-2">
        <div className={`${PANEL} max-w-[21rem] p-1.5`}>
          <SegmentedControl aria-label={t('Gestures')} data-testid="map-gestures" onValueChange={(value) => onGestures(value as MapGesturePreset)} value={gestures}>
            {PRESETS.map(([value, label]) => (
              <SegmentedControlItem className="px-2.5 pr-5 whitespace-nowrap pointer-coarse:py-2.5 pointer-coarse:[&>span]:top-3 max-[430px]:px-1.5 max-[430px]:pr-4.5 max-[389px]:pl-1 max-[389px]:pr-4 max-[389px]:text-[0.6875rem] max-[340px]:text-[0.5625rem]" key={value} value={value}>{t(label)}</SegmentedControlItem>
            ))}
          </SegmentedControl>
          <p className="m-0 mx-1 mt-1.5 text-[0.6875rem] leading-snug text-muted-foreground">
            <span className="pointer-coarse:hidden">{t(HINTS[gestures].mouse)}</span>
            <span className="hidden pointer-coarse:inline">{t(HINTS[gestures].touch)}</span>
          </p>
        </div>
        <div aria-label={t('Zoom and direction')} className={`${PANEL} grid shrink-0`} role="group">
          <Button aria-label={t('Zoom in')} onClick={() => move(1)} size="icon" variant="ghost"><Plus aria-hidden="true" /></Button>
          <Button aria-label={t('Zoom out')} onClick={() => move(-1)} size="icon" variant="ghost"><Minus aria-hidden="true" /></Button>
          <Button
            aria-label={t('Turn north to the top')} disabled={turn.bearing === 0 && turn.pitch === 0} size="icon" variant="ghost"
            onClick={() => flatten(true)}
          >
            <Navigation aria-hidden="true" style={{ transform: `rotate(${-turn.bearing - 45}deg)` }} />
          </Button>
          {tilted || on3D ? (
            <Button
              aria-label={t(tilted ? 'Switch to 2D' : 'Switch to 3D')} className="text-xs font-semibold"
              onClick={tilted ? () => flatten(false) : on3D} size="icon" variant="ghost"
            >
              {t(tilted ? '2D' : '3D')}
            </Button>
          ) : null}
        </div>
      </div>
      {!hasAltitudes ? null : (
        <div className={`${PANEL} pointer-events-none absolute bottom-11 left-2 z-3 max-[389px]:bottom-16 px-2.5 py-1.5 text-[0.6875rem]`} data-testid="map-legend">
          <p className="m-0 mb-1 font-medium">{t('Flight altitude')}</p>
          <div className="h-1.5 w-32 rounded-full" style={{ background: `linear-gradient(90deg, ${ALTITUDE_COLORS.map((color) => `rgb(${color.join(' ')})`).join(', ')})` }} />
          <p className="m-0 mt-0.5 flex justify-between text-muted-foreground tabular-nums"><span>0 km</span><span>{MAX_ALTITUDE_METERS / 1000} km</span></p>
        </div>
      )}
      {hover === null || flight === undefined ? null : (
        <FlightTooltip columns={columns} flight={flight} hover={hover} layout={commands.getLayout()} />
      )}
    </>
  );
}

function FlightTooltip({ columns, flight, hover, layout }: {
  columns: MapColumns | undefined; flight: Flight; hover: MapHoverEvent; layout: { readonly heightCssPx: number; readonly widthCssPx: number };
}) {
  const t = useTexts(getMapTexts);
  const read = (key: string) => columns?.y[key]?.[hover.sourcePointIndex] ?? Number.NaN;
  /** Compact columns leave some out. */
  const has = (key: string) => columns?.y[key] !== undefined;
  const hour = read('hour');
  return (
    <Tooltip layout={layout} place={hover.canvasPoint} subtitle={t('{$from} to {$to}', { from: t.known(flight.from), to: t.known(flight.to) })} testId="map-tooltip" title={t('Flight {$name}', { name: flight.name })}>
      {has('hour') ? <Value label={t('Time (UTC)')} value={Number.isFinite(hour) ? new Date(FLIGHTS_START_MS + hour * 3_600_000).toISOString().slice(11, 19) : t('missing')} /> : null}
      <Value label={t('Altitude')} value={`${t.number(Math.round(read('altitude')))} m`} />
      {has('speed') ? <Value label={t('Speed')} value={`${t.number(Math.round(read('speed')))} km/h`} /> : null}
      {flight.note === undefined ? null : <Value label={t('Note')} value={t.known(flight.note)} />}
      {hover.stackCount > 1 ? <Value label={t('Here')} value={t('{$count :number} positions', { count: hover.stackCount })} /> : null}
    </Tooltip>
  );
}
