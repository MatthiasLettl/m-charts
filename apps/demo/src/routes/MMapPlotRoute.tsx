import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigationType, useSearchParams } from 'react-router-dom';
import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  countRowMask, createDefaultMapBindings, createDefaultMapOverlays, createMapClientDataView, createMapLibreBasemap, createMapPlot, createMapStreamingPlot,
  getSelectedRowMask, selectRowMask, stepMapSizeScale,
  type MapColumns, type MapGesturePreset, type MapLayerSpec, type MapMarker, type MapPlotInstance, type MapPlotSpec, type MapProjection,
  type MapViewport, type RowMask, type StreamingViewportController,
} from '@matthiaslettl/m-charts';

import { ClientViewControls } from '../components/ClientViewControls.tsx';
import { FormulaPanel } from '../components/FormulaPanel.tsx';
import { LargeFilters } from '../components/LargeFilters.tsx';
import { LastFrameNumbers } from '../components/LastFrameNumbers.tsx';
import { StreamingViewportControls } from '../components/StreamingViewportControls.tsx';
import { FLIGHTS_START_MS, listFlights, RAISED_FACTOR } from '../data/flights.ts';
import { ALTITUDE_STYLES, createFlightBatches, loadCompactFlightColumns, loadFlightColumns } from '../data/mapDemoData.ts';
import { getStreamingViewport } from '../data/streamingViewport.ts';
import { type DemoClientFields, loadDemoClientFields, useClientViewState, useDisposeClientView } from '../state/demoClientView.ts';
import { describeGpu, type DemoGpu } from '../state/demoGpu.ts';
import { useDemoRenderer, type ResolvedDemoRenderer } from '../state/demoRenderer.ts';
import { getDemoSizes, isLargeSize, loadLargeRows, parseDemoRows, ROWS_PARAM, useLargeSizes, withSize } from '../state/demoRows.ts';
import { createLastFrame } from '../state/lastFrame.ts';
import { noteDrawing } from '../state/liveNumbers.ts';
import { getFirstRows, goThroughRows, listRows } from '../state/selectedRows.ts';
import { createThemeAwareTo, type ThemeMode } from '../state/themeMode.ts';
import { trackZoom } from '../state/zoomSteps.ts';
import { getMapTheme } from '../theme/plotTheme.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { DataPage } from './DataPage.tsx';
import { DemoTopBar, InteractionCheatSheet } from './DemoRouteChrome.tsx';
import { ArchiveControls, Downloads, ExampleSources } from './map/ArchiveControls.tsx';
import { archiveView, EXAMPLES, intersect, zurichApproach, type Archive, type Archives, type Coverage, type MapSource } from './map/archives.ts';
import { createBasemapMap, prepareBasemapMap, showStyle } from './map/basemaps.ts';
import { MapOverlays } from './map/MapOverlays.tsx';
import { DEFAULT_LOOK, MAP_LAYERS, readLook, readView, writeLook, writeView, type MapHeights, type MapLayerName, type MapLook } from './map/mapUrl.ts';
import type { ArchiveKind } from './map/zurich.ts';
import { Choice, Slider } from './RouteControls.tsx';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getMapTexts, type MapTexts } from '../intl/texts/map.ts';
import { translateAll } from '../intl/translateAll.ts';

type MapZoom = ReturnType<typeof trackZoom<MapViewport>>;
type FlightDisplay = { heights?: MapHeights; layers?: readonly MapLayerName[] };

const MAX_EXPORT_ROWS = 5000;
/** Between the moves of a gesture, so that the address does not change with every frame. */
const URL_DELAY_MS = 250;
const MOVE_MS = 400;
const FLIGHT_MS = 1200;
const tiltMap = (plot: MapPlotInstance) => {
  const { projection, viewport } = plot.commands.getStateSnapshot();
  // From the world overview the tilted camera would see past the Mercator poles.
  const zoom = projection === 'mercator' ? Math.max(3, viewport.zoom) : viewport.zoom;
  plot.commands.setViewport({ ...viewport, zoom, pitch: 50 }, 'rotate', 'commit', { durationMs: MOVE_MS });
};
/** Zurich from the north, with the Alps behind it. */
const APPROACH_VIEW: MapViewport = { bearing: 168, center: { x: 8.6, y: 47.3 }, pitch: 76, zoom: 10 };

const SELECT_ITEMS = [
  { action: 'Select rows', keys: ['Right drag'] },
  { action: 'Select with a lasso', keys: ['Space', 'Right drag'] },
  { action: 'Add to the selection', keys: ['Ctrl', 'Right drag'] },
  { action: 'Clear the selection', keys: ['Esc'] },
] as const;
const SHORTCUT_GROUPS = {
  charts: [
    {
      items: [
        { action: 'Zoom into an area', keys: ['Left drag'] },
        { action: 'Zoom', keys: ['Ctrl', 'Wheel'] },
        { action: 'Move the map', keys: ['Middle drag'] },
        { action: 'Turn and tilt', keys: ['Ctrl', 'Left drag'] },
        { action: 'North to the top', keys: ['N'] },
        { action: 'Undo a zoom', keys: ['Middle click'] },
      ],
      label: 'Viewport',
    },
    { items: SELECT_ITEMS, label: 'Selection' },
    {
      items: [
        { action: 'Show the values', keys: ['Shift', 'Move'] },
        { action: 'Measure', keys: ['Shift', 'Right drag'] },
        { action: 'Mark a row', keys: ['Double click'] },
        { action: 'Size of points and lines', keys: ['Wheel'] },
      ],
      label: 'Explore',
    },
  ],
  maps: [
    {
      items: [
        { action: 'Move the map', keys: ['Left drag'] },
        { action: 'Zoom', keys: ['Wheel'] },
        { action: 'Zoom in', keys: ['Double click'] },
        { action: 'Zoom into an area', keys: ['Shift', 'Left drag'] },
        { action: 'Turn and tilt', keys: ['Middle drag'] },
        { action: 'North to the top', keys: ['N'] },
        { action: 'Undo a zoom', keys: ['Middle click'] },
      ],
      label: 'Viewport',
    },
    { items: SELECT_ITEMS, label: 'Selection' },
    {
      items: [
        { action: 'Show the values', keys: ['Move'] },
        { action: 'Measure', keys: ['Shift', 'Right drag'] },
        { action: 'Mark a row', keys: ['Shift', 'Double click'] },
        { action: 'Size of points and lines', keys: ['Ctrl', 'Wheel'] },
      ],
      label: 'Explore',
    },
  ],
} as const;

