import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  createDefaultParallelAxes,
  createDefaultParallelBindings,
  createParallelDomBrushHitTest,
  createParallelFastBuffers,
  createParallelPlot,
  type ParallelAxisViewports,
  type ParallelBrushIntervals,
  type ParallelBuffers,
  type ParallelFastColumns,
  type ParallelFastRendererMetricsEvent,
  type ParallelPlotInstance,
  type ParallelRenderState,
} from '@matthiaslettl/m-charts';
import { useDemoRenderer, type DemoRenderer, type ResolvedDemoRenderer } from '../state/demoRenderer.ts';

export function MParallelPackageFixture() {
  const [renderer] = useDemoRenderer();
  const buffers = useMemo(() => createFixtureBuffers(), []);
  const [brushIntervals, setBrushIntervals] = useState<ParallelBrushIntervals>({});
  const [selectedSourceIndices, setSelectedSourceIndices] = useState<
    Uint32Array<ArrayBufferLike>
  >(
    () => new Uint32Array([1, 4, 7]),
  );

  return (
    <main className="prototype-shell prototype-shell--bare">
      <section className="workspace" aria-label="m-parallel package fixture">
        <div className="parallel-fast-route">
          <h1>m-parallel package fixture</h1>
          <FixtureMParallelEngineChart
            renderer={renderer}
            brushIntervals={brushIntervals}
            buffers={buffers}
            onBrushIntervalsChange={(nextBrushIntervals) => {
              setBrushIntervals(nextBrushIntervals);
            }}
            onSelectionChange={(sourceIndices) => {
              setSelectedSourceIndices(sourceIndices);
            }}
            preselectedOverlayEnabled={true}
            preselectedSourceIndices={buffers.preselectedSourceIndices}
            selectedSourceIndices={selectedSourceIndices}
          />
        </div>
      </section>
    </main>
  );
}

