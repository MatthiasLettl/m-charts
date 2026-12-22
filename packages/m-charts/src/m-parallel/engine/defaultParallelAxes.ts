import type { Disposable } from '../../plot-engine/core/index.js';
import {
  createParallelFastAxisTicks,
  formatParallelFastAxisValue,
  parallelRenderedNormalizedValueToDisplayValue,
  PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_AXIS_MAX_DISPLAY_VALUE,
  PARALLEL_AXIS_MIN_DISPLAY_VALUE,
  PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE,
  PARALLEL_FAST_SMALL_DISCRETE_TICK_LIMIT,
  PARALLEL_MISSING_AXIS_DISPLAY_VALUE,
} from '../core/index.js';
import type {
  ParallelAxisViewports,
  ParallelBrushIntervals,
  ParallelBuffers,
  ParallelFastAxisKind,
  ParallelFastAxisMetadata,
  ParallelFastAxisTick,
  ParallelParameter,
} from '../core/index.js';
import type { ParallelFastPlotInstance } from './types.js';

export interface DefaultParallelAxesOptions {
  /**
   * Ticks per numeric or datetime axis, including both boundary values.
   * Defaults to 6, or 5 from six axes and 4 from eight axes.
   * Categorical and boolean axes label every visible category that fits.
   */
  tickCount?: number;
  /** Replaces tick, boundary and brush labels. Categories are passed as their encoded value. */
  formatTick?: (
    value: number,
    axis: ParallelParameter,
    metadata: ParallelFastAxisMetadata | undefined,
  ) => string;
  /** Axis titles. Defaults to the axis metadata label or key; `false` hides them. */
  title?: false | ((axis: ParallelParameter, metadata: ParallelFastAxisMetadata | undefined) => string);
  /** Shows "Reset" buttons that restore one end of a zoomed axis. Defaults to true. */
  restoreButtons?: boolean;
  /** Extra class names for the overlay root. */
  className?: string;
  /**
   * Installs zero-specificity default styles so the axes render without
   * application CSS, and marks the root with `parallel-fast-axis-defaults`.
   * Any rule for the documented classes overrides them. Pass false when your
   * CSS styles every class. Defaults to true.
   */
  defaultStyles?: boolean;
}

/** A `plot.use()` binding. One instance can serve several plots. */
export interface DefaultParallelAxes {
  /** Appends the axes to the plot host. Disposing removes their DOM. */
  attach(plot: ParallelFastPlotInstance): Disposable;
  /** Merges options into the current ones and redraws every attached plot. */
  update(options: Partial<DefaultParallelAxesOptions>): void;
  /** Redraws every attached plot, e.g. after host CSS changed the layout. */
  redraw(): void;
}

interface MountedAxes extends Disposable {
  redraw(): void;
  update(options: DefaultParallelAxesOptions): void;
}

interface Domain {
  max: number;
  min: number;
  span: number;
}

interface NumericRange {
  max: number;
  min: number;
}

interface AxisNodes {
  element: HTMLElement;
  key: string;
}

/**
 * Framework-free parallel-coordinate axes: guides, ticks, titles, boundary
 * values, missing/overflow rails, brush ranges and optional zoom reset
 * buttons. Use with `plot.use(createDefaultParallelAxes())`. The guide and
 * brush elements match `createParallelDomBrushHitTest()`, so the default
 * bindings can brush on them.
 */
export function createDefaultParallelAxes(
  initialOptions: DefaultParallelAxesOptions = {},
): DefaultParallelAxes {
  let options = initialOptions;
  const mounted = new Set<MountedAxes>();
  return {
    attach(plot) {
      const axes = mountDefaultParallelAxes(plot, options);
      mounted.add(axes);
      return {
        dispose() {
          mounted.delete(axes);
          axes.dispose();
        },
      };
    },
    update(nextOptions) {
      options = { ...options, ...nextOptions };
      for (const axes of mounted) axes.update(options);
    },
    redraw() {
      for (const axes of mounted) axes.redraw();
    },
  };
}

