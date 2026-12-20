import { toDisposable, type Disposable } from '../../plot-engine/core/index.js';
import {
  axisToPixel,
  createFastScatterAxisTicks,
  createFastScatterDatetimeTickContext,
  type FastScatterEncodedAxis,
  type FastScatterPlotRect,
  type FastScatterRange,
  type FastScatterViewport,
} from '../core/index.js';
import type { FastScatterLayoutSnapshot } from './scatterEvents.js';
import type { FastScatterPlotInstance } from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DEFAULT_X_TICK_COUNT = 5;
const NARROW_X_TICK_COUNT = 3;
const NARROW_PLOT_WIDTH_CSS_PX = 360;
const DEFAULT_Y_TICK_COUNT = 3;
const SHORT_PLOT_HEIGHT_CSS_PX = 96;
const Y_TITLE_X_OFFSET_CSS_PX = 76;
const Y_TITLE_VERTICAL_PADDING_CSS_PX = 12;

export interface DefaultScatterAxesTickContext {
  axis: 'x' | 'y';
  /** Column the axis reads, when known. */
  columnKey?: string;
  /** Encoded axis metadata for numeric, datetime or categorical columns. */
  encodedAxis?: FastScatterEncodedAxis;
  /** Label the built-in formatter produced. */
  label: string;
  plotId: string;
  /** Encoded tick value in data coordinates. */
  value: number;
}

export interface DefaultScatterAxesOptions {
  /** Extra class names on the root `<svg>`. */
  className?: string;
  /** Replaces tick labels. Return `context.label` to keep the default. */
  formatTick?: (context: DefaultScatterAxesTickContext) => string;
  /** Transparent per-plot hit rectangles for tests and pointer tooling. Default true. */
  hitRegions?: boolean;
  /** X ticks. Defaults to 5, or 3 when a plot is narrower than 360 CSS px. */
  xTickCount?: number;
  /** X axis title. Defaults to `spec.xLabel`; `false` hides it. */
  xTitle?: string | false;
  /** Y ticks per subplot. Defaults to 3. */
  yTickCount?: number;
  /** Y axis title for every subplot. Defaults to each plot's label; `false` hides it. */
  yTitle?: string | false;
}

interface TickModel {
  anchor: 'end' | 'middle' | 'start';
  label: string;
  pixel: number;
}

/** @internal Geometry for one subplot, kept separate from the DOM for tests. */
export interface ScatterAxesPlotModel {
  plotId: string;
  plotIndex: number;
  rect: FastScatterPlotRect;
  showXLabels: boolean;
  xRange: FastScatterRange;
  xTicks: TickModel[];
  xTitle: string | null;
  yKey: string;
  yRange: FastScatterRange;
  yTicks: TickModel[];
  yTitle: string | null;
  yTitleLength: number | undefined;
}

/** @internal */
export function createScatterAxesModel(
  layout: FastScatterLayoutSnapshot,
  viewport: FastScatterViewport,
  options: DefaultScatterAxesOptions = {},
): ScatterAxesPlotModel[] {
  const { axisByColumn, plotRects, spec, xKey } = layout;
  const xAxis = xKey === undefined ? undefined : axisByColumn?.[xKey];
  const models: ScatterAxesPlotModel[] = [];
  plotRects.forEach((rect, plotIndex) => {
    const plot = spec.plots.find((candidate) => candidate.id === rect.id) ?? spec.plots[plotIndex];
    const yRange = plot === undefined ? undefined : viewport.yByPlot[plot.id];
    if (plot === undefined || yRange === undefined) return;
    const yAxis = axisByColumn?.[plot.yKey];
    const format = (axis: 'x' | 'y', value: number, label: string) =>
      options.formatTick?.({
        axis,
        columnKey: axis === 'x' ? xKey : plot.yKey,
        encodedAxis: axis === 'x' ? xAxis : yAxis,
        label,
        plotId: plot.id,
        value,
      }) ?? label;

    const xCount = options.xTickCount ??
      (rect.widthCssPx < NARROW_PLOT_WIDTH_CSS_PX ? NARROW_X_TICK_COUNT : DEFAULT_X_TICK_COUNT);
    const yCount = rect.heightCssPx < SHORT_PLOT_HEIGHT_CSS_PX
      ? Math.min(DEFAULT_Y_TICK_COUNT, options.yTickCount ?? DEFAULT_Y_TICK_COUNT)
      : options.yTickCount ?? DEFAULT_Y_TICK_COUNT;
    const xTicks = createFastScatterAxisTicks(xAxis, { count: xCount, range: viewport.x });
    const yTicks = createFastScatterAxisTicks(yAxis, { count: yCount, range: yRange });
    const showXLabels = plotIndex === plotRects.length - 1;

    let xTitle: string | null = null;
    if (showXLabels && options.xTitle !== false) {
      const base = options.xTitle ?? spec.xLabel;
      const { sharedDateLabel } = createFastScatterDatetimeTickContext(xAxis, { count: xCount, range: viewport.x });
      xTitle = sharedDateLabel === undefined ? base : `${base} - ${sharedDateLabel}`;
    }
    const yTitle = options.yTitle === false ? null : options.yTitle ?? plot.label;

    models.push({
      plotId: plot.id,
      plotIndex,
      rect,
      showXLabels,
      xRange: viewport.x,
      xTicks: dropRepeatedInteriorTicks(xTicks.map((tick, index) => ({
        anchor: index === 0 ? 'start' : index === xTicks.length - 1 ? 'end' : 'middle',
        label: format('x', tick.value, tick.label),
        pixel: axisToPixel(tick.value, viewport.x, rect.xCssPx, rect.xCssPx + rect.widthCssPx),
      }))),
      xTitle,
      yKey: plot.yKey,
      yRange,
      yTicks: dropRepeatedInteriorTicks(yTicks.map((tick) => ({
        anchor: 'end' as const,
        label: format('y', tick.value, tick.label),
        pixel: axisToPixel(tick.value, yRange, rect.yCssPx + rect.heightCssPx, rect.yCssPx),
      }))),
      yTitle,
      yTitleLength: yTitle === null ? undefined : getYTitleLength(yTitle, rect),
    });
  });
  return models;
}