function FixtureMParallelEngineChart({
  renderer,
  brushIntervals,
  buffers,
  onBrushIntervalsChange,
  onSelectionChange,
  preselectedOverlayEnabled,
  preselectedSourceIndices,
  selectedSourceIndices,
}: {
  renderer: DemoRenderer;
  brushIntervals: ParallelBrushIntervals;
  buffers: ParallelBuffers;
  onBrushIntervalsChange: (brushIntervals: ParallelBrushIntervals) => void;
  onSelectionChange: (sourceIndices: Uint32Array) => void;
  preselectedOverlayEnabled: boolean;
  preselectedSourceIndices: Uint32Array;
  selectedSourceIndices: Uint32Array;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<ParallelPlotInstance | null>(null);
  const latestOptionsRef = useRef({
    brushIntervals,
    preselectedOverlayEnabled,
    preselectedSourceIndices,
    selectedSourceIndices,
  });
  const onBrushIntervalsChangeRef = useRef(onBrushIntervalsChange);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const [resolvedRenderer, setResolvedRenderer] = useState<ResolvedDemoRenderer | null>(null);
  const [renderState, setRenderState] = useState<ParallelRenderState>('idle');
  const [axisViewports, setAxisViewports] = useState<ParallelAxisViewports>({});
  const [drawCallCount, setDrawCallCount] = useState(0);
  const [hoverCount, setHoverCount] = useState(0);
  const [hoverSourceIndex, setHoverSourceIndex] = useState<number | null>(null);

  useEffect(() => {
    onBrushIntervalsChangeRef.current = onBrushIntervalsChange;
  }, [onBrushIntervalsChange]);

  useEffect(() => {
    onSelectionChangeRef.current = onSelectionChange;
  }, [onSelectionChange]);

  useEffect(() => {
    latestOptionsRef.current = {
      brushIntervals,
      preselectedOverlayEnabled,
      preselectedSourceIndices,
      selectedSourceIndices,
    };
  }, [
    brushIntervals,
    preselectedOverlayEnabled,
    preselectedSourceIndices,
    selectedSourceIndices,
  ]);

  useEffect(() => {
    const host = hostRef.current;
    const shell = shellRef.current;
    if (host === null || shell === null) {
      return;
    }
    const initialOptions = latestOptionsRef.current;
    const creation = new AbortController();
    void createParallelPlot(host, {
      renderer,
      signal: creation.signal,
      buffers,
      brushIntervals: initialOptions.brushIntervals,
      hoverCanvasClassName:
        'parallel-fast-webgl-canvas parallel-fast-webgl-hover-canvas',
      onMetrics(metrics: ParallelFastRendererMetricsEvent) {
        if (metrics.drawCallCount !== undefined) {
          setDrawCallCount(metrics.drawCallCount);
        }
      },
      preselectedOverlayEnabled: initialOptions.preselectedOverlayEnabled,
      preselectedSourceIndices: initialOptions.preselectedSourceIndices,
      // WebGPU only; WebGL2 always draws every segment.
      renderMode: 'density',
      selectedSourceIndices: initialOptions.selectedSourceIndices,
      selectedVisualUpdateDelayMs: 0,
    }).then((plot) => {
      if (creation.signal.aborted) {
        plot.dispose();
        return;
      }
      plotRef.current = plot;
      setResolvedRenderer(plot.renderer);
      setRenderState(plot.commands.getRenderSnapshot().renderState);
      // The demo stylesheet styles every axis class, so skip the package defaults.
      plot.use(createDefaultParallelAxes({ defaultStyles: false }));
      plot.use(
        createDefaultParallelBindings({
          brushHitTest: createParallelDomBrushHitTest(),
          coordinateTarget: host,
          inputElement: shell,
        }),
      );
      // Disposing the plot removes these listeners.
      plot.on('renderstatechange', (event) => setRenderState(event.state));
      plot.on('brushchange', (event) => onBrushIntervalsChangeRef.current(event.brushIntervals));
      plot.on('selectionchange', (event) => onSelectionChangeRef.current(event.sourceIndices));
      plot.on('inspectionchange', (event) => {
        setHoverSourceIndex(event.inspection?.recordIndex ?? null);
        setHoverCount(event.inspection === null ? 0 : event.inspection.sourceIndices?.length ?? 1);
      });
      plot.on('axisviewportchange', (event) => setAxisViewports(event.axisViewports));
    }, (error: unknown) => {
      if (!creation.signal.aborted) {
        setRenderState('error');
        console.error(error);
      }
    });
    return () => {
      creation.abort();
      plotRef.current?.dispose();
      plotRef.current = null;
      setResolvedRenderer(null);
    };
  }, [buffers, renderer]);

  useEffect(() => {
    plotRef.current?.update({
      preselectedOverlayEnabled,
      preselectedSourceIndices,
    });
  }, [preselectedOverlayEnabled, preselectedSourceIndices]);

  return (
    <div
      ref={shellRef}
      aria-label={resolvedRenderer === null
        ? 'Parallel fast chart'
        : `Parallel fast ${resolvedRenderer === 'webgpu' ? 'WebGPU' : 'WebGL2'} chart`}
      className="parallel-fast-chart-shell"
      role="region"
      tabIndex={0}
    >
      <div
        ref={hostRef}
        aria-label={
          resolvedRenderer === null
            ? 'Parallel renderer'
            : resolvedRenderer === 'webgpu'
              ? 'WebGPU density parallel renderer'
              : 'WebGL2 segment parallel renderer'
        }
        className="parallel-fast-chart-host"
        data-axis-count={buffers.axisCount}
        data-axis-viewport-count={Object.keys(axisViewports).length}
        data-axis-viewports={JSON.stringify(axisViewports)}
        data-axis-labels={buffers.axisOrder.join('|')}
        data-draw-call-count={drawCallCount}
        data-gap-count={buffers.lineSeriesBuffers.gapCount}
        data-hover-source-index={hoverSourceIndex ?? 'none'}
        data-hover-highlight-count={hoverCount}
        data-record-count={buffers.recordCount}
        data-render-state={renderState}
        data-renderer={
          resolvedRenderer === null
            ? undefined
            : resolvedRenderer === 'webgpu'
              ? 'webgpu-parallel-density'
              : 'webgl2-segments'
        }
        data-sample-count={buffers.lineSeriesBuffers.sampleCount}
        data-selected-count={selectedSourceIndices.length}
        data-testid="parallel-fast-chart-layout"
      />
      {resolvedRenderer === 'webgpu' && hoverCount > 0 ? (
        <div className="parallel-fast-inspection-count" role="status">
          {hoverCount.toLocaleString()} {hoverCount === 1 ? 'record' : 'records'} here
          <span>Within 3 px of pointer</span>
        </div>
      ) : null}
      <button
        data-testid="parallel-fixture-reset-zoom"
        onClick={() => plotRef.current?.commands.resetAxisViewports()}
        type="button"
      >
        Reset viewport
      </button>
    </div>
  );
}

function createFixtureBuffers() {
  const recordCount = 24;
  const axisOrder = ['latency', 'stage', 'accepted', 'observedAt'] as const;
  const accepted = new Array<boolean>(recordCount);
  const latency = new Float32Array(recordCount);
  const observedAt = new Array<string>(recordCount);
  const stage = new Array<string>(recordCount);
  const valuesByAxis: ParallelFastColumns['valuesByAxis'] = {
    accepted,
    observedAt,
    latency,
    stage,
  };

  for (let index = 0; index < recordCount; index += 1) {
    const t = index / Math.max(1, recordCount - 1);
    latency[index] = 40 + Math.sin(t * Math.PI * 2) * 18 + index * 0.4;
    stage[index] = ['queued', 'running', 'done'][index % 3]!;
    accepted[index] = index % 4 !== 0;
    observedAt[index] = `${1_717_200_000_000_000_000n + BigInt(index) * 1_000_000_000n}`;
  }

  return createParallelFastBuffers(
    {
      axes: [
        { key: 'latency', kind: 'numeric', label: 'Latency', unit: 'ms' },
        {
          categories: [
            { label: 'Queued', value: 'queued' },
            { label: 'Running', value: 'running' },
            { label: 'Done', value: 'done' },
          ],
          key: 'stage',
          kind: 'categorical',
          label: 'Stage',
        },
        { key: 'accepted', kind: 'boolean', label: 'Accepted' },
        { key: 'observedAt', kind: 'datetime-ns', label: 'Observed at' },
      ],
      axisOrder,
      ids: Array.from({ length: recordCount }, (_, index) => `pf-fixture-${index + 1}`),
      preselectedSourceIndices: new Uint32Array([2, 5, 11]),
      valuesByAxis,
    },
    { includeWebglSegmentBuffers: true },
  );
}