function mountDefaultParallelAxes(
  plot: ParallelFastPlotInstance,
  initialOptions: DefaultParallelAxesOptions,
): MountedAxes {
  let options = initialOptions;
  const host = plot.commands.getHostElement();
  const document = host.ownerDocument;
  const root = document.createElement('div');
  const axes = new Map<ParallelParameter, AxisNodes>();
  let releaseStyles = options.defaultStyles === false ? null : installDefaultStyles(host);
  let brushIntervals = readBrushIntervals(plot);
  let disposed = false;

  root.setAttribute('aria-label', 'Parallel fast axis brush overlay');
  root.setAttribute('data-testid', 'parallel-fast-axis-overlay');
  root.setAttribute('role', 'group');
  host.append(root);

  function render(): void {
    if (disposed) return;
    const { axisViewports, buffers } = plot.commands.getStateSnapshot();
    const { height } = plot.commands.getLayout();
    const axisCount = buffers.axisOrder.length;
    root.className = joinClassNames(
      'parallel-fast-axis-overlay',
      options.defaultStyles === false ? undefined : 'parallel-fast-axis-defaults',
      options.className,
    );
    root.setAttribute('data-axis-count', String(axisCount));
    root.setAttribute('data-axis-labels', buffers.axisOrder.join('|'));
    root.style.setProperty('--parallel-fast-axis-label-max-width', getAxisLabelMaxWidth(axisCount));
    root.style.setProperty('--parallel-fast-axis-tick-max-width', getAxisTickLabelMaxWidth(axisCount));

    const seen = new Set<ParallelParameter>();
    let previous: HTMLElement | null = null;
    buffers.axisOrder.forEach((axis, axisIndex) => {
      seen.add(axis);
      const model = createAxisModel(buffers, axis, axisIndex, axisViewports, brushIntervals, height, options);
      let nodes = axes.get(axis);
      if (nodes === undefined) {
        nodes = { element: document.createElement('div'), key: '' };
        axes.set(axis, nodes);
      }
      if (nodes.key !== model.key) {
        nodes.key = model.key;
        renderAxis(document, nodes.element, model, (end) => restoreRangeEnd(axis, end, model.domain, model.completeDomain));
      }
      // Keep DOM order equal to axis order without moving unchanged nodes.
      const expected: Element | null = previous === null ? root.firstElementChild : previous.nextElementSibling;
      if (expected !== nodes.element) {
        if (previous === null) root.prepend(nodes.element);
        else previous.after(nodes.element);
      }
      previous = nodes.element;
    });
    for (const [axis, nodes] of axes) {
      if (!seen.has(axis)) {
        nodes.element.remove();
        axes.delete(axis);
      }
    }
  }

  function restoreRangeEnd(axis: ParallelParameter, end: 'max' | 'min', domain: Domain, complete: Domain): void {
    const nextViewport = { max: domain.max, min: domain.min };
    nextViewport[end] = complete[end];
    const next: ParallelAxisViewports = { ...plot.commands.getStateSnapshot().axisViewports };
    if (nextViewport.min === complete.min && nextViewport.max === complete.max) delete next[axis];
    else next[axis] = nextViewport;
    plot.commands.setAxisViewports(next, { phase: 'commit', reason: 'set', source: 'pointer' });
  }

  const unsubscribers = [
    plot.on('layoutchange', render),
    plot.on('axisviewportpreview', render),
    plot.on('axisviewportchange', render),
    plot.on('overlaychange', () => {
      // Inspection also emits overlay changes on every hover. Redraw only
      // when the displayed brush ranges change.
      const next = readBrushIntervals(plot);
      if (next === brushIntervals) return;
      brushIntervals = next;
      render();
    }),
    plot.on('dispose', () => dispose()),
  ];

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const unsubscribe of unsubscribers) unsubscribe();
    root.remove();
    axes.clear();
    releaseStyles?.();
    releaseStyles = null;
  }

  function redraw(): void {
    for (const nodes of axes.values()) nodes.key = '';
    render();
  }

  render();

  return {
    dispose,
    update(nextOptions) {
      if (disposed) return;
      const wantsStyles = nextOptions.defaultStyles !== false;
      if (wantsStyles && releaseStyles === null) releaseStyles = installDefaultStyles(host);
      if (!wantsStyles && releaseStyles !== null) {
        releaseStyles();
        releaseStyles = null;
      }
      options = nextOptions;
      redraw();
    },
    redraw,
  };
}