interface Request { readonly isLarge: boolean; readonly isStream: boolean; readonly rows: number }
interface Mounted { readonly map: MapLibreMap | null; readonly plot: MapPlotInstance; readonly renderer: ResolvedDemoRenderer }

/** With a billion positions, the coordinates alone would take 8 GB in the page and again on the graphics card. */
const MAX_LARGE_ROWS = 250_000_000;
const isStreamed = (params: URLSearchParams) => params.get('webgpuData') === 'stream-local';

function readRequest(params: URLSearchParams, largeSizes: readonly number[]): Request {
  const rows = parseDemoRows(params, largeSizes);
  return { isLarge: isLargeSize(rows), isStream: isStreamed(params), rows };
}

/** A whole-planet archive can use the online map's initial view and wrap at the date line. */
function coversWorld({ bounds: [west, south, east, north], minZoom }: Coverage) {
  return minZoom === 0 && west === -180 && east === 180 && south <= -85 && north >= 85;
}

/** The whole world, as large as the page allows. */
function getHome(host: HTMLElement, projection: MapProjection, area?: Coverage): MapViewport {
  if (area && !coversWorld(area)) return archiveView(host, area);
  const { height, width } = host.getBoundingClientRect();
  return projection === 'globe'
    ? { center: { x: 15, y: 35 }, zoom: Math.max(0, Math.log2(Math.min(height, width) * 0.86 * Math.PI / 512)) }
    : { center: { x: 12, y: 24 }, zoom: Math.max(0.2, Math.log2(width / 512)) };
}

const track = (plot: MapPlotInstance, home: MapViewport, start: MapViewport, onZoom: (zoomed: boolean) => void) =>
  trackZoom<MapViewport>(home, start, (view) => plot.commands.setViewport(view, 'programmatic', 'commit', { durationMs: MOVE_MS }), onZoom);

/** A line between so many positions would be the same picture and take far longer. */
const LARGE_LAYERS: readonly MapLayerName[] = ['positions'];
/** Longitude, latitude and the colors. */
const LARGE_ROW_BYTES = [4, 4, 4];
const HEIGHT_KEYS: Readonly<Record<MapHeights, string | undefined>> = { ground: undefined, raised: 'raised', real: 'altitude' };

/** Four layers over the same rows. Hidden ones stay in the spec, so their colors and order never change. */
function createSpec({ basemap, heights, layers }: Pick<MapLook, 'basemap' | 'heights' | 'layers'>, themeMode: ThemeMode, isLarge: boolean): MapPlotSpec {
  const altitudeKey = HEIGHT_KEYS[heights];
  const ink = themeMode === 'dark' ? [212, 212, 216, 255] as const : [63, 63, 70, 255] as const;
  const shared = { yKey: 'latitude', ...(altitudeKey !== undefined && { altitudeKey }) };
  const all: Readonly<Record<string, MapLayerSpec>> = {
    headings: { ...shared, angleKey: 'heading', color: ink, id: 'headings', label: 'Headings', length: 3000, opacity: 0.7, rowStyles: false, type: 'ray', width: 1 },
    paths: { ...shared, id: 'paths', label: 'Paths', opacity: basemap === 'satellite' ? 0.5 : themeMode === 'dark' ? 0.32 : 0.25, type: 'line', width: 1 },
    positions: { ...shared, id: 'positions', label: 'Positions', opacity: 0.5, size: 1.25, type: 'point' },
    routes: {
      color: ink, endXKey: 'toLongitude', endYKey: 'toLatitude', id: 'routes', label: 'Direct routes', opacity: 0.35, rowStyles: false, type: 'segment', width: 1, yKey: 'latitude',
    },
  };
  // The others need columns that a large table does not have.
  return { layers: (isLarge ? LARGE_LAYERS : ['routes', 'paths', 'headings', 'positions']).map((name) => ({ ...all[name]!, visible: layers.some((layer) => layer === name) })) };
}

const formatPlace = ({ x, y }: { readonly x: number; readonly y: number }, t: MapTexts) =>
  t(`{$latitude}° ${y < 0 ? 'S' : 'N'}, {$longitude}° ${x < 0 ? 'W' : 'E'}`, { latitude: t.fixed(Math.abs(y), 3), longitude: t.fixed(Math.abs(x), 3) });

export function MMapPlotRoute() {
  // Keep the map session when the flights change. Release it when leaving the route.
  const [files, setFiles] = useState<Archives>({});
  const localView = useRef<MapViewport | null>(null);
  const beforeApproach = useRef<FlightDisplay>({});
  return (
    <DataPage>
      <Flights
        beforeApproach={beforeApproach} files={files} localView={localView}
        onFile={(kind, value) => setFiles((current) => ({ ...current, [kind]: value }))}
      />
    </DataPage>
  );
}

