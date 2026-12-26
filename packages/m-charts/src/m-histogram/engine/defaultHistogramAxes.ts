import type { Disposable } from '../../plot-engine/core/index.js';
import {
  createHistogramAxisTicks,
  createHistogramCountTicks,
  formatHistogramCountAxisTitle,
  histogramAxisToPixel,
  type HistogramParameterSpec,
  type HistogramPlotRect,
  type HistogramPlotSpec,
  type HistogramViewport,
} from '../core/index.js';
import { getDrawnHistogramViewport } from './linkAdapter.js';
import type { HistogramPlotInstance } from './types.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const ROOT_CLASS = 'histogram-fast-overlay';
const Y_TITLE_X_OFFSET = 72;
const Y_TITLE_VERTICAL_PADDING = 18;

export interface DefaultHistogramAxisSubplot {
  readonly parameter: HistogramParameterSpec | undefined;
  readonly parameterKey: string;
  readonly rect: HistogramPlotRect;
  readonly subplotId: string;
}

export interface DefaultHistogramAxisTickContext extends DefaultHistogramAxisSubplot {
  readonly axis: 'x' | 'y';
  /** The built-in label for this tick. */
  readonly label: string;
  readonly value: number;
}

export interface DefaultHistogramAxesOptions {
  /** Extra class names for the root `<svg class="histogram-fast-overlay">`. */
  className?: string;
  /** Replace or adjust tick labels. Receives the built-in label. */
  formatTick?: (tick: DefaultHistogramAxisTickContext) => string;
  /**
   * Count axis title. A string applies to every subplot, `false` hides it.
   * Defaults to `# <parameter label> (<unit>)`.
   */
  title?: string | false | ((subplot: DefaultHistogramAxisSubplot) => string | false);
  /**
   * Fixed x tick count. By default it follows the plot width: one tick per
   * 84 px (140 px for datetimes), clamped to 2-5. Categories always get one tick each.
   */
  xTickCount?: number;
  /** Count axis tick count. Defaults to 5. */
  yTickCount?: number;
}

/** A `plot.use()` binding. One instance can serve several plots. */
export interface DefaultHistogramAxes {
  /** Appends the axes to the plot overlay. Disposing removes their DOM. */
  attach(plot: HistogramPlotInstance): Disposable;
  /** Redraws every attached plot, such as after a host CSS change the plot cannot observe. */
  redraw(): void;
  /** Merges options and redraws every attached plot. */
  update(options: Partial<DefaultHistogramAxesOptions>): void;
}

interface MountedAxes extends Disposable {
  redraw(): void;
  update(options: DefaultHistogramAxesOptions): void;
}

type SvgElement = SVGElement;

/**
 * Framework-free subplot axes for a histogram plot: a frame per subplot, grid
 * lines, x and count tick labels, and a rotated count title. Works with either
 * renderer. Use `plot.use(createDefaultHistogramAxes())`; disposing the
 * returned Disposable removes the DOM.
 */
export function createDefaultHistogramAxes(
  initialOptions: DefaultHistogramAxesOptions = {},
): DefaultHistogramAxes {
  let options = { ...initialOptions };
  const mounted = new Set<MountedAxes>();
  return {
    attach(plot) {
      const axes = mountDefaultHistogramAxes(plot, options);
      mounted.add(axes);
      return {
        dispose() {
          mounted.delete(axes);
          axes.dispose();
        },
      };
    },
    redraw() {
      for (const axes of mounted) axes.redraw();
    },
    update(nextOptions) {
      options = { ...options, ...nextOptions };
      for (const axes of mounted) axes.update(options);
    },
  };
}

function mountDefaultHistogramAxes(
  plot: HistogramPlotInstance,
  initialOptions: DefaultHistogramAxesOptions,
): MountedAxes {
  let options = { ...initialOptions };
  let disposed = false;
  const document = plot.overlayElement.ownerDocument;
  const root = createSvg(document, 'svg') as SVGSVGElement;
  root.setAttribute('aria-hidden', 'true');
  root.dataset.testid = 'histogram-default-axes';
  Object.assign(root.style, {
    height: '100%',
    inset: '0',
    overflow: 'visible',
    pointerEvents: 'none',
    position: 'absolute',
    width: '100%',
  });
  applyClassName();
  plot.overlayElement.append(root);
  const groups = new Map<string, SvgElement>();

  function applyClassName(): void {
    root.setAttribute('class', [ROOT_CLASS, options.className].filter(Boolean).join(' '));
  }

  function redraw(viewport = getDrawnHistogramViewport(plot), layout = plot.commands.getLayout()): void {
    if (disposed) return;
    const spec = plot.commands.getSpec();
    root.setAttribute(
      'viewBox',
      `0 0 ${Math.max(1, layout.widthCssPx)} ${Math.max(1, layout.heightCssPx)}`,
    );
    const seen = new Set<string>();
    let index = 0;
    for (const rect of layout.plotRects) {
      const subplotViewport = viewport.subplotById[rect.id];
      const subplot = resolveSubplot(spec, rect);
      if (subplotViewport === undefined || subplot === undefined) continue;
      seen.add(rect.id);
      let group = groups.get(rect.id);
      if (group === undefined) {
        group = createSubplotGroup(document);
        groups.set(rect.id, group);
      }
      // Keep DOM order equal to layout order.
      if (root.childNodes[index] !== group) root.insertBefore(group, root.childNodes[index] ?? null);
      index += 1;
      drawSubplot(group, subplot, subplotViewport, options);
    }
    for (const [id, group] of groups) {
      if (seen.has(id)) continue;
      group.remove();
      groups.delete(id);
    }
  }

  const subscriptions = [
    plot.on('viewportchange', ({ viewport }) => redraw(viewport)),
    plot.on('layoutchange', ({ layout }) => redraw(undefined, layout)),
  ];
  redraw();

  return {
    redraw: () => redraw(),
    update(next) {
      options = next;
      applyClassName();
      redraw();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const unsubscribe of subscriptions) unsubscribe();
      groups.clear();
      root.remove();
    },
  };
}