function readBrushIntervals(plot: ParallelFastPlotInstance): ParallelBrushIntervals {
  const overlay = plot.commands.getOverlays().find((item) => item.kind === 'axis-brush');
  return overlay?.kind === 'axis-brush' ? overlay.brushIntervals : EMPTY_BRUSH_INTERVALS;
}

const EMPTY_BRUSH_INTERVALS: ParallelBrushIntervals = Object.freeze({});

interface AxisModel {
  aboveViewport: boolean;
  axis: ParallelParameter;
  axisIndex: number;
  axisCount: number;
  belowViewport: boolean;
  boundaries: { max: { label: string; title: string }; min: { label: string; title: string } };
  brushes: { labels: { max: string; min: string }; range: NumericRange }[];
  completeDomain: Domain;
  discrete: boolean;
  domain: Domain;
  key: string;
  kind: ParallelFastAxisKind;
  label: string;
  missingValues: boolean;
  restoreButtons: boolean;
  showTitle: boolean;
  ticks: ParallelFastAxisTick[];
  renderedTicks: ParallelFastAxisTick[];
  unit: string;
}

/** @internal Exported for unit tests. */
export function createAxisModel(
  buffers: ParallelBuffers,
  axis: ParallelParameter,
  axisIndex: number,
  axisViewports: ParallelAxisViewports,
  brushIntervals: ParallelBrushIntervals,
  overlayHeightPx: number | null,
  options: DefaultParallelAxesOptions,
): AxisModel {
  const axisCount = buffers.axisOrder.length;
  const completeDomain = buffers.domainsByAxis[axis] ?? { max: 1, min: 0, span: 1 };
  const viewport = axisViewports[axis];
  const domain = viewport === null || viewport === undefined
    ? completeDomain
    : { max: viewport.max, min: viewport.min, span: viewport.max - viewport.min };
  const metadata = buffers.axisMetadataByAxis?.[axis];
  const kind = metadata?.kind ?? 'numeric';
  const discrete = isDiscreteAxisKind(kind);
  const format = (value: number) => options.formatTick?.(value, axis, metadata) ?? formatParallelFastAxisValue(metadata, value);
  const count = discrete
    ? getDiscreteTickCount(kind, metadata, domain, overlayHeightPx)
    : options.tickCount ?? getNumericTickCount(axisCount);
  let ticks = createParallelFastAxisTicks(metadata, { count, range: domain });
  if (options.formatTick !== undefined) {
    ticks = ticks.map((tick) => {
      const label = format(tick.value);
      return { label, fullLabel: label, value: tick.value };
    });
  }
  const minTick = ticks[0];
  const maxTick = ticks[ticks.length - 1];
  const boundaries = {
    max: {
      label: maxTick?.label ?? format(domain.max),
      title: maxTick?.fullLabel ?? maxTick?.label ?? format(domain.max),
    },
    min: {
      label: minTick?.label ?? format(domain.min),
      title: minTick?.fullLabel ?? minTick?.label ?? format(domain.min),
    },
  };
  const viewportActive = viewport !== null && viewport !== undefined &&
    (viewport.min !== completeDomain.min || viewport.max !== completeDomain.max);
  const label = options.title === false
    ? metadata?.label ?? axis
    : options.title?.(axis, metadata) ?? metadata?.label ?? axis;
  const brushes = getBrushRanges(brushIntervals, axis).map((range) => {
    const normalized = normalizeRange(range);
    return { labels: formatBrushRangeLabels(metadata, normalized, format), range: normalized };
  });
  const model: Omit<AxisModel, 'key'> = {
    aboveViewport: viewportActive && completeDomain.max > domain.max,
    axis,
    axisCount,
    axisIndex,
    belowViewport: viewportActive && completeDomain.min < domain.min,
    boundaries,
    brushes,
    completeDomain,
    discrete,
    domain,
    kind,
    label,
    missingValues: (buffers.missingValueCountByAxis?.[axis] ?? 0) > 0,
    renderedTicks: discrete ? ticks : getDistinctInteriorTicks(ticks),
    restoreButtons: options.restoreButtons !== false,
    showTitle: options.title !== false,
    ticks,
    unit: kind === 'numeric' && metadata?.unit ? ` ${metadata.unit}` : '',
  };
  return { ...model, key: JSON.stringify(model) };
}