function Flights({ beforeApproach, files, localView, onFile }: {
  beforeApproach: RefObject<FlightDisplay>;
  files: Archives;
  localView: RefObject<MapViewport | null>;
  onFile: (kind: ArchiveKind, value: Archive | undefined) => void;
}) {
  const t = useTexts(getMapTexts);
  const [searchParams, setSearchParams] = useSearchParams();
  const navigation = useNavigationType();
  useEffect(() => {
    // Back and Forward restore a different entry's display from its URL.
    if (navigation === 'POP') beforeApproach.current = {};
  }, [beforeApproach, navigation]);
  const [renderer] = useDemoRenderer();
  const { themeMode, themePreference } = useThemeMode();
  const largeSizes = useLargeSizes(!isStreamed(searchParams) && renderer !== 'webgl2', { limit: MAX_LARGE_ROWS, rowBytes: Math.max(...LARGE_ROW_BYTES) });
  const [{ isLarge, isStream, rows }] = useState(() => readRequest(searchParams, largeSizes));
  const flights = useMemo(() => listFlights(rows), [rows]);
  /** Other rows start the page anew, see `DataPage`. The view, the look and the theme stay. */
  const openRequest = (change: (params: URLSearchParams) => void) => {
    const next = new URLSearchParams(window.location.search);
    change(next);
    setSearchParams(next);
  };

  const hostRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef<MapZoom | null>(null);
  const [data, setData] = useState<{ readonly columns: MapColumns; readonly fields?: DemoClientFields } | null>(null);
  const [share, setShare] = useState<number | null>(null);
  const columns = data?.columns ?? null;
  const [mounted, setMounted] = useState<Mounted | null>(null);
  const [archiveStyle, setArchiveStyle] = useState<typeof import('./map/archiveStyle.ts')>();
  const [gpu, setGpu] = useState<DemoGpu | null>(null);
  const [state, setState] = useState<{ message?: string; status: string }>({ status: 'loading' });
  const [look, setLook] = useState(() => {
    const start = readLook(searchParams);
    // A stream cannot show a layer later.
    return isStream && start.layers.length === 0 ? { ...start, layers: DEFAULT_LOOK.layers } : start;
  });
  const previousMap = useRef<{
    map: MapLibreMap; source: MapSource; bounds?: string; base?: Archive; ground?: Archive; retry: number;
  } | null>(null);
  const [markers, setMarkers] = useState<readonly MapMarker[]>([]);
  const [selected, setSelected] = useState<RowMask | null>(null);
  const [selectedCount, setSelectedCount] = useState(0);
  const [countedFlights, setCountedFlights] = useState<{ readonly count: number; readonly found: Uint8Array; readonly rows: RowMask } | null>(null);
  const [isZoomed, setIsZoomed] = useState(false);
  const [loaded, setLoaded] = useState(0);
  const [streaming, setStreaming] = useState<StreamingViewportController<unknown> | null>(null);
  const [lastFrame] = useState(createLastFrame);
  const [isMapMissing, setIsMapMissing] = useState(false);
  const [retry, setRetry] = useState(0);
  /** How many rows the visitor copied. */
  const [copied, setCopied] = useState<number | 'failed' | null>(null);

  // Streams and compact columns have no raised heights.
  const heights = (isStream || isLarge) && look.heights === 'raised' ? 'real' : look.heights;
  const { gestures, source } = look;
  const online = source === 'online';
  const archives = source === 'zurich' ? EXAMPLES : files;
  const aerial = !!archives.aerial && (!archives.map || look.basemap === 'satellite');
  const base = online ? undefined : aerial ? archives.aerial : archives.map;
  const overlap = base && archives.terrain ? intersect(base.bounds, archives.terrain.bounds) : null;
  const ground = !online && overlap && look.terrain && !isStream ? archives.terrain : undefined;
  const area = base && ground && overlap ? { ...base, bounds: overlap, minZoom: Math.max(base.minZoom, ground.minZoom) } : base;
  const projection = online ? look.projection : 'mercator';
  const basemap = online ? look.basemap : aerial ? 'satellite' : 'versatiles';
  const terrain = online ? look.terrain : !!ground;
  const layers = isLarge ? LARGE_LAYERS : look.layers;
  const hasBasemap = basemap !== 'none';
  const canShowTerrain = hasBasemap && !isStream && (online || !!overlap);
  // Pictures from above are dark in both themes.
  const mapMode = basemap === 'satellite' ? 'dark' : themeMode;
  const spec = useMemo(() => createSpec({ basemap, heights, layers }, mapMode, isLarge), [basemap, heights, isLarge, layers, mapMode]);
  const theme = useMemo(() => getMapTheme(mapMode), [mapMode]);
  /** What the next plot starts with, for example after a change of the renderer. */
  const latest = useRef({ area, look, markers, projection, selected, spec, theme, themeMode });
  useEffect(() => { latest.current = { area, look, markers, projection, selected, spec, theme, themeMode }; });

  useEffect(() => {
    if (hasBasemap) prepareBasemapMap();
  }, [hasBasemap]);

  useEffect(() => {
    if (isStream) return;
    const loading = new AbortController();
    const { signal } = loading;
    const load = async () => {
      if (isLarge) return { columns: await loadLargeRows(rows, LARGE_ROW_BYTES, () => loadCompactFlightColumns(rows, signal, setShare)) };
      const [columns, fields] = await Promise.all([loadFlightColumns(rows, signal), loadDemoClientFields(rows, signal)]);
      return { columns, fields };
    };
    load().then((next) => { if (!signal.aborted) setData(next); }, (error: unknown) => {
      if (!signal.aborted) setState({ message: error instanceof Error ? error.message : String(error), status: 'error' });
    });
    return () => loading.abort();
  }, [isLarge, isStream, rows]);

  const clientView = useMemo(() => (data === null ? undefined : {
    view: createMapClientDataView({ ...data, datasetKey: 'map-demo', ...(isLarge && { state: { styles: ALTITUDE_STYLES } }) }),
  }), [data, isLarge]);
  useDisposeClientView(clientView?.view);
  const styles = useClientViewState(clientView?.view)?.styles ?? [];
  /** A rule of the visitor colors the marks by something else. */
  const hasOwnColors = styles.some(({ channels, enabled, id }) => enabled !== false && channels.color !== undefined && !ALTITUDE_STYLES.some((style) => style.id === id));

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || (!isStream && clientView === undefined)) return;
    const creation = new AbortController();
    const { signal } = creation;
    let plot: MapPlotInstance | null = null;
    let map: MapLibreMap | null = null;
    let urlTimer = 0;
    setIsMapMissing(false);

    async function createPlot(): Promise<MapPlotInstance> {
      const { area: startArea, look: startLook, markers: startMarkers, projection: startProjection, selected: startRows, spec: startSpec, theme: startTheme, themeMode: startMode } = latest.current;
      const home = getHome(host!, startProjection, startArea);
      const viewport = (startLook.source === 'local' ? localView.current : readView(new URLSearchParams(window.location.search))) ?? home;
      if (hasBasemap) {
        const created = await createBasemapMap(host!, { name: 'none', projection: startProjection, terrain: false, themeMode: startMode }, viewport, signal);
        map = created;
        // Load the online style alongside the plot, unless the visitor has
        // already switched away while MapLibre was loading.
        if (startLook.source === 'online' && latest.current.look.source === 'online') {
          showStyle(map, { name: startLook.basemap, projection: startProjection, terrain: startLook.terrain, themeMode: startMode });
        }
        // Without tiles the data still shows.
        map.on('error', ({ error }) => {
          // Sharp pictures do not exist everywhere, and the map then shows the ones above them.
          if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
          if (latest.current.look.source !== 'online' || (error as Error & { status?: number }).status !== 404) setIsMapMissing(true);
        });
        // A working basemap must not mask a failed elevation archive.
        map.on('sourcedata', ({ tile }) => {
          if (latest.current.look.source === 'online' && tile?.hasData()) setIsMapMissing(false);
        });
      }
      const options = {
        ...(map !== null && { basemap: createMapLibreBasemap(map) }),
        markers: startMarkers,
        opacityScale: startLook.opacity,
        projection: startProjection,
        renderer,
        selectedSourceIndices: listRows(startRows),
        signal,
        sizeScale: startLook.size,
        theme: startTheme,
        viewport,
      };
      if (!isStream) return createMapPlot(host!, { ...options, clientView, columns: columns!, spec: startSpec });
      return createMapStreamingPlot(host!, {
        ...options,
        dataSource: { batches: createFlightBatches(rows, signal), expectedCount: rows, spec: startSpec },
        onStreamProgress: ({ loadedCount }) => { if (!signal.aborted) setLoaded(loadedCount); },
        // The world does not grow.
        viewportPolicy: 'preserve',
      });
    }

    createPlot().then((created) => {
      if (signal.aborted) {
        created.dispose();
        return;
      }
      plot = created;
      const home = getHome(host, latest.current.projection, latest.current.area);
      const isHome = (latest.current.look.source === 'local' ? localView.current : readView(new URLSearchParams(window.location.search))) === null;
      zoomRef.current = track(created, home, isHome ? home : created.commands.getStateSnapshot().viewport, setIsZoomed);
      created.on('viewportchange', (event) => {
        zoomRef.current?.change(event, event.viewport);
        if (event.phase !== 'commit') return;
        window.clearTimeout(urlTimer);
        const origin = latest.current.look.source;
        const view = zoomRef.current?.get() === undefined ? null : event.viewport;
        if (origin === 'local') localView.current = view;
        else urlTimer = window.setTimeout(() => { if (latest.current.look.source === origin) writeView(view); }, URL_DELAY_MS);
      });
      created.on('viewportundorequest', () => zoomRef.current?.undo());
      created.on('selectionchange', (event) => {
        setSelectedCount(event.selectedCount);
        if (!isLarge) setSelected(getSelectedRowMask(event, getLoadedColumns(created, columns ?? undefined)!.x.length));
      });
      created.on('sizeadjustrequest', ({ delta, sizeScale }) => {
        setLook((current) => ({ ...current, size: stepMapSizeScale(sizeScale, delta) }));
      });
      created.on('markerchange', ({ marker, phase }) => {
        if (phase === 'commit') setMarkers((current) => current.map((item) => (item.id === marker.id ? marker : item)));
      });
      created.on('renderstatechange', ({ message, state: status }) => setState({ message, status }));
      created.on('metrics', (event) => {
        noteDrawing(event);
        if (event.phase === 'render') lastFrame.set(event);
      });
      setMounted({ map, plot: created, renderer: created.renderer });
      setGpu(created.getDiagnostics());
      setStreaming(getStreamingViewport(created));
      const { renderState, renderStateMessage } = created.commands.getRenderSnapshot();
      setState({ message: renderStateMessage, status: renderState });
    }, (error: unknown) => {
      if (signal.aborted) return;
      setState({ message: error instanceof Error ? error.message : String(error), status: 'error' });
    });
    return () => {
      creation.abort();
      window.clearTimeout(urlTimer);
      zoomRef.current = null;
      previousMap.current = null;
      plot?.dispose();
      map?.remove();
      setMounted(null);
      setGpu(null);
      setStreaming(null);
      setLoaded(0);
      setState({ status: 'loading' });
    };
  }, [clientView, columns, hasBasemap, isLarge, isStream, lastFrame, localView, renderer, rows]);

  const plot = mounted?.plot ?? null;
  // A stream keeps the spec it starts with.
  useEffect(() => { if (!isStream) plot?.update({ spec }); }, [isStream, plot, spec]);
  useEffect(() => { plot?.update({ theme }); }, [plot, theme]);
  useEffect(() => { plot?.update({ markers: markers.map((marker) => ({ ...marker, label: formatPlace(marker, t) })) }); }, [markers, plot, t]);
  useEffect(() => { mounted?.map?.getCanvas().setAttribute('aria-label', t('Map')); }, [mounted, t]);
  useEffect(() => {
    const overlays = plot?.use(createDefaultMapOverlays({
      formatMeasurement: ({ bearingDegrees, distanceMeters }) => {
        const [value, unit] = distanceMeters < 1000 ? [distanceMeters, 'm'] : [distanceMeters / 1000, 'km'];
        return `${t.number(value, { maximumFractionDigits: value < 10 ? 2 : value < 100 ? 1 : 0 })} ${unit} · ${Math.round(bearingDegrees) % 360}°`;
      },
    }));
    return () => overlays?.dispose();
  }, [plot, t]);
  // Load on demand, then swap protocols synchronously. A gap between
  // releasing a style and attaching its replacement loses tiles mid-tilt.
  useEffect(() => {
    if (!base || archiveStyle) return;
    let active = true;
    void import('./map/archiveStyle.ts').then(
      (module) => { if (active) setArchiveStyle(module); },
      () => { if (active) setIsMapMissing(true); },
    );
    return () => { active = false; };
  }, [archiveStyle, base, retry]);
  useEffect(() => {
    if (mounted === null) return;
    const { map, plot } = mounted;
    if (map === null) {
      mounted.plot.update({ projection });
      return;
    }
    const region = latest.current.area;
    const previous = previousMap.current;
    // Imagery can have less detail than the basemap for the same area.
    // Keep the current view and clamp the zoom to the new limit.
    const bounds = region && [...region.bounds, region.minZoom].join();
    const switched = previous?.map === map && (previous.source !== source || previous.bounds !== bounds);
    previousMap.current = { map, source, bounds, base: archiveStyle ? base : undefined, ground, retry };
    const resetBounds = switched || (!online && previous?.map !== map);
    if (resetBounds) {
      showStyle(map, { name: 'none', projection, terrain: false, themeMode });
      map.setMaxBounds(null);
      map.setMinZoom(null);
      map.setMaxZoom(null);
      // A distant horizon would show a large empty area past the edge of a regional file.
      map.setMaxPitch(region ? 55 : 85);
      if (region && !coversWorld(region)) {
        map.setMaxBounds(region.bounds);
        map.setMinZoom(region.minZoom);
      }
    }
    if (region && (resetBounds || previous?.base?.maxZoom !== region.maxZoom)) {
      map.setMaxZoom(Math.min(22, Math.max(region.minZoom, region.maxZoom + 3)));
    }
    if (switched) {
      const home = getHome(plot.hostElement, projection, region);
      zoomRef.current = track(plot, home, home, setIsZoomed);
      plot.commands.setViewport(home, 'programmatic');
    }
    if (switched || !online) setIsMapMissing(false);
    if (online) {
      showStyle(map, { name: basemap, projection, terrain, themeMode });
      return;
    }
    if (!base || !archiveStyle) return;
    // Keep tiles when toggling terrain or the theme. Replacing a source
    // under an active DEM needs a new style to rebind the terrain and its credit.
    const diff = !switched && previous?.base === base && previous.retry === retry
      && (!ground || !previous.ground || previous.ground === ground) && map.isStyleLoaded() === true;
    try {
      const release = archiveStyle.showArchive(map, base, ground, themeMode, t, diff);
      // Constrain an initial tilt from the URL without interrupting later flights.
      if ((!previous?.base || previous.map !== map) && (map.getPitch() || map.getBearing())) map.jumpTo({});
      return release;
    } catch { setIsMapMissing(true); }
  }, [archiveStyle, base, basemap, ground, mounted, online, projection, retry, source, t, terrain, themeMode]);
  // An elevation file can narrow the available region. Tilt only after
  // MapLibre and the plot have moved to that region.
  const tiltOnTerrain = useRef(false);
  useEffect(() => {
    if (terrain && plot && tiltOnTerrain.current) {
      tiltOnTerrain.current = false;
      tiltMap(plot);
    }
  }, [terrain, plot]);
  useEffect(() => {
    const binding = plot?.use(createDefaultMapBindings({ asyncSelection: true, preset: gestures, suppressContextMenu: true }));
    return () => binding?.dispose();
  }, [gestures, plot]);
  useEffect(() => { plot?.update({ opacityScale: look.opacity, sizeScale: look.size }); }, [look.opacity, look.size, plot]);
  useEffect(() => {
    // Browsers limit how often the address may change, and a slider moves in many steps.
    const timer = window.setTimeout(() => writeLook(look), URL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [look]);

  const changeLook = (change: Partial<MapLook>) => {
    // Keep edits made after the 3D flight when leaving its map.
    if (change.heights) delete beforeApproach.current.heights;
    if (change.layers) delete beforeApproach.current.layers;
    setLook((current) => ({ ...current, ...change }));
  };
  const changeSource = (next: MapSource) => {
    // Streaming keeps the layers and heights with which it started.
    const nextLook: MapLook = {
      ...look, ...(!isStream && beforeApproach.current), basemap: 'versatiles', projection: 'mercator', source: next, terrain: false,
    };
    if (!isStream) beforeApproach.current = {};
    localView.current = null;
    writeView(null);
    writeLook(nextLook);
    setLook(nextLook);
  };
  const changeTerrain = (enabled: boolean, tilt: boolean) => {
    tiltOnTerrain.current = enabled && tilt;
    // Data on the ground would be below the mountains.
    changeLook({ terrain: enabled, ...(enabled && { heights: 'real' }) });
  };
  const retryArchives = () => {
    archiveStyle?.resetRemoteIndexes(base, ground);
    setRetry((count) => count + 1);
  };
  const changeProjection = (next: MapProjection) => {
    changeLook({ projection: next });
    if (plot === null) return;
    // The world has another size on a globe, so undo starts over.
    const isHome = zoomRef.current?.get() === undefined;
    const home = getHome(plot.hostElement, next);
    zoomRef.current = track(plot, home, isHome ? home : plot.commands.getStateSnapshot().viewport, setIsZoomed);
    if (isHome) plot.commands.setViewport(home, 'programmatic');
  };
  const showApproach = () => {
    if (projection !== 'mercator') changeProjection('mercator');
    beforeApproach.current.heights ??= look.heights;
    beforeApproach.current.layers ??= look.layers;
    setLook({ ...look, basemap: 'satellite', heights: 'real', layers: ['paths', 'positions'], projection: 'mercator', terrain: true });
    // Without a basemap, the next plot starts there.
    if (!hasBasemap) writeView(APPROACH_VIEW);
    // Like a step of the visitor, so that undo goes back to it.
    const view = !online && plot ? zurichApproach(plot.hostElement) : APPROACH_VIEW;
    plot?.commands.setViewport(view, 'rectangle-zoom', 'commit', { durationMs: FLIGHT_MS });
  };
  const showAll = () => {
    zoomRef.current?.reset();
    writeView(null);
  };
  const clearSelection = () => {
    plot?.commands.clearSelection();
    setSelected(null);
    setSelectedCount(0);
    setCopied(null);
  };
  const getColumns = useCallback(() => getLoadedColumns(plot, columns ?? undefined), [columns, plot]);
  useEffect(() => {
    const series = getColumns()?.series;
    if (selected === null || series === undefined) return;
    let isCurrent = true;
    const found = new Uint8Array(flights.length);
    let count = 0;
    void goThroughRows(selected.length * 32, () => isCurrent, (start, end) => {
      for (let index = start / 32; index < end / 32; index += 1) {
        for (let word = selected[index]!; word !== 0; word &= word - 1) {
          const flight = series[index * 32 + 31 - Math.clz32(word & -word)]!;
          if (found[flight] !== 0) continue;
          found[flight] = 1;
          count += 1;
        }
      }
    }).then((isDone) => { if (isDone) setCountedFlights({ count, found, rows: selected }); });
    return () => { isCurrent = false; };
  }, [flights, getColumns, selected]);
  const selectedFlights = countedFlights?.rows === selected ? countedFlights : null;
  const selectWholeFlights = async () => {
    const series = getColumns()?.series;
    if (plot === null || series === undefined || selectedFlights === null) return;
    const { found, rows: before } = selectedFlights;
    const next = new Uint32Array(Math.ceil(series.length / 32));
    const isDone = await goThroughRows(series.length, () => latest.current.selected === before, (start, end) => {
      for (let row = start; row < end; row += 1) next[row >>> 5]! |= found[series[row]!]! << (row & 31);
    });
    if (!isDone) return;
    plot.update(selectRowMask(next, series.length));
    setSelected(next);
    setSelectedCount(countRowMask(next));
  };
  const copyRows = async () => {
    const source = getColumns();
    if (source === undefined || selected === null) return;
    const text = createCsv(source, getFirstRows(selected, MAX_EXPORT_ROWS), (flight) => flights[flight]?.name ?? '');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(selectedCount);
    } catch {
      setCopied('failed');
    }
  };
  const addMarker = () => {
    if (plot === null) return;
    const { center } = plot.commands.getStateSnapshot().viewport;
    setMarkers((current) => [...current, { draggable: true, id: `pin-${Date.now()}`, ...center }]);
  };

  const rowCount = isStream ? loaded : columns?.x.length ?? 0;
  // A stream keeps its layers and heights.
  const isDefaultLook = ([...(isStream ? [] : ['heights', 'layers'] as const), 'opacity', 'size'] as const).every((key) => String(look[key]) === String(DEFAULT_LOOK[key]));

  return (
    <main className="prototype-shell">
      <DemoTopBar
        gpu={gpu}
        overviewTo={createThemeAwareTo('/', searchParams, themePreference)}
        renderer={mounted?.renderer ?? null}
        rows={rowCount || null}
        title="m-map"
        variant={isStream ? t('Streaming') : t('One table')}
      />
      <section className="workspace">
        <div className="workspace-grid histogram-fast-workspace-grid">
          <section aria-label={t('Map panel')} className="parallel-main-panel">
            <div className="chart-region">
              <div className="histogram-fast-chart-shell map-chart-shell">
                <div
                  aria-label={t('Map of the flights of one day')}
                  className="histogram-fast-webgl-host"
                  data-record-count={rowCount}
                  data-render-state={state.status}
                  data-renderer={mounted === null ? undefined : `${mounted.renderer}-map`}
                  data-selected-count={selectedCount}
                  data-testid="map-route-host"
                  ref={hostRef}
                  role="application"
                  tabIndex={0}
                />
                {plot === null ? null : (
                  <MapOverlays
                    flights={flights} getColumns={getColumns} gestures={gestures} hasAltitudes={!hasOwnColors && (layers.includes('paths') || layers.includes('positions'))}
                    onGestures={(next: MapGesturePreset) => changeLook({ gestures: next })}
                    on3D={canShowTerrain ? () => {
                      if (terrain) tiltMap(plot);
                      else changeTerrain(true, true);
                    } : undefined}
                    plot={plot}
                  />
                )}
                {state.status === 'loading' && state.message === undefined ? <div className="histogram-fast-render-status" role="status">{t('Loading {$count :number} rows', { count: rows })}{share === null ? null : ` · ${t.number(share, { maximumFractionDigits: 0, style: 'percent' })}`}</div> : null}
                {source === 'local' && !base && state.status === 'ready' ? (
                  <div className="histogram-fast-render-status" role="status">{t('Open a basemap or aerial image from a file or URL.')}</div>
                ) : null}
                {online && isMapMissing && state.status !== 'error' ? <div className="histogram-fast-render-status" role="status">{t('The map did not load. The data shows without it.')}</div> : null}
                {state.status === 'error' ? <div className="histogram-fast-render-error" role="alert">{state.message === undefined ? t('The map could not start.') : t.known(state.message)}</div> : null}
              </div>
            </div>
          </section>
          <aside className="control-panel">
            <section className="control-section">
              <h2>{t('Map source')}</h2>
              <Choice
                className="auto-cols-auto *:px-0.5 *:text-xs"
                label={t('Map source')} onChange={(value) => changeSource(value as MapSource)}
                options={[['online', t('Map service')], ['zurich', t('Demo files')], ['local', t('Your sources')]]}
                testId="map-source" value={source}
              />
              {online ? (
                <>
                  <p className="compact-note">{t('World maps from external providers.')}</p>
                  <Choice
                    label={t('Basemap')}
                    onChange={(value) => changeLook({ basemap: value as MapLook['basemap'] })}
                    options={[['versatiles', 'VersaTiles'], ['satellite', t('Satellite')], ['openfreemap', 'OpenFreeMap'], ['none', t('None')]]}
                    rows={2} testId="map-basemap" value={basemap}
                  />
                  <Choice
                    label={t('Projection')} onChange={(value) => changeProjection(value as MapProjection)}
                    options={[['mercator', t('Flat')], ['globe', t('Globe')]]}
                    testId="map-projection" value={projection}
                  />
                </>
              ) : (
                <ArchiveControls
                  aerial={aerial} files={archives} local={source === 'local'}
                  onAerial={(value) => changeLook({ basemap: value ? 'satellite' : 'versatiles' })}
                  onFile={(kind, value) => {
                    onFile(kind, value);
                    if (kind === 'terrain' && !value) changeLook({ terrain: false });
                    if (kind !== 'terrain') changeLook({ basemap: kind === 'aerial' && value ? 'satellite' : 'versatiles' });
                  }}
                />
              )}
              {!online && isMapMissing ? (
                <div className="grid gap-1.5" role="alert">
                  <p className="m-0 text-xs leading-snug text-red-700 dark:text-red-300">
                    {t('Some map data could not be read.')}
                    {base?.custom?.url || ground?.custom?.url ? ` ${t('If the archive has changed, open its URL again.')}` : null}
                  </p>
                  <button className="secondary-link" onClick={retryArchives} type="button">{t('Try again')}</button>
                </div>
              ) : null}
              {online || archives.terrain ? (
                <label className="flex items-center gap-2 text-[0.8125rem] text-foreground has-disabled:text-muted-foreground pointer-coarse:min-h-10">
                  <input
                    checked={terrain && hasBasemap} disabled={!canShowTerrain} type="checkbox"
                    onChange={({ target }) => changeTerrain(target.checked, basemap === 'satellite' && !plot?.commands.getStateSnapshot().viewport.pitch)}
                  />
                  <span className="grid gap-0.5">
                    <span className="font-medium">{t('Terrain')}</span>
                    <span className="text-xs text-muted-foreground">
                      {t(basemap === 'satellite' ? 'Fit imagery to the terrain in 3D' : 'Elevation colors and shaded relief')}
                    </span>
                  </span>
                </label>
              ) : null}
              {base && archives.terrain && !overlap ? (
                <p className="m-0 text-xs leading-snug text-red-700 dark:text-red-300" role="alert">{t('The map and elevation files cover different areas.')}</p>
              ) : null}
              {online || base ? (
                <div className="route-viewport-controls">
                  {online || (base?.sample && archives.aerial?.sample && archives.terrain?.sample) ? (
                    <button className="secondary-link route-reset-button" data-testid="map-approach" disabled={plot === null || isStream} onClick={showApproach} type="button">
                      {t('Show the approach to Zurich in 3D')}
                    </button>
                  ) : null}
                  <button className="secondary-link route-reset-button" data-testid="map-reset-viewport" disabled={plot === null || !isZoomed} onClick={showAll} type="button">
                    {online ? t('Show the world') : t('Reset map view')}
                  </button>
                </div>
              ) : null}
              {source === 'zurich' ? <><Downloads /><ExampleSources /></> : null}
            </section>
            <section className="control-section">
              <h2>{t('Dataset')}</h2>
              <Choice
                label={t('Dataset')}
                onChange={(value) => openRequest((params) => {
                  if (value === 'stream') params.set('webgpuData', 'stream-local');
                  else params.delete('webgpuData');
                })}
                options={[['table', t('One day of flights')], ['stream', t('Streaming')]]}
                testId="map-dataset"
                value={isStream ? 'stream' : 'table'}
              />
              <Choice
                label={t('Rows')}
                onChange={(value) => openRequest((params) => params.set(ROWS_PARAM, value))}
                options={withSize([...getDemoSizes(), ...largeSizes], rows).map((count) => [String(count), t.compact(count)])}
                testId="map-rows"
                value={String(rows)}
              />
              <dl className="metrics-grid">
                <div><dt>{t('Rows')}</dt><dd data-testid="map-row-count">{rowCount === 0 ? t('loading') : t.number(rowCount)}</dd></div>
                <div><dt>{t('Flights')}</dt><dd>{t.number(flights.length)}</dd></div>
              </dl>
              <p className="compact-note">{t('Made-up flights between real airports, one position about every half minute or more often.')}{isLarge ? ` ${t('Compact columns: place, height and flight in twelve bytes.')}` : null}</p>
            </section>
            {clientView === undefined ? null : <FormulaPanel chart="map" rows={rows} view={clientView.view} />}
            {clientView === undefined || !isLarge ? null : <LargeFilters chart="map" view={clientView.view} />}
            <section className="control-section">
              <h2>{t('Display')}</h2>
              <fieldset className="m-0 grid grid-cols-2 gap-x-3 gap-y-1.5 border-0 p-0 text-[0.8125rem] text-muted-foreground">
                <legend className="sr-only">{t('Layers')}</legend>
                {MAP_LAYERS.map(([name, label]) => (
                  <label className="flex items-center gap-2 pointer-coarse:min-h-9" key={name}>
                    <input
                      checked={layers.includes(name)} disabled={isStream || isLarge} type="checkbox"
                      onChange={({ target }) => changeLook({ layers: MAP_LAYERS.map(([key]) => key).filter((key) => (key === name ? target.checked : layers.includes(key))) })}
                    />
                    {t(label)}
                  </label>
                ))}
              </fieldset>
              {layers.includes('headings') ? <p className="compact-note">{t('Headings are lines of 3 km. Zoom in to see their direction.')}</p> : null}
              {isStream ? <p className="compact-note">{t('A stream keeps the layers and heights that it starts with.')}</p> : (
                <div className="grid gap-1 text-[0.8125rem] text-muted-foreground">
                  {t('Altitude')}
                  <Choice
                    label={t('Altitude')}
                    onChange={(value) => changeLook({ heights: value as MapHeights })}
                    options={[['ground', t('Ground')], ['real', t('Real')], ...(isLarge ? [] : [['raised', t('{$count} times', { count: String(RAISED_FACTOR) })] as const])]}
                    testId="map-heights"
                    value={heights}
                  />
                </div>
              )}
              <Slider
                format={(size) => t.number(size, { style: 'percent' })}
                label={t('Size of points and lines')} max={8} min={0.25} onChange={(size) => changeLook({ size })} step={0.25} value={look.size}
              />
              <Slider
                format={(opacity) => t.number(opacity, { style: 'percent' })}
                label={t('Opacity')} max={1} min={0.05} onChange={(opacity) => changeLook({ opacity })} step={0.05} value={look.opacity}
              />
              <button
                className="secondary-link" disabled={isDefaultLook} type="button"
                onClick={() => changeLook({ ...(!isStream && { heights: DEFAULT_LOOK.heights, layers: DEFAULT_LOOK.layers }), opacity: 1, size: 1 })}
              >
                {t('Reset display')}
              </button>
            </section>
            <StreamingViewportControls controller={streaming} />
            <InteractionCheatSheet groups={translateAll(SHORTCUT_GROUPS[gestures], t)} tryItems={getTryItems(gestures, t, online)} />
            <section className="control-section">
              <h2>{t('Current selection')}</h2>
              <dl className="selection-grid">
                <div><dt>{t('Selected rows')}</dt><dd data-testid="map-selected-count">{selectedCount === 0 ? t('none') : t.number(selectedCount)}</dd></div>
                {isLarge ? null : <div><dt>{t('Flights')}</dt><dd data-testid="map-selected-flights">{selectedCount === 0 ? t('none') : selectedFlights === null ? '…' : t.number(selectedFlights.count)}</dd></div>}
              </dl>
              {isLarge ? null : (
                <>
                  <button className="secondary-link" disabled={selectedCount === 0 || selectedFlights === null} onClick={() => void selectWholeFlights()} type="button">{t('Select the whole flights')}</button>
                  <button className="secondary-link" disabled={selectedCount === 0} onClick={() => void copyRows()} type="button">{t('Copy selected rows')}</button>
                </>
              )}
              <button className="secondary-link" disabled={selectedCount === 0} onClick={clearSelection} type="button">{t('Clear selection')}</button>
              <p className="histogram-fast-export-status" role="status">
                {copied === null ? '' : copied === 'failed' ? t('The browser did not allow copying.')
                  : copied > MAX_EXPORT_ROWS ? t('Copied the first {$count :number} rows as CSV.', { count: MAX_EXPORT_ROWS })
                    : t('Copied {$count :number} rows as CSV.', { count: copied })}
              </p>
            </section>
            <section className="control-section">
              <h2>{t('Pins')}</h2>
              <p className="compact-note">{t('Mark places of your own and drag them where they belong.')}</p>
              <button className="secondary-link" disabled={plot === null} onClick={addMarker} type="button">{t('Add a pin')}</button>
              <button className="secondary-link" disabled={markers.length === 0} onClick={() => setMarkers([])} type="button">{t('Remove all pins')}</button>
            </section>
            {clientView === undefined || isLarge ? null : (
              <ClientViewControls
                chart="map"
                onApplied={(action) => { if (action === 'reset' || action === 'selection' || action === 'import') clearSelection(); }}
                selectedCount={selectedCount}
                selection={selected}
                view={clientView.view}
              />
            )}
            <section className="control-section">
              <details className="control-disclosure route-advanced-diagnostics">
                <summary><h2>{t('Advanced diagnostics')}</h2></summary>
                <div className="control-disclosure-body">
                  <dl className="diagnostic-list">
                    <div><dt>{t('Renderer')}</dt><dd>{mounted?.renderer ?? t('pending')}</dd></div>
                    <div><dt>{t('GPU')}</dt><dd>{describeGpu(gpu, t)}</dd></div>
                    <div><dt>{t('State')}</dt><dd>{t.known(state.status)}</dd></div>
                    <LastFrameNumbers frame={lastFrame} />
                  </dl>
                </div>
              </details>
            </section>
          </aside>
        </div>
      </section>
    </main>
  );
}