function resolveSubplot(spec: HistogramPlotSpec, rect: HistogramPlotRect): DefaultHistogramAxisSubplot | undefined {
  const subplot = spec.subplots.find((candidate) => candidate.id === rect.id);
  if (subplot === undefined) return undefined;
  return {
    parameter: spec.parameters.find((candidate) => candidate.key === subplot.parameterKey),
    parameterKey: subplot.parameterKey,
    rect,
    subplotId: rect.id,
  };
}

/** `<g>` with frame, x tick group, y tick group and title, in that order. */
function createSubplotGroup(document: Document): SvgElement {
  const group = createSvg(document, 'g');
  const frame = createSvg(document, 'rect');
  setAttributes(frame, {
    class: 'histogram-fast-overlay-plot-frame',
    fill: 'none',
    stroke: mixCurrentColor(35),
    'stroke-width': '1',
    'vector-effect': 'non-scaling-stroke',
  });
  const title = createSvg(document, 'text');
  setAttributes(title, {
    class: 'histogram-fast-overlay-axis-title',
    'dominant-baseline': 'middle',
    fill: 'currentColor',
    'font-size': '12',
    'font-weight': '700',
    'text-anchor': 'middle',
  });
  group.append(frame, createSvg(document, 'g'), createSvg(document, 'g'), title);
  return group;
}

function drawSubplot(
  group: SvgElement,
  subplot: DefaultHistogramAxisSubplot,
  viewport: HistogramViewport['subplotById'][string],
  options: DefaultHistogramAxesOptions,
): void {
  const { parameter, rect } = subplot;
  const [frame, xGroup, yGroup, title] = Array.from(group.children) as SvgElement[];
  setAttributes(frame!, {
    'data-plot-id': rect.id,
    height: rect.heightCssPx,
    width: rect.widthCssPx,
    x: rect.xCssPx,
    y: rect.yCssPx,
  });
  const format = (axis: 'x' | 'y', value: number, label: string) =>
    options.formatTick?.({ ...subplot, axis, label, value }) ?? label;

  const continuous = parameter?.kind !== 'categorical' && parameter?.kind !== 'boolean';
  const right = rect.xCssPx + rect.widthCssPx;
  const bottom = rect.yCssPx + rect.heightCssPx;
  const formattedXTicks = createHistogramAxisTicks(parameter, viewport.x, resolveXTickCount(options, subplot))
    .map((tick) => ({ label: format('x', tick.value, tick.label), value: tick.value }));
  const xTicks = (continuous ? dropRepeatedInteriorTicks(formattedXTicks) : formattedXTicks)
    .map((tick) => ({ ...tick, x: histogramAxisToPixel(tick.value, viewport.x, rect.xCssPx, right) }));
  const xItems = syncTickGroups(xGroup!, xTicks.length, 'histogram-fast-overlay-x-label');
  xTicks.forEach((tick, index) => {
    const previous = xTicks[index - 1];
    const next = xTicks[index + 1];
    const anchor = continuous && !previous ? 'start' : continuous && !next ? 'end' : 'middle';
    // Let long category labels use the margin beside the outside bars.
    const left = previous ? (previous.x + tick.x) / 2 + 2 : rect.xCssPx;
    const limit = next ? (next.x + tick.x) / 2 - 2 : right;
    const halfWidth = Math.min(tick.label.length * 3.25, (limit - left) / 2);
    const labelX = continuous ? tick.x : Math.max(left + halfWidth, Math.min(limit - halfWidth, tick.x));
    const [line, text] = xItems[index]!;
    setAttributes(line, { x1: tick.x, x2: tick.x, y1: rect.yCssPx, y2: bottom });
    setAttributes(text, { 'text-anchor': anchor, x: labelX, y: bottom + 16 });
    setText(text, tick.label);
  });

  const yTicks = createHistogramCountTicks(viewport.y, options.yTickCount)
    .map((tick) => ({ ...tick, label: format('y', tick.value, tick.label) }));
  // Squeeze long count labels horizontally so they stay inside the margin.
  const yLabelScale = Math.min(1, 8 / Math.max(1, ...yTicks.map(({ label }) => label.length)));
  const yItems = syncTickGroups(yGroup!, yTicks.length, 'histogram-fast-overlay-y-label');
  yTicks.forEach((tick, index) => {
    const y = histogramAxisToPixel(tick.value, viewport.y, bottom, rect.yCssPx);
    const [line, text] = yItems[index]!;
    setAttributes(line, { x1: rect.xCssPx, x2: right, y1: y, y2: y });
    setAttributes(text, {
      'text-anchor': 'end',
      transform: `translate(${rect.xCssPx - 8} ${y + 4}) scale(${yLabelScale} 1)`,
    });
    setText(text, tick.label);
  });

  const titleText = resolveTitle(options, subplot);
  if (titleText === false) {
    title!.setAttribute('display', 'none');
    return;
  }
  title!.removeAttribute('display');
  const x = rect.xCssPx - Y_TITLE_X_OFFSET;
  const y = rect.yCssPx + rect.heightCssPx / 2;
  const textLength = resolveTitleLength(titleText, rect);
  setAttributes(title!, { transform: `rotate(-90 ${x} ${y})`, x, y });
  if (textLength === undefined) {
    title!.removeAttribute('textLength');
    title!.removeAttribute('lengthAdjust');
  } else {
    setAttributes(title!, { lengthAdjust: 'spacingAndGlyphs', textLength });
  }
  setText(title!, titleText);
}