function renderAxis(
  document: Document,
  guide: HTMLElement,
  model: AxisModel,
  restore: (end: 'max' | 'min') => void,
): void {
  const { axis } = model;
  const element = (tag: string, className?: string, attributes: Record<string, string> = {}) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  };

  guide.className = joinClassNames(
    'parallel-fast-axis-guide',
    model.axisIndex === 0 ? 'parallel-fast-axis-guide-first' : '',
    model.axisIndex === model.axisCount - 1 ? 'parallel-fast-axis-guide-last' : '',
  );
  const attributes: Record<string, string> = {
    'aria-label': `Brush ${axis}`,
    'data-above-viewport': String(model.aboveViewport),
    'data-axis': axis,
    'data-axis-kind': model.kind,
    'data-axis-label': model.label,
    'data-below-viewport': String(model.belowViewport),
    'data-max-label': model.boundaries.max.label,
    'data-min-label': model.boundaries.min.label,
    'data-missing-values': String(model.missingValues),
    'data-rendered-tick-labels': model.renderedTicks.map((tick) => tick.label).join('|'),
    'data-tick-labels': model.ticks.map((tick) => tick.label).join('|'),
  };
  for (const [name, value] of Object.entries(attributes)) guide.setAttribute(name, value);
  setStyles(guide, {
    '--parallel-fast-above-viewport-anchor': `${(1 - PARALLEL_ABOVE_VIEWPORT_DISPLAY_VALUE) * 100}%`,
    '--parallel-fast-below-viewport-anchor': `${PARALLEL_BELOW_VIEWPORT_DISPLAY_VALUE * 100}%`,
    '--parallel-fast-missing-axis-anchor': `${PARALLEL_MISSING_AXIS_DISPLAY_VALUE * 100}%`,
    '--parallel-fast-normal-axis-bottom': `${PARALLEL_AXIS_MIN_DISPLAY_VALUE * 100}%`,
    '--parallel-fast-normal-axis-top': `${(1 - PARALLEL_AXIS_MAX_DISPLAY_VALUE) * 100}%`,
    left: `${model.axisCount <= 1 ? 50 : (model.axisIndex / (model.axisCount - 1)) * 100}%`,
  });

  const children: HTMLElement[] = [];
  const rail = (className: string, visible: boolean, label: string, title: string) => {
    const node = element('div', `parallel-fast-axis-special-rail ${className}`, {
      'aria-hidden': String(!visible),
      'aria-label': label,
      'data-visible': String(visible),
      title,
    });
    children.push(node);
    return node;
  };
  const missing = rail(
    'parallel-fast-axis-missing-rail', model.missingValues, 'Missing value',
    'Missing value — this record has no value for this axis',
  );
  const missingText = element('span', undefined, { 'aria-hidden': 'true' });
  missingText.textContent = '∅ Missing';
  missing.append(missingText);
  rail(
    'parallel-fast-axis-overflow-rail parallel-fast-axis-overflow-rail-below', model.belowViewport,
    'Below visible range', `Below visible range (< ${model.boundaries.min.title})`,
  );
  rail(
    'parallel-fast-axis-overflow-rail parallel-fast-axis-overflow-rail-above', model.aboveViewport,
    'Above visible range', `Above visible range (> ${model.boundaries.max.title})`,
  );

  if (model.restoreButtons) {
    for (const [end, visible, arrow, extent, where] of [
      ['min', model.belowViewport, '↓', 'minimum', 'below'],
      ['max', model.aboveViewport, '↑', 'maximum', 'above'],
    ] as const) {
      if (!visible) continue;
      const button = element('button', `parallel-fast-axis-range-reset parallel-fast-axis-range-reset-${where}`, {
        'aria-label': `Restore full ${extent} for ${model.label}`,
        'data-testid': `parallel-axis-restore-${end}`,
        title: `Values ${where} visible range — restore full ${extent} only`,
        type: 'button',
      });
      const icon = element('span', undefined, { 'aria-hidden': 'true' });
      icon.textContent = arrow;
      button.append(icon, document.createTextNode('Reset'));
      // Keep plot gestures (zoom, brush, double-click undo) off the button.
      const stop = (event: Event) => event.stopPropagation();
      button.addEventListener('pointerdown', stop);
      button.addEventListener('dblclick', stop);
      button.addEventListener('click', () => restore(end));
      children.push(button);
    }
  }

  children.push(element('div', 'parallel-fast-axis-line'));
  const tickLayer = element('div', 'parallel-fast-axis-ticks', { 'aria-hidden': 'true' });
  for (const tick of model.renderedTicks) {
    const fullLabel = tick.fullLabel ?? tick.label;
    const node = element('div', 'parallel-fast-axis-tick', {
      'data-axis': axis,
      'data-axis-kind': model.kind,
      'data-full-label': fullLabel,
      'data-testid': 'parallel-fast-axis-tick',
      'data-value': String(tick.value),
      title: fullLabel,
    });
    node.style.top = `${normalizedToTopPercent(rawValueToNormalized(tick.value, model.domain))}%`;
    const text = element('span', 'parallel-fast-axis-tick-label');
    if (model.unit && tick.label.endsWith(model.unit)) {
      const unit = element('span', 'parallel-fast-axis-tick-unit');
      unit.textContent = model.unit;
      text.append(document.createTextNode(tick.label.slice(0, -model.unit.length)), unit);
    } else {
      text.textContent = tick.label;
    }
    node.append(text);
    tickLayer.append(node);
  }
  children.push(tickLayer);

  if (!model.discrete) {
    for (const end of ['max', 'min'] as const) {
      const node = element('div', `parallel-fast-axis-value parallel-fast-axis-value-${end}`, {
        'data-testid': `parallel-fast-axis-value-${end}`,
        title: model.boundaries[end].title,
      });
      node.textContent = model.boundaries[end].label;
      children.push(node);
    }
  }
  if (model.showTitle) {
    const title = element('div', 'parallel-fast-axis-label', {
      'data-testid': 'parallel-fast-axis-label',
      title: model.label,
    });
    title.textContent = model.label;
    children.push(title);
  }

  model.brushes.forEach(({ labels, range }, axisRangeIndex) => {
    const top = normalizedToTopPercent(rawValueToNormalized(range.max, model.domain));
    const bottom = normalizedToTopPercent(rawValueToNormalized(range.min, model.domain));
    const brush = element('div', 'parallel-fast-axis-brush', {
      'aria-label': `${axis} brush range`,
      'data-axis': axis,
      'data-axis-kind': model.kind,
      'data-axis-range-index': String(axisRangeIndex),
      'data-brush-max': String(range.max),
      'data-brush-min': String(range.min),
      'data-brush-purpose': 'selection',
      'data-formatted-max': labels.max,
      'data-formatted-min': labels.min,
      'data-testid': 'parallel-fast-axis-brush',
    });
    setStyles(brush, { height: `${Math.max(0, bottom - top)}%`, top: `${top}%` });
    const band = element('button', 'parallel-fast-axis-brush-band', {
      'aria-label': `Move ${axis} brush range`,
      title: `${labels.min} – ${labels.max}`,
      type: 'button',
    });
    // The maximum sits at the top of a vertical axis, so list it first.
    for (const text of [labels.max, labels.min]) {
      const span = element('span');
      span.textContent = text;
      band.append(span);
    }
    brush.append(
      element('button', 'parallel-fast-axis-brush-handle parallel-fast-axis-brush-handle-max', {
        'aria-label': `Resize ${axis} brush maximum`,
        type: 'button',
      }),
      band,
      element('button', 'parallel-fast-axis-brush-handle parallel-fast-axis-brush-handle-min', {
        'aria-label': `Resize ${axis} brush minimum`,
        type: 'button',
      }),
    );
    children.push(brush);
  });

  guide.replaceChildren(...children);
}