export interface DefaultScatterAxes {
  /** Prepends the axes to the plot overlay. Disposing removes their DOM. */
  attach(plot: FastScatterPlotInstance): Disposable;
  /** Merges options into the current ones and redraws every attached plot. */
  update(options: Partial<DefaultScatterAxesOptions>): void;
  /** Redraws every attached plot, for example after a `formatTick` input changed. */
  redraw(): void;
}

interface MountedAxes extends Disposable {
  draw(): void;
}

/**
 * Framework-free SVG axes for scatter plots on either renderer. Draws a frame,
 * grid, ticks, tick labels and titles per subplot, follows resize, focus,
 * spec, column, appended data and live viewport changes, and removes its DOM
 * on dispose.
 *
 * ```ts
 * const axes = createDefaultScatterAxes({ yTickCount: 4 });
 * const attached = plot.use(axes);
 * axes.update({ xTitle: 'Time' });
 * attached.dispose();
 * ```
 */
export function createDefaultScatterAxes(initialOptions: DefaultScatterAxesOptions = {}): DefaultScatterAxes {
  let options: DefaultScatterAxesOptions = { ...initialOptions };
  const mounted = new Set<MountedAxes>();
  return {
    attach(plot) {
      const axes = mountDefaultScatterAxes(plot, () => options);
      mounted.add(axes);
      return toDisposable(() => {
        if (!mounted.delete(axes)) return;
        axes.dispose();
      });
    },
    update(nextOptions) {
      options = { ...options, ...nextOptions };
      for (const axes of mounted) axes.draw();
    },
    redraw() {
      for (const axes of mounted) axes.draw();
    },
  };
}

function mountDefaultScatterAxes(
  plot: FastScatterPlotInstance,
  getOptions: () => DefaultScatterAxesOptions,
): MountedAxes {
  const document = plot.overlayElement.ownerDocument;
  const svg = createSvg(document, 'svg', { 'aria-hidden': 'true', 'data-testid': 'scatter-fast-overlay' });
  Object.assign(svg.style, {
    display: 'block', left: '0', overflow: 'visible', pointerEvents: 'none', position: 'absolute', top: '0',
  });
  plot.overlayElement.prepend(svg);

  let layout = plot.commands.getLayout();
  let viewport = layout.viewport;
  let disposed = false;
  // Keep one node set per subplot so element handles survive redraws.
  const plots = new Map<string, PlotNodes>();
  const draw = () => {
    if (disposed) return;
    const options = getOptions();
    setAttributes(svg, {
      class: ['scatter-fast-overlay', options.className].filter(Boolean).join(' '),
      height: layout.heightCssPx,
      viewBox: `0 0 ${layout.widthCssPx} ${layout.heightCssPx}`,
      width: layout.widthCssPx,
    });
    const models = createScatterAxesModel(layout, viewport, options);
    const current = new Set(models.map((model) => model.plotId));
    for (const id of plots.keys()) if (!current.has(id)) plots.delete(id);
    svg.replaceChildren(...models.map((model) => {
      let nodes = plots.get(model.plotId);
      if (nodes === undefined) {
        nodes = createPlotNodes(document, model.plotId);
        plots.set(model.plotId, nodes);
      }
      updatePlotNodes(document, nodes, model, options.hitRegions !== false);
      return nodes.group;
    }));
  };
  draw();

  // Renderers that report their frames move the axes with the frame that
  // shows a preview, so the axes never run ahead of the points during drags.
  // Commits still draw at once.
  let followsFrames = false;
  const subscriptions = [
    plot.on('layoutchange', (event) => {
      layout = event.layout;
      viewport = event.layout.viewport;
      draw();
    }),
    plot.on('viewportrender', (event) => {
      followsFrames = true;
      if (event.viewport === viewport) return;
      viewport = event.viewport;
      draw();
    }),
    plot.on('viewportchange', (event) => {
      if (event.phase === 'preview' && followsFrames) return;
      viewport = event.viewport;
      draw();
    }),
  ];
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      subscriptions.forEach((unsubscribe) => unsubscribe());
      svg.remove();
    },
    draw,
  };
}