function resolveXTickCount(options: DefaultHistogramAxesOptions, subplot: DefaultHistogramAxisSubplot): number {
  if (options.xTickCount !== undefined) return Math.max(2, Math.floor(options.xTickCount));
  const spacing = subplot.parameter?.kind === 'datetime-ns' ? 140 : 84;
  return Math.max(2, Math.min(5, 1 + Math.floor(subplot.rect.widthCssPx / spacing)));
}

function resolveTitle(options: DefaultHistogramAxesOptions, subplot: DefaultHistogramAxisSubplot): string | false {
  const { title } = options;
  if (typeof title === 'function') return title(subplot);
  if (title !== undefined) return title;
  return formatHistogramCountAxisTitle(subplot.parameter, subplot.parameterKey);
}

function resolveTitleLength(title: string, rect: HistogramPlotRect): number | undefined {
  const available = rect.heightCssPx - Y_TITLE_VERTICAL_PADDING * 2;
  return available < 24 ? undefined : Math.min(available, Math.max(24, title.length * 6.6));
}

/** Reuse `<g><line/><text/></g>` tick nodes so pans do not rebuild the DOM. */
// Boundary ticks are always shown. Drop interior ticks whose label is already
// shown on the axis, e.g. when a custom formatTick rounds.
function dropRepeatedInteriorTicks<T extends { readonly label: string }>(ticks: readonly T[]): T[] {
  if (ticks.length <= 2) return [...ticks];
  const shown = new Set([ticks[0]!.label, ticks.at(-1)!.label]);
  const interior = ticks.slice(1, -1).filter((tick) => {
    if (shown.has(tick.label)) return false;
    shown.add(tick.label);
    return true;
  });
  return [ticks[0]!, ...interior, ticks.at(-1)!];
}

function syncTickGroups(parent: SvgElement, count: number, labelClass: string): Array<[SvgElement, SvgElement]> {
  const document = parent.ownerDocument;
  while (parent.children.length > count) parent.lastElementChild!.remove();
  while (parent.children.length < count) {
    const tick = createSvg(document, 'g');
    const line = createSvg(document, 'line');
    setAttributes(line, {
      class: 'histogram-fast-overlay-grid-line',
      stroke: mixCurrentColor(15),
      'stroke-width': '1',
      'vector-effect': 'non-scaling-stroke',
    });
    const text = createSvg(document, 'text');
    setAttributes(text, { class: labelClass, fill: 'currentColor', 'font-size': '11' });
    tick.append(line, text);
    parent.append(tick);
  }
  return Array.from(parent.children, (tick) => [tick.children[0] as SvgElement, tick.children[1] as SvgElement]);
}

// A translucent default stroke. Unlike stroke-opacity, a CSS `stroke`
// override then fully replaces it instead of multiplying with it.
function mixCurrentColor(percent: number): string {
  return `color-mix(in srgb, currentColor ${percent}%, transparent)`;
}

function createSvg(document: Document, tag: string): SvgElement {
  return document.createElementNS(SVG_NS, tag) as SvgElement;
}

function setAttributes(element: Element, attributes: Record<string, number | string>): void {
  for (const [name, value] of Object.entries(attributes)) {
    const text = String(value);
    if (element.getAttribute(name) !== text) element.setAttribute(name, text);
  }
}

function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}