// Boundary values are always shown. Drop interior ticks whose label is
// already shown on the axis, e.g. when a custom formatTick rounds.
function getDistinctInteriorTicks(ticks: readonly ParallelFastAxisTick[]): ParallelFastAxisTick[] {
  const shown = new Set([ticks[0]?.label, ticks.at(-1)?.label]);
  return ticks.slice(1, -1).filter((tick) => {
    if (shown.has(tick.label)) return false;
    shown.add(tick.label);
    return true;
  });
}

/** @internal Exported for unit tests. */
export function getNumericTickCount(axisCount: number): number {
  if (axisCount >= 8) return 4;
  if (axisCount >= 6) return 5;
  return 6;
}

function getDiscreteTickCount(
  kind: ParallelFastAxisKind,
  metadata: ParallelFastAxisMetadata | undefined,
  domain: NumericRange,
  overlayHeightPx: number | null,
): number {
  const categoryCount = metadata?.kind === 'categorical' || metadata?.kind === 'boolean'
    ? metadata.categories.filter((category) => category.encoded >= domain.min && category.encoded <= domain.max).length
    : 0;
  const heightLimited = overlayHeightPx === null || overlayHeightPx <= 0
    ? PARALLEL_FAST_SMALL_DISCRETE_TICK_LIMIT
    : Math.max(2, Math.floor(overlayHeightPx / 24));
  if (categoryCount > 0) return Math.min(categoryCount, heightLimited);
  return kind === 'boolean' ? 2 : Math.min(5, heightLimited);
}