interface PlotNodes {
  frame: SVGRectElement;
  group: SVGGElement;
  hitRegion: SVGRectElement;
  xAxisLine: SVGLineElement;
  xTicks: SVGGElement;
  xTitle: SVGTextElement;
  yAxisLine: SVGLineElement;
  yTicks: SVGGElement;
  yTitle: SVGTextElement;
}

function createPlotNodes(document: Document, plotId: string): PlotNodes {
  return {
    frame: createSvg(document, 'rect', { class: 'scatter-fast-overlay-plot-frame', fill: 'none', stroke: mix(35) }),
    group: createSvg(document, 'g', { 'data-plot-id': plotId, 'data-testid': `scatter-fast-overlay-plot-${plotId}` }),
    hitRegion: createSvg(document, 'rect', {
      class: 'scatter-fast-hit-region',
      'data-plot-id': plotId,
      'data-testid': 'scatter-fast-hit-region',
      fill: 'transparent',
      'pointer-events': 'none',
    }),
    xAxisLine: line(document, 'scatter-fast-overlay-axis-line', 0, 0, 0, 0),
    xTicks: createSvg(document, 'g', {}),
    xTitle: text(document, '', {
      class: 'scatter-fast-overlay-axis-title scatter-fast-overlay-x-title',
      'data-testid': 'scatter-fast-overlay-x-title',
      'text-anchor': 'middle',
    }),
    yAxisLine: line(document, 'scatter-fast-overlay-axis-line', 0, 0, 0, 0),
    yTicks: createSvg(document, 'g', {}),
    yTitle: text(document, '', {
      class: 'scatter-fast-overlay-axis-title scatter-fast-overlay-y-title',
      'data-testid': 'scatter-fast-overlay-y-title',
      'dominant-baseline': 'middle',
      'font-size': 12,
      'text-anchor': 'middle',
    }),
  };
}

