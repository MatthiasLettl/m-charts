import {
  adaptHistogramBarDemoPayload,
  adaptMixedTablesForHistogram,
  adaptScatterFastBenchmarkSourceForHistogram,
  compareHistogramMeasurementReferences,
  createDefaultHistogramAxes,
  createDefaultHistogramBindings,
  createDefaultHistogramViewport,
  createHistogramClientDataView,
  createHistogramPlot,
  createHistogramStreamingPlot,
  formatHistogramAxisTitle,
  formatHistogramAxisValue,
  formatHistogramBinRange,
  type AggregationBackend,
  type ClientDataField,
  type HistogramAggregationDiagnostics,
  type HistogramAggregationSet,
  type HistogramBarDemoPayload,
  type HistogramBinSizeState,
  type HistogramClientViewBinding,
  type HistogramColumns,
  type HistogramContinuousBinResolution,
  type HistogramDatasetAdapterMetadata,
  type HistogramHoverEvent,
  type HistogramMeasurementEvent,
  type HistogramMetricsEvent,
  type HistogramOverlayDescriptor,
  type HistogramPlotInstance,
  type HistogramPlotRect,
  type HistogramPlotSpec,
  type HistogramRange,
  type HistogramRenderState,
  type HistogramSelectionEvent,
  type HistogramStateSnapshot,
  type HistogramStreamProgress,
  type HistogramStreamSource,
  type HistogramSubplotId,
  type HistogramViewport,
  type HistogramViewportChangeReason,
} from '@matthiaslettl/m-charts';
import { StreamingViewportControls } from '../components/StreamingViewportControls';
import { getStreamingViewport } from '../data/streamingViewport';
import { type DemoClientFields, loadDemoClientFields, useDisposeClientView } from '../state/demoClientView';
import { ClientViewControls } from '../components/ClientViewControls';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  HISTOGRAM_BARS_DATASET_URL,
  parseFastRouteTableMode,
  type FastRouteTableMode,
} from '../data/fastRouteDataMode.ts';
import {
  loadFastPlotMixedTableFixture,
  loadScatterFastFixture,
  resolveFastPlotFixtureUrl,
  resolveScatterFastSchemaUrls,
  type ScatterFastSchemaUrls,
} from '../data/fastPlotTableSources.ts';
import { loadSecondaryRows, PRIMARY_TABLE } from '../data/benchmarkTables.ts';
import { getLargeViewOptions } from '../data/largeRows.ts';
import { loadHistogramData, loadLargeHistogramData, openHistogramStream } from '../data/histogramData.ts';
import {
  isInteractionAxis,
  type InteractionAxis,
} from '../state/viewSearchParams.ts';
import { LANGUAGE_PARAM_NAME } from '../intl/language.ts';
import { FormulaPanel } from '../components/FormulaPanel.tsx';
import { noteDrawing } from '../state/liveNumbers.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { createHistogramRendererTheme } from '../theme/plotTheme.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import {
  DemoTopBar,
  InteractionCheatSheet,
} from './DemoRouteChrome.tsx';
import { AGGREGATION_BACKEND_PARAM, parseAggregationBackend } from '../state/aggregationBackend.ts';
import { DatasetControls } from '../components/DatasetControls.tsx';
import { LargeFilters } from '../components/LargeFilters.tsx';
import { describeRouteVariant, parseStreamKind } from '../state/demoRouteMeta.ts';
import { isLargeSize, loadLargeRows, MAX_HISTOGRAM_STREAM_ROWS, parseDemoRows, ROWS_PARAM, useLargeSizes } from '../state/demoRows.ts';
import { describeGpu } from '../state/demoGpu.ts';
import { useDemoRenderer, type ResolvedDemoRenderer } from '../state/demoRenderer.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getHistogramTexts, type HistogramTexts } from '../intl/texts/histogram.ts';
import { translateAll } from '../intl/translateAll.ts';

const HISTOGRAM_MODE_PARAM = 'histMode';
const TEXT_PARAMETERS = ['phase'];
const HISTOGRAM_BIN_SIZE_PARAM = 'binSize';
const HISTOGRAM_BIN_SIZE_PREFIX = 'histBinSize';
const HISTOGRAM_FOCUSED_SUBPLOT_PARAM = 'subplot';
const HISTOGRAM_VIEWPORT_PREFIX = 'histViewport';
const HISTOGRAM_E2E_SELECTED_SOURCE_INDICES_PARAM =
  '__e2eHistogramFastSelectedSourceIndices';
const VIEWPORT_WRITE_DEBOUNCE_MS = 140;
const BIN_SIZE_APPLY_DEBOUNCE_MS = 160;
const BIN_SIZE_FINALIZE_DEBOUNCE_MS = VIEWPORT_WRITE_DEBOUNCE_MS;
const DEFAULT_BIN_COUNT = 64;
const EXPORT_SAMPLE_LIMIT = 5000;
const MIDDLE_CLICK_MAX_MOVE_CSS_PX = 3;
const HISTOGRAM_SHORTCUT_GROUPS = [
  {
    items: [
      { keys: ['Left drag'], action: 'Zoom by rectangle direction' },
      { keys: ['Alt', 'Shift', 'Left drag'], action: 'Force both-axis box zoom' },
      { keys: ['Alt', 'Wheel'], action: 'Zoom x axis' },
      { keys: ['Shift', 'Wheel'], action: 'Zoom y axis' },
      { keys: ['Ctrl', 'Wheel'], action: 'Zoom x and y axes' },
    ],
    label: 'Viewport',
  },
  {
    items: [
      { keys: ['Right drag'], action: 'Select bins' },
      { keys: ['Space', 'Right drag'], action: 'Lasso bins' },
      { keys: ['Ctrl', 'Right drag'], action: 'Append to current selection' },
      { keys: ['Middle click'], action: 'Undo last viewport change' },
    ],
    label: 'Selection',
  },
  {
    items: [
      { keys: ['Middle drag'], action: 'Pan' },
      { keys: ['Shift', 'Right drag'], action: 'Measure between bins' },
      { keys: ['Wheel'], action: 'Adjust bin size over a subplot' },
    ],
    label: 'Explore',
  },
] as const;

const HISTOGRAM_TRY_THIS_ITEMS = [
  {
    label: 'Rectangle zoom',
    detail: 'Left-drag across bins; drag direction picks x or y, Alt+Shift forces both axes.',
  },
  {
    label: 'Select bins',
    detail: 'Right-drag bins, or hold Ctrl while right-dragging to append.',
  },
  {
    label: 'Bin size',
    detail: 'Wheel over a continuous subplot changes bin size; Alt+wheel zooms x, Shift+wheel zooms y, Ctrl+wheel zooms both axes.',
  },
  {
    label: 'Measure',
    detail: 'Hold Shift while right-dragging to compare two bin positions.',
  },
  {
    label: 'Pan',
    detail: 'Middle-drag a subplot to move through the current viewport.',
  },
  {
    label: 'Touch',
    detail: 'Drag one finger to zoom into an area, or use two to zoom and pan. Tap a bin to inspect. Hold and drag to select. Double tap to undo a zoom.',
  },
] as const;

type HistogramRouteMode = 'histogram' | 'bar';
type HistogramSelectionMode = 'select' | 'lasso';
type HistogramViewportApplySource = 'engine' | 'external-url' | 'undo' | 'reset';

type HistogramDatasetState =
  | { status: 'loading'; share?: number }
  | { message: string; status: 'error' }
  | {
      aggregation?: HistogramAggregationSet;
      clientFields?: DemoClientFields;
      columns?: HistogramColumns;
      /** Fields of a table that is too large for `clientFields`. */
      largeFields?: Readonly<Record<string, ClientDataField>>;
      loadMs: number;
      metadata: HistogramDatasetAdapterMetadata;
      recordExportAvailable: boolean;
      sourceFormat: string;
      spec: HistogramPlotSpec;
      status: 'loaded';
      streamingSource?: HistogramStreamSource;
    };

type RendererState = {
  message?: string;
  status: HistogramRenderState;
};

type PendingHistogramBinSizeState = {
  binSize: number;
  requestedAt: number;
  status: 'computing' | 'finalizing-membership' | 'queued';
};

type HistogramBinSizeCycleMetrics = {
  computeMs: number;
  debounceMs: number;
  effectiveBinSize: number | null;
  membershipFinalizeMs: number | null;
  observableMs: number;
  requestedBinSize: number;
  requestedVisibleBinCount: number | null;
  status: HistogramContinuousBinResolution['status'] | 'pending';
  subplotId: HistogramSubplotId;
  visibleBinCount: number | null;
};

type HistogramRouteHookState = {
  activeSubplotId: string | null;
  axisMode: 'x' | 'xy' | 'y';
  binCount: number;
  binSizeComputeMs: number | null;
  binSize: number | null;
  binSizeDebounceMs: number | null;
  binSizeEffective: number | null;
  binSizeMembershipFinalizeMs: number | null;
  binSizeObservableMs: number | null;
  binSizePending: boolean;
  binSizePendingCount: number;
  binSizePendingSubplotId: string | null;
  binSizeRequestedVisibleBinCount: number | null;
  binSizeStatus: HistogramContinuousBinResolution['status'] | 'pending' | null;
  binSizeVisibleBinCount: number | null;
  engineAxisMode: 'x' | 'xy' | 'y' | null;
  engineMode: string | null;
  focusedSubplotId: string | null;
  histMode: HistogramRouteMode;
  hoverActive: boolean;
  measurementActive: boolean;
  mode: HistogramSelectionMode;
  parameterCount: number;
  populatedBinCount: number;
  recordCount: number;
  renderState: RendererState;
  selectedCount: number;
  /** Rows the plot itself has selected, to compare with the sidebar after a plot is replaced. */
  engineSelectedCount: number;
  sourceIndicesAvailable: boolean;
  stackSegmentCount: number;
  tableMode: FastRouteTableMode;
  lastViewportApplySource: HistogramViewportApplySource | null;
  lastViewportWriteSeq: number | null;
  viewport: HistogramViewport | null;
  viewportCommitSeq: number;
};

type HistogramBenchmarkSerializationResult = {
  available: boolean;
  byteLength: number | null;
  count: number;
  message?: string;
  ms: number;
};

type HistogramBenchmarkSelectionResult = {
  available: boolean;
  message?: string;
  ms: number;
  selectedBinCount: number | null;
  selectedSourceCount: number | null;
  selectionComputeMs: number | null;
};

type HistogramSearchParamsUpdate =
  | URLSearchParams
  | ((currentParams: URLSearchParams) => URLSearchParams);

type PendingMiddleUndoGesture = {
  moved: boolean;
  x: number;
  y: number;
};

declare global {
  interface Window {
    __histogramFastBenchmarkTestHook?: {
      getLastMetrics: () => HistogramMetricsEvent | null;
      getMetricHistory: () => readonly HistogramMetricsEvent[];
      getRouteState: () => HistogramRouteHookState | null;
      selectRectangleForBenchmark: () => HistogramBenchmarkSelectionResult;
      serializeSelectedIdsForBenchmark: () => HistogramBenchmarkSerializationResult;
      serializeSelectedRecordsForBenchmark: () => HistogramBenchmarkSerializationResult;
      setRawBinSizeForBenchmark: (binSize: number) => boolean;
    };
    __histogramFastHoverTestHook?: () => HistogramHoverEvent | null;
    __histogramFastMeasurementTestHook?: () => HistogramMeasurementEvent | null;
    __histogramFastRouteStateTestHook?: () => HistogramRouteHookState | null;
    __histogramFastSelectionTestHook?: () => HistogramSelectionEvent | null;
  }
}