function isDiscreteAxisKind(kind: ParallelFastAxisKind): boolean {
  return kind === 'categorical' || kind === 'boolean';
}

function getAxisLabelMaxWidth(axisCount: number): string {
  if (axisCount <= 3) return '9.5rem';
  if (axisCount <= 5) return '7.5rem';
  return '5.25rem';
}

function getAxisTickLabelMaxWidth(axisCount: number): string {
  if (axisCount <= 3) return '6.75rem';
  if (axisCount <= 5) return '5.5rem';
  if (axisCount <= 7) return '4.5rem';
  return '3.5rem';
}

function formatBrushRangeLabels(
  metadata: ParallelFastAxisMetadata | undefined,
  range: NumericRange,
  format: (value: number) => string,
): { max: string; min: string } {
  if (metadata?.kind === 'categorical' || metadata?.kind === 'boolean') {
    const matching = metadata.categories.filter((category) => category.encoded >= range.min && category.encoded <= range.max);
    if (matching.length > 0) {
      return { max: format(matching[matching.length - 1]!.encoded), min: format(matching[0]!.encoded) };
    }
  }
  return { max: format(range.max), min: format(range.min) };
}

function getBrushRanges(brushIntervals: ParallelBrushIntervals, axis: ParallelParameter): NumericRange[] {
  const interval = brushIntervals[axis];
  if (interval === null || interval === undefined) return [];
  return Array.isArray(interval) ? [...(interval as readonly NumericRange[])] : [interval as NumericRange];
}