function updatePlotNodes(document: Document, nodes: PlotNodes, model: ScatterAxesPlotModel, hitRegions: boolean): void {
  const { rect } = model;
  const bottom = rect.yCssPx + rect.heightCssPx;
  const right = rect.xCssPx + rect.widthCssPx;
  const box = { height: rect.heightCssPx, width: rect.widthCssPx, x: rect.xCssPx, y: rect.yCssPx };
  setAttributes(nodes.hitRegion, {
    ...box,
    'data-plot-index': model.plotIndex,
    'data-x-max': String(model.xRange.max),
    'data-x-min': String(model.xRange.min),
    'data-y-key': model.yKey,
    'data-y-max': String(model.yRange.max),
    'data-y-min': String(model.yRange.min),
  });
  setAttributes(nodes.frame, box);

  nodes.xTicks.replaceChildren(...model.xTicks.map((tick) => {
    const tickGroup = createSvg(document, 'g', { class: 'scatter-fast-overlay-x-tick' });
    tickGroup.append(
      line(document, 'scatter-fast-overlay-grid-line', tick.pixel, tick.pixel, rect.yCssPx, bottom),
      line(document, 'scatter-fast-overlay-axis-tick', tick.pixel, tick.pixel, bottom, bottom + 4),
    );
    if (model.showXLabels) {
      tickGroup.append(text(document, tick.label, {
        class: 'scatter-fast-overlay-x-label',
        'text-anchor': tick.anchor,
        x: tick.pixel,
        y: bottom + 17,
      }));
    }
    return tickGroup;
  }));
  nodes.yTicks.replaceChildren(...model.yTicks.map((tick) => {
    const tickGroup = createSvg(document, 'g', { class: 'scatter-fast-overlay-y-tick' });
    tickGroup.append(
      line(document, 'scatter-fast-overlay-grid-line', rect.xCssPx, right, tick.pixel, tick.pixel),
      line(document, 'scatter-fast-overlay-axis-tick', rect.xCssPx - 4, rect.xCssPx, tick.pixel, tick.pixel),
      text(document, tick.label, {
        class: 'scatter-fast-overlay-y-label',
        'dominant-baseline': 'middle',
        'text-anchor': 'end',
        x: rect.xCssPx - 8,
        y: tick.pixel,
      }),
    );
    return tickGroup;
  }));
  setAttributes(nodes.yAxisLine, { x1: rect.xCssPx, x2: rect.xCssPx, y1: rect.yCssPx, y2: bottom });
  setAttributes(nodes.xAxisLine, { x1: rect.xCssPx, x2: right, y1: bottom, y2: bottom });

  if (model.xTitle !== null) {
    setText(nodes.xTitle, model.xTitle);
    setAttributes(nodes.xTitle, { x: rect.xCssPx + rect.widthCssPx / 2, y: bottom + 34 });
  }
  if (model.yTitle !== null) {
    const titleX = rect.xCssPx - Y_TITLE_X_OFFSET_CSS_PX;
    const titleY = rect.yCssPx + rect.heightCssPx / 2;
    setText(nodes.yTitle, model.yTitle);
    setAttributes(nodes.yTitle, { transform: `rotate(-90 ${titleX} ${titleY})`, x: titleX, y: titleY });
    if (model.yTitleLength === undefined) {
      nodes.yTitle.removeAttribute('textLength');
      nodes.yTitle.removeAttribute('lengthAdjust');
    } else {
      setAttributes(nodes.yTitle, { lengthAdjust: 'spacingAndGlyphs', textLength: model.yTitleLength });
    }
  }

  const children: Element[] = hitRegions ? [nodes.hitRegion] : [];
  children.push(nodes.frame, nodes.xTicks);
  if (model.xTitle !== null) children.push(nodes.xTitle);
  children.push(nodes.yTicks, nodes.yAxisLine, nodes.xAxisLine);
  if (model.yTitle !== null) children.push(nodes.yTitle);
  // Reinserting the same nodes keeps their identity.
  if (children.length !== nodes.group.children.length || children.some((child, index) => nodes.group.children[index] !== child)) {
    nodes.group.replaceChildren(...children);
  }
}

// Boundary ticks are always shown. Drop interior ticks whose label is already
// on the axis, for example when a custom formatTick rounds.
function dropRepeatedInteriorTicks(ticks: TickModel[]): TickModel[] {
  if (ticks.length <= 2) return ticks;
  const first = ticks[0]!;
  const last = ticks[ticks.length - 1]!;
  const shown = new Set([first.label, last.label]);
  const interior = ticks.slice(1, -1).filter((tick) => {
    if (shown.has(tick.label)) return false;
    shown.add(tick.label);
    return true;
  });
  return [first, ...interior, last];
}

function setText(element: Element, content: string): void {
  if (element.textContent !== content) element.textContent = content;
}

function getYTitleLength(label: string, rect: FastScatterPlotRect): number | undefined {
  const available = rect.heightCssPx - Y_TITLE_VERTICAL_PADDING_CSS_PX * 2;
  return available < 24 ? undefined : Math.min(available, Math.max(24, label.length * 6.6));
}

const STROKE_BY_CLASS: Record<string, string> = {
  'scatter-fast-overlay-axis-line': mix(60),
  'scatter-fast-overlay-axis-tick': mix(60),
  'scatter-fast-overlay-grid-line': mix(14),
};

function line(document: Document, className: string, x1: number, x2: number, y1: number, y2: number) {
  return createSvg(document, 'line', {
    class: className, stroke: STROKE_BY_CLASS[className], 'stroke-width': 1, x1, x2, y1, y2,
  });
}

function text(document: Document, content: string, attributes: Record<string, string | number | undefined>) {
  const element = createSvg(document, 'text', { fill: 'currentColor', 'font-size': 11, ...attributes });
  element.textContent = content;
  return element;
}

// Presentation attributes lose to any CSS rule, so a stylesheet can restyle
// each class. color-mix keeps the defaults readable on light and dark hosts.
function mix(percent: number): string {
  return `color-mix(in srgb, currentColor ${percent}%, transparent)`;
}

function createSvg<K extends keyof SVGElementTagNameMap>(
  document: Document,
  tag: K,
  attributes: Record<string, string | number | undefined>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  setAttributes(element, attributes);
  return element;
}

function setAttributes(element: Element, attributes: Record<string, string | number | undefined>): void {
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined) element.setAttribute(name, String(value));
  }
}
