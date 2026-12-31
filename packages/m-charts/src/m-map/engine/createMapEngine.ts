import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { isVisibleLinkedRows } from '../../client-data-view/core/linkAdapter.js';
import { defineRows, getRows, getRowsCount, hasSameRows, listRows, RowList, type Rows } from '../../client-data-view/core/rowList.js';
import type { RowMask } from '../../client-data-view/core/rowMask.js';
import { continues } from '../../plot-engine/core/appendedRows.js';
import { releaseCanvasContext } from '../../plot-engine/core/canvasContext.js';
import {
  brushEventNameForPhase, createEmitter, createResizeLifecycle, DisposableStack, toDisposable, type Disposable,
} from '../../plot-engine/core/index.js';
import { runInSlices, runNow } from '../../plot-engine/core/rowWork.js';
import { boundColumns, resetColumnIndexes } from '../../xy-plot/core/columnCache.js';
import type { XyEncodedAxis } from '../../xy-plot/core/encodedAxis.js';
import { findVisibleRows, materializeXySelectedIdSample, mergeRows } from '../../xy-plot/core/selection.js';
import { normalizeHoverSourceIndex, resolveRowId } from '../../xy-plot/core/sourceSelection.js';
import type { XyColumns, XySelectionDimension, XySelectionKind } from '../../xy-plot/core/types.js';
import { normalizeWheelDeltaY, WHEEL_ZOOM_SENSITIVITY } from '../../xy-plot/core/zoom.js';
import { linkedSelections, ownSelections, selectionInputs } from '../../xy-plot/engine/selectionState.js';
import type { XyRenderState } from '../../xy-plot/engine/state.js';
import { equalMapCameras } from '../core/basemap.js';
import { MapCamera, resolveMapViewport, type MapCameraState } from '../core/camera.js';
import { describeMapRow, lookupMapRow, MAP_PLOT_ID } from '../core/lookup.js';
import { findMeasuredCopy, getMeasuredPath } from '../core/measuredPath.js';
import { measureBearing, measureDistance } from '../core/mercator.js';
import { findOutOfRangeRows } from '../core/outOfRange.js';
import type { MapRenderer, MapRendererOptions } from '../core/renderer.js';
import { getGroundOutline, selectMapRows, selectMapRowsAsync, type MapSelectionShape } from '../core/selection.js';
import { getMapLegend, resolveMapSpec, validateMapColumns } from '../core/spec.js';
import type {
  MapBounds, MapColumns, MapHoverEvent, MapMarker, MapMeasurementEvent, MapMetricsEvent, MapPosition, MapSelectionEvent, MapSelectionFilter,
  MapViewport, ResolvedMapViewport,
} from '../core/types.js';
import {
  calculateMapDomain, clampMapViewport, DEFAULT_MAX_ZOOM, DEFAULT_MIN_ZOOM, equalMapViewports, fitMapBounds, getLowestZoom, getVisibleMapBounds,
  interpolateMapViewport, isMapBounds, moveMapViewport, zoomMapToRectangle,
} from '../core/viewport.js';
import type { MapFitOptions, MapLassoSelectionRequest, MapPlotCommands, MapRectangleSelectionRequest } from './mapCommands.js';
import type {
  MapEngineEvents, MapLayoutChangeEvent, MapLayoutSnapshot, MapViewportChangePhase, MapViewportChangeReason,
} from './mapEvents.js';
import type { MapOverlayDescriptor, MapOverlayKind } from './mapOverlays.js';
import type { MapCursorState } from './mapState.js';
import type { MapBinding, MapEngineBackend, MapEngineOptions, MapPlotInstance, MapPlotUpdateOptions } from './types.js';

const NO_ROWS = new Uint32Array(0);
/** Selected ids that an event has. */
const SAMPLE_SIZE = 5;
const MAX_POINT_MARKERS = 100;
const MAX_ASYNC_SELECTION_ATTEMPTS = 3;
const MIN_RECTANGLE_CSS_PX = 4;
/** A basemap that is still loading, or in a hidden tab, may never report a frame. */
const BASEMAP_FRAME_TIMEOUT_MS = 250;
const BEARING_DEGREES_PER_PX = 0.5;
const PITCH_DEGREES_PER_PX = 0.4;
const OUT_OF_RANGE_INSET_CSS_PX = 26;
const MAX_OUT_OF_RANGE_ROWS = 250_000;
/** While the map moves, more rows would take too long for every frame. */
const MAX_PREVIEW_OUT_OF_RANGE_ROWS = 5_000;

interface MapInternals {
  append(options: { readonly columns: MapColumns; readonly startPoint: number }): void;
  /** The outline of a shape on the ground, with what a selection would report. */
  describe(shape: MapSelectionShape, tool: 'lasso' | 'rectangle'): MapSelectionFilter;
  finish(): void;
  /** Rows inside of a shape, also the ones that a client view hides. */
  select(shape: MapSelectionShape): RowMask;
}

const internals = new WeakMap<object, MapInternals>();

/** @internal */
export function getMapInternals(plot: object): MapInternals {
  const found = internals.get(plot);
  if (found === undefined) throw new Error('This plot is not a map.');
  return found;
}

/** @internal Shapes on the screen by their outline on the ground, for the same rows in a preview. */
export const screenShapes = new WeakMap<object, MapSelectionShape>();

/** Outline of a shape on the ground with its limits. */
function describeShape(shape: MapSelectionShape, camera: MapCamera): Pick<MapSelectionFilter, 'points'> & MapBounds {
  const points = getGroundOutline(shape, camera);
  const range = (values: readonly number[]) =>
    values.length === 0 ? { max: 0, min: 0 } : { max: Math.max(...values), min: Math.min(...values) };
  screenShapes.set(points, shape);
  return { points, x: range(points.map(({ x }) => x)), y: range(points.map(({ y }) => y)) };
}