function normalizeRange(range: NumericRange): NumericRange {
  return range.min <= range.max ? { max: range.max, min: range.min } : { max: range.min, min: range.max };
}

function rawValueToNormalized(value: number, domain: Domain): number {
  if (domain.span === 0) return 0.5;
  return Math.min(1, Math.max(0, (value - domain.min) / domain.span));
}

function normalizedToTopPercent(normalizedValue: number): number {
  const display = parallelRenderedNormalizedValueToDisplayValue(normalizedValue);
  return Number.isFinite(display) ? (1 - display) * 100 : 100;
}

function joinClassNames(...names: (string | undefined)[]): string {
  return names.filter(Boolean).join(' ');
}

function setStyles(element: HTMLElement, styles: Record<string, string>): void {
  for (const [name, value] of Object.entries(styles)) element.style.setProperty(kebab(name), value);
}

function kebab(name: string): string {
  return name.startsWith('--') ? name : name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}

// Zero-specificity defaults, scoped to roots that opted in. `:where()` lets
// any application rule win. Apps with complete CSS pass `defaultStyles: false`
// so that no default property mixes with their own rules.
const DEFAULT_STYLES = `
:where(.parallel-fast-axis-defaults){position:absolute;inset:0;z-index:2;pointer-events:none;font:12px/1.2 system-ui,sans-serif}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide){position:absolute;top:0;bottom:0;width:clamp(2.5rem,10vw,4.25rem);transform:translateX(-50%);cursor:crosshair;pointer-events:auto;touch-action:var(--m-charts-touch-action,none)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-line){position:absolute;top:var(--parallel-fast-normal-axis-top,4%);bottom:var(--parallel-fast-normal-axis-bottom,8%);left:50%;width:1px;background:currentColor;opacity:.55;pointer-events:none;transform:translateX(-50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-ticks){position:absolute;inset:0;pointer-events:none}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-tick){position:absolute;left:50%;max-width:var(--parallel-fast-axis-tick-max-width,5.5rem);transform:translate(-50%,-50%);pointer-events:none}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-tick-label){display:block;overflow:hidden;padding:0 .2rem;font-size:.65rem;text-overflow:ellipsis;white-space:nowrap;opacity:.8}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-first .parallel-fast-axis-tick){left:calc(50% + .4rem);transform:translateY(-50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-last .parallel-fast-axis-tick){right:calc(50% + .4rem);left:auto;transform:translateY(-50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-label){position:absolute;bottom:-1.8rem;left:50%;max-width:var(--parallel-fast-axis-label-max-width,7rem);overflow:hidden;font-weight:600;text-overflow:ellipsis;white-space:nowrap;transform:translateX(-50%);pointer-events:none}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-value){position:absolute;left:50%;max-width:var(--parallel-fast-axis-tick-max-width,5.5rem);overflow:hidden;font-size:.65rem;font-weight:600;text-overflow:ellipsis;white-space:nowrap;transform:translateX(-50%);pointer-events:none}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-value-max){bottom:calc(100% - var(--parallel-fast-normal-axis-top,4%) + .2rem)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-value-min){top:calc(100% - var(--parallel-fast-normal-axis-bottom,8%) + .2rem)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-first :is(.parallel-fast-axis-label,.parallel-fast-axis-value)){transform:none}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-last :is(.parallel-fast-axis-label,.parallel-fast-axis-value)){right:50%;left:auto;transform:none}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-special-rail){position:absolute;left:50%;width:1rem;height:2px;background:currentColor;opacity:0;pointer-events:none;transform:translate(-50%,50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-special-rail[data-visible="true"]){opacity:.6}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-special-rail span){position:absolute;top:.4rem;left:50%;font-size:.6rem;white-space:nowrap;transform:translateX(-50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-missing-rail){bottom:var(--parallel-fast-missing-axis-anchor,4%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-overflow-rail-below){bottom:var(--parallel-fast-below-viewport-anchor,6%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-overflow-rail-above){top:var(--parallel-fast-above-viewport-anchor,1%);transform:translate(-50%,-50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-range-reset){position:absolute;left:50%;z-index:3;padding:0 .4rem;font:600 .65rem/1.4 system-ui,sans-serif;white-space:nowrap;cursor:pointer;pointer-events:auto;transform:translateX(-50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-range-reset-below){bottom:var(--parallel-fast-below-viewport-anchor,6%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-range-reset-above){bottom:calc(100% - var(--parallel-fast-above-viewport-anchor,1%))}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-first .parallel-fast-axis-range-reset){transform:translateX(-.75rem)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-last .parallel-fast-axis-range-reset){transform:translateX(calc(.75rem - 100%))}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush){position:absolute;left:50%;width:3rem;min-height:.5rem;transform:translateX(-50%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-first .parallel-fast-axis-brush){transform:none}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-guide-last .parallel-fast-axis-brush){transform:translateX(-100%)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush-band){position:absolute;inset:0;display:grid;width:100%;padding:0;place-items:center;overflow:hidden;border:1px solid rgba(202,138,4,.9);border-radius:3px;background:rgba(250,204,21,.25);color:inherit;font-size:.55rem;cursor:grab;touch-action:var(--m-charts-touch-action,none)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush-band span){max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush-handle){position:absolute;left:50%;z-index:1;width:1rem;height:.5rem;padding:0;border:1px solid rgba(202,138,4,.9);border-radius:3px;background:#facc15;cursor:ns-resize;transform:translate(-50%,-50%);touch-action:var(--m-charts-touch-action,none)}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush-handle-max){top:0}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush-handle-min){top:100%}
@media (pointer:coarse){
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush-handle)::after{content:"";position:absolute;inset:-.25rem -1rem -1.25rem}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-brush-handle-max)::after{inset:-1.25rem -1rem -.25rem}
:where(.parallel-fast-axis-defaults .parallel-fast-axis-range-reset)::after{content:"";position:absolute;inset:-.75rem -.5rem}
}
`;