const getTryItems = (gestures: MapGesturePreset, t: MapTexts, online: boolean) => [
  ...(online ? [
    {
      detail: t('Three flights circle near Frankfurt before they land. Zoom in there until you see the loops.'),
      label: t('Find a loop'),
    },
    {
      detail: t('One flight from Frankfurt to New York turns around over the ocean. Select its path, then select the whole flight.'),
      label: t('Follow a flight'),
    },
  ] : []),
  { detail: gestures === 'charts' ? t('Hold Shift and move the mouse over a path.') : t('Move the mouse over a path.'), label: t('Read the values') },
  ...(online ? [{ detail: t('Switch to the globe, or tilt the map with real heights to see how flights line up to land.'), label: t('Leave the plane') }] : []),
  {
    detail: gestures === 'charts'
      ? t('Drag one finger to zoom into an area, or use two to zoom, move and turn. Tap for the values. Hold and drag to select. Double tap to undo a zoom.')
      : t('Drag one finger to move the map, or use two to zoom and turn. Tap for the values. Hold and drag to select. Double tap to zoom in.'),
    label: t('Touch'),
  },
];

/** Also the ones that a stream has loaded so far. */
function getLoadedColumns(plot: MapPlotInstance | null, columns: MapColumns | undefined): MapColumns | undefined {
  return columns ?? (plot !== null && 'streaming' in plot
    ? (plot as Awaited<ReturnType<typeof createMapStreamingPlot>>).streaming.getColumns() : undefined);
}

function createCsv({ ids, series, x, y }: MapColumns, rows: Uint32Array, getName: (series: number) => string): string {
  const keys = ['latitude', 'altitude', 'heading', 'speed'];
  const lines = Array.from(rows, (row) => [
    ids[row], getName(series?.[row] ?? 0), x[row], ...keys.map((key) => y[key]![row]), Math.round(FLIGHTS_START_MS + y.hour![row]! * 3_600_000),
  ].join(','));
  return [['id', 'flight', 'longitude', ...keys, 'time'].join(','), ...lines].join('\n');
}