export function createMapEngine(hostElement: HTMLElement, options: MapEngineOptions, backend: MapEngineBackend): MapPlotInstance {
  const emitter = createEmitter<MapEngineEvents>();
  const disposables = new DisposableStack();
  const bindingDisposables = new DisposableStack();
  const document = hostElement.ownerDocument ?? globalThis.document;
  if (!document) throw new Error('A map plot requires a DOM document.');
  validateMapColumns(options.columns, resolveMapSpec(options.spec));

  const { basemap } = options;
  let optionsState: Omit<MapEngineOptions, 'selectedSourceIndices'> = withoutSelection(options);
  let selection = getRows(options, 'selectedSourceIndices') ?? NO_ROWS;
  let disposed = false;
  let renderer: MapRenderer | null = null;
  let rendererGeneration = 0;
  let renderState: XyRenderState = 'idle';
  let renderStateMessage: string | undefined;
  let firstRenderReported = backend.asynchronousReady === true;
  let cursorState: MapCursorState = 'default';
  let overlays: readonly MapOverlayDescriptor[] = [];
  let activeHover: MapHoverEvent | null = null;
  let hoverSourceIndex = normalizeHoverSourceIndex(options.hoverSourceIndex, options.columns);
  let measurement: MapMeasurementEvent | null = null;
  /** The copy of the world with the end of the measured distance. 0 is the closest one to the center. */
  let measurementCopy = 0;
  let selectionFilters: readonly MapSelectionFilter[] = [];
  // Changes with every selection, so a slower asynchronous one can tell it is outdated.
  let selectionVersion = 0;
  let pointMarkers: readonly number[] = [];
  let markers: readonly MapMarker[] = options.markers ?? [];
  let draggedMarker: string | null = null;
  let size = readSize();
  let cameraState: MapCameraState = basemap?.getCamera() ?? { projection: options.projection, viewport: { center: { x: 0, y: 0 }, zoom: 0 } };
  let camera: MapCamera | null = null;
  // An area waits here until the host has a size.
  let pendingFit: { readonly bounds: MapBounds; readonly options?: MapFitOptions } | null = null;
  let isPreview = false;
  let stopAnimation: (() => void) | null = null;
  let basemapTimer: ReturnType<typeof setTimeout> | undefined;
  /** Where the overlays are. */
  let overlayCamera: MapCameraState | null = null;
  /** What the renderer knows, and what its last picture shows. */
  let sentCamera: MapCameraState | null = null;
  let drawnCamera: MapCameraState | null = null;
  let isSettingView = false;
  let selectedRows: { readonly columns: MapColumns; readonly rows: readonly number[]; readonly source: Rows } | null = null;

  const previousClassName = hostElement.className;
  const previousPosition = hostElement.style.position;
  hostElement.classList.add(...splitClassNames(options.hostClassName ?? backend.hostClassName));
  // Without a style the host already can have a position from a style sheet, like the container of a basemap.
  if (hostElement.style.position === '' && (document.defaultView?.getComputedStyle(hostElement).position ?? 'static') === 'static') {
    hostElement.style.position = 'relative';
  }
  const canvas = document.createElement('canvas');
  canvas.className = options.canvasClassName ?? backend.canvasClassName;
  canvas.setAttribute('aria-label', options.canvasLabel ?? backend.canvasLabel);
  canvas.dataset.renderer = backend.canvasRenderer;
  canvas.dataset.testid = 'map-plot-canvas';
  Object.assign(canvas.style, {
    // The default bindings take the pointer. Without them it belongs to the basemap.
    display: 'block', height: '100%', inset: '0', pointerEvents: 'none', position: 'absolute', width: '100%',
  });
  const overlayElement = document.createElement('div');
  overlayElement.className = options.overlayClassName ?? 'map-plot-overlay';
  overlayElement.dataset.testid = 'map-plot-overlay';
  Object.assign(overlayElement.style, { inset: '0', overflow: 'hidden', pointerEvents: 'none', position: 'absolute' });
  hostElement.append(canvas, overlayElement);
  disposables.defer(() => {
    stopAnimation?.();
    clearTimeout(basemapTimer);
    bindingDisposables.dispose();
    renderer?.dispose();
    renderer = null;
    releaseCanvasContext(canvas);
    canvas.remove();
    overlayElement.remove();
    hostElement.className = previousClassName;
    hostElement.style.position = previousPosition;
  });

  function readSize() {
    const rect = hostElement.getBoundingClientRect();
    return { height: rect.height, width: rect.width };
  }

  const hasSize = () => size.width > 0 && size.height > 0;
  const getCamera = (): MapCamera => camera ??= new MapCamera(cameraState, Math.max(1, size.width), Math.max(1, size.height));
  const getViewport = (): ResolvedMapViewport => getCamera().viewport;
  /** The camera of a view that the renderer may not have shown yet. */
  const createCamera = (viewport: MapViewport): MapCamera =>
    new MapCamera({ projection: cameraState.projection, viewport }, Math.max(1, size.width), Math.max(1, size.height));
  const minZoom = () => Math.max(optionsState.minZoom ?? DEFAULT_MIN_ZOOM, basemap?.minZoom ?? -Infinity);
  const maxZoom = () => Math.min(optionsState.maxZoom ?? Infinity, basemap?.maxZoom ?? (optionsState.maxZoom === undefined ? DEFAULT_MAX_ZOOM : Infinity));

  const getProjection = () => basemap === undefined ? optionsState.projection ?? 'mercator' : cameraState.projection ?? 'mercator';
  const clampView = (viewport: MapViewport) => clampMapViewport(viewport, minZoom(), maxZoom(), getProjection());

  function setCameraState(next: MapCameraState): void {
    cameraState = next;
    camera = null;
  }

  function sendCamera(options: { readonly isImmediate?: boolean; readonly isPreview: boolean }): void {
    sentCamera = cameraState;
    renderer?.setCamera(cameraState, options);
  }

  function emitRenderState(state: XyRenderState, message?: string): void {
    if (disposed || (renderState === state && renderStateMessage === message)) return;
    renderState = state;
    renderStateMessage = message;
    emitter.emit('renderstate', { message, state });
    emitter.emit('renderstatechange', { message, state });
  }

  function emitMetrics(metrics: MapMetricsEvent): void {
    if (disposed) return;
    optionsState.onMetrics?.(metrics);
    emitter.emit('metrics', metrics);
    if (metrics.phase === 'render' && !firstRenderReported) {
      firstRenderReported = true;
      emitRenderState('ready');
    }
  }

  function emitInteraction(operation: string, startedAt: number, detail: object = {}): void {
    emitMetrics({
      at: performance.now(), detail: JSON.stringify({ operation, ...detail }), durationMs: performance.now() - startedAt, phase: 'interaction',
    });
  }

  // View

  /** Shows a view without telling the application. */
  function applyView(requested: MapViewport, phase: MapViewportChangePhase): void {
    const next = clampView(requested);
    isPreview = phase === 'preview';
    if (basemap === undefined) {
      setCameraState({ projection: optionsState.projection, viewport: next });
      sendCamera({ isPreview });
      return;
    }
    const before = cameraState;
    isSettingView = true;
    try {
      basemap.setView(next);
    } finally {
      isSettingView = false;
    }
    setCameraState(basemap.getCamera());
    clearTimeout(basemapTimer);
    if (equalMapViewports(resolveMapViewport(before.viewport), getViewport())) {
      // The basemap has nothing to draw, but the end of a gesture shows more details.
      if (!isPreview) sendCamera({ isPreview });
    } else basemapTimer = setTimeout(() => sendCamera({ isPreview: false }), BASEMAP_FRAME_TIMEOUT_MS);
  }

  function emitViewport(reason: MapViewportChangeReason, phase: MapViewportChangePhase): void {
    const viewport = getViewport();
    optionsState.onViewportChange?.(viewport, reason, phase);
    emitter.emit('viewportchange', { phase, reason, viewport });
  }

  function changeView(viewport: MapViewport, reason: MapViewportChangeReason, phase: MapViewportChangePhase): ResolvedMapViewport {
    stopAnimation?.();
    pendingFit = null;
    applyView(viewport, phase);
    emitViewport(reason, phase);
    return getViewport();
  }

  function animateView(target: MapViewport, reason: MapViewportChangeReason, durationMs: number): ResolvedMapViewport {
    const to = clampView(target);
    const from = getViewport();
    const view = document.defaultView;
    if (!(durationMs > 0) || view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true || equalMapViewports(from, to)) {
      return changeView(to, reason, 'commit');
    }
    stopAnimation?.();
    pendingFit = null;
    const startedAt = performance.now();
    let frame = 0;
    const step = () => {
      const share = Math.min(1, (performance.now() - startedAt) / durationMs);
      if (share >= 1) {
        changeView(to, reason, 'commit');
        return;
      }
      frame = requestAnimationFrame(step);
      // Fast at first, so that the map reacts at once.
      applyView(interpolateMapViewport(from, to, 1 - (1 - share) ** 3), 'preview');
      emitViewport(reason, 'preview');
    };
    stopAnimation = () => {
      cancelAnimationFrame(frame);
      stopAnimation = null;
    };
    frame = requestAnimationFrame(step);
    return to;
  }

  const getFit = (bounds: MapBounds, fit: MapFitOptions = {}) =>
    fitMapBounds(bounds, size, { maxZoom: Math.min(maxZoom(), fit.maxZoom ?? 16), minZoom: minZoom(), padding: fit.padding, projection: cameraState.projection });

  /** A view for an area or view from the application. Null while the host has no size. */
  function resolveView(viewport: MapBounds | MapViewport): MapViewport | null {
    if (!isMapBounds(viewport)) return viewport;
    if (hasSize()) return getFit(viewport);
    pendingFit = { bounds: viewport };
    return null;
  }

  const getDataBounds = () => calculateMapDomain(optionsState.columns, optionsState.spec);

  // Renderer

  function getRendererOptions(): MapRendererOptions {
    const { columns, opacityScale, projection, sizeScale, spec, theme } = optionsState;
    return {
      camera: cameraState, canvas, columns, hoverSourceIndex, onMetrics: emitMetrics, onRender: handleRender, opacityScale, projection,
      selectedRows: selection, sizeScale, spec, theme,
    };
  }

  function handleRender(): void {
    if (disposed) return;
    drawnCamera = sentCamera;
    refreshOverlays();
    emitter.emit('viewportrender', { viewport: getViewport() });
  }

  function createRenderer(): void {
    if (disposed || renderer !== null) return;
    emitRenderState('rendering');
    firstRenderReported = backend.asynchronousReady === true;
    const generation = ++rendererGeneration;
    const ifCurrent = (run: () => void) => {
      if (!disposed && generation === rendererGeneration) run();
    };
    sentCamera = cameraState;
    drawnCamera = null;
    renderer = backend.createRenderer(getRendererOptions(), {
      onContextLost: (detail) => ifCurrent(() => {
        emitMetrics({ at: performance.now(), detail, phase: 'context-lost' });
        emitter.emit('contextlost', {});
        emitRenderState('rendering', backend.contextLostMessage ?? 'Renderer context lost; waiting for restore.');
      }),
      onContextRestored: (detail) => ifCurrent(() => {
        emitMetrics({ at: performance.now(), detail, phase: 'context-restored' });
        emitter.emit('contextrestored', {});
        emitRenderState('ready');
      }),
      onError: (error) => ifCurrent(() => handleSetupError(error)),
      onReady: () => ifCurrent(() => emitRenderState('ready')),
    });
    renderer.resize(size.width, size.height, globalThis.devicePixelRatio || 1);
    if (backend.asynchronousReady !== true) emitRenderState('ready');
  }

  function handleSetupError(error: unknown): void {
    emitRenderState('error', error instanceof Error ? error.message : 'Unknown map renderer error.');
  }

  if (backend.attachContextLifecycle !== undefined) {
    disposables.add(backend.attachContextLifecycle(canvas, {
      onLost(event) {
        if (disposed) return;
        emitMetrics({ at: performance.now(), phase: 'context-lost' });
        emitter.emit('contextlost', { originalEvent: event });
        emitRenderState('rendering', backend.contextLostMessage);
        rendererGeneration += 1;
        renderer?.dispose();
        renderer = null;
      },
      onRestored(event) {
        if (disposed) return;
        emitMetrics({ at: performance.now(), phase: 'context-restored' });
        emitter.emit('contextrestored', { originalEvent: event });
        try {
          createRenderer();
        } catch (error) {
          handleSetupError(error);
        }
      },
    }));
  }

  function resize(next: typeof size, devicePixelRatio: number): void {
    size = next;
    camera = null;
    // Everything on the map gets another place, although the view is the same.
    drawnCamera = null;
    overlayCamera = null;
    if (pendingFit !== null && hasSize()) {
      const { bounds, options: fit } = pendingFit;
      pendingFit = null;
      applyView(getFit(bounds, fit), 'commit');
      renderer?.resize(size.width, size.height, devicePixelRatio);
      emitViewport('fit', 'commit');
    } else renderer?.resize(size.width, size.height, devicePixelRatio);
    emitLayoutChange('resize');
  }

  // Layout

  function getLayout(): MapLayoutSnapshot {
    const { axisByColumn } = optionsState.columns as MapColumns & { axisByColumn?: Readonly<Record<string, XyEncodedAxis>> };
    return { axisByColumn, heightCssPx: size.height, spec: optionsState.spec, viewport: getViewport(), widthCssPx: size.width };
  }

  function emitLayoutChange(reason: MapLayoutChangeEvent['reason']): void {
    if (!disposed) emitter.emit('layoutchange', { layout: getLayout(), reason });
  }

  // Overlays

  function replaceOverlays(kinds: readonly MapOverlayKind[], next: readonly MapOverlayDescriptor[]): void {
    if (disposed) return;
    const others = overlays.filter(({ kind }) => !kinds.includes(kind));
    if (next.length === 0 && others.length === overlays.length) return;
    overlays = [...others, ...next];
    emitter.emit('overlaychange', { overlays, reason: next.length === 0 ? 'clear' : 'set' });
  }

  const toCss = ({ x, y }: { readonly x: number; readonly y: number }) => ({ xCssPx: x, yCssPx: y });

  /** Overlays at a position on the map move with it. */
  function refreshOverlays(isForced = false): void {
    if (!isForced && equalMapCameras(overlayCamera, cameraState)) return;
    // Marks of rows are where the renderer draws them, which can wait for a frame of the basemap.
    // A gesture shows fewer of them.
    overlayCamera = !isPreview && equalMapCameras(sentCamera, cameraState) ? cameraState : null;
    replaceOverlays(['marker', 'measurement-guide', 'out-of-range-markers', 'point-marker'], [
      ...getMeasurementOverlay(), ...getPointMarkerOverlays(), ...getOutOfRangeOverlay(), ...getMarkerOverlays(),
    ]);
  }

  function getMarkerOverlays(): MapOverlayDescriptor[] {
    return markers.flatMap((marker): MapOverlayDescriptor[] => {
      const place = getCamera().projectPosition(marker);
      return place.visible
        ? [{ dragging: marker.id === draggedMarker, id: `marker-${marker.id}`, kind: 'marker', marker, plotId: MAP_PLOT_ID, point: toCss(place) }]
        : [];
    });
  }

  function getPointMarkerOverlays(): MapOverlayDescriptor[] {
    const scene = renderer?.scene;
    if (scene === undefined) return [];
    const { columns } = optionsState;
    return pointMarkers.flatMap((sourceIndex): MapOverlayDescriptor[] => {
      const hover = describeMapRow(scene, columns, scene.findRow(sourceIndex));
      if (hover === null) return [];
      const { canvasPoint: { canvasX, canvasY }, point } = hover;
      // The back of a globe is not visible.
      if (!getCamera().projectPosition(point, point.altitude).visible || !(canvasX >= 0 && canvasX <= size.width && canvasY >= 0 && canvasY <= size.height)) return [];
      return [{
        id: `point-marker-${sourceIndex}`, kind: 'point-marker', label: resolveRowId(columns, sourceIndex) ?? String(sourceIndex),
        plotId: MAP_PLOT_ID, point: { xCssPx: canvasX, yCssPx: canvasY }, sourceIndex,
      }];
    });
  }

  function getOutOfRangeOverlay(): MapOverlayDescriptor[] {
    const scene = renderer?.scene;
    const { columns } = optionsState;
    const count = getRowsCount(selection);
    if (scene === undefined || count === 0 || !hasSize() || count > (isPreview ? MAX_PREVIEW_OUT_OF_RANGE_ROWS : MAX_OUT_OF_RANGE_ROWS)) return [];
    if (selectedRows?.columns !== columns || selectedRows.source !== selection) {
      selectedRows = {
        columns, rows: Array.from(listRows(selection), (id) => scene.findRow(id)).filter((row) => scene.isRowActive(row)), source: selection,
      };
    }
    const found = findOutOfRangeRows(scene, selectedRows.rows, OUT_OF_RANGE_INSET_CSS_PX, (row) => columns.sourceIndex?.[row] ?? row);
    return found.length === 0 ? [] : [{ id: 'out-of-range-markers', kind: 'out-of-range-markers', markers: found, plotId: MAP_PLOT_ID }];
  }

  function getMeasurementOverlay(): MapOverlayDescriptor[] {
    if (measurement === null) return [];
    const places = getMeasuredPath(getCamera(), measurement, measurementCopy);
    return [{
      current: toCss(places.at(-1)!), id: 'measurement-guide', kind: 'measurement-guide', measurement,
      path: places.filter(({ visible }) => visible).map(toCss), plotId: MAP_PLOT_ID, reference: toCss(places[0]!),
    }];
  }

  // Hover and selection

  function commitHover(hover: MapHoverEvent | null): void {
    if (disposed) return;
    const next = hover?.point.sourceIndex ?? null;
    const isChanged = hoverSourceIndex !== next || activeHover?.layerId !== hover?.layerId || activeHover?.source !== hover?.source ||
      activeHover?.stackCount !== hover?.stackCount || activeHover?.canvasPoint.canvasX !== hover?.canvasPoint.canvasX ||
      activeHover?.canvasPoint.canvasY !== hover?.canvasPoint.canvasY;
    activeHover = hover;
    if (hoverSourceIndex !== next) {
      hoverSourceIndex = next;
      renderer?.update({ hoverSourceIndex });
    }
    if (!isChanged) return;
    optionsState.onHoverChange?.(hover);
    emitter.emit('hoverchange', hover);
  }

  function toShape(request: MapLassoSelectionRequest | MapRectangleSelectionRequest): MapSelectionShape {
    if ('pixelPoints' in request) {
      return { kind: 'screen', points: request.pixelPoints.map(({ xCssPx: x, yCssPx: y }) => ({ x, y })) };
    }
    if ('rect' in request) {
      const { heightCssPx, widthCssPx, xCssPx: left, yCssPx: top } = request.rect;
      return { kind: 'screen', points: createCorners({ max: left + widthCssPx, min: left }, { max: top + heightCssPx, min: top }) };
    }
    if ('bounds' in request) return { kind: 'ground', points: createCorners(request.bounds.x, request.bounds.y) };
    return { kind: 'ground', points: request.points };
  }

  function createFilter(shape: MapSelectionShape, tool: 'lasso' | 'rectangle', camera = getCamera()): MapSelectionFilter {
    const { points, x, y } = describeShape(shape, camera);
    const { columns, spec } = optionsState;
    const axes = getLayout().axisByColumn;
    const layer = spec.layers.find(({ visible }) => visible !== false) ?? spec.layers[0]!;
    const xKey = layer.xKey ?? columns.xKey ?? 'x';
    const { yKey } = layer;
    const createDimension = (axis: 'x' | 'y', parameterKey: string, range: typeof x): XySelectionDimension => {
      const metadata = axes?.[parameterKey];
      return {
        axis, parameterKey, range, ...(metadata?.source && { source: metadata.source }), valueType: metadata?.kind ?? 'unknown',
      };
    };
    const source = axes?.[yKey]?.source;
    return {
      dimensions: [createDimension('x', xKey, x), createDimension('y', yKey, y)],
      parameterKey: yKey, plotId: MAP_PLOT_ID, points, ranges: { parameter: y, x, y }, shape: tool, ...(source && { source }), xKey, yKey,
    };
  }

  function selectShape(
    shape: MapSelectionShape, kind: XySelectionKind | undefined, tool: 'lasso' | 'rectangle', camera = renderer?.scene.camera,
  ): MapSelectionEvent | null {
    if (disposed || renderer === null) return null;
    const startedAt = performance.now();
    const { columns } = optionsState;
    const filter = createFilter(shape, tool, camera);
    const shapeRows = selectMapRows(renderer.scene, columns, shape, camera);
    return commitSelection({
      durationMs: performance.now() - startedAt, filter, kind: kind ?? 'replace', mode: 'source-indices',
      rows: runNow(findVisibleRows(shapeRows, columns as XyColumns)), shapeRows, tool,
    });
  }

  async function selectShapeAsync(
    request: (MapLassoSelectionRequest | MapRectangleSelectionRequest) & { signal?: AbortSignal }, tool: 'lasso' | 'rectangle',
  ): Promise<MapSelectionEvent | null> {
    const { signal } = request;
    if (disposed || renderer === null || signal?.aborted) return null;
    const version = ++selectionVersion;
    const isCurrent = () => !disposed && version === selectionVersion && signal?.aborted !== true;
    const startedAt = performance.now();
    const shape = toShape(request);
    // A shape on the screen belongs to the view of this moment.
    const { camera } = renderer.scene;
    // Data that changes meanwhile needs a new pass. The blocking command ends
    // the race when a stream is faster than that.
    for (let attempt = 0; attempt < MAX_ASYNC_SELECTION_ATTEMPTS; attempt += 1) {
      const { columns, spec } = optionsState;
      if (renderer === null) break;
      const rows = await selectMapRowsAsync(renderer.scene, columns, shape, isCurrent, camera);
      if (rows === null || !isCurrent()) return null;
      const current = optionsState.columns;
      // Only the columns of a client view keep their values. Applications can
      // refill the same arrays and pass them in a new object. Lines only
      // connect the rows of a series that a filter shows.
      if (optionsState.spec !== spec || (current !== columns && !(
        boundColumns.has(columns as XyColumns) && boundColumns.has(current as XyColumns) &&
        current.x === columns.x && Object.keys(columns.y).every((key) => current.y[key] === columns.y[key]) &&
        getValueRows(current, [current.x, ...Object.values(current.y)]) === getValueRows(columns, [columns.x, ...Object.values(columns.y)]) &&
        ((current.activeMask === columns.activeMask && current.series === columns.series) || spec.layers.every(({ type }) => type !== 'line'))
      ))) continue;
      const visibleRows = await runInSlices(findVisibleRows(rows, current as XyColumns), isCurrent);
      if (visibleRows === null || !isCurrent()) return null;
      if (optionsState.columns !== current || optionsState.spec !== spec) continue;
      return commitSelection({
        durationMs: performance.now() - startedAt, filter: createFilter(shape, tool, camera), kind: request.kind ?? 'replace', mode: 'asynchronous',
        rows: visibleRows, shapeRows: rows, tool,
      });
    }
    return selectShape(shape, request.kind, tool, camera);
  }

  function commitSelection({ durationMs, filter, kind, mode = 'programmatic', rows: own, shapeRows, tool }: {
    readonly durationMs: number;
    readonly filter?: MapSelectionFilter;
    readonly kind: XySelectionKind;
    readonly mode?: string;
    /** Without the selection that they are appended to. */
    readonly rows: Rows;
    /** The rows of this gesture, also the ones that a client view hides. */
    readonly shapeRows?: RowMask;
    readonly tool: MapSelectionEvent['tool'];
  }): MapSelectionEvent {
    selectionVersion += 1;
    const rows = kind === 'append' ? mergeRows(selection, own) : own;
    const selectedCount = getRowsCount(rows);
    const sampleIds = materializeXySelectedIdSample(
      optionsState.columns as XyColumns, rows instanceof RowList ? rows.getFirstRows(SAMPLE_SIZE) : rows, SAMPLE_SIZE,
    );
    selectionFilters = [...(kind === 'append' ? selectionFilters : []), ...(filter === undefined ? [] : [filter])];
    selection = rows;
    renderer?.update({ selectedRows: rows });
    refreshOverlays(true);
    const event: MapSelectionEvent = defineRows({
      durationMs, filters: selectionFilters, kind, plotId: MAP_PLOT_ID, sampleIds, selectedCount, tool, viewport: getViewport(),
    }, 'sourceIndices', rows);
    selectionInputs.set(event, defineRows({ continues: ownSelections.has(instance), rows: shapeRows }, 'sourceIndices', own));
    if (filter !== undefined) ownSelections.add(instance);
    optionsState.onSelectionChange?.(event);
    emitter.emit('selectionchange', event);
    emitMetrics({
      at: performance.now(), detail: JSON.stringify({ mode, operation: `${filter === undefined ? 'clear' : tool}-selection`, sampleIds, selectedCount }),
      durationMs, phase: 'selection', selectedPointCount: selectedCount,
    });
    return event;
  }

  const commands: MapPlotCommands = {
    centerRow({ durationMs = 0, sourceIndex }) {
      const scene = renderer?.scene;
      const row = scene === undefined ? null : describeMapRow(scene, optionsState.columns, scene.findRow(sourceIndex));
      if (disposed || row === null) return null;
      return animateView({ ...getViewport(), center: { x: row.point.x, y: row.point.y } }, 'programmatic', durationMs);
    },
    clearHover: () => commitHover(null),
    clearOverlays(kind) {
      const next = kind === undefined ? [] : overlays.filter((overlay) => overlay.kind !== kind);
      if (disposed || next.length === overlays.length) return;
      overlays = next;
      emitter.emit('overlaychange', { overlays, reason: 'clear' });
    },
    clearPointMarkers() {
      if (disposed || pointMarkers.length === 0) return;
      pointMarkers = [];
      refreshOverlays(true);
    },
    clearSelection(kind = 'replace') {
      if (disposed) return null;
      selectionVersion += 1;
      selectionFilters = [];
      ownSelections.delete(instance);
      if (getRowsCount(selection) === 0 && !linkedSelections.has(instance)) {
        return {
          durationMs: 0, filters: [], kind, plotId: MAP_PLOT_ID, sampleIds: [], selectedCount: 0, sourceIndices: new Uint32Array(0),
          tool: 'programmatic', viewport: getViewport(),
        };
      }
      return commitSelection({ durationMs: 0, kind: 'replace', rows: new Uint32Array(0), tool: 'programmatic' });
    },
    emitBrushEvent(event) {
      if (!disposed) emitter.emit(brushEventNameForPhase(event.phase), event as never);
    },
    emitGesture(event) {
      if (!disposed) emitter.emit('gesture', event);
    },
    fitBounds(bounds = getDataBounds(), fit = {}) {
      if (disposed || bounds === null) return null;
      if (!hasSize()) {
        pendingFit = { bounds, options: fit };
        return null;
      }
      return animateView(getFit(bounds, fit), 'fit', fit.durationMs ?? 0);
    },
    getCanvas: () => canvas,
    getDataBounds,
    getHostElement: () => hostElement,
    getLayout,
    getLegend: () => getMapLegend(resolveMapSpec(optionsState.spec), optionsState.columns, optionsState.theme?.layerColors ?? []),
    getMarkers: () => markers,
    getOverlayElement: () => overlayElement,
    getOverlays: () => overlays,
    getRenderSnapshot: () => ({
      canvas: {
        cssHeight: size.height, cssWidth: size.width, devicePixelRatio: globalThis.devicePixelRatio || 1, height: canvas.height,
        width: canvas.width,
      },
      renderState,
      renderStateMessage,
    }),
    getStateSnapshot: () => defineRows({
      cursor: cursorState,
      hoverSourceIndex,
      markers,
      measurement,
      mode: optionsState.mode ?? 'select',
      opacityScale: optionsState.opacityScale ?? 1,
      overlays,
      pointMarkerSourceIndices: pointMarkers,
      projection: cameraState.projection ?? 'mercator',
      render: commands.getRenderSnapshot(),
      selectionFilters,
      sizeScale: optionsState.sizeScale ?? 1,
      viewport: getViewport(),
    }, 'selectedSourceIndices', selection),
    getVisibleBounds: () => hasSize() ? getVisibleMapBounds(getCamera()) : null,
    hoverAtPoint({ pointerCssX: x, pointerCssY: y, source }) {
      if (disposed || renderer === null) return null;
      const startedAt = performance.now();
      const hover = lookupMapRow(renderer.scene, optionsState.columns, { source, x, y });
      commitHover(hover);
      emitMetrics({
        at: performance.now(), detail: JSON.stringify({ candidateCount: hover?.candidateCount ?? 0, layerId: hover?.layerId }),
        durationMs: performance.now() - startedAt, phase: 'hover', pointCount: optionsState.columns.x.length,
      });
      return hover;
    },
    moveViewport({ bearingDelta = 0, from, phase = 'commit', pitchDelta = 0, reason = 'programmatic', startViewport, to = from, zoomDelta }) {
      if (disposed || !hasSize()) return null;
      const start = createCamera(startViewport ?? getViewport());
      const { bearing, center, pitch, zoom } = start.viewport;
      return changeView(moveMapViewport(start, {
        bearing: bearing + bearingDelta, from, pitch: pitch + pitchDelta, to,
        ...(zoomDelta !== undefined && {
          zoom: Math.min(maxZoom(), Math.max(getLowestZoom(minZoom(), center.y, getProjection()), zoom + zoomDelta)),
        }),
      }), reason, phase);
    },
    panFromDrag({ currentPointerCssX, currentPointerCssY, startPointerCssX, startPointerCssY, startViewport }) {
      return commands.moveViewport({
        from: { x: startPointerCssX, y: startPointerCssY }, phase: 'preview', reason: 'drag', startViewport,
        to: { x: currentPointerCssX, y: currentPointerCssY },
      });
    },
    project(position, altitudeMeters = 0) {
      const { visible, x, y } = getCamera().projectPosition(position, altitudeMeters);
      return { visible, xCssPx: x, yCssPx: y };
    },
    render() {
      if (!disposed) renderer?.render();
    },
    requestSizeAdjust({ delta, sizeScale = optionsState.sizeScale ?? 1, source = 'command' }) {
      if (!disposed && delta !== 0) emitter.emit('sizeadjustrequest', { delta, sizeScale, source });
    },
    requestViewportUndo(source = 'command') {
      if (!disposed) emitter.emit('viewportundorequest', { source });
    },
    resize() {
      if (!disposed) resize(readSize(), globalThis.devicePixelRatio || 1);
    },
    rotateFromDrag({ currentPointerCssX, currentPointerCssY, startPointerCssX, startPointerCssY, startViewport }) {
      return commands.moveViewport({
        bearingDelta: (currentPointerCssX - startPointerCssX) * BEARING_DEGREES_PER_PX,
        from: { x: size.width / 2, y: size.height / 2 },
        phase: 'preview',
        pitchDelta: (startPointerCssY - currentPointerCssY) * PITCH_DEGREES_PER_PX,
        reason: 'rotate',
        startViewport,
      });
    },
    selectLasso: (request) => selectShape(toShape(request), request.kind, 'lasso'),
    selectLassoAsync: (request) => selectShapeAsync(request, 'lasso'),
    selectRectangle: (request) => selectShape(toShape(request), request.kind, 'rectangle'),
    selectRectangleAsync: (request) => selectShapeAsync(request, 'rectangle'),
    setCursorState(cursor, reason = 'command') {
      if (disposed || cursorState === cursor) return;
      const previousCursor = cursorState;
      cursorState = cursor;
      emitter.emit('cursorchange', { cursor, previousCursor, reason });
    },
    setHoverSourceIndex(sourceIndex) {
      if (disposed) return;
      const scene = renderer?.scene;
      const normalized = normalizeHoverSourceIndex(sourceIndex, optionsState.columns);
      commitHover(scene === undefined || normalized === null
        ? null : describeMapRow(scene, optionsState.columns, scene.findRow(normalized)));
    },
    setMarkerPosition({ emit = false, id, phase = 'commit', position, previousPosition, source = 'programmatic' }) {
      const current = markers.find((marker) => marker.id === id);
      if (disposed || current === undefined || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return false;
      const marker = { ...current, x: position.x, y: position.y };
      markers = markers.map((other) => other.id === id ? marker : other);
      draggedMarker = phase === 'start' || phase === 'preview' ? id : null;
      refreshOverlays(true);
      if (emit) {
        const event = { id, marker, phase, previousPosition: previousPosition ?? { x: current.x, y: current.y }, source };
        optionsState.onMarkerChange?.(event);
        emitter.emit('markerchange', event);
      }
      return true;
    },
    setMarkers(next) {
      if (disposed) return;
      markers = next;
      refreshOverlays(true);
    },
    setMeasurement(next, pointer) {
      if (disposed || (next === null && measurement === null)) return;
      measurement = next;
      measurementCopy = next === null || pointer === undefined ? 0 : findMeasuredCopy(getCamera(), next, pointer);
      refreshOverlays(true);
      optionsState.onMeasurementChange?.(next);
      emitter.emit('measurementchange', next);
    },
    setOverlays(next, reason = 'set') {
      if (disposed) return;
      const kinds = new Set(next.map(({ kind }) => kind));
      overlays = reason === 'set' ? [...overlays.filter(({ kind }) => !kinds.has(kind)), ...next] : [...next];
      emitter.emit('overlaychange', { overlays, reason });
    },
    setViewport(viewport, reason = 'programmatic', phase = 'commit', { durationMs = 0 } = {}) {
      if (disposed) return;
      const view = resolveView(viewport);
      if (view === null) return;
      if (phase === 'commit') animateView(view, reason, durationMs);
      else changeView(view, reason, phase);
    },
    togglePointMarker({ sourceIndex }) {
      const scene = renderer?.scene;
      if (disposed || scene === undefined || scene.findRow(sourceIndex) < 0) return false;
      const isMarked = pointMarkers.includes(sourceIndex);
      pointMarkers = isMarked ? pointMarkers.filter((other) => other !== sourceIndex) : [...pointMarkers, sourceIndex].slice(-MAX_POINT_MARKERS);
      refreshOverlays(true);
      return !isMarked;
    },
    unproject: (x, y) => getCamera().unprojectPosition(x, y),
    zoomAtPointer({ deltaMode, deltaY, phase = 'commit', pointerCssX: x, pointerCssY: y }) {
      if (disposed || !Number.isFinite(deltaY) || deltaY === 0) return null;
      const startedAt = performance.now();
      const zoomDelta = -normalizeWheelDeltaY(deltaY, deltaMode) * WHEEL_ZOOM_SENSITIVITY * Math.LOG2E;
      const result = commands.moveViewport({ from: { x, y }, phase, reason: 'wheel', zoomDelta });
      if (result !== null) emitInteraction('wheel-zoom', startedAt, { zoom: result.zoom });
      return result;
    },
    zoomToRectangle({ currentPointerCssX, currentPointerCssY, durationMs = 0, startPointerCssX, startPointerCssY }) {
      const x = Math.max(0, Math.min(startPointerCssX, currentPointerCssX));
      const y = Math.max(0, Math.min(startPointerCssY, currentPointerCssY));
      const width = Math.min(size.width, Math.max(startPointerCssX, currentPointerCssX)) - x;
      const height = Math.min(size.height, Math.max(startPointerCssY, currentPointerCssY)) - y;
      if (disposed || width < MIN_RECTANGLE_CSS_PX || height < MIN_RECTANGLE_CSS_PX) return null;
      const startedAt = performance.now();
      const result = animateView(zoomMapToRectangle(createCamera(getViewport()), { height, width, x, y }), 'rectangle-zoom', durationMs);
      emitInteraction('rectangle-zoom', startedAt, { rectHeight: height, rectWidth: width, zoom: result.zoom });
      return result;
    },
  };

  const instance: MapPlotInstance = {
    canvas,
    commands,
    hostElement,
    overlayElement,
    dispose() {
      if (disposed) return;
      disposed = true;
      disposables.dispose();
      emitter.clear();
    },
    on: (event, handler) => emitter.on(event, handler),
    update,
    use(binding: MapBinding) {
      if (disposed) return toDisposable(() => {});
      const attached = typeof binding === 'function' ? binding(instance) : binding.attach(instance);
      const disposable: Disposable = !attached ? toDisposable(() => {}) : typeof attached === 'function' ? toDisposable(attached) : attached;
      bindingDisposables.add(disposable);
      return disposable;
    },
  };

  function update(allChanges: MapPlotUpdateOptions): void {
    if (disposed) return;
    const changes = withoutSelection(allChanges);
    const { columns, hoverSourceIndex: nextHover, markers: nextMarkers, spec, viewport, ...looks } = changes;
    const previous = optionsState;
    if (columns !== undefined || spec !== undefined) {
      validateMapColumns(columns ?? previous.columns, resolveMapSpec(spec ?? previous.spec));
    }
    if (columns !== undefined && columns !== previous.columns && !boundColumns.has(columns as XyColumns)) {
      resetColumnIndexes(columns as XyColumns);
    }
    let nextSelection = getRows(allChanges, 'selectedSourceIndices');
    // An app that keeps the state itself returns the list of the event.
    if (selection instanceof RowList && selection.gave(nextSelection)) nextSelection = selection;
    if (nextSelection !== undefined && nextSelection !== selection) {
      if (!isVisibleLinkedRows(nextSelection)) {
        selectionVersion += 1;
        if (!hasSameRows(selection, nextSelection)) {
          selectionFilters = [];
          ownSelections.delete(instance);
        }
      }
      selection = nextSelection;
    }
    optionsState = { ...previous, ...Object.fromEntries(Object.entries(changes).filter(([key, value]) => value !== undefined || key in looks)) };
    if (nextMarkers !== undefined) markers = nextMarkers;
    if (nextHover !== undefined) {
      hoverSourceIndex = normalizeHoverSourceIndex(nextHover, optionsState.columns);
      activeHover = null;
    }
    const { opacityScale, projection, sizeScale, theme } = optionsState;
    renderer?.update({
      columns: optionsState.columns, hoverSourceIndex, opacityScale, projection, selectedRows: selection, sizeScale, spec: optionsState.spec, theme,
    });
    const view = viewport === undefined ? null : resolveView(viewport);
    if (view !== null) {
      stopAnimation?.();
      pendingFit = null;
      applyView(view, 'commit');
    } else if (basemap === undefined && projection !== previous.projection) applyView(getViewport(), 'commit');
    if (columns !== undefined || spec !== undefined || nextMarkers !== undefined || nextSelection !== undefined) refreshOverlays(true);
    if (columns !== undefined || spec !== undefined || view !== null) emitLayoutChange('update');
  }

  internals.set(instance, {
    append({ columns, startPoint }) {
      if (disposed) return;
      const previous = optionsState.columns as MapColumns & { axisByColumn?: unknown };
      optionsState = { ...optionsState, columns };
      // The rows so far can have other positions, for example after the difference to a row that is new.
      if (boundColumns.has(columns as unknown as XyColumns) && !continues(columns, previous)) renderer?.update({ columns });
      else renderer?.appendData({ columns, startPoint });
      if (previous.axisByColumn !== (columns as typeof previous).axisByColumn) emitLayoutChange('data');
    },
    describe: createFilter,
    finish: () => renderer?.finishDataAppend(),
    select: (shape) => renderer === null ? new Uint32Array(Math.ceil(optionsState.columns.x.length / 32))
      : selectMapRows(renderer.scene, optionsState.columns, shape),
  });

  // The first view, before the renderer draws one.
  const firstView = options.viewport ?? (basemap === undefined ? getDataBounds() : null);
  const view = firstView === null ? null : resolveView(firstView);
  if (view !== null) applyView(view, 'commit');
  try {
    createRenderer();
  } catch (error) {
    handleSetupError(error);
  }
  if (basemap !== undefined) {
    disposables.defer(basemap.attach({
      onFrame() {
        if (disposed) return;
        const next = basemap.getCamera();
        clearTimeout(basemapTimer);
        // The basemap also draws frames while its tiles load.
        if (equalMapCameras(cameraState, next) && equalMapCameras(drawnCamera, next)) return;
        setCameraState(next);
        sendCamera({ isImmediate: true, isPreview });
      },
      onViewChange(phase) {
        if (disposed || isSettingView) return;
        stopAnimation?.();
        pendingFit = null;
        const before = getViewport();
        setCameraState(basemap.getCamera());
        const isMoved = !equalMapViewports(before, getViewport());
        if (!isMoved && phase === 'preview') return;
        isPreview = phase === 'preview';
        if (!isPreview) sendCamera({ isPreview });
        emitViewport('basemap', phase);
      },
    }));
  }
  disposables.add(createResizeLifecycle(hostElement, ({ cssSize, devicePixelRatio }) => resize(cssSize, devicePixelRatio)));
  refreshOverlays(true);
  return instance;
}

function createCorners(x: { readonly max: number; readonly min: number }, y: { readonly max: number; readonly min: number }): MapPosition[] {
  return [{ x: x.min, y: y.max }, { x: x.max, y: y.max }, { x: x.max, y: y.min }, { x: x.min, y: y.min }];
}

/** A measured distance between two places. */
export function createMapMeasurement(
  reference: MapMeasurementEvent['reference'], current: MapMeasurementEvent['current'],
): MapMeasurementEvent {
  return { bearingDegrees: measureBearing(reference, current), current, distanceMeters: measureDistance(reference, current), reference };
}

function splitClassNames(className: string): string[] {
  return className.split(/\s+/u).filter(Boolean);
}

/** A copy that does not write the list of selected rows. */
function withoutSelection<T extends MapPlotUpdateOptions>(options: T): Omit<T, 'selectedSourceIndices'> {
  const properties = Object.getOwnPropertyDescriptors(options as MapPlotUpdateOptions);
  delete properties.selectedSourceIndices;
  return Object.defineProperties({}, properties) as Omit<T, 'selectedSourceIndices'>;
}