export function MHistogramPlotRoute() {
  const t = useTexts(getHistogramTexts);
  const [routerSearchParams, setRouterSearchParams] = useSearchParams();
  const [searchParams, setRouteSearchParams] = useState(
    () => new URLSearchParams(routerSearchParams),
  );
  const [requestedRenderer] = useDemoRenderer();
  const [resolvedRenderer, setResolvedRenderer] = useState<ResolvedDemoRenderer | null>(null);
  // Bumped after each async plot mount so URL-driven effects reach the new plot.
  const [plotVersion, setPlotVersion] = useState(0);
  const { themeMode, themePreference } = useThemeMode();
  const histMode = useMemo(() => parseHistogramRouteMode(searchParams), [searchParams]);
  const tableMode = useMemo(() => parseFastRouteTableMode(searchParams), [searchParams]);
  const hasRowsParam = searchParams.has(ROWS_PARAM);
  const largeSizes = useLargeSizes(histMode === 'histogram' && tableMode === 'single' && parseStreamKind(searchParams) === null && requestedRenderer !== 'webgl2');
  const webgpuPointCount = useMemo(
    () => parseDemoRows(searchParams, parseStreamKind(searchParams) === null ? undefined : MAX_HISTOGRAM_STREAM_ROWS, largeSizes),
    [largeSizes, searchParams],
  );
  const isLarge = isLargeSize(webgpuPointCount);
  const webgpuAggregationBackend = useMemo(
    () => parseAggregationBackend(searchParams),
    [searchParams],
  );
  const webgpuStreamingKind = parseStreamKind(searchParams);
  const selectionMode = useMemo(
    () => parseHistogramSelectionMode(searchParams),
    [searchParams],
  );
  const interactionAxis = useMemo(
    () => parseHistogramInteractionAxis(searchParams),
    [searchParams],
  );
  const focusedSubplotId = useMemo(
    () => normalizeFocusedSubplotParam(searchParams),
    [searchParams],
  );
  const initialSelectedSourceIndicesParam = import.meta.env.DEV
    ? searchParams.get(HISTOGRAM_E2E_SELECTED_SOURCE_INDICES_PARAM)
    : null;
  const initialSelectedSourceIndices = useMemo(
    () => parseSourceIndexList(initialSelectedSourceIndicesParam),
    [initialSelectedSourceIndicesParam],
  );
  const histogramTheme = useMemo(
    () => createHistogramRendererTheme(themeMode),
    [themeMode],
  );
  const mixedTableFixtureUrl = resolveFastPlotFixtureUrl(searchParams);
  const { datasetUrl: schemaFixtureDataUrl = null, schemaUrl: schemaFixtureUrl = null } = resolveScatterFastSchemaUrls(searchParams) ?? {};
  const preserveDrawingBuffer =
    import.meta.env.DEV && searchParams.has('__e2ePreserveDrawingBuffer');
  const binSizeSearchKey = useMemo(
    () => createHistogramBinSizeSearchKey(searchParams),
    [searchParams],
  );
  const binSizeSearchParams = useMemo(
    () => new URLSearchParams(binSizeSearchKey),
    [binSizeSearchKey],
  );

  const [datasetState, setDatasetState] = useState<HistogramDatasetState>({
    status: 'loading',
  });
  const [rendererState, setRendererState] = useState<RendererState>({ status: 'idle' });
  const [metrics, setMetrics] = useState<HistogramMetricsEvent | null>(null);
  const [aggregationDiagnostics, setAggregationDiagnostics] =
    useState<HistogramAggregationDiagnostics | null>(null);
  const [plotDiagnostics, setPlotDiagnostics] =
    useState<ReturnType<HistogramPlotInstance['getDiagnostics']> | null>(null);
  const aggregationBackendActive = plotDiagnostics?.aggregationBackend;
  const [streamProgress, setStreamProgress] =
    useState<HistogramStreamProgress | null>(null);
  const streamedColumnsRef = useRef<HistogramColumns | null>(null);
  const [selection, setSelection] = useState<HistogramSelectionEvent | null>(null);
  const [measurement, setMeasurement] = useState<HistogramMeasurementEvent | null>(
    null,
  );
  const [snapshot, setSnapshot] = useState<HistogramStateSnapshot | null>(null);
  const hover = snapshot?.hover ?? null;
  const [overlays, setOverlays] = useState<readonly HistogramOverlayDescriptor[]>([]);
  const [exportStatus, setExportStatus] = useState<string | { readonly copied: number } | { readonly downloaded: number }>('No export yet.');
  const [pendingBinSizeBySubplot, setPendingBinSizeBySubplot] = useState<
    Readonly<Record<HistogramSubplotId, PendingHistogramBinSizeState>>
  >({});
  const [lastBinSizeCycle, setLastBinSizeCycle] =
    useState<HistogramBinSizeCycleMetrics | null>(null);
  const [viewportSyncDiagnostics, setViewportSyncDiagnostics] = useState<{
    lastViewportApplySource: HistogramViewportApplySource | null;
    lastViewportWriteSeq: number | null;
    viewportCommitSeq: number;
  }>({
    lastViewportApplySource: null,
    lastViewportWriteSeq: null,
    viewportCommitSeq: 0,
  });
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [streamingViewport, setStreamingViewport] = useState<ReturnType<typeof getStreamingViewport>>(null);
  const plotRef = useRef<HistogramPlotInstance | null>(null);
  const metricsHistoryRef = useRef<HistogramMetricsEvent[]>([]);
  const lastCommittedViewportRef = useRef<HistogramViewport | null>(null);
  const resetViewportSeedRef = useRef<HistogramViewport | null>(null);
  const viewportHistoryRef = useRef<HistogramViewport[]>([]);
  const pendingMembershipMaterializeRef = useRef<number>(0);
  const pendingViewportWriteRef = useRef<number>(0);
  const pendingViewportReconcileRef = useRef<number>(0);
  const pendingViewportSyncRef = useRef<HistogramViewport | null>(null);
  const viewportCommitSeqRef = useRef(0);
  const lastRouteWrittenViewportSeqRef = useRef<number | null>(null);
  const lastRouteWrittenViewportSearchKeyRef = useRef('');
  const lastViewportApplySourceRef = useRef<HistogramViewportApplySource | null>(null);
  const pendingMiddleUndoGestureRef = useRef<PendingMiddleUndoGesture | null>(null);
  const pendingBinSizeBySubplotRef = useRef<Record<string, PendingHistogramBinSizeState>>(
    {},
  );
  const pendingBinSizeTimersRef = useRef<Map<string, number>>(new Map());
  const suppressViewportHistoryRef = useRef(false);
  const lastBinSizeCycleRef = useRef<HistogramBinSizeCycleMetrics | null>(null);
  const searchParamsRef = useRef(searchParams);
  // Selection of the plot being replaced, e.g. on a renderer switch. It is
  // reused only for the same resident dataset.
  // The sidebar selection, read when a plot is replaced, and a counter that
  // "Clear selection" bumps so a plot still starting up drops a carried selection.
  const selectionRef = useRef<HistogramSelectionEvent | null>(null);
  const selectionClearVersionRef = useRef(0);
  useEffect(() => {
    selectionRef.current = selection;
  }, [selection]);
  // Options the current plot was created with, to apply changes made during startup.
  const createdOptionsRef = useRef<{
    binSizes: typeof binSizes;
    focusedSubplotId: typeof focusedSubplotId;
    theme: typeof histogramTheme;
  } | null>(null);
  const carriedSelectionRef = useRef<{
    dataset: HistogramDatasetState;
    event: HistogramSelectionEvent | null;
    sourceIndices: Uint32Array;
  } | null>(null);
  const setRouterSearchParamsRef = useRef(setRouterSearchParams);

  const recordLastBinSizeCycle = useCallback(
    (cycle: HistogramBinSizeCycleMetrics | null): void => {
      lastBinSizeCycleRef.current = cycle;
      setLastBinSizeCycle(cycle);
    },
    [],
  );

  useEffect(() => {
    searchParamsRef.current = searchParams;
  }, [searchParams]);

  useEffect(() => {
    setRouterSearchParamsRef.current = setRouterSearchParams;
  }, [setRouterSearchParams]);

  // The renderer and language switches write the router URL directly. Mirror them
  // into the route's copy so links and later viewport writes keep the choice.
  const routerRendererParam = routerSearchParams.get('renderer');
  const routerLanguageParam = routerSearchParams.get(LANGUAGE_PARAM_NAME);
  useEffect(() => {
    const next = new URLSearchParams(searchParamsRef.current);
    for (const [name, value] of [['renderer', routerRendererParam], [LANGUAGE_PARAM_NAME, routerLanguageParam]] as const) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    if (next.toString() === searchParamsRef.current.toString()) return;
    searchParamsRef.current = next;
    setRouteSearchParams(next);
  }, [routerLanguageParam, routerRendererParam]);

  const cancelPendingViewportWrite = useCallback(() => {
    if (pendingViewportWriteRef.current !== 0) {
      window.clearTimeout(pendingViewportWriteRef.current);
      pendingViewportWriteRef.current = 0;
    }
  }, []);

  const cancelPendingViewportReconcile = useCallback(() => {
    if (pendingViewportReconcileRef.current !== 0) {
      window.clearTimeout(pendingViewportReconcileRef.current);
      pendingViewportReconcileRef.current = 0;
    }
  }, []);

  const recordCommittedViewportForUndo = useCallback(
    (
      nextViewport: HistogramViewport,
      reason: HistogramViewportChangeReason = 'programmatic',
    ): void => {
      const previousViewport = lastCommittedViewportRef.current;
      if (previousViewport === null) {
        lastCommittedViewportRef.current = nextViewport;
        return;
      }
      if (suppressViewportHistoryRef.current) {
        const latestEntry =
          viewportHistoryRef.current[viewportHistoryRef.current.length - 1] ?? null;
        if (latestEntry !== null && areHistogramViewportsEqual(latestEntry, nextViewport)) {
          viewportHistoryRef.current = viewportHistoryRef.current.slice(0, -1);
        }
        suppressViewportHistoryRef.current = false;
        lastCommittedViewportRef.current = nextViewport;
        return;
      }
      const isWheelBurstContinuation =
        reason === 'wheel' && pendingViewportWriteRef.current !== 0;
      if (
        !isWheelBurstContinuation &&
        !areHistogramViewportsEqual(previousViewport, nextViewport)
      ) {
        const latestEntry =
          viewportHistoryRef.current[viewportHistoryRef.current.length - 1] ?? null;
        if (latestEntry === null || !areHistogramViewportsEqual(latestEntry, previousViewport)) {
          viewportHistoryRef.current = [
            ...viewportHistoryRef.current.slice(-63),
            cloneHistogramViewport(previousViewport),
          ];
        }
      }
      lastCommittedViewportRef.current = nextViewport;
    },
    [],
  );

  const setSearchParams = useCallback(
    (
      nextInit: HistogramSearchParamsUpdate,
      options?: { replace?: boolean },
    ): void => {
      const currentParams = new URLSearchParams(searchParamsRef.current);
      const nextParams =
        typeof nextInit === 'function' ? nextInit(currentParams) : nextInit;
      const normalizedParams = new URLSearchParams(nextParams);
      searchParamsRef.current = normalizedParams;
      setRouteSearchParams(new URLSearchParams(normalizedParams));
      setRouterSearchParamsRef.current(normalizedParams, options);
    },
    [],
  );

  const recordRouteWrittenViewport = useCallback(
    (
      params: URLSearchParams,
      viewport: HistogramViewport,
      seq: number,
      applySource: HistogramViewportApplySource,
    ): void => {
      pendingViewportSyncRef.current = cloneHistogramViewport(viewport);
      lastRouteWrittenViewportSeqRef.current = seq;
      lastRouteWrittenViewportSearchKeyRef.current =
        createHistogramViewportSearchKey(params);
      setViewportSyncDiagnostics({
        lastViewportApplySource: applySource,
        lastViewportWriteSeq: seq,
        viewportCommitSeq: viewportCommitSeqRef.current,
      });
    },
    [],
  );

  useEffect(() => {
    const syncFromLocation = () => {
      const nextParams = new URLSearchParams(window.location.search);
      searchParamsRef.current = nextParams;
      setRouteSearchParams(nextParams);
    };
    window.addEventListener('popstate', syncFromLocation);
    return () => window.removeEventListener('popstate', syncFromLocation);
  }, []);

  useEffect(
    () => () => {
      cancelPendingViewportWrite();
      cancelPendingViewportReconcile();
      if (pendingMembershipMaterializeRef.current !== 0) {
        window.clearTimeout(pendingMembershipMaterializeRef.current);
      }
      for (const timerId of pendingBinSizeTimersRef.current.values()) {
        window.clearTimeout(timerId);
      }
      pendingBinSizeTimersRef.current.clear();
    },
    [cancelPendingViewportReconcile, cancelPendingViewportWrite],
  );

  const updatePendingBinSizeState = useCallback(
    (
      updater: (
        current: Record<HistogramSubplotId, PendingHistogramBinSizeState>,
      ) => Record<HistogramSubplotId, PendingHistogramBinSizeState>,
    ): void => {
      setPendingBinSizeBySubplot((current) => {
        const next = updater({ ...current });
        pendingBinSizeBySubplotRef.current = next;
        return next;
      });
    },
    [],
  );

  const clearPendingBinSizeState = useCallback(
    (subplotId?: HistogramSubplotId): void => {
      if (subplotId === undefined) {
        for (const timerId of pendingBinSizeTimersRef.current.values()) {
          window.clearTimeout(timerId);
        }
        pendingBinSizeTimersRef.current.clear();
        pendingBinSizeBySubplotRef.current = {};
        setPendingBinSizeBySubplot({});
        return;
      }
      const timerId = pendingBinSizeTimersRef.current.get(subplotId);
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
        pendingBinSizeTimersRef.current.delete(subplotId);
      }
      updatePendingBinSizeState((current) => {
        if (current[subplotId] === undefined) {
          return current;
        }
        delete current[subplotId];
        return current;
      });
    },
    [updatePendingBinSizeState],
  );

  const handleMetrics = useCallback((event: HistogramMetricsEvent) => {
    noteDrawing(event);
    setMetrics(event);
    metricsHistoryRef.current = [...metricsHistoryRef.current.slice(-63), event];
  }, []);

  useEffect(() => {
    let isActive = true;
    const abortController = new AbortController();
    const startedAt = performance.now();

    async function loadDataset() {
      setDatasetState({ status: 'loading' });
      setStreamProgress(null);
      streamedColumnsRef.current = null;
      setSelection(null);
      setSnapshot(null);
      setMeasurement(null);
      clearPendingBinSizeState();
      recordLastBinSizeCycle(null);

      try {
        const { signal } = abortController;
        const isMulti = tableMode === 'multi';
        const loaded = histMode === 'bar'
          ? await loadHistogramBarDataset(startedAt)
          : isLarge
            ? await loadLargeHistogramDataset(startedAt, webgpuPointCount, signal, (share) => { if (isActive) setDatasetState({ share, status: 'loading' }); })
          : webgpuStreamingKind === null && !hasRowsParam && isMulti && mixedTableFixtureUrl !== null
            ? await loadHistogramMixedTableDataset(startedAt, mixedTableFixtureUrl, signal)
            : webgpuStreamingKind === null && !hasRowsParam && !isMulti && schemaFixtureDataUrl !== null && schemaFixtureUrl !== null
              ? await loadHistogramSingleTableDataset(startedAt, { datasetUrl: schemaFixtureDataUrl, schemaUrl: schemaFixtureUrl }, signal)
              : await loadGeneratedHistogramDataset(
                  startedAt, webgpuPointCount, isMulti ? await loadSecondaryRows(mixedTableFixtureUrl, signal) : [], webgpuStreamingKind, signal,
                );

        if (isActive) {
          setDatasetState(loaded);
        }
      } catch (error) {
        if (!isActive) {
          return;
        }
        const message =
          error instanceof Error
            ? error.message
            : 'Unknown histogram-fast dataset load error.';
        setDatasetState({
          message,
          status: 'error',
        });
      }
    }

    void loadDataset();

    return () => {
      isActive = false;
      abortController.abort();
      // Large rows and the ones after them do not fit into the memory together.
      if (isLarge) setDatasetState({ status: 'loading' });
    };
  }, [
    clearPendingBinSizeState,
    histMode,
    isLarge,
    mixedTableFixtureUrl,
    recordLastBinSizeCycle,
    hasRowsParam,
    schemaFixtureDataUrl,
    schemaFixtureUrl,
    tableMode,
    webgpuPointCount,
    webgpuStreamingKind,
  ]);

  const clientViewBinding = useMemo<HistogramClientViewBinding | undefined>(() => {
    if (datasetState.status !== 'loaded' || datasetState.streamingSource !== undefined || histMode !== 'histogram' || datasetState.columns === undefined) return undefined;
    const { clientFields: fields, columns, largeFields } = datasetState;
    if (largeFields !== undefined) return { view: createHistogramClientDataView({ columns, ...getLargeViewOptions('histogram', largeFields) }) };
    if (fields === undefined) return undefined;
    return { view: createHistogramClientDataView({ columns, datasetKey: 'histogram-webgpu-demo',
      fields }) };
  }, [datasetState, histMode]);
  useDisposeClientView(clientViewBinding?.view);
  const binSizes = useMemo(() => {
    if (datasetState.status !== 'loaded' || histMode !== 'histogram') {
      return [];
    }
    return createRouteBinSizes(datasetState.spec, binSizeSearchParams);
  }, [binSizeSearchParams, datasetState, histMode]);
  const viewportSearchKey = useMemo(
    () => createHistogramViewportSearchKey(searchParams),
    [searchParams],
  );
  const activeContinuousSubplotId = useMemo(
    () =>
      resolveContinuousBinTargetSubplotId(
        datasetState.status === 'loaded' ? datasetState.spec : null,
        snapshot?.activeSubplotId ?? null,
        focusedSubplotId,
      ),
    [datasetState, focusedSubplotId, snapshot?.activeSubplotId],
  );
  const activeRequestedBinSize = useMemo(
    () =>
      activeContinuousSubplotId === null
        ? null
        : pendingBinSizeBySubplot[activeContinuousSubplotId]?.binSize ??
          snapshot?.binSizes.find(
            (candidate) => candidate.subplotId === activeContinuousSubplotId,
          )?.binSize ??
          binSizes.find((candidate) => candidate.subplotId === activeContinuousSubplotId)
            ?.binSize ??
          null,
    [activeContinuousSubplotId, binSizes, pendingBinSizeBySubplot, snapshot?.binSizes],
  );
  const activeContinuousBinResolution = useMemo(
    () =>
      activeContinuousSubplotId === null
        ? null
        : resolveHistogramContinuousBinResolutionForSubplot(
            snapshot?.aggregation,
            activeContinuousSubplotId,
          ),
    [activeContinuousSubplotId, snapshot?.aggregation],
  );

  const initialViewport = useMemo(() => {
    if (datasetState.status !== 'loaded') {
      return null;
    }
    // For raw data, derive the URL viewport from the engine's first result.
    // Building it here as well would repeat the full aggregation.
    const aggregation = histMode === 'bar' ? datasetState.aggregation ?? null : null;
    if (aggregation === null) {
      return null;
    }
    const fallbackViewport = createDefaultHistogramViewport(aggregation);
    if (viewportSearchKey === '') {
      return fallbackViewport;
    }
    return parseHistogramViewportSearchParams(
      new URLSearchParams(viewportSearchKey),
      fallbackViewport,
    );
  }, [
    datasetState,
    histMode,
    viewportSearchKey,
  ]);

  const scheduleMembershipMaterialization = useCallback(
    (
      targetPlot: HistogramPlotInstance,
      subplotId?: HistogramSubplotId,
      requestedAt?: number,
    ): void => {
      // WebGPU defers membership itself. WebGL2 materializes it after a pause.
      if (targetPlot.renderer === 'webgpu') {
        if (subplotId !== undefined) clearPendingBinSizeState(subplotId);
        return;
      }
      if (pendingMembershipMaterializeRef.current !== 0) {
        window.clearTimeout(pendingMembershipMaterializeRef.current);
      }
      if (subplotId !== undefined) {
        updatePendingBinSizeState((current) => {
          const pendingState = current[subplotId];
          if (pendingState === undefined) {
            return current;
          }
          return {
            ...current,
            [subplotId]: {
              ...pendingState,
              status: 'finalizing-membership',
            },
          };
        });
      }
      pendingMembershipMaterializeRef.current = window.setTimeout(() => {
        pendingMembershipMaterializeRef.current = 0;
        const startedAt = performance.now();
        targetPlot.commands.materializeVisibleMembership();
        const updatedSnapshot = targetPlot.commands.getStateSnapshot();
        setSnapshot(updatedSnapshot);
        if (subplotId !== undefined) {
          clearPendingBinSizeState(subplotId);
          const resolution = resolveHistogramContinuousBinResolutionForSubplot(
            updatedSnapshot.aggregation,
            subplotId,
          );
          const previous = lastBinSizeCycleRef.current;
          if (
            previous !== null &&
            previous.subplotId === subplotId &&
            requestedAt !== undefined
          ) {
            recordLastBinSizeCycle({
              ...previous,
              effectiveBinSize: resolution?.effectiveBinSize ?? previous.effectiveBinSize,
              membershipFinalizeMs: performance.now() - startedAt,
              observableMs: performance.now() - requestedAt,
              requestedVisibleBinCount:
                resolution?.requestedVisibleBinCount ?? previous.requestedVisibleBinCount,
              status: resolution?.status ?? previous.status,
              visibleBinCount:
                resolution?.effectiveVisibleBinCount ?? previous.visibleBinCount,
            });
          }
        }
      }, BIN_SIZE_FINALIZE_DEBOUNCE_MS);
    },
    [
      clearPendingBinSizeState,
      recordLastBinSizeCycle,
      updatePendingBinSizeState,
    ],
  );

  const queueBinSizeUpdate = useCallback(
    (input: {
      debounceMs?: number;
      requestedBinSize: number;
      subplotId: HistogramSubplotId;
    }): boolean => {
      const plot = plotRef.current;
      if (
        plot === null ||
        datasetState.status !== 'loaded' ||
        histMode !== 'histogram' ||
        !Number.isFinite(input.requestedBinSize) ||
        input.requestedBinSize <= 0
      ) {
        return false;
      }
      if (pendingMembershipMaterializeRef.current !== 0) {
        window.clearTimeout(pendingMembershipMaterializeRef.current);
        pendingMembershipMaterializeRef.current = 0;
      }
      const requestedAt = performance.now();
      const nextBinSize = clampPositiveNumber(input.requestedBinSize);
      updatePendingBinSizeState((current) => ({
        ...current,
        [input.subplotId]: {
          binSize: nextBinSize,
          requestedAt,
          status: 'queued',
        },
      }));
      const existingTimerId = pendingBinSizeTimersRef.current.get(input.subplotId);
      if (existingTimerId !== undefined) {
        window.clearTimeout(existingTimerId);
      }
      pendingBinSizeTimersRef.current.set(
        input.subplotId,
        window.setTimeout(() => {
          pendingBinSizeTimersRef.current.delete(input.subplotId);
          updatePendingBinSizeState((current) => {
            const pendingState = current[input.subplotId];
            if (pendingState === undefined) {
              return current;
            }
            return {
              ...current,
              [input.subplotId]: {
                ...pendingState,
                status: 'computing',
              },
            };
          });
          window.setTimeout(() => {
            const computeStartedAt = performance.now();
            const nextParams = updateBinSizeSearchParams(
              searchParamsRef.current,
              input.subplotId,
              nextBinSize,
            );
            const nextBinSizes = createRouteBinSizes(datasetState.spec, nextParams);
            plot.commands.setBinSizes({
              binSizes: nextBinSizes,
              materializeMembership: false,
            });
            const updatedSnapshot = plot.commands.getStateSnapshot();
            const resolution = resolveHistogramContinuousBinResolutionForSubplot(
              updatedSnapshot.aggregation,
              input.subplotId,
            );
            lastCommittedViewportRef.current = updatedSnapshot.viewport;
            recordLastBinSizeCycle({
              computeMs: performance.now() - computeStartedAt,
              debounceMs: Math.max(0, computeStartedAt - requestedAt),
              effectiveBinSize: resolution?.effectiveBinSize ?? null,
              membershipFinalizeMs: null,
              observableMs: Math.max(0, performance.now() - requestedAt),
              requestedBinSize: nextBinSize,
              requestedVisibleBinCount: resolution?.requestedVisibleBinCount ?? null,
              status: resolution?.status ?? 'pending',
              subplotId: input.subplotId,
              visibleBinCount: resolution?.effectiveVisibleBinCount ?? null,
            });
            setSnapshot(updatedSnapshot);
            cancelPendingViewportWrite();
            const nextViewportParams = writeHistogramViewportSearchParams(
              nextParams,
              updatedSnapshot.viewport,
            );
            recordRouteWrittenViewport(
              nextViewportParams,
              updatedSnapshot.viewport,
              viewportCommitSeqRef.current,
              'engine',
            );
            setSearchParams(() => nextViewportParams, { replace: false });
            plot.commands.render();
            scheduleMembershipMaterialization(
              plot,
              input.subplotId,
              requestedAt,
            );
          }, 0);
        }, input.debounceMs ?? BIN_SIZE_APPLY_DEBOUNCE_MS),
      );
      return true;
    },
    [
      datasetState,
      histMode,
      recordLastBinSizeCycle,
      scheduleMembershipMaterialization,
      cancelPendingViewportWrite,
      recordRouteWrittenViewport,
      setSearchParams,
      updatePendingBinSizeState,
    ],
  );

  useEffect(() => {
    const host = hostRef.current;
    if (host === null || datasetState.status !== 'loaded') {
      return;
    }

    const carried = carriedSelectionRef.current?.dataset === datasetState &&
      datasetState.streamingSource === undefined
      ? carriedSelectionRef.current
      : null;
    carriedSelectionRef.current = null;
    const clearVersion = selectionClearVersionRef.current;
    const clearedDuringStartup = () => selectionClearVersionRef.current !== clearVersion;
    const commonOptions = {
      aggregation: datasetState.aggregation,
      axisMode: interactionAxis,
      binSizes,
      columns: datasetState.columns,
      mode: selectionMode,
      overlayClassName: 'histogram-fast-engine-overlay',
      preserveDrawingBuffer,
      selectedSourceIndices: carried?.sourceIndices ?? initialSelectedSourceIndices,
      spec: datasetState.spec,
      theme: histogramTheme,
      viewport: initialViewport ?? undefined,
    };
    createdOptionsRef.current = { binSizes, focusedSubplotId, theme: histogramTheme };
    let disposed = false;
    const creation = new AbortController();
    let mountedPlot: HistogramPlotInstance | null = null;
    let streamingPlot: Awaited<
      ReturnType<typeof createHistogramStreamingPlot>
    > | null = null;
    let binding: { dispose(): void } | null = null;
    let subscriptions: Array<() => void> = [];

    const createAndAttachPlot = async () => {
      const plot: HistogramPlotInstance =
        datasetState.streamingSource !== undefined
          ? await createHistogramStreamingPlot(host, {
              renderer: requestedRenderer, signal: creation.signal,
              aggregationBackend: webgpuAggregationBackend,
              axisMode: commonOptions.axisMode,
              binSizes: commonOptions.binSizes,
              dataSource: datasetState.streamingSource,
              focusedSubplotId,
              mode: commonOptions.mode,
              onStreamProgress: (progress) => {
                if (disposed) return;
                setStreamProgress(progress);
                if (streamingPlot !== null) {
                  streamedColumnsRef.current = streamingPlot.streaming.getColumns();
                }
                if (mountedPlot !== null) {
                  setSnapshot(mountedPlot.commands.getStateSnapshot());
                }
              },
              overlayClassName: commonOptions.overlayClassName,
              preserveDrawingBuffer: commonOptions.preserveDrawingBuffer,
              selectedSourceIndices: commonOptions.selectedSourceIndices,
              theme: commonOptions.theme,
              viewport: commonOptions.viewport,
              viewportPolicy: commonOptions.viewport === undefined ? 'expand' : 'preserve',
            }).then((createdPlot) => {
              if (disposed) return createdPlot;
              streamingPlot = createdPlot;
              streamedColumnsRef.current = createdPlot.streaming.getColumns();
              setStreamProgress(createdPlot.streaming.getProgress());
              return createdPlot;
            })
          : await createHistogramPlot(host, {
              ...commonOptions,
              aggregationBackend: webgpuAggregationBackend,
              clientView: clientViewBinding,
              focusedSubplotId,
              renderer: requestedRenderer,
              signal: creation.signal,
            });
      if (disposed) {
        plot.dispose();
        return;
      }
      if (streamingPlot !== null && [...searchParamsRef.current.keys()].some(
        (key) => key.startsWith(`${HISTOGRAM_VIEWPORT_PREFIX}.`),
      )) {
        plot.update({ viewport: parseHistogramViewportSearchParams(
          searchParamsRef.current, plot.commands.getDataViewport(),
        ) });
      }
      // Keep the demo's WebGL2 canvas styling; WebGPU keeps its own class.
      if (plot.renderer === 'webgl2') plot.canvas.classList.add('histogram-fast-webgl-canvas');
      mountedPlot = plot;
    plotRef.current = plot;
    setResolvedRenderer(plot.renderer);
    setStreamingViewport(getStreamingViewport(plot));
    binding = plot.use(
      createDefaultHistogramBindings({
        suppressContextMenu: true,
      }),
    );
    subscriptions = [
      plot.on('renderstatechange', (event) => {
        setRendererState({ message: event.message, status: event.state });
        readAggregationDiagnostics(plot);
      }),
      plot.on('metrics', (event) => {
        handleMetrics(event);
        readAggregationDiagnostics(plot);
      }),
      plot.on('hoverchange', () => setSnapshot(plot.commands.getStateSnapshot())),
      plot.on('measurementchange', (event) => {
        setMeasurement(event);
        setSnapshot(plot.commands.getStateSnapshot());
      }),
      plot.on('selectionchange', (event) => {
        setSelection(event);
        setSnapshot(plot.commands.getStateSnapshot());
      }),
      plot.on('viewportchange', ({ phase, reason, viewport }) => {
        if (reason === 'stream') {
          const updated = plot.commands.getStateSnapshot();
          lastCommittedViewportRef.current = updated.viewport;
          setSnapshot(updated);
          return;
        }
        if (phase === 'preview') {
          setSnapshot((current) =>
            current === null
              ? plot.commands.getStateSnapshot()
              : {
                  ...current,
                  viewport,
                },
          );
          return;
        }
        const updatedSnapshot = plot.commands.getStateSnapshot();
        setSnapshot(updatedSnapshot);
        if (phase === 'commit') {
          viewportCommitSeqRef.current += 1;
          const applySource = lastViewportApplySourceRef.current ?? 'engine';
          lastViewportApplySourceRef.current = null;
          setViewportSyncDiagnostics({
            lastViewportApplySource: applySource,
            lastViewportWriteSeq: lastRouteWrittenViewportSeqRef.current,
            viewportCommitSeq: viewportCommitSeqRef.current,
          });
          recordCommittedViewportForUndo(viewport, reason);
          writeViewportToUrl(viewport, reason === 'wheel', viewportCommitSeqRef.current);
          if (hasPendingHistogramAggregationMembership(updatedSnapshot.aggregation)) {
            scheduleMembershipMaterialization(plot);
          }
        }
      }),
      plot.on('overlaychange', (event) => {
        setOverlays(event.overlays);
        setSnapshot(plot.commands.getStateSnapshot());
      }),
      plot.on('activeplotchange', () => setSnapshot(plot.commands.getStateSnapshot())),
      plot.on('cursorchange', () => setSnapshot(plot.commands.getStateSnapshot())),
      plot.on('binsizeadjustrequest', (event) => {
        if (
          histMode !== 'histogram' ||
          event.subplotId === undefined ||
          event.binSize?.mode !== 'continuous'
        ) {
          return;
        }
        const currentBinSize =
          pendingBinSizeBySubplotRef.current[event.subplotId]?.binSize ??
          event.binSize?.binSize ??
          plot.commands.getStateSnapshot().binSizes.find(
            (candidate) => candidate.subplotId === event.subplotId,
          )?.binSize ??
          binSizes.find((candidate) => candidate.subplotId === event.subplotId)?.binSize;
        if (currentBinSize === null || currentBinSize === undefined) {
          return;
        }
        queueBinSizeUpdate({
          requestedBinSize: adjustRawBinSize(event.delta, currentBinSize, currentBinSize),
          subplotId: event.subplotId,
        });
      }),
      plot.on('viewportundorequest', () => {
        cancelPendingViewportWrite();
        const previousViewport =
          viewportHistoryRef.current[viewportHistoryRef.current.length - 1] ?? null;
        if (previousViewport !== null) {
          suppressViewportHistoryRef.current = true;
          lastViewportApplySourceRef.current = 'undo';
          plot.commands.setViewport(previousViewport, 'programmatic');
          return;
        }
      }),
    ];
    // The engine resizes its canvas independently. Refresh the sibling SVG
    // from the same layout so labels and hit areas stay aligned on rotation.
    const overlayResize = new ResizeObserver(() => {
      if (!disposed) setSnapshot(plot.commands.getStateSnapshot());
    });
    overlayResize.observe(host);
    subscriptions.push(() => overlayResize.disconnect());
    const mountedSnapshot = plot.commands.getStateSnapshot();
    resetViewportSeedRef.current = getDefaultViewportOnDemand(mountedSnapshot.aggregation);
    lastCommittedViewportRef.current = mountedSnapshot.viewport;
    viewportHistoryRef.current = [];
    suppressViewportHistoryRef.current = false;
    viewportCommitSeqRef.current = 0;
    lastRouteWrittenViewportSeqRef.current = null;
    lastRouteWrittenViewportSearchKeyRef.current = '';
    lastViewportApplySourceRef.current = null;
    setViewportSyncDiagnostics({
      lastViewportApplySource: null,
      lastViewportWriteSeq: null,
      viewportCommitSeq: 0,
    });
    setSnapshot(mountedSnapshot);
    readAggregationDiagnostics(plot);
    setRendererState({
      message: mountedSnapshot.render.renderStateMessage,
      status: mountedSnapshot.render.renderState,
    });
    // A new plot starts without measurements or descriptor overlays.
    setMeasurement(null);
    setOverlays(plot.commands.getOverlays());
    const carriedDescriptors = carried?.event?.binDescriptors ?? [];
    if (clearedDuringStartup()) {
      // "Clear selection" ran while this plot was starting; drop what it was created with.
      plot.commands.clearSelection();
      setSelection(null);
    } else if (carried !== null && carried.sourceIndices.length === 0 && carriedDescriptors.length > 0) {
      // Pre-aggregated bars have no source rows, so restore the selection by bin.
      setSelection(plot.commands.selectBins({ binDescriptors: carriedDescriptors }) ?? carried.event);
    } else if (carried !== null) {
      setSelection(carried.sourceIndices.length === 0 ? null : carried.event ?? {
        binDescriptors: [],
        filters: [],
        kind: 'replace',
        selectedBinCount: 0,
        selectedSourceCount: carried.sourceIndices.length,
        sourceIndices: carried.sourceIndices,
        sourceIndicesAvailable: true,
        tool: 'rectangle',
        viewport: mountedSnapshot.viewport,
      });
    } else if (datasetState.streamingSource !== undefined) {
      // A restarted stream starts without the previous selection.
      setSelection(null);
    }
    if (carried === null && initialSelectedSourceIndices.length > 0 && !clearedDuringStartup()) {
      setSelection({
        binDescriptors: [],
        filters: [],
        kind: 'replace',
        selectedBinCount: 0,
        selectedSourceCount: initialSelectedSourceIndices.length,
        sourceIndices: initialSelectedSourceIndices,
        sourceIndicesAvailable: true,
        tool: 'rectangle',
        viewport: plot.commands.getStateSnapshot().viewport,
      });
    }
    plot.commands.render();
    setPlotVersion((version) => version + 1);
      if ('streaming' in plot) {
        const streamingPlot = plot as Awaited<
          ReturnType<typeof createHistogramStreamingPlot>
        >;
        const captureFinalColumns = () => {
          if (disposed) return;
          streamedColumnsRef.current = streamingPlot.streaming.getColumns();
          setSnapshot(streamingPlot.commands.getStateSnapshot());
        };
        if (streamingPlot.streaming.getProgress().complete) captureFinalColumns();
        void streamingPlot.streaming.done.then(captureFinalColumns).catch((error: unknown) => {
          if (disposed) return;
          setRendererState({
            message: error instanceof Error ? error.message : 'Unknown streaming error.',
            status: 'error',
          });
        });
      }
    };
    void createAndAttachPlot().catch((error: unknown) => {
      if (disposed) return;
      setRendererState({
        message: error instanceof Error ? error.message : 'Unknown plot startup error.',
        status: 'error',
      });
    });

    function readAggregationDiagnostics(plot: HistogramPlotInstance): void {
      setAggregationDiagnostics(plot.getAggregationDiagnostics?.() ?? null);
      setPlotDiagnostics(plot.getDiagnostics());
    }

    function writeViewportToUrl(
      viewport: HistogramViewport,
      debounced: boolean,
      seq: number,
    ): void {
      lastCommittedViewportRef.current = viewport;
      cancelPendingViewportWrite();
      cancelPendingViewportReconcile();

      const write = () => {
        if (seq !== viewportCommitSeqRef.current) {
          return;
        }
        setSearchParams((currentParams) => {
          const nextParams = writeHistogramViewportSearchParams(currentParams, viewport);
          recordRouteWrittenViewport(nextParams, viewport, seq, 'engine');
          return nextParams;
        }, { replace: false });
      };

      if (!debounced) {
        write();
        return;
      }
      pendingViewportWriteRef.current = window.setTimeout(() => {
        pendingViewportWriteRef.current = 0;
        write();
      }, VIEWPORT_WRITE_DEBOUNCE_MS);
    }

    return () => {
      disposed = true;
      creation.abort();
      cancelPendingViewportWrite();
      cancelPendingViewportReconcile();
      if (pendingMembershipMaterializeRef.current !== 0) {
        window.clearTimeout(pendingMembershipMaterializeRef.current);
        pendingMembershipMaterializeRef.current = 0;
      }
      clearPendingBinSizeState();
      if (mountedPlot === null && carried !== null && !clearedDuringStartup()) {
        // The replacement never mounted; keep the selection for the next attempt.
        carriedSelectionRef.current = carried;
      }
      if (mountedPlot !== null && datasetState.streamingSource === undefined) {
        // Resolve a deferred gesture so the replacement plot gets exact rows.
        const selectedRows = mountedPlot.commands.getStateSnapshot().selectedSourceIndices;
        // A replaced plot has rows but no gesture; keep the sidebar event (bins,
        // filters) while it still describes those rows.
        const current = selectionRef.current;
        const event = mountedPlot.commands.materializeSelectionSourceIndices() ??
          (current !== null && haveSameRows(current.sourceIndices, selectedRows) ? current : null);
        carriedSelectionRef.current = {
          dataset: datasetState,
          event,
          sourceIndices: event?.sourceIndices ?? selectedRows,
        };
      }
      binding?.dispose();
      for (const unsubscribe of subscriptions) {
        unsubscribe();
      }
      mountedPlot?.dispose();
      setAggregationDiagnostics(null);
      setPlotDiagnostics(null);
      if (plotRef.current === mountedPlot) {
        setResolvedRenderer(null);
        plotRef.current = null;
        setStreamingViewport(null);
        resetViewportSeedRef.current = null;
      }
    };
  // The plot instance is recreated only for dataset/host lifecycle changes.
  // Bin sizes, viewport, interaction mode, and theme flow through the focused
  // update effects below to avoid tearing down the WebGL lifecycle on every
  // route-state change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    clientViewBinding,
    datasetState,
    handleMetrics,
    initialSelectedSourceIndices,
    preserveDrawingBuffer,
    requestedRenderer,
    scheduleMembershipMaterialization,
    setSearchParams,
    clearPendingBinSizeState,
    cancelPendingViewportReconcile,
    cancelPendingViewportWrite,
    queueBinSizeUpdate,
    recordCommittedViewportForUndo,
    recordRouteWrittenViewport,
    webgpuAggregationBackend,
  ]);

  useEffect(() => {
    const axes = plotRef.current?.use(createDefaultHistogramAxes({
      formatTick: ({ label }) => t.known(label),
      title: ({ parameter, parameterKey }) => t.known(`# ${formatHistogramAxisTitle(parameter, parameterKey)}`),
    }));
    return () => axes?.dispose();
  }, [plotVersion, t]);

  const updatedPlotVersionRef = useRef(0);
  useEffect(() => {
    const plot = plotRef.current;
    if (plot === null || datasetState.status !== 'loaded') {
      return;
    }
    // A new streaming plot starts from the options it was created with.
    // Re-sending the viewport would pin it before the stream has grown, so only
    // apply options that changed while the plot was starting.
    const newPlot = updatedPlotVersionRef.current !== plotVersion;
    updatedPlotVersionRef.current = plotVersion;
    if (newPlot && datasetState.streamingSource !== undefined) {
      const created = createdOptionsRef.current;
      const changed = {
        ...(created?.binSizes !== binSizes ? { binSizes } : {}),
        ...(created?.focusedSubplotId !== focusedSubplotId ? { focusedSubplotId } : {}),
        ...(created?.theme !== histogramTheme ? { theme: histogramTheme } : {}),
      };
      if (Object.keys(changed).length > 0) {
        plot.update(changed);
        setSnapshot(plot.commands.getStateSnapshot());
        plot.commands.render();
      }
      return;
    }
    const currentSnapshot = plot.commands.getStateSnapshot();
    const preserveViewport = areHistogramBinSizeStatesEqual(
      currentSnapshot.binSizes,
      binSizes,
    );
    plot.update({
      binSizes,
      ...(histMode === 'bar' ? { aggregation: datasetState.aggregation } : {}),
      ...(datasetState.streamingSource === undefined
        ? { columns: datasetState.columns, spec: datasetState.spec }
        : {}),
      focusedSubplotId,
      theme: histogramTheme,
      ...(preserveViewport ? { viewport: currentSnapshot.viewport } : {}),
    });
    const updatedSnapshot = plot.commands.getStateSnapshot();
    lastCommittedViewportRef.current = updatedSnapshot.viewport;
    setSnapshot(updatedSnapshot);
    setRendererState({
      message: updatedSnapshot.render.renderStateMessage,
      status: updatedSnapshot.render.renderState,
    });
    plot.commands.render();
  }, [
    binSizes,
    datasetState,
    focusedSubplotId,
    histMode,
    histogramTheme,
    plotVersion,
  ]);

  useEffect(() => {
    const plot = plotRef.current;
    if (plot === null || datasetState.status !== 'loaded') {
      return;
    }
    plot.update({
      axisMode: interactionAxis,
      mode: selectionMode,
    });
    setSnapshot(plot.commands.getStateSnapshot());
  }, [datasetState.status, interactionAxis, plotVersion, selectionMode]);

  const syncedPlotVersionRef = useRef(0);
  const streamingDataset =
    datasetState.status === 'loaded' && datasetState.streamingSource !== undefined;
  useEffect(() => {
    const plot = plotRef.current;
    if (plot === null || datasetState.status !== 'loaded') {
      return;
    }
    // Plot creation applies a streaming URL viewport itself.
    const newPlot = syncedPlotVersionRef.current !== plotVersion;
    syncedPlotVersionRef.current = plotVersion;
    if (newPlot && streamingDataset) return;
    // And without a viewport in the URL, a new plot shows its default one.
    if (newPlot && histMode === 'histogram' && viewportSearchKey === '') {
      pendingViewportSyncRef.current = null;
      return;
    }
    const routeViewport =
      initialViewport ??
      (
        histMode === 'histogram'
          ? parseHistogramViewportSearchParams(
              new URLSearchParams(viewportSearchKey),
              getDefaultViewportOnDemand(
                plot.commands.getStateSnapshot().aggregation,
              ),
            )
          : null
      );
    if (routeViewport === null) {
      return;
    }
    const currentViewport = plot.commands.getStateSnapshot().viewport;
    const routeOwnsSearchKey =
      lastRouteWrittenViewportSearchKeyRef.current !== '' &&
      lastRouteWrittenViewportSearchKeyRef.current === viewportSearchKey;
    if (
      routeOwnsSearchKey &&
      ((pendingViewportSyncRef.current !== null &&
        areHistogramViewportsApproximatelyEqual(
          pendingViewportSyncRef.current,
          routeViewport,
        )) ||
        areHistogramViewportsApproximatelyEqual(currentViewport, routeViewport))
    ) {
      pendingViewportSyncRef.current = null;
      return;
    }
    if (areHistogramViewportsApproximatelyEqual(currentViewport, routeViewport)) {
      pendingViewportSyncRef.current = null;
      return;
    }
    pendingViewportSyncRef.current = null;
    cancelPendingViewportWrite();
    cancelPendingViewportReconcile();
    viewportHistoryRef.current = [];
    suppressViewportHistoryRef.current = false;
    lastViewportApplySourceRef.current = 'external-url';
    plot.update({ viewport: routeViewport });
    const updatedSnapshot = plot.commands.getStateSnapshot();
    lastCommittedViewportRef.current = updatedSnapshot.viewport;
    setSnapshot(updatedSnapshot);
    plot.commands.render();
  }, [
    cancelPendingViewportReconcile,
    cancelPendingViewportWrite,
    datasetState.status,
    histMode,
    initialViewport,
    plotVersion,
    streamingDataset,
    viewportSearchKey,
  ]);

  // Reading the counts of millions of rows before they are there stops the page, so only the open panel and tests do it.
  const [showsMetrics, setShowsMetrics] = useState(false);
  const readDiagnostics = useMemo(
    () => {
      let diagnostics: ReturnType<typeof createDiagnostics> | undefined;
      return () => diagnostics ??= createDiagnostics(t, {
        activeContinuousBinResolution,
        activeContinuousSubplotId,
        activeRequestedBinSize,
        lastBinSizeCycle,
        pendingBinSizeBySubplot,
        datasetState,
        histMode,
        hover,
        interactionAxis,
        measurement,
        metrics,
        rendererState,
        selectionMode,
        selection,
        snapshot,
        tableMode,
        viewportSyncDiagnostics,
        aggregationDiagnostics,
        plotDiagnostics,
      });
    },
    [
      t,
      activeContinuousBinResolution,
      activeContinuousSubplotId,
      activeRequestedBinSize,
      lastBinSizeCycle,
      pendingBinSizeBySubplot,
      datasetState,
      histMode,
      hover,
      interactionAxis,
      measurement,
      metrics,
      rendererState,
      selectionMode,
      selection,
      snapshot,
      tableMode,
      viewportSyncDiagnostics,
      aggregationDiagnostics,
      plotDiagnostics,
    ],
  );
  const selectionCallbackPreview = useMemo(
    () => serializeHistogramSelectionCallbackPreview(selection),
    [selection],
  );

  useEffect(() => {
    if (!import.meta.env.DEV) {
      return;
    }
    window.__histogramFastBenchmarkTestHook = {
      getLastMetrics: () => metrics,
      getMetricHistory: () => metricsHistoryRef.current.slice(),
      getRouteState: () => readDiagnostics().routeState,
      selectRectangleForBenchmark: () => selectRectangleForBenchmark(plotRef.current),
      serializeSelectedIdsForBenchmark: () =>
        serializeSelectedIdsForBenchmark(plotRef.current, datasetState, selection),
      serializeSelectedRecordsForBenchmark: () =>
        serializeSelectedRecordsForBenchmark(plotRef.current, datasetState, selection),
      setRawBinSizeForBenchmark: (binSize) => {
        clearPendingBinSizeState();
        if (pendingMembershipMaterializeRef.current !== 0) {
          window.clearTimeout(pendingMembershipMaterializeRef.current);
          pendingMembershipMaterializeRef.current = 0;
        }
        const targetSubplotId = resolveContinuousBinTargetSubplotId(
          datasetState.status === 'loaded' ? datasetState.spec : null,
          plotRef.current?.commands.getStateSnapshot().activeSubplotId ?? null,
          focusedSubplotId,
        );
        if (
          datasetState.status !== 'loaded' ||
          histMode !== 'histogram' ||
          targetSubplotId === null ||
          !Number.isFinite(binSize) ||
          binSize <= 0
        ) {
          return false;
        }
        const plot = plotRef.current;
        if (plot === null) {
          return false;
        }
        const requestedAt = performance.now();
        const nextBinSize = clampPositiveNumber(binSize);
        const nextParams = updateBinSizeSearchParams(
          searchParamsRef.current,
          targetSubplotId,
          nextBinSize,
        );
        const nextBinSizes = createRouteBinSizes(datasetState.spec, nextParams);
        const computeStartedAt = performance.now();
        plot.commands.setBinSizes({
          binSizes: nextBinSizes,
          materializeMembership: false,
        });
        const computedSnapshot = plot.commands.getStateSnapshot();
        const resolution = resolveHistogramContinuousBinResolutionForSubplot(
          computedSnapshot.aggregation,
          targetSubplotId,
        );
        const computeMs = performance.now() - computeStartedAt;
        lastCommittedViewportRef.current = computedSnapshot.viewport;
        setSnapshot(computedSnapshot);
        cancelPendingViewportWrite();
        const nextViewportParams = writeHistogramViewportSearchParams(
          nextParams,
          computedSnapshot.viewport,
        );
        recordRouteWrittenViewport(
          nextViewportParams,
          computedSnapshot.viewport,
          viewportCommitSeqRef.current,
          'engine',
        );
        setSearchParams(() => nextViewportParams, { replace: true });
        plot.commands.render();
        const membershipStartedAt = performance.now();
        plot.commands.materializeVisibleMembership();
        const finalizedSnapshot = plot.commands.getStateSnapshot();
        setSnapshot(finalizedSnapshot);
        recordLastBinSizeCycle({
          computeMs,
          debounceMs: 0,
          effectiveBinSize: resolution?.effectiveBinSize ?? null,
          membershipFinalizeMs: performance.now() - membershipStartedAt,
          observableMs: performance.now() - requestedAt,
          requestedBinSize: nextBinSize,
          requestedVisibleBinCount: resolution?.requestedVisibleBinCount ?? null,
          status: resolution?.status ?? 'pending',
          subplotId: targetSubplotId,
          visibleBinCount: resolution?.effectiveVisibleBinCount ?? null,
        });
        return true;
      },
    };
    window.__histogramFastRouteStateTestHook = () => readDiagnostics().routeState;
    window.__histogramFastSelectionTestHook = () => selection;
    window.__histogramFastHoverTestHook = () => hover;
    window.__histogramFastMeasurementTestHook = () => measurement;
    return () => {
      delete window.__histogramFastBenchmarkTestHook;
      delete window.__histogramFastRouteStateTestHook;
      delete window.__histogramFastSelectionTestHook;
      delete window.__histogramFastHoverTestHook;
      delete window.__histogramFastMeasurementTestHook;
    };
  }, [
    clearPendingBinSizeState,
    datasetState,
    focusedSubplotId,
    histMode,
    hover,
    measurement,
    metrics,
    queueBinSizeUpdate,
    readDiagnostics,
    recordLastBinSizeCycle,
    recordRouteWrittenViewport,
    cancelPendingViewportWrite,
    setSearchParams,
    selection,
  ]);

  const updateSearchParam = useCallback(
    (key: string, value: string | null) => {
      setSearchParams(
        (currentParams) => {
          const nextParams = new URLSearchParams(currentParams);
          if (value === null || value === '') {
            nextParams.delete(key);
          } else {
            nextParams.set(key, value);
          }
          return nextParams;
        },
      );
      const plot = plotRef.current;
      if (plot === null) {
        return;
      }
      if (key === 'mode' && isHistogramSelectionMode(value)) {
        plot.update({ mode: value });
        setSnapshot(plot.commands.getStateSnapshot());
      } else if (key === 'axis' && isInteractionAxis(value)) {
        plot.update({ axisMode: value });
        setSnapshot(plot.commands.getStateSnapshot());
      }
    },
    [setSearchParams],
  );

  // Other rows start the page anew, see `DataPage`.
  const openRows = useCallback((change: (params: URLSearchParams) => void) => {
    const next = new URLSearchParams(window.location.search);
    change(next);
    setRouterSearchParams(next);
  }, [setRouterSearchParams]);

  const selectHistogramMode = useCallback((mode: HistogramRouteMode) => {
    if (mode === histMode) return;
    openRows((params) => {
      if (mode === 'histogram') {
        params.delete(HISTOGRAM_MODE_PARAM);
      } else {
        params.set(HISTOGRAM_MODE_PARAM, mode);
        params.delete('webgpuData');
      }
    });
  }, [histMode, openRows]);

  const selectWebgpuAggregationBackend = useCallback(
    (backend: AggregationBackend) => {
      if (backend === webgpuAggregationBackend) return;
      openRows((params) => {
        if (backend === 'auto') params.delete(AGGREGATION_BACKEND_PARAM);
        else params.set(AGGREGATION_BACKEND_PARAM, backend);
      });
    },
    [openRows, webgpuAggregationBackend],
  );

  const resetViewport = useCallback(() => {
    const plot = plotRef.current;
    const streaming = getStreamingViewport(plot);
    if (streaming !== null) {
      cancelPendingViewportWrite();
      cancelPendingViewportReconcile();
      viewportHistoryRef.current = [];
      pendingViewportSyncRef.current = null;
      plot?.update({ focusedSubplotId: null });
      streaming.setViewportFollowing(true);
      setSearchParams((currentParams) => {
        const nextParams = new URLSearchParams(currentParams);
        nextParams.delete(HISTOGRAM_FOCUSED_SUBPLOT_PARAM);
        return nextParams;
      });
      return;
    }
    const resetSeed = resetViewportSeedRef.current;
    if (plot === null || resetSeed === null) {
      return;
    }

    // A transformed field may be far outside the original viewport. Seed the
    // aggregation from the complete resident domain before fitting its bins.
    const fitSeed = { subplotById: { ...cloneHistogramViewport(resetSeed).subplotById } };
    if (clientViewBinding !== undefined) {
      for (const subplot of plot.commands.getStateSnapshot().aggregation.subplots) {
        const domain = subplot.domain;
        const previous = fitSeed.subplotById[subplot.subplotId];
        if (domain !== undefined && previous !== undefined) {
          const padding = Math.max(domain.max - domain.min, 1) * 0.05;
          fitSeed.subplotById[subplot.subplotId] = { ...previous, x: { min: domain.min - padding, max: domain.max + padding } };
        }
      }
    }
    cancelPendingViewportWrite();
    cancelPendingViewportReconcile();
    viewportHistoryRef.current = [];
    pendingViewportSyncRef.current = null;
    suppressViewportHistoryRef.current = false;
    lastViewportApplySourceRef.current = 'reset';
    plot.update({
      focusedSubplotId: null,
      viewport: fitSeed,
    });
    const fullAggregation = plot.commands.getStateSnapshot().aggregation;
    const defaultViewport = createDefaultHistogramViewport(fullAggregation);
    resetViewportSeedRef.current = cloneHistogramViewport(defaultViewport);
    plot.update({
      focusedSubplotId: null,
      viewport: defaultViewport,
    });
    const updatedSnapshot = plot.commands.getStateSnapshot();
    lastCommittedViewportRef.current = updatedSnapshot.viewport;
    setSnapshot(updatedSnapshot);
    plot.commands.render();

    setSearchParams((currentParams) => {
      const nextParams = new URLSearchParams(currentParams);
      nextParams.delete(HISTOGRAM_FOCUSED_SUBPLOT_PARAM);
      for (const key of [...nextParams.keys()]) {
        if (key.startsWith(`${HISTOGRAM_VIEWPORT_PREFIX}.`)) {
          nextParams.delete(key);
        }
      }
      return nextParams;
    });
  }, [cancelPendingViewportReconcile, cancelPendingViewportWrite, clientViewBinding, setSearchParams]);

  const handleRouteLevelMiddleUndo = useCallback(() => {
    window.setTimeout(() => {
      const plot = plotRef.current;
      const previousViewport =
        viewportHistoryRef.current[viewportHistoryRef.current.length - 1] ?? null;
      const currentViewport = plot?.commands.getStateSnapshot().viewport ?? null;
      const latestCommittedViewport = lastCommittedViewportRef.current;
      if (
        plot === null ||
        previousViewport === null ||
        currentViewport === null ||
        latestCommittedViewport === null ||
        !areHistogramViewportsApproximatelyEqual(currentViewport, latestCommittedViewport)
      ) {
        return;
      }
      suppressViewportHistoryRef.current = true;
      lastViewportApplySourceRef.current = 'undo';
      plot.commands.setViewport(previousViewport, 'programmatic');
    }, 0);
  }, []);

  const clearSelection = useCallback(() => {
    selectionClearVersionRef.current += 1;
    plotRef.current?.commands.clearSelection();
    setSelection(null);
    setExportStatus('Selection cleared.');
  }, []);

  const handleCopySelectedIds = useCallback(async () => {
    if (datasetState.status !== 'loaded' || selection === null) {
      return;
    }
    const resolvedSelection = resolveSelectionForExport(plotRef.current, selection);
    if (resolvedSelection === null) {
      return;
    }
    const exportResult = materializeSelectedIds(
      streamedColumnsRef.current ?? datasetState.columns,
      resolvedSelection,
    );
    if (!exportResult.available) {
      setExportStatus(exportResult.message);
      return;
    }
    await navigator.clipboard?.writeText(exportResult.text);
    setExportStatus({ copied: exportResult.count });
  }, [datasetState, selection]);

  const handleDownloadSelectedRecords = useCallback(() => {
    if (datasetState.status !== 'loaded' || selection === null) {
      return;
    }
    const resolvedSelection = resolveSelectionForExport(plotRef.current, selection);
    if (resolvedSelection === null) {
      return;
    }
    const exportResult = materializeSelectedRecords(
      streamedColumnsRef.current ?? datasetState.columns,
      resolvedSelection,
    );
    if (!exportResult.available) {
      setExportStatus(exportResult.message);
      return;
    }
    const blob = new Blob([exportResult.text], { type: 'application/x-ndjson' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'histogram-fast-selected-records.ndjson';
    anchor.click();
    URL.revokeObjectURL(url);
    setExportStatus({ downloaded: exportResult.count });
  }, [datasetState, selection]);

  return (
    <main className="prototype-shell histogram-fast-prototype-shell">
      <DemoTopBar
        gpu={resolvedRenderer === null ? null : plotDiagnostics}
        overviewTo={createThemeAwareTo('/', searchParams, themePreference)}
        renderer={resolvedRenderer}
        rows={datasetState.status === 'loaded' ? datasetState.metadata.recordCount : null}
        title="m-histogram"
        variant={t(describeRouteVariant({
          barMode: histMode === 'bar',
          streamKind: webgpuStreamingKind,
          tableMode,
        }))}
      />
      <section className="workspace">
        <div className="workspace-grid histogram-fast-workspace-grid">
          <section className="parallel-main-panel" aria-label={t('Histogram chart panel')}>
            <div className="chart-region">
              <div className="histogram-fast-chart-shell">
              <div
                className="histogram-fast-webgl-host"
                data-cursor={snapshot?.cursor ?? 'default'}
                data-record-count={
                  datasetState.status === 'loaded'
                    ? datasetState.metadata.recordCount
                    : undefined
                }
                data-render-state={rendererState.status}
                data-renderer={
                  resolvedRenderer === null ? undefined : `${resolvedRenderer}-histogram`
                }
                data-testid="histogram-fast-route-host"
                onPointerDownCapture={(event) => {
                  if (event.button !== 1) {
                    return;
                  }
                  pendingMiddleUndoGestureRef.current = {
                    moved: false,
                    x: event.clientX,
                    y: event.clientY,
                  };
                }}
                onPointerMoveCapture={(event) => {
                  const gesture = pendingMiddleUndoGestureRef.current;
                  if (gesture === null || gesture.moved) {
                    return;
                  }
                  if (
                    Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >
                    MIDDLE_CLICK_MAX_MOVE_CSS_PX
                  ) {
                    gesture.moved = true;
                  }
                }}
                onPointerUpCapture={(event) => {
                  const gesture = pendingMiddleUndoGestureRef.current;
                  pendingMiddleUndoGestureRef.current = null;
                  if (event.button !== 1 || gesture === null || gesture.moved) {
                    return;
                  }
                  handleRouteLevelMiddleUndo();
                }}
                ref={hostRef}
              />
              {snapshot !== null ? (
                <HistogramRouteOverlays
                  hover={hover}
                  measurement={measurement}
                  overlays={overlays}
                  pendingBinSizeBySubplot={pendingBinSizeBySubplot}
                  spec={datasetState.status === 'loaded' ? datasetState.spec : null}
                  snapshot={snapshot}
                />
              ) : null}
              {datasetState.status === 'loading' ? (
                <div className="histogram-fast-render-status">
                  {t('Loading histogram data')}{datasetState.share === undefined ? null : ` ${t.number(datasetState.share, { maximumFractionDigits: 0, style: 'percent' })}`}
                </div>
              ) : null}
              {datasetState.status === 'error' ? (
                <div className="histogram-fast-render-error" role="alert">{t.known(datasetState.message)}</div>
              ) : null}
              {rendererState.status === 'error' ? (
                <div className="histogram-fast-render-error">
                  {t.known(rendererState.message ?? 'Histogram renderer error.')}
                </div>
              ) : null}
              </div>
            </div>
          </section>
          <aside className="control-panel">
            <section className="control-section">
              <h2>{t('Dataset')}</h2>
              <div className="scatter-webgpu-dataset-controls">
                <DatasetControls
                  chart="histogram"
                  largeSizes={largeSizes}
                  pointCount={webgpuPointCount}
                  renderer={resolvedRenderer ?? (requestedRenderer === 'webgl2' ? 'webgl2' : 'webgpu')}
                  streamKind={webgpuStreamingKind}
                  tableMode={tableMode}
                />
                <details
                  className="control-disclosure scatter-webgpu-dataset-details"
                  data-testid="histogram-webgpu-dataset-details"
                >
                  <summary>{t('Dataset details')}</summary>
                  <div className="control-disclosure-body">
                    <p className="compact-note">
                      {isLarge
                        ? t('Compact columns: four bytes for the value and one for the phase, which also tells the color.')
                        : webgpuStreamingKind === 'function'
                        ? t('The browser passes response.body to the incremental JSON-record decoder, maps each batch to histogram columns, and never materializes the complete HTTP payload first.')
                        : webgpuStreamingKind !== null
                        ? t('Streaming uses the same renderer, axes, aggregation, and interactions. Batches come from the shared browser-local dataset; the seeded worker is used only when no stored copy exists.')
                        : t('Includes process phase, acceptance, signal value, and the original record colors.')}
                    </p>
                    <p className="compact-note">
                      {t('Every selected record contributes to aggregation at every size. Multiple tables adds the same fixed 1,000-record secondary table.')}
                    </p>
                  </div>
                </details>
                {streamProgress !== null ? (
                  <dl
                    className="metrics-grid"
                    data-loaded-count={streamProgress.loadedCount}
                    data-testid="histogram-webgpu-stream-progress"
                  >
                    <div>
                      <dt>{t('Streamed')}</dt>
                      <dd>{t.number(streamProgress.loadedCount)}</dd>
                    </div>
                    <div>
                      <dt>{t('Capacity')}</dt>
                      <dd>{t.number(streamProgress.capacity)}</dd>
                    </div>
                  </dl>
                ) : null}
                <div className="scatter-fast-display-mode-control">
                  <span id="histogram-webgpu-input-mode-label">{t('Input mode')}</span>
                  <div
                    aria-labelledby="histogram-webgpu-input-mode-label"
                    className="segmented-control scatter-fast-plot-mode-radio-group histogram-webgpu-input-mode-control"
                    data-testid="histogram-webgpu-input-mode"
                    role="radiogroup"
                  >
                    {([
                      { label: t('Raw records'), value: 'histogram' },
                      { label: t('Pre-aggregated bars'), value: 'bar' },
                    ] as const).map((option) => (
                      <label
                        className={histMode === option.value ? 'is-active' : undefined}
                        key={option.value}
                      >
                        <input
                          checked={histMode === option.value}
                          name="histogram-webgpu-input-mode"
                          onChange={() => selectHistogramMode(option.value)}
                          type="radio"
                          value={option.value}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="scatter-fast-display-mode-control">
                  <span id="histogram-webgpu-aggregation-backend-label">
                    {t('Aggregation backend')}
                  </span>
                  <div
                    aria-labelledby="histogram-webgpu-aggregation-backend-label"
                    className="segmented-control scatter-fast-plot-mode-radio-group scatter-fast-aggregation-backend-radio-group"
                    data-testid="histogram-webgpu-aggregation-backend"
                    role="radiogroup"
                  >
                    {([
                      { label: t('Auto'), value: 'auto' },
                      { label: t('Rust/WASM'), value: 'rust-wasm' },
                      { label: t('TypeScript'), value: 'typescript' },
                    ] as const).map((option) => (
                      <label
                        className={
                          webgpuAggregationBackend === option.value
                            ? 'is-active'
                            : undefined
                        }
                        data-disabled={histMode === 'bar' ? 'true' : undefined}
                        key={option.value}
                      >
                        <input
                          checked={webgpuAggregationBackend === option.value}
                          disabled={histMode === 'bar'}
                          name="histogram-webgpu-aggregation-backend"
                          onChange={() => selectWebgpuAggregationBackend(option.value)}
                          type="radio"
                          value={option.value}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div
                  aria-live="polite"
                  className="scatter-fast-aggregation-backend-indicator"
                  data-backend={aggregationBackendActive ?? 'pending'}
                  data-testid="histogram-webgpu-aggregation-backend-active"
                  role="status"
                >
                  {histMode === 'bar'
                    ? t('pre-aggregated (bypassed)')
                    : aggregationBackendActive === 'rust-wasm'
                      ? t('Running now: Rust/WASM')
                      : aggregationBackendActive === 'typescript'
                        ? t('Running now: TypeScript')
                        : t('Starting aggregation…')}
                  {aggregationDiagnostics?.fallbackReason === undefined
                    ? null
                    : ` — ${aggregationDiagnostics.fallbackReason}`}
                </div>
                <small>
                  {t('Auto and Rust/WASM prefer WebAssembly with an exact TypeScript fallback.')}
                </small>
              </div>
              <dl className="metrics-grid">
                <div>
                  <dt>{t('Records')}</dt>
                  <dd>
                    {datasetState.status === 'loaded'
                      ? t.number(streamProgress?.loadedCount ?? datasetState.metadata.recordCount)
                      : t(datasetState.status === 'error' ? 'unavailable' : 'loading')}
                  </dd>
                </div>
                <div>
                  <dt>{t('Tables')}</dt>
                  <dd>{histMode === 'bar' ? t('bar payload') : t(tableMode)}</dd>
                </div>
                <div>
                  <dt>{t('Parameters')}</dt>
                  <dd>
                    {datasetState.status === 'loaded'
                      ? t.number(datasetState.spec.parameters.length)
                      : t('pending')}
                  </dd>
                </div>
                <div>
                  <dt>{t('Render')}</dt>
                  <dd>{t.known(rendererState.status)}</dd>
                </div>
              </dl>
            </section>
            {clientViewBinding && datasetState.status === 'loaded' && (
              <>
                {datasetState.largeFields === undefined ? null : <LargeFilters chart="histogram" view={clientViewBinding.view} />}
                <FormulaPanel chart="histogram" rows={datasetState.metadata.recordCount} view={clientViewBinding.view} />
              </>
            )}
            <section className="control-section">
              <h2>{t('Viewport')}</h2>
              <div className="route-viewport-controls">
                <div className="route-viewport-group">
                  <span className="route-viewport-group-label">{t('Subplot size')}</span>
                  <div
                    aria-label={t('m-histogram subplot size controls')}
                    className="route-focus-controls"
                  >
                    <button
                      className={focusedSubplotId === null ? 'is-active' : ''}
                      data-testid="histogram-fast-focus-all"
                      onClick={() => updateSearchParam(HISTOGRAM_FOCUSED_SUBPLOT_PARAM, null)}
                      type="button"
                    >
                      {t('All')}
                    </button>
                    {datasetState.status === 'loaded'
                      ? datasetState.spec.subplots.map((subplot) => (
                          <button
                            className={
                              focusedSubplotId === subplot.id ? 'is-active' : ''
                            }
                            data-testid={`histogram-fast-focus-${subplot.id}`}
                            key={subplot.id}
                            onClick={() =>
                              updateSearchParam(
                                HISTOGRAM_FOCUSED_SUBPLOT_PARAM,
                                focusedSubplotId === subplot.id ? null : subplot.id,
                              )
                            }
                            type="button"
                          >
                            {t.known(subplot.label)}
                          </button>
                        ))
                      : null}
                  </div>
                </div>
                <div className="route-viewport-group">
                  <button
                    aria-label={datasetState.status === 'loaded' && datasetState.streamingSource !== undefined
                      ? t('Show all / Resume following') : t('Reset viewport')}
                    className="secondary-link route-reset-button"
                    data-testid="histogram-fast-reset-viewport"
                    disabled={snapshot?.aggregation === undefined}
                    onClick={resetViewport}
                    type="button"
                  >
                    {datasetState.status === 'loaded' && datasetState.streamingSource !== undefined
                      ? t('Show all / Resume following') : t('Reset viewport')}
                  </button>
                </div>
              </div>
            </section>
            <StreamingViewportControls controller={streamingViewport} />
            <InteractionCheatSheet
              groups={translateAll(HISTOGRAM_SHORTCUT_GROUPS, t)}
              tryItems={translateAll(HISTOGRAM_TRY_THIS_ITEMS, t)}
            />
            <section className="control-section">
              <h2>{t('Current selection')}</h2>
              <dl className="selection-grid">
                <div>
                  <dt>{t('Selected bins')}</dt>
                  <dd>{selection === null ? t('none') : t.number(selection.selectedBinCount)}</dd>
                </div>
                <div>
                  <dt>{t('Selected records')}</dt>
                  <dd>
                    {selection === null ? t('none') : t.number(selection.selectedSourceCount)}
                  </dd>
                </div>
              </dl>
              {isLarge ? null : (
                <>
                  <button
                    className="secondary-link"
                    disabled={selection === null || selection.selectedSourceCount === 0}
                    onClick={handleCopySelectedIds}
                    type="button"
                  >
                    {t('Copy selected IDs')}
                  </button>
                  <button
                    className="secondary-link"
                    disabled={selection === null || selection.selectedSourceCount === 0}
                    onClick={handleDownloadSelectedRecords}
                    type="button"
                  >
                    {t('Download selected records')}
                  </button>
                </>
              )}
              <button
                className="secondary-link"
                disabled={selection === null}
                onClick={clearSelection}
                type="button"
              >
                {t('Clear selection')}
              </button>
              <p className="histogram-fast-export-status">{typeof exportStatus === 'string' ? t.known(exportStatus)
                : 'copied' in exportStatus ? t('Copied {$count :number} selected IDs.', { count: exportStatus.copied })
                  : t('Downloaded {$count :number} selected records.', { count: exportStatus.downloaded })}</p>
            </section>
            {clientViewBinding && !isLarge && <ClientViewControls chart="histogram" textFieldKeys={TEXT_PARAMETERS} view={clientViewBinding.view} selectedSourceIndices={selection?.sourceIndices ?? []}
              selectedCount={selection?.selectedSourceCount ?? 0}
              resolveSelectedSourceIndices={() => {
                const plot = plotRef.current;
                // A replacement plot (e.g. after a renderer switch) holds the rows without a gesture to materialize.
                return plot?.commands.materializeSelectionSourceIndices()?.sourceIndices ??
                  plot?.commands.getStateSnapshot().selectedSourceIndices ?? [];
              }}
              onApplied={(action) => {
              if (action === 'reset' || action === 'selection' || action === 'import') clearSelection();
              if (action === 'reset' || action === 'transformation' || action === 'import') resetViewport();
              const next = plotRef.current?.commands.getStateSnapshot();
              setSnapshot(next ?? null);
              if (!next?.selectedSourceIndices.length) setSelection(null);
            }} />}
            <section className="control-section">
              <details className="control-disclosure route-advanced-diagnostics">
                <summary>
                  <h2>{t('Advanced diagnostics')}</h2>
                </summary>
                <div className="control-disclosure-body">
                  <details className="control-disclosure" onToggle={(event) => setShowsMetrics(event.currentTarget.open)}>
                    <summary>{t('Renderer and bin metrics')}</summary>
                    <div className="control-disclosure-body">
                      <dl className="diagnostic-list">
                        {(showsMetrics ? readDiagnostics().items : []).map(([label, value]) => (
                          <div key={label}>
                            <dt>{t.known(label)}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  </details>
                  <details className="control-disclosure">
                    <summary>{t('Selection callback payload')}</summary>
                    <div className="control-disclosure-body">
                      <pre
                        className="compact-code-block"
                        data-testid="histogram-fast-selection-filter-preview"
                      >
                        <code>{selectionCallbackPreview}</code>
                      </pre>
                    </div>
                  </details>
                </div>
              </details>
            </section>
          </aside>
        </div>
      </section>
    </main>
  );
}

function HistogramRouteOverlays(props: {
  hover: HistogramHoverEvent | null;
  measurement: HistogramMeasurementEvent | null;
  overlays: readonly HistogramOverlayDescriptor[];
  pendingBinSizeBySubplot: Readonly<
    Record<HistogramSubplotId, PendingHistogramBinSizeState>
  >;
  spec: HistogramPlotSpec | null;
  snapshot: HistogramStateSnapshot;
}) {
  const t = useTexts(getHistogramTexts);
  const {
    hover,
    measurement,
    overlays,
    pendingBinSizeBySubplot,
    snapshot,
    spec,
  } = props;
  const { layout } = snapshot.render;
  const viewBox = `0 0 ${Math.max(1, layout.widthCssPx)} ${Math.max(1, layout.heightCssPx)}`;
  const committedShapes = overlays.flatMap((overlay) =>
    overlay.kind === 'committed-selection' ? overlay.shapes : [],
  );
  const pendingBinSizeEntries = Object.entries(pendingBinSizeBySubplot);

  function tooltipStyle({ canvasX, canvasY }: HistogramHoverEvent['canvasPoint']) {
    // Percentages in translate use the tooltip's own size, including wrapped lines.
    const x = canvasX < layout.widthCssPx / 2 ? `${canvasX + 12}px` : `${canvasX - 12}px - 100%`;
    const y = canvasY < layout.heightCssPx / 2 ? `${canvasY + 8}px` : `${canvasY - 8}px - 100%`;
    return {
      transform: `translate(clamp(8px, ${x}, ${layout.widthCssPx - 8}px - 100%), clamp(8px, ${y}, ${layout.heightCssPx - 8}px - 100%))`,
    };
  }

  return (
    <>
      {/* The package default axes draw frames, grid and labels underneath. */}
      <svg
        aria-hidden="true"
        className="histogram-fast-interaction-overlay"
        viewBox={viewBox}
      >
        {overlays
          .filter((overlay) => overlay.kind !== 'committed-selection')
          .map((overlay) => renderDescriptorOverlay(overlay))}
        {committedShapes.length === 0 ? null : (
          <g
            className="histogram-fast-committed-selection-overlay"
            data-committed-lasso-count={String(
              committedShapes.filter((shape) => shape.kind === 'lasso').length,
            )}
            data-committed-rectangle-count={String(
              committedShapes.filter((shape) => shape.kind === 'rectangle').length,
            )}
            data-committed-selection-count={String(committedShapes.length)}
            data-testid="histogram-fast-committed-selection-overlay"
            opacity="0"
          >
            {committedShapes.map((shape, index) =>
              shape.kind === 'rectangle' ? (
                <rect
                  className="histogram-fast-committed-selection"
                  data-testid="histogram-fast-committed-rectangle-selection-box"
                  height={shape.rect.heightCssPx}
                  key={`${shape.kind}:${shape.subplotId ?? 'subplot'}:${shape.rect.xCssPx}:${shape.rect.yCssPx}:${index}`}
                  width={shape.rect.widthCssPx}
                  x={shape.rect.xCssPx}
                  y={shape.rect.yCssPx}
                />
              ) : (
                <polyline
                  className="histogram-fast-lasso histogram-fast-committed-selection-path"
                  data-testid="histogram-fast-committed-lasso-selection-path"
                  key={`${shape.kind}:${shape.subplotId ?? 'subplot'}:${index}`}
                  points={shape.points
                    .map((point) => `${point.xCssPx},${point.yCssPx}`)
                    .join(' ')}
                />
              ),
            )}
          </g>
        )}
        {hover !== null
          ? renderHoverGuide(hover, layout.plotRects, snapshot.viewport)
          : null}
        {measurement !== null
          ? renderMeasurementGuide(measurement, layout.plotRects, snapshot.viewport)
          : null}
      </svg>
      {pendingBinSizeEntries.map(([subplotId, pendingState]) => {
        const rect = layout.plotRects.find((candidate) => candidate.id === subplotId);
        if (rect === undefined) {
          return null;
        }
        return (
          <div
            className="histogram-fast-bin-size-pending-overlay"
            data-status={pendingState.status}
            data-testid="histogram-fast-bin-size-pending-overlay"
            key={`pending-bin-size:${subplotId}`}
            style={{
              alignItems: 'flex-start',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'flex-start',
              height: `${rect.heightCssPx}px`,
              left: `${rect.xCssPx}px`,
              top: `${rect.yCssPx}px`,
              width: `${rect.widthCssPx}px`,
            }}
          >
            <span className="histogram-fast-bin-size-pending-badge">
              {t(formatPendingBinSizeStatus(pendingState.status))}
            </span>
            <span className="histogram-fast-bin-size-pending-value">
              {formatPendingBinSizeLabel(spec, subplotId, pendingState.binSize, t)}
            </span>
          </div>
        );
      })}
      {measurement !== null ? (
        <div
          className="histogram-fast-cursor-tooltip"
          style={tooltipStyle(resolveMeasurementTooltipAnchor(measurement))}
        >
          <strong>
            {spec === null
              ? measurement.reference.bin.subplotId
              : t.known(resolveHistogramSubplotLabel(spec, measurement.reference.bin.subplotId))}
          </strong>
          <span>
            {formatHistogramMeasurementSummary(spec, measurement, t)}
          </span>
          <span>{formatHistogramSourceSummary(measurement.reference.source, t)}</span>
        </div>
      ) : hover !== null ? (
        <div
          className="histogram-fast-cursor-tooltip"
          style={tooltipStyle(hover.canvasPoint)}
        >
          <strong>
            {spec === null
              ? hover.bin.bin.subplotId
              : t.known(resolveHistogramSubplotLabel(spec, hover.bin.bin.subplotId))}
          </strong>
          <span>
            {t.known(formatHistogramBinRange(
              spec === null
                ? undefined
                : resolveHistogramParameterForSubplot(spec, hover.bin.bin.subplotId),
              hover.bin.bin,
            ))}
          </span>
          <span>{t('{$count :number} records', { count: hover.bin.count })}</span>
          <span>{formatHistogramSourceSummary(hover.bin.source, t)}</span>
        </div>
      ) : null}
    </>
  );
}

function renderDescriptorOverlay(overlay: HistogramOverlayDescriptor) {
  if (overlay.kind === 'rectangle-selection' || overlay.kind === 'rectangle-zoom') {
    return (
      <rect
        className={`histogram-fast-${overlay.kind}`}
        height={overlay.rect.heightCssPx}
        key={overlay.id}
        width={overlay.rect.widthCssPx}
        x={overlay.rect.xCssPx}
        y={overlay.rect.yCssPx}
      />
    );
  }
  if (overlay.kind === 'lasso') {
    return (
      <polyline
        className="histogram-fast-lasso"
        key={overlay.id}
        points={overlay.points
          .map((point) => `${point.xCssPx},${point.yCssPx}`)
          .join(' ')}
      />
    );
  }
  if (overlay.kind === 'hover-guide') {
    return (
      <circle
        className="histogram-fast-hover-anchor"
        cx={overlay.anchor.xCssPx}
        cy={overlay.anchor.yCssPx}
        key={overlay.id}
        r={4}
      />
    );
  }
  if (overlay.kind === 'measurement-guide') {
    return (
      <circle
        className="histogram-fast-measurement-anchor"
        cx={overlay.reference.canvasX}
        cy={overlay.reference.canvasY}
        key={overlay.id}
        r={5}
      />
    );
  }
  return null;
}

function renderHoverGuide(
  hover: HistogramHoverEvent,
  plotRects: readonly HistogramPlotRect[],
  viewport: HistogramViewport,
) {
  const rect = plotRects.find((candidate) => candidate.id === hover.bin.bin.subplotId);
  const subplotViewport = viewport.subplotById[hover.bin.bin.subplotId];
  if (rect === undefined || subplotViewport === undefined) {
    return null;
  }
  const x = hover.canvasPoint.canvasX;
  const y = hover.canvasPoint.canvasY;
  return (
    <g className="histogram-fast-hover-guide">
      <line x1={x} x2={x} y1={rect.yCssPx} y2={rect.yCssPx + rect.heightCssPx} />
      <line x1={rect.xCssPx} x2={rect.xCssPx + rect.widthCssPx} y1={y} y2={y} />
      <circle cx={x} cy={y} r={4} />
    </g>
  );
}

function renderMeasurementGuide(
  measurement: HistogramMeasurementEvent,
  plotRects: readonly HistogramPlotRect[],
  viewport: HistogramViewport,
) {
  const rect = plotRects.find(
    (candidate) => candidate.id === measurement.reference.bin.subplotId,
  );
  const subplotViewport = viewport.subplotById[measurement.reference.bin.subplotId];
  const referencePoint = measurement.reference.canvasPoint;
  const currentPoint = measurement.current?.canvasPoint;
  if (rect === undefined || subplotViewport === undefined || referencePoint === undefined) {
    return null;
  }
  return (
    <g className="histogram-fast-measurement-guide">
      <circle cx={referencePoint.canvasX} cy={referencePoint.canvasY} r={5} />
      {currentPoint !== undefined ? (
        <>
          <line
            x1={referencePoint.canvasX}
            x2={currentPoint.canvasX}
            y1={referencePoint.canvasY}
            y2={currentPoint.canvasY}
          />
          <circle cx={currentPoint.canvasX} cy={currentPoint.canvasY} r={5} />
        </>
      ) : null}
    </g>
  );
}

async function loadGeneratedHistogramDataset(
  startedAt: number,
  rows: number,
  secondary: Awaited<ReturnType<typeof loadSecondaryRows>>,
  streamKind: 'function' | 'local' | null,
  signal: AbortSignal,
): Promise<Extract<HistogramDatasetState, { status: 'loaded' }>> {
  if (streamKind !== null) {
    const { source, ...data } = await openHistogramStream({ kind: streamKind, rows, secondary, signal });
    return {
      ...data,
      loadMs: performance.now() - startedAt,
      recordExportAvailable: true,
      sourceFormat: `${streamKind}-webgpu-stream`,
      status: 'loaded',
      streamingSource: source,
    };
  }
  const [data, clientFields] = await Promise.all([
    loadHistogramData(rows, secondary, signal), loadDemoClientFields(rows + secondary.length, signal),
  ]);
  return { ...data, clientFields, loadMs: performance.now() - startedAt, recordExportAvailable: true, sourceFormat: 'generated', status: 'loaded' };
}

async function loadLargeHistogramDataset(
  startedAt: number, rows: number, signal: AbortSignal, onProgress: (share: number) => void,
): Promise<Extract<HistogramDatasetState, { status: 'loaded' }>> {
  const data = await loadLargeRows(rows, [2, 1], () => loadLargeHistogramData(rows, signal, onProgress));
  return { ...data, loadMs: performance.now() - startedAt, recordExportAvailable: false, sourceFormat: 'generated', status: 'loaded' };
}

async function loadHistogramSingleTableDataset(
  startedAt: number,
  urls: ScatterFastSchemaUrls,
  signal: AbortSignal,
): Promise<Extract<HistogramDatasetState, { status: 'loaded' }>> {
  const source = await loadScatterFastFixture(urls);
  const adapted = adaptScatterFastBenchmarkSourceForHistogram({ ...source, tableName: PRIMARY_TABLE });
  return {
    clientFields: await loadDemoClientFields(adapted.columns.ids.length, signal),
    columns: adapted.columns,
    loadMs: performance.now() - startedAt,
    metadata: adapted.metadata,
    recordExportAvailable: true,
    sourceFormat: 'json-records',
    spec: adapted.spec,
    status: 'loaded',
  };
}

async function loadHistogramMixedTableDataset(
  startedAt: number,
  fixtureUrl: string,
  signal: AbortSignal,
): Promise<Extract<HistogramDatasetState, { status: 'loaded' }>> {
  const loaded = await loadFastPlotMixedTableFixture(fixtureUrl);
  const adapted = adaptMixedTablesForHistogram(loaded.fixture);
  return {
    clientFields: await loadDemoClientFields(adapted.columns.ids.length, signal),
    columns: adapted.columns,
    loadMs: performance.now() - startedAt,
    metadata: adapted.metadata,
    recordExportAvailable: true,
    sourceFormat: 'mixed-table-json',
    spec: adapted.spec,
    status: 'loaded',
  };
}

async function loadHistogramBarDataset(
  startedAt: number,
): Promise<Extract<HistogramDatasetState, { status: 'loaded' }>> {
  const response = await fetch(HISTOGRAM_BARS_DATASET_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(
      `Histogram bar data not found at ${HISTOGRAM_BARS_DATASET_URL}. Generate it with: pnpm generate:data -- --kind histogram-bars --seed 1`,
    );
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    throw new Error(
      `Histogram bar data not found at ${HISTOGRAM_BARS_DATASET_URL}. Generate it with: pnpm generate:data -- --kind histogram-bars --seed 1`,
    );
  }
  const payload = (await response.json()) as HistogramBarDemoPayload;
  const adapted = adaptHistogramBarDemoPayload(payload);
  return {
    aggregation: adapted.aggregation,
    loadMs: performance.now() - startedAt,
    metadata: {
      recordCount: adapted.aggregation.pointCount,
      tableNames: [],
      tableRecordCounts: {},
    },
    recordExportAvailable: adapted.aggregation.subplots.some(
      (subplot) => subplot.sourceIndicesAvailable,
    ),
    sourceFormat: 'histogram-bars-json',
    spec: adapted.spec,
    status: 'loaded',
  };
}

function createRouteBinSizes(
  spec: HistogramPlotSpec,
  params: URLSearchParams,
): readonly HistogramBinSizeState[] {
  const sharedBinSize = parseLegacyRawBinSize(params);
  return spec.subplots.flatMap((subplot) => {
    const parameter = spec.parameters.find(
      (candidate) => candidate.key === subplot.parameterKey,
    );
    if (
      parameter === undefined ||
      parameter.kind === 'categorical' ||
      parameter.kind === 'boolean'
    ) {
      return [];
    }
    const domainSpan =
      parameter.domain !== undefined
        ? Math.abs(parameter.domain.max - parameter.domain.min)
        : DEFAULT_BIN_COUNT;
    const subplotBinSize = parseSubplotBinSize(params, subplot.id);
    const binSize =
      subplotBinSize ??
      sharedBinSize ??
      Math.max(domainSpan / DEFAULT_BIN_COUNT, 1);
    return [
      {
        binSize,
        mode: 'continuous',
        parameterKey: subplot.parameterKey,
        subplotId: subplot.id,
      },
    ];
  });
}

function parseHistogramRouteMode(params: URLSearchParams): HistogramRouteMode {
  return params.get(HISTOGRAM_MODE_PARAM) === 'bar' ? 'bar' : 'histogram';
}

function parseLegacyRawBinSize(params: URLSearchParams): number | null {
  const value = Number(params.get(HISTOGRAM_BIN_SIZE_PARAM));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseHistogramSelectionMode(
  params: URLSearchParams,
): HistogramSelectionMode {
  return params.get('mode') === 'lasso' ? 'lasso' : 'select';
}

function isHistogramSelectionMode(value: string | null): value is HistogramSelectionMode {
  return value === 'select' || value === 'lasso';
}

function parseHistogramInteractionAxis(params: URLSearchParams): InteractionAxis {
  const value = params.get('axis');
  return isInteractionAxis(value) ? value : 'x';
}

function parseSubplotBinSize(
  params: URLSearchParams,
  subplotId: HistogramSubplotId,
): number | null {
  const value = Number(params.get(`${HISTOGRAM_BIN_SIZE_PREFIX}.${subplotId}`));
  return Number.isFinite(value) && value > 0 ? value : null;
}

function updateBinSizeSearchParams(
  baseParams: URLSearchParams,
  subplotId: HistogramSubplotId,
  binSize: number,
): URLSearchParams {
  const nextParams = new URLSearchParams(baseParams);
  nextParams.delete(HISTOGRAM_BIN_SIZE_PARAM);
  nextParams.set(
    `${HISTOGRAM_BIN_SIZE_PREFIX}.${subplotId}`,
    formatNumberParam(clampPositiveNumber(binSize)),
  );
  return nextParams;
}

function resolveContinuousBinTargetSubplotId(
  spec: HistogramPlotSpec | null,
  activeSubplotId: string | null,
  focusedSubplotId: string | null,
): HistogramSubplotId | null {
  if (spec === null) {
    return null;
  }
  const continuousSubplotIds = spec.subplots
    .filter((subplot) => {
      const parameter = spec.parameters.find(
        (candidate) => candidate.key === subplot.parameterKey,
      );
      return (
        parameter !== undefined &&
        parameter.kind !== 'categorical' &&
        parameter.kind !== 'boolean'
      );
    })
    .map((subplot) => subplot.id);
  if (continuousSubplotIds.length === 0) {
    return null;
  }
  if (activeSubplotId !== null && continuousSubplotIds.includes(activeSubplotId)) {
    return activeSubplotId;
  }
  if (focusedSubplotId !== null && continuousSubplotIds.includes(focusedSubplotId)) {
    return focusedSubplotId;
  }
  return continuousSubplotIds[0] ?? null;
}

function parseSourceIndexList(value: string | null): Uint32Array {
  if (value === null || value.trim() === '') {
    return new Uint32Array(0);
  }
  const indices = value
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((part) => Number.isInteger(part) && part >= 0);
  return new Uint32Array(indices);
}

function normalizeFocusedSubplotParam(params: URLSearchParams): string | null {
  const value = params.get(HISTOGRAM_FOCUSED_SUBPLOT_PARAM);
  return value === null || value.trim() === '' ? null : value;
}

function createHistogramViewportSearchKey(params: URLSearchParams): string {
  return createFilteredHistogramSearchKey(
    params,
    (key) => key.startsWith(`${HISTOGRAM_VIEWPORT_PREFIX}.`),
  );
}

function createHistogramBinSizeSearchKey(params: URLSearchParams): string {
  return createFilteredHistogramSearchKey(
    params,
    (key) =>
      key === HISTOGRAM_BIN_SIZE_PARAM ||
      key.startsWith(`${HISTOGRAM_BIN_SIZE_PREFIX}.`),
  );
}

function createFilteredHistogramSearchKey(
  params: URLSearchParams,
  includeKey: (key: string) => boolean,
): string {
  const filtered = new URLSearchParams();
  for (const [key, value] of [...params.entries()]
    .filter(([key]) => includeKey(key))
    .sort(([left], [right]) => left.localeCompare(right))) {
    filtered.append(key, value);
  }
  return filtered.toString();
}

/** The default viewport, which reads the counts when somebody needs one of its ranges. */
function getDefaultViewportOnDemand(aggregation: HistogramAggregationSet): HistogramViewport {
  let viewport: HistogramViewport | undefined;
  const read = (subplotId: HistogramSubplotId) => (viewport ??= createDefaultHistogramViewport(aggregation)).subplotById[subplotId]!;
  return {
    subplotById: Object.fromEntries(aggregation.subplots.map(({ subplotId }) => [subplotId, {
      get x() { return read(subplotId).x; },
      get y() { return read(subplotId).y; },
    }])),
  };
}

function parseHistogramViewportSearchParams(
  params: URLSearchParams,
  fallback: HistogramViewport,
): HistogramViewport {
  return {
    subplotById: Object.fromEntries(
      Object.entries(fallback.subplotById).map(([subplotId, fallbackViewport]) => {
        const prefix = `${HISTOGRAM_VIEWPORT_PREFIX}.${subplotId}`;
        const xMin = parseFiniteParam(params, `${prefix}.xMin`);
        const xMax = parseFiniteParam(params, `${prefix}.xMax`);
        const yMin = parseFiniteParam(params, `${prefix}.yMin`);
        const yMax = parseFiniteParam(params, `${prefix}.yMax`);
        return [
          subplotId,
          {
            x:
              xMin !== null && xMax !== null && xMin < xMax
                ? { max: xMax, min: xMin }
                : fallbackViewport.x,
            y:
              yMin !== null && yMax !== null && yMin < yMax
                ? { max: yMax, min: yMin }
                : fallbackViewport.y,
          },
        ];
      }),
    ),
  };
}

function writeHistogramViewportSearchParams(
  baseParams: URLSearchParams,
  viewport: HistogramViewport,
): URLSearchParams {
  const nextParams = new URLSearchParams(baseParams);
  for (const key of [...nextParams.keys()]) {
    if (key.startsWith(`${HISTOGRAM_VIEWPORT_PREFIX}.`)) {
      nextParams.delete(key);
    }
  }
  for (const [subplotId, subplotViewport] of Object.entries(viewport.subplotById)) {
    const prefix = `${HISTOGRAM_VIEWPORT_PREFIX}.${subplotId}`;
    nextParams.set(`${prefix}.xMin`, formatNumberParam(subplotViewport.x.min));
    nextParams.set(`${prefix}.xMax`, formatNumberParam(subplotViewport.x.max));
    nextParams.set(`${prefix}.yMin`, formatNumberParam(subplotViewport.y.min));
    nextParams.set(`${prefix}.yMax`, formatNumberParam(subplotViewport.y.max));
  }
  return nextParams;
}

function cloneHistogramViewport(viewport: HistogramViewport): HistogramViewport {
  return {
    subplotById: Object.fromEntries(
      Object.entries(viewport.subplotById).map(([subplotId, subplotViewport]) => [
        subplotId,
        {
          x: { ...subplotViewport.x },
          y: { ...subplotViewport.y },
        },
      ]),
    ),
  };
}

function areHistogramViewportsEqual(
  left: HistogramViewport,
  right: HistogramViewport,
): boolean {
  const leftEntries = Object.entries(left.subplotById);
  const rightEntries = Object.entries(right.subplotById);
  if (leftEntries.length !== rightEntries.length) {
    return false;
  }
  for (const [subplotId, leftViewport] of leftEntries) {
    const rightViewport = right.subplotById[subplotId];
    if (
      rightViewport === undefined ||
      leftViewport.x.min !== rightViewport.x.min ||
      leftViewport.x.max !== rightViewport.x.max ||
      leftViewport.y.min !== rightViewport.y.min ||
      leftViewport.y.max !== rightViewport.y.max
    ) {
      return false;
    }
  }
  return true;
}

function areHistogramViewportsApproximatelyEqual(
  left: HistogramViewport,
  right: HistogramViewport,
): boolean {
  const leftEntries = Object.entries(left.subplotById);
  const rightEntries = Object.entries(right.subplotById);
  if (leftEntries.length !== rightEntries.length) {
    return false;
  }
  for (const [subplotId, leftViewport] of leftEntries) {
    const rightViewport = right.subplotById[subplotId];
    if (
      rightViewport === undefined ||
      !areNumbersApproximatelyEqual(leftViewport.x.min, rightViewport.x.min) ||
      !areNumbersApproximatelyEqual(leftViewport.x.max, rightViewport.x.max) ||
      !areNumbersApproximatelyEqual(leftViewport.y.min, rightViewport.y.min) ||
      !areNumbersApproximatelyEqual(leftViewport.y.max, rightViewport.y.max)
    ) {
      return false;
    }
  }
  return true;
}

function areHistogramBinSizeStatesEqual(
  left: readonly HistogramBinSizeState[],
  right: readonly HistogramBinSizeState[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    const leftState = left[index];
    const rightState = right[index];
    if (
      leftState?.subplotId !== rightState?.subplotId ||
      leftState?.parameterKey !== rightState?.parameterKey ||
      leftState?.mode !== rightState?.mode ||
      leftState?.binSize !== rightState?.binSize
    ) {
      return false;
    }
  }
  return true;
}

function areNumbersApproximatelyEqual(left: number, right: number): boolean {
  const scale = Math.max(1, Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= scale * 1e-6;
}

function createDiagnostics(t: HistogramTexts, input: {
  activeContinuousBinResolution: HistogramContinuousBinResolution | null;
  activeContinuousSubplotId: HistogramSubplotId | null;
  activeRequestedBinSize: number | null;
  lastBinSizeCycle: HistogramBinSizeCycleMetrics | null;
  pendingBinSizeBySubplot: Readonly<
    Record<HistogramSubplotId, PendingHistogramBinSizeState>
  >;
  datasetState: HistogramDatasetState;
  histMode: HistogramRouteMode;
  hover: HistogramHoverEvent | null;
  interactionAxis: InteractionAxis;
  measurement: HistogramMeasurementEvent | null;
  metrics: HistogramMetricsEvent | null;
  rendererState: RendererState;
  selectionMode: HistogramSelectionMode;
  selection: HistogramSelectionEvent | null;
  snapshot: HistogramStateSnapshot | null;
  tableMode: FastRouteTableMode;
  viewportSyncDiagnostics: {
    lastViewportApplySource: HistogramViewportApplySource | null;
    lastViewportWriteSeq: number | null;
    viewportCommitSeq: number;
  };
  aggregationDiagnostics: HistogramAggregationDiagnostics | null;
  plotDiagnostics: ReturnType<HistogramPlotInstance['getDiagnostics']> | null;
}): {
  items: readonly (readonly [string, string])[];
  routeState: HistogramRouteHookState | null;
} {
  const aggregation = input.snapshot?.aggregation;
  const binCount = aggregation?.metrics.binCount ?? 0;
  const populatedBinCount =
    aggregation?.subplots.reduce(
      (sum, subplot) =>
        sum + subplot.bins.filter((bin) => bin.totalCount > 0).length,
      0,
    ) ?? 0;
  const stackSegmentCount =
    aggregation?.subplots.reduce(
      (sum, subplot) =>
        sum +
        subplot.bins.reduce(
          (binSum, bin) => binSum + Math.max(1, bin.stack.length),
          0,
        ),
      0,
    ) ?? 0;
  const selectedCount = input.selection?.selectedSourceCount ?? 0;
  const sourceIndicesAvailable =
    aggregation?.subplots.every((subplot) => subplot.sourceIndicesAvailable) ?? false;
  const recordCount =
    input.datasetState.status === 'loaded' ? input.datasetState.metadata.recordCount : 0;
  const parameterCount =
    input.datasetState.status === 'loaded' ? input.datasetState.spec.parameters.length : 0;
  const pendingBinSizeEntries = Object.entries(input.pendingBinSizeBySubplot);
  const activePendingBinSize =
    input.activeContinuousSubplotId === null
      ? undefined
      : input.pendingBinSizeBySubplot[input.activeContinuousSubplotId];
  const effectiveBinSize =
    input.activeContinuousBinResolution?.effectiveBinSize ??
    input.lastBinSizeCycle?.effectiveBinSize ??
    null;
  const visibleBinCount =
    input.activeContinuousBinResolution?.effectiveVisibleBinCount ??
    input.lastBinSizeCycle?.visibleBinCount ??
    null;
  const requestedVisibleBinCount =
    input.activeContinuousBinResolution?.requestedVisibleBinCount ??
    input.lastBinSizeCycle?.requestedVisibleBinCount ??
    null;
  const binSizeStatus =
    activePendingBinSize !== undefined
      ? 'pending'
      : input.activeContinuousBinResolution?.status ??
        input.lastBinSizeCycle?.status ??
        null;
  const routeState =
    input.datasetState.status === 'loaded'
      ? {
          activeSubplotId: input.snapshot?.activeSubplotId ?? null,
          axisMode: input.interactionAxis,
          binCount,
          binSizeComputeMs: input.lastBinSizeCycle?.computeMs ?? null,
          binSize: input.activeRequestedBinSize,
          binSizeDebounceMs: input.lastBinSizeCycle?.debounceMs ?? null,
          binSizeEffective: effectiveBinSize,
          binSizeMembershipFinalizeMs:
            input.lastBinSizeCycle?.membershipFinalizeMs ?? null,
          binSizeObservableMs: input.lastBinSizeCycle?.observableMs ?? null,
          binSizePending: activePendingBinSize !== undefined,
          binSizePendingCount: pendingBinSizeEntries.length,
          binSizePendingSubplotId: activePendingBinSize
            ? input.activeContinuousSubplotId
            : (pendingBinSizeEntries[0]?.[0] ?? null),
          binSizeRequestedVisibleBinCount: requestedVisibleBinCount,
          binSizeStatus: binSizeStatus,
          binSizeVisibleBinCount: visibleBinCount,
          engineAxisMode: input.snapshot?.axisMode ?? null,
          engineMode: input.snapshot?.mode ?? null,
          focusedSubplotId: input.snapshot?.focusedSubplotId ?? null,
          histMode: input.histMode,
          hoverActive: input.hover !== null,
          measurementActive: input.measurement !== null,
          mode: input.selectionMode,
          parameterCount,
          populatedBinCount,
          recordCount,
          renderState: input.rendererState,
          selectedCount,
          engineSelectedCount: input.snapshot?.selectedSourceIndices.length ?? 0,
          sourceIndicesAvailable,
          stackSegmentCount,
          tableMode: input.tableMode,
          lastViewportApplySource: input.viewportSyncDiagnostics.lastViewportApplySource,
          lastViewportWriteSeq: input.viewportSyncDiagnostics.lastViewportWriteSeq,
          viewport: input.snapshot?.viewport ?? null,
          viewportCommitSeq: input.viewportSyncDiagnostics.viewportCommitSeq,
        }
      : null;

  return {
    items: [
      ['Render', `${t.known(input.rendererState.status)}${input.rendererState.message ? `: ${input.rendererState.message}` : ''}`],
      ['Records', t.number(recordCount)],
      ['Tables', input.histMode === 'bar' ? t('bar payload') : t(input.tableMode)],
      ['Parameters', t.number(parameterCount)],
      [
        'Bin size',
        input.activeRequestedBinSize === null
          ? t('n/a')
          : effectiveBinSize === null
            ? t('{$name} requested {$size}', {
                name: input.activeContinuousSubplotId ?? t('active'), size: t.label(input.activeRequestedBinSize.toPrecision(4)),
              })
            : t('{$name} requested {$size} effective {$actual}', {
                actual: t.label(effectiveBinSize.toPrecision(4)),
                name: input.activeContinuousSubplotId ?? t('active'),
                size: t.label(input.activeRequestedBinSize.toPrecision(4)),
              }),
      ],
      [
        'Bin update',
        pendingBinSizeEntries.length === 0
          ? t.known(binSizeStatus ?? 'idle')
          : pendingBinSizeEntries
              .map(
                ([subplotId, pendingState]) =>
                  `${subplotId} ${pendingState.status} ${pendingState.binSize.toPrecision(4)}`,
              )
              .join(', '),
      ],
      [
        'Visible bins',
        visibleBinCount === null
          ? t('n/a')
          : requestedVisibleBinCount === null
            ? t.number(visibleBinCount)
            : t('{$actual :number} effective / {$requested :number} requested', { actual: visibleBinCount, requested: requestedVisibleBinCount }),
      ],
      ['Bins', t.number(binCount)],
      ['Populated', t.number(populatedBinCount)],
      ['Stacks', t.number(stackSegmentCount)],
      ['Aggregate ms', formatOptionalMs(input.metrics?.aggregateBuildMs, t)],
      [
        'Indexed rows',
        input.aggregationDiagnostics === null
          ? t('n/a')
          : t.number(input.aggregationDiagnostics.indexedRowCount),
      ],
      [
        'Visited rows',
        input.aggregationDiagnostics === null
          ? t('n/a')
          : t.number(input.aggregationDiagnostics.lastVisitedRowCount),
      ],
      [
        'Reused subplots',
        input.aggregationDiagnostics === null
          ? t('n/a')
          : t.number(input.aggregationDiagnostics.lastReusedSubplotCount),
      ],
      [
        'Renderer',
        input.plotDiagnostics === null
          ? t('starting')
          : input.plotDiagnostics.fallbackReason === undefined
            ? input.plotDiagnostics.renderer
            : `${input.plotDiagnostics.renderer} (fallback: ${input.plotDiagnostics.fallbackReason})`,
      ],
      ['GPU', describeGpu(input.plotDiagnostics, t)],
      ['Render ms', input.metrics?.phase === 'render' ? formatOptionalMs(input.metrics.durationMs, t) : t('n/a')],
      ['Selected', t.number(selectedCount)],
      ['Hover', input.hover === null ? t('none') : input.hover.bin.bin.subplotId],
      ['Measure', input.measurement === null ? t('none') : t('active')],
      ['Source index', sourceIndicesAvailable ? t('available') : t('aggregate only')],
    ],
    routeState,
  };
}

function serializeHistogramSelectionCallbackPreview(
  selection: HistogramSelectionEvent | null,
): string {
  if (selection === null) {
    return JSON.stringify(
      {
        callback: 'selectionchange',
        filters: [],
        note: 'No committed selection callback yet.',
        selectedSourceCount: 0,
      },
      null,
      2,
    );
  }

  return JSON.stringify(
    {
      callback: 'selectionchange',
      filters: selection.filters.map((filter) => ({
        binCount: filter.binDescriptors.length,
        firstBin:
          filter.binDescriptors[0] === undefined
            ? null
            : {
                max: toPreviewNumber(filter.binDescriptors[0].max),
                min: toPreviewNumber(filter.binDescriptors[0].min),
              },
        parameterKey: filter.parameterKey,
        pointCount: filter.points?.length ?? 0,
        ranges: {
          value: toPreviewRange(filter.ranges.value),
          x: toPreviewRange(filter.ranges.x),
          y:
            filter.ranges.y === undefined
              ? undefined
              : toPreviewRange(filter.ranges.y),
        },
        dimensions: filter.dimensions.map((dimension) => ({
          axis: dimension.axis,
          parameterKey: dimension.parameterKey,
          range: toPreviewRange(dimension.range),
          source: dimension.source,
          valueType: dimension.valueType,
          values: dimension.values,
        })),
        shape: filter.shape,
        source: filter.source,
        subplotId: filter.subplotId,
      })),
      kind: selection.kind,
      selectedBinCount: selection.selectedBinCount,
      selectedSourceCount: selection.selectedSourceCount,
      sourceIndices: {
        available: selection.sourceIndicesAvailable,
        count: selection.sourceIndices.length,
        sample: Array.from(selection.sourceIndices.slice(0, 8)),
        status: selection.sourceIndicesStatus ?? 'available',
        type: 'Uint32Array',
      },
      tool: selection.tool,
    },
    null,
    2,
  );
}

function toPreviewRange(range: HistogramRange): HistogramRange {
  return {
    max: toPreviewNumber(range.max),
    min: toPreviewNumber(range.min),
  };
}

function toPreviewNumber(value: number): number {
  return Number.isFinite(value) ? Number(value.toPrecision(12)) : value;
}

function materializeSelectedIds(
  columns: HistogramColumns | undefined,
  selection: HistogramSelectionEvent,
):
  | { available: true; count: number; text: string }
  | { available: false; message: string } {
  if (!selection.sourceIndicesAvailable || selection.sourceIndices.length === 0) {
    return {
      available: false,
      message:
        selection.selectedBinCount > 0
          ? 'Record export unavailable for selected aggregate bins without membership.'
          : 'No selected records.',
    };
  }
  if (columns === undefined) {
    return {
      available: false,
      message: 'Record export unavailable for this bar payload.',
    };
  }
  const ids = Array.from(selection.sourceIndices, (sourceIndex) =>
    columns.ids[sourceIndex] ?? String(sourceIndex),
  );
  return {
    available: true,
    count: ids.length,
    text: ids.join('\n'),
  };
}

function resolveSelectionForExport(
  plot: HistogramPlotInstance | null,
  selection: HistogramSelectionEvent | null,
): HistogramSelectionEvent | null {
  if (selection === null) {
    return null;
  }
  if (
    (selection.sourceIndicesAvailable &&
      selection.sourceIndicesStatus !== 'pending') ||
    selection.selectedBinCount === 0
  ) {
    return selection;
  }
  return plot?.commands.materializeSelectionSourceIndices() ?? selection;
}

function serializeSelectedIdsForBenchmark(
  plot: HistogramPlotInstance | null,
  datasetState: HistogramDatasetState,
  selection: HistogramSelectionEvent | null,
): HistogramBenchmarkSerializationResult {
  const startedAt = performance.now();
  if (datasetState.status !== 'loaded' || selection === null) {
    return {
      available: false,
      byteLength: null,
      count: 0,
      message: 'No selected records.',
      ms: performance.now() - startedAt,
    };
  }
  const resolvedSelection = resolveSelectionForExport(plot, selection);
  if (resolvedSelection === null) {
    return {
      available: false,
      byteLength: null,
      count: 0,
      message: 'No selected records.',
      ms: performance.now() - startedAt,
    };
  }
  const exportResult = materializeSelectedIds(datasetState.columns, resolvedSelection);
  if (!exportResult.available) {
    return {
      available: false,
      byteLength: null,
      count: 0,
      message: exportResult.message,
      ms: performance.now() - startedAt,
    };
  }
  return {
    available: true,
    byteLength: new Blob([exportResult.text]).size,
    count: exportResult.count,
    ms: performance.now() - startedAt,
  };
}

function selectRectangleForBenchmark(
  plot: HistogramPlotInstance | null,
): HistogramBenchmarkSelectionResult {
  const startedAt = performance.now();
  if (plot === null) {
    return {
      available: false,
      message: 'm-histogram is unavailable.',
      ms: performance.now() - startedAt,
      selectedBinCount: null,
      selectedSourceCount: null,
      selectionComputeMs: null,
    };
  }
  const snapshot = plot.commands.getStateSnapshot();
  const plotRect = snapshot.render.layout.plotRects[0];
  if (plotRect === undefined) {
    return {
      available: false,
      message: 'm-histogram plot rect is unavailable.',
      ms: performance.now() - startedAt,
      selectedBinCount: null,
      selectedSourceCount: null,
      selectionComputeMs: null,
    };
  }
  const selection = plot.commands.selectRectangle({
    bounds: {
      maxX: plotRect.xCssPx + plotRect.widthCssPx * 0.82,
      maxY: plotRect.yCssPx + plotRect.heightCssPx * 0.82,
      minX: plotRect.xCssPx + plotRect.widthCssPx * 0.18,
      minY: plotRect.yCssPx + plotRect.heightCssPx * 0.18,
    },
    kind: 'replace',
    subplotId: plotRect.id,
  });
  return {
    available: selection !== null,
    message: selection === null ? 'Rectangle selection returned no result.' : undefined,
    ms: performance.now() - startedAt,
    selectedBinCount: selection?.selectedBinCount ?? null,
    selectedSourceCount: selection?.selectedSourceCount ?? null,
    selectionComputeMs: selection?.durationMs ?? null,
  };
}

function materializeSelectedRecords(
  columns: HistogramColumns | undefined,
  selection: HistogramSelectionEvent,
):
  | { available: true; count: number; text: string }
  | { available: false; message: string } {
  if (!selection.sourceIndicesAvailable || selection.sourceIndices.length === 0) {
    return {
      available: false,
      message:
        selection.selectedBinCount > 0
          ? 'Record export unavailable for selected aggregate bins without membership.'
          : 'No selected records.',
    };
  }
  if (columns === undefined) {
    return {
      available: false,
      message: 'Record export unavailable for this bar payload.',
    };
  }
  const lines: string[] = [];
  const sourceIndices = selection.sourceIndices.slice(0, EXPORT_SAMPLE_LIMIT);
  for (const sourceIndex of sourceIndices) {
    const record: Record<string, unknown> = {
      id: columns.ids[sourceIndex] ?? String(sourceIndex),
      sourceIndex,
      table: columns.tableBySourceIndex?.[sourceIndex],
    };
    for (const [key, values] of Object.entries(columns.valuesByParameter)) {
      record[key] = stringifyRecordValue(values[sourceIndex]);
    }
    lines.push(JSON.stringify(record));
  }
  return {
    available: true,
    count: sourceIndices.length,
    text: `${lines.join('\n')}\n`,
  };
}

function serializeSelectedRecordsForBenchmark(
  plot: HistogramPlotInstance | null,
  datasetState: HistogramDatasetState,
  selection: HistogramSelectionEvent | null,
): HistogramBenchmarkSerializationResult {
  const startedAt = performance.now();
  if (datasetState.status !== 'loaded' || selection === null) {
    return {
      available: false,
      byteLength: null,
      count: 0,
      message: 'No selected records.',
      ms: performance.now() - startedAt,
    };
  }
  const resolvedSelection = resolveSelectionForExport(plot, selection);
  if (resolvedSelection === null) {
    return {
      available: false,
      byteLength: null,
      count: 0,
      message: 'No selected records.',
      ms: performance.now() - startedAt,
    };
  }
  const exportResult = materializeSelectedRecords(
    datasetState.columns,
    resolvedSelection,
  );
  if (!exportResult.available) {
    return {
      available: false,
      byteLength: null,
      count: 0,
      message: exportResult.message,
      ms: performance.now() - startedAt,
    };
  }
  return {
    available: true,
    byteLength: new Blob([exportResult.text]).size,
    count: exportResult.count,
    ms: performance.now() - startedAt,
  };
}

function stringifyRecordValue(value: unknown): unknown {
  return typeof value === 'bigint' ? value.toString() : value;
}

function parseFiniteParam(params: URLSearchParams, key: string): number | null {
  const value = Number(params.get(key));
  return Number.isFinite(value) ? value : null;
}

function clampPositiveNumber(value: number): number {
  return Math.min(1e18, Math.max(1e-9, value));
}

function hasPendingHistogramAggregationMembership(
  aggregation: HistogramAggregationSet,
): boolean {
  return aggregation.subplots.some(
    (subplot) => subplot.sourceIndicesState === 'pending',
  );
}

function adjustRawBinSize(
  delta: number,
  current: number | null,
  fallback: number,
): number {
  const multiplier = delta < 0 ? 0.82 : 1.22;
  return clampPositiveNumber((current ?? fallback) * multiplier);
}

function formatNumberParam(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toPrecision(8);
}

const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const standardNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const smallNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function formatCompactNumber(value: number, threshold = 10_000): string {
  const magnitude = Math.abs(value);
  const formatter = magnitude >= threshold ? compactNumber : magnitude < 10 ? smallNumber : standardNumber;
  return formatter.format(value);
}

function formatOptionalMs(value: number | undefined, t: HistogramTexts): string {
  return value === undefined ? t('n/a') : `${t.fixed(value, 2)} ms`;
}

function resolveHistogramParameterForSubplot(
  spec: HistogramPlotSpec,
  subplotId: string,
) {
  const subplot = spec.subplots.find((candidate) => candidate.id === subplotId);
  return subplot === undefined
    ? undefined
    : spec.parameters.find((candidate) => candidate.key === subplot.parameterKey);
}

function resolveHistogramSubplotLabel(
  spec: HistogramPlotSpec,
  subplotId: string,
): string {
  return (
    spec.subplots.find((candidate) => candidate.id === subplotId)?.label ?? subplotId
  );
}

function formatPendingBinSizeLabel(
  spec: HistogramPlotSpec | null,
  subplotId: string,
  binSize: number,
  t: HistogramTexts,
): string {
  const parameter =
    spec === null ? undefined : resolveHistogramParameterForSubplot(spec, subplotId);
  const axisTitle =
    spec === null ? subplotId : formatHistogramAxisTitle(parameter, subplotId);
  return `${t.known(axisTitle)}: ${t.known(formatHistogramAxisValue(parameter, binSize))}`;
}

function formatPendingBinSizeStatus(
  status: PendingHistogramBinSizeState['status'],
) {
  switch (status) {
    case 'queued':
      return 'Queued bin update';
    case 'computing':
      return 'Rebuilding visible bins';
    case 'finalizing-membership':
      return 'Finalizing visible membership';
    default:
      return 'Updating bins';
  }
}

function formatHistogramMeasurementSummary(
  spec: HistogramPlotSpec | null,
  measurement: HistogramMeasurementEvent,
  t: HistogramTexts,
): string {
  const parameter =
    spec === null
      ? undefined
      : resolveHistogramParameterForSubplot(spec, measurement.reference.bin.subplotId);
  const referenceLabel = t.known(formatHistogramBinRange(parameter, measurement.reference.bin));
  if (measurement.current === null) {
    return t('Reference {$range} with {$count :number} records', { count: measurement.reference.count, range: referenceLabel });
  }
  const currentLabel = t.known(formatHistogramBinRange(parameter, measurement.current.bin));
  const comparison = compareHistogramMeasurementReferences(
    measurement.reference,
    measurement.current,
  );
  return `${referenceLabel} (${t.number(measurement.reference.count)}) → ${currentLabel} (${t.number(measurement.current.count)}), ${formatHistogramMeasurementDeltaLabel(parameter, comparison, measurement, t)}`;
}

function formatHistogramSourceSummary(
  source: HistogramHoverEvent['bin']['source'],
  t: HistogramTexts,
): string {
  if (source === undefined) {
    return t('Source n/a');
  }
  return [
    source.datasetKey === undefined ? null : t('dataset {$name}', { name: source.datasetKey }),
    source.tableKey === undefined ? null : t('table {$name}', { name: source.tableKey }),
    source.fieldKey === undefined ? null : t('field {$name}', { name: source.fieldKey }),
  ]
    .filter((part): part is string => part !== null)
    .join(', ') || t('Source n/a');
}

function resolveMeasurementTooltipAnchor(measurement: HistogramMeasurementEvent) {
  return measurement.current?.canvasPoint ?? measurement.reference.canvasPoint ?? {
    canvasX: 8,
    canvasY: 8,
  };
}

function formatHistogramMeasurementDeltaLabel(
  parameter: HistogramPlotSpec['parameters'][number] | undefined,
  comparison: ReturnType<typeof compareHistogramMeasurementReferences>,
  measurement: HistogramMeasurementEvent,
  t: HistogramTexts,
): string {
  const countDelta = comparison.countDelta;
  const countLabel =
    t('count {$delta}', { delta: `${countDelta > 0 ? '+' : ''}${t.number(countDelta)}` });
  if (measurement.current?.bin.category !== undefined) {
    return countLabel;
  }
  const centerDelta = comparison.rangeCenterDelta;
  const centerLabel = t.known(formatHistogramDeltaValue(parameter, centerDelta));
  return `${countLabel}, ${t('center {$delta}', { delta: `${centerDelta > 0 ? '+' : ''}${centerLabel}` })}`;
}

function formatHistogramDeltaValue(
  parameter: HistogramPlotSpec['parameters'][number] | undefined,
  value: number,
): string {
  if (parameter?.kind === 'datetime-ns') {
    return parameter.unit === undefined || parameter.unit === ''
      ? `${formatCompactNumber(value)} ms`
      : `${formatCompactNumber(value)} ${parameter.unit}`;
  }
  return formatHistogramAxisValue(parameter, value);
}

function resolveHistogramContinuousBinResolutionForSubplot(
  aggregation: HistogramAggregationSet | null | undefined,
  subplotId: HistogramSubplotId,
): HistogramContinuousBinResolution | null {
  return (
    aggregation?.subplots.find((subplot) => subplot.subplotId === subplotId)
      ?.continuousBinResolution ?? null
  );
}

export type { HistogramRouteHookState };

function haveSameRows(left: ArrayLike<number>, right: ArrayLike<number>): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}