const installedStyles = new WeakMap<Node, { count: number; remove: () => void }>();

function installDefaultStyles(host: HTMLElement): () => void {
  const root = typeof host.getRootNode === 'function' ? host.getRootNode() : host.ownerDocument;
  const target = root as (Document | ShadowRoot) & { adoptedStyleSheets?: CSSStyleSheet[] };
  let entry = installedStyles.get(target);
  if (entry === undefined) {
    let remove: () => void = () => undefined;
    const SheetCtor = (host.ownerDocument.defaultView ?? globalThis).CSSStyleSheet;
    if (Array.isArray(target.adoptedStyleSheets) && typeof SheetCtor === 'function' &&
        typeof SheetCtor.prototype.replaceSync === 'function') {
      // Constructed sheets avoid inline <style> elements, which strict CSPs block.
      const sheet = new SheetCtor();
      sheet.replaceSync(DEFAULT_STYLES);
      target.adoptedStyleSheets = [sheet, ...target.adoptedStyleSheets];
      remove = () => {
        target.adoptedStyleSheets = target.adoptedStyleSheets!.filter((item) => item !== sheet);
      };
    } else {
      const parent = 'head' in target && target.head ? target.head : target;
      if (typeof (parent as ParentNode).prepend === 'function') {
        const style = host.ownerDocument.createElement('style');
        style.setAttribute('data-m-charts', 'parallel-axes');
        style.textContent = DEFAULT_STYLES;
        (parent as ParentNode).prepend(style);
        remove = () => style.remove();
      }
    }
    entry = { count: 0, remove };
    installedStyles.set(target, entry);
  }
  entry.count += 1;
  const installed = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    installed.count -= 1;
    if (installed.count === 0) {
      installed.remove();
      installedStyles.delete(target);
    }
  };
}
