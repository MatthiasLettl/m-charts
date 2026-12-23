import { installDefaultStyles } from '../../plot-engine/core/defaultStyles.js';
import type { MapMeasurementEvent, MapPosition } from '../core/types.js';
import type {
  MapMarkerOverlay, MapMeasurementOverlay, MapOutOfRangeMarkersOverlay, MapOverlayDescriptor, MapOverlayKind,
} from './mapOverlays.js';
import type { MapBinding, MapPlotInstance } from './types.js';

export interface DefaultMapOverlaysOptions {
  /** False leaves all looks to the class names. They start with `map-plot-`. */
  defaultStyles?: boolean;
  /** Text next to a measured distance. By default like `12.4 km · 243°`. */
  formatMeasurement?: (measurement: MapMeasurementEvent) => string;
  /** What to draw. Everything by default. The application can draw the rest from `overlaychange`. */
  kinds?: readonly MapOverlayKind[];
}

const SVG = 'http://www.w3.org/2000/svg';
const MOVE_ANIMATION_MS = 400;
const KEY_STEP_CSS_PX = 10;
const ARROWS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1],
};
/** Tip at the bottom in the middle. */
const PIN = 'M12 31C12 31 23 18.5 23 11.5A11 11 0 0 0 1 11.5C1 18.5 12 31 12 31Z';

// Zero-specificity defaults, so that any rule of the application wins. White
// edges keep everything readable on light and dark maps.
const DEFAULT_STYLES = `
:where(.map-plot-shapes){position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
:where(.map-plot-rectangle-zoom){fill:rgb(37 99 235/.12);stroke:#2563eb;stroke-width:1.5;stroke-dasharray:5 4}
:where(.map-plot-rectangle-selection,.map-plot-lasso){fill:rgb(13 148 136/.16);stroke:#0d9488;stroke-width:1.5;stroke-dasharray:5 4;stroke-linejoin:round}
:where(.map-plot-measurement-halo){fill:none;stroke:#fff;stroke-width:4.5;stroke-linecap:round;stroke-linejoin:round}
:where(.map-plot-measurement-path){fill:none;stroke:#0f172a;stroke-width:2;stroke-dasharray:6 4;stroke-linejoin:round}
:where(.map-plot-measurement-end){fill:#fff;stroke:#0f172a;stroke-width:2}
:where(.map-plot-point-marker){fill:none;stroke:#0f172a;stroke-width:2.5;paint-order:stroke;filter:drop-shadow(0 0 1px #fff) drop-shadow(0 0 1px #fff)}
:where(.map-plot-measurement-label,.map-plot-marker-label){position:absolute;left:0;top:0;width:max-content;border-radius:6px;padding:3px 7px;background:#fff;color:#0f172a;box-shadow:0 1px 4px rgb(15 23 42/.35);font:600 12px/1.3 system-ui,sans-serif;font-variant-numeric:tabular-nums;pointer-events:none}
:where(.map-plot-marker){position:absolute;left:0;top:0;width:24px;height:32px;color:#dc2626;user-select:none;pointer-events:none}
:where(.map-plot-marker[data-draggable]){pointer-events:auto;cursor:grab;touch-action:none}
:where(.map-plot-marker[data-dragging]){cursor:grabbing}
:where(.map-plot-marker:focus-visible,.map-plot-out-of-range:focus-visible){outline:2px solid #2563eb;outline-offset:2px;border-radius:6px}
:where(.map-plot-marker svg){position:absolute;inset:0;overflow:visible;filter:drop-shadow(0 1px 2px rgb(15 23 42/.45))}
:where(.map-plot-marker path){fill:currentColor;stroke:#fff;stroke-width:1.5}
:where(.map-plot-marker circle){fill:#fff}
:where(.map-plot-marker-label){left:50%;top:auto;bottom:calc(100% + 4px);max-width:14rem;transform:translateX(-50%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
:where(.map-plot-out-of-range){position:absolute;left:0;top:0;display:grid;min-width:26px;height:26px;border:2px solid #fff;border-radius:13px;padding:0 6px;place-items:center;background:#0f172a;color:#fff;box-shadow:0 1px 4px rgb(15 23 42/.4);font:600 11px/1 system-ui,sans-serif;font-variant-numeric:tabular-nums;pointer-events:auto;cursor:pointer}
:where(.map-plot-out-of-range)::before{content:"";position:absolute;left:50%;top:50%;border:5px solid transparent;border-bottom:7px solid #0f172a;transform:translate(-50%,-50%) rotate(var(--map-plot-angle)) translateY(-19px)}
`;

/**
 * Draws drag boxes, lassos, measured distances, markers and hints for selected
 * rows outside of the view, without a framework. Attach it with `plot.use()`.
 */
export function createDefaultMapOverlays(options: DefaultMapOverlaysOptions = {}): MapBinding {
  return { attach: (plot) => attachMapOverlays(plot, options) };
}

function attachMapOverlays(plot: MapPlotInstance, { defaultStyles = true, formatMeasurement = formatDistance, kinds }: DefaultMapOverlaysOptions) {
  const { commands, overlayElement } = plot;
  const document = overlayElement.ownerDocument;
  const root = document.createElement('div');
  root.className = 'map-plot-default-overlays';
  const shapes = document.createElementNS(SVG, 'svg');
  shapes.setAttribute('aria-hidden', 'true');
  shapes.setAttribute('class', 'map-plot-shapes');
  const label = document.createElement('div');
  label.className = 'map-plot-measurement-label';
  label.setAttribute('role', 'status');
  label.hidden = true;
  root.append(shapes, label);
  overlayElement.append(root);
  const removeStyles = defaultStyles ? installDefaultStyles(overlayElement, 'map-overlays', DEFAULT_STYLES) : undefined;

  // Shapes are few and simple, so every change draws them again.
  const addShape = (tag: string, className: string, attributes: Readonly<Record<string, number | string>>) => {
    const element = document.createElementNS(SVG, tag);
    element.setAttribute('class', className);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
    shapes.append(element);
  };
  const drawShape = (overlay: MapOverlayDescriptor) => {
    if (overlay.kind === 'rectangle-selection' || overlay.kind === 'rectangle-zoom') {
      const { heightCssPx: height, widthCssPx: width, xCssPx: x, yCssPx: y } = overlay.rect;
      addShape('rect', `map-plot-${overlay.kind}`, { height, width, x, y });
    } else if (overlay.kind === 'lasso') {
      addShape('polygon', 'map-plot-lasso', { points: toPoints(overlay.points) });
    } else if (overlay.kind === 'measurement-guide') {
      for (const part of ['halo', 'path']) addShape('polyline', `map-plot-measurement-${part}`, { points: toPoints(overlay.path) });
      for (const { xCssPx: cx, yCssPx: cy } of [overlay.reference, overlay.current]) {
        addShape('circle', 'map-plot-measurement-end', { cx, cy, r: 4.5 });
      }
    } else if (overlay.kind === 'point-marker') {
      addShape('circle', 'map-plot-point-marker', { cx: overlay.point.xCssPx, cy: overlay.point.yCssPx, r: 9 });
    }
  };
  const drawLabel = (overlay: MapMeasurementOverlay | undefined) => {
    label.hidden = overlay === undefined || overlay.measurement.distanceMeters === 0;
    if (overlay === undefined || label.hidden) return;
    const { current, measurement, reference } = overlay;
    setText(label, formatMeasurement(measurement));
    // Beyond the end of the line, so that neither covers the other.
    const isLeft = current.xCssPx < reference.xCssPx;
    const isAbove = current.yCssPx < reference.yCssPx;
    const { heightCssPx, widthCssPx } = commands.getLayout();
    label.style.transform = `translate(clamp(4px, ${current.xCssPx + (isLeft ? -10 : 10)}px${isLeft ? ' - 100%' : ''}, ${widthCssPx - 4}px - 100%), ` +
      `clamp(4px, ${current.yCssPx + (isAbove ? -10 : 10)}px${isAbove ? ' - 100%' : ''}, ${heightCssPx - 4}px - 100%))`;
  };

  const markers = new Map<string, ReturnType<typeof createMarker>>();
  const createMarker = () => {
    const element = document.createElement('div');
    element.className = 'map-plot-marker';
    const pin = document.createElementNS(SVG, 'svg');
    pin.setAttribute('aria-hidden', 'true');
    pin.setAttribute('viewBox', '0 0 24 32');
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', PIN);
    const dot = document.createElementNS(SVG, 'circle');
    for (const [name, value] of [['cx', '12'], ['cy', '11.5'], ['r', '4']] as const) dot.setAttribute(name, value);
    pin.append(path, dot);
    const text = document.createElement('span');
    text.className = 'map-plot-marker-label';
    element.append(pin, text);
    root.append(element);
    let overlay: MapMarkerOverlay | null = null;
    let drag: { readonly id: number; readonly offsetX: number; readonly offsetY: number; readonly start: MapPosition } | null = null;
    /** Below the pointer, which can be on another copy of the world. */
    let pointer: { readonly x: number; readonly y: number } | null = null;
    const place = (phase: 'cancel' | 'commit' | 'preview' | 'start', position: MapPosition | null, source: 'keyboard' | 'pointer', previousPosition?: MapPosition) => {
      if (overlay !== null && position !== null) {
        commands.setMarkerPosition({ emit: true, id: overlay.marker.id, phase, position, previousPosition, source });
      }
    };
    const read = (event: PointerEvent) => {
      const rect = plot.hostElement.getBoundingClientRect();
      const [x, y] = [event.clientX - rect.left - drag!.offsetX, event.clientY - rect.top - drag!.offsetY];
      const position = commands.unproject(x, y);
      if (position !== null) pointer = { x, y };
      return position;
    };
    element.addEventListener('pointerdown', (event) => {
      if (overlay?.marker.draggable !== true || event.button !== 0 || drag !== null) return;
      const rect = plot.hostElement.getBoundingClientRect();
      const { marker: { x, y }, point } = overlay;
      // The pin does not jump to the pointer.
      drag = { id: event.pointerId, offsetX: event.clientX - rect.left - point.xCssPx, offsetY: event.clientY - rect.top - point.yCssPx, start: { x, y } };
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // The pointer ended already.
      }
      place('start', drag.start, 'pointer', drag.start);
    });
    element.addEventListener('pointermove', (event) => {
      if (drag !== null && event.pointerId === drag.id) place('preview', read(event), 'pointer', drag.start);
    });
    const finish = (event: PointerEvent) => {
      if (drag === null || event.pointerId !== drag.id) return;
      const { start } = drag;
      // Next to the globe the last place counts.
      const position = event.type === 'pointerup' ? read(event) ?? overlay?.marker ?? start : start;
      drag = null;
      pointer = null;
      place(event.type === 'pointerup' ? 'commit' : 'cancel', position, 'pointer', start);
    };
    element.addEventListener('pointerup', finish);
    element.addEventListener('pointercancel', finish);
    element.addEventListener('keydown', (event) => {
      const arrow = ARROWS[event.key];
      if (overlay?.marker.draggable !== true || arrow === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      const step = event.shiftKey ? 1 : KEY_STEP_CSS_PX;
      const { xCssPx, yCssPx } = overlay.point;
      place('commit', commands.unproject(xCssPx + arrow[0] * step, yCssPx + arrow[1] * step), 'keyboard');
    });
    return {
      element,
      update(next: MapMarkerOverlay) {
        const { dragging, marker: { color, draggable = false, id, label: name = '' }, point } = next;
        overlay = next;
        element.dataset.marker = id;
        element.toggleAttribute('data-draggable', draggable);
        element.toggleAttribute('data-dragging', dragging);
        element.setAttribute('role', draggable ? 'button' : 'img');
        if (draggable) element.tabIndex = 0;
        else element.removeAttribute('tabindex');
        element.setAttribute('aria-label', `${name || id}${draggable ? ', move with the arrow keys' : ''}`);
        element.style.color = color === undefined ? '' : `rgb(${color[0]} ${color[1]} ${color[2]} / ${color[3] / 255})`;
        const { x, y } = pointer ?? { x: point.xCssPx, y: point.yCssPx };
        element.style.transform = `translate(${x - 12}px, ${y - 31}px)`;
        text.hidden = name === '';
        setText(text, name);
      },
    };
  };

  const hints: HTMLButtonElement[] = [];
  const drawHints = (overlay: MapOutOfRangeMarkersOverlay | undefined) => {
    const rows = overlay?.markers ?? [];
    while (hints.length > rows.length) hints.pop()!.remove();
    rows.forEach(({ angleDegrees, count, sourceIndex, xCssPx, yCssPx }, index) => {
      const hint = hints[index] ??= createHint();
      const text = count > 999 ? '999+' : String(count);
      hint.dataset.sourceIndex = String(sourceIndex);
      setText(hint, text);
      hint.title = `Show the nearest of ${count === 1 ? 'one selected row' : `${count} selected rows`} outside of the map`;
      hint.setAttribute('aria-label', hint.title);
      hint.style.setProperty('--map-plot-angle', `${angleDegrees}deg`);
      hint.style.transform = `translate(${xCssPx}px, ${yCssPx}px) translate(-50%, -50%)`;
    });
  };
  const createHint = () => {
    const hint = document.createElement('button');
    hint.type = 'button';
    hint.className = 'map-plot-out-of-range';
    hint.addEventListener('click', () => {
      commands.centerRow({ durationMs: MOVE_ANIMATION_MS, sourceIndex: Number(hint.dataset.sourceIndex) });
    });
    root.append(hint);
    return hint;
  };

  const draw = (all: readonly MapOverlayDescriptor[]) => {
    const overlays = kinds === undefined ? all : all.filter(({ kind }) => kinds.includes(kind));
    shapes.replaceChildren();
    overlays.forEach(drawShape);
    drawLabel(overlays.find((overlay) => overlay.kind === 'measurement-guide'));
    const places = overlays.filter((overlay) => overlay.kind === 'marker');
    const ids = new Set(places.map(({ marker }) => marker.id));
    for (const [id, { element }] of markers) {
      if (ids.has(id)) continue;
      element.remove();
      markers.delete(id);
    }
    for (const place of places) {
      let marker = markers.get(place.marker.id);
      if (marker === undefined) markers.set(place.marker.id, marker = createMarker());
      marker.update(place);
    }
    drawHints(overlays.find((overlay) => overlay.kind === 'out-of-range-markers'));
  };
  const stop = plot.on('overlaychange', ({ overlays }) => draw(overlays));
  draw(commands.getOverlays());
  return () => {
    stop();
    root.remove();
    removeStyles?.();
  };
}

const toPoints = (points: readonly { readonly xCssPx: number; readonly yCssPx: number }[]) =>
  points.map(({ xCssPx, yCssPx }) => `${xCssPx},${yCssPx}`).join(' ');

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

function formatDistance({ bearingDegrees, distanceMeters }: MapMeasurementEvent): string {
  const [value, unit] = distanceMeters >= 1000 ? [distanceMeters / 1000, 'km'] : [distanceMeters, 'm'];
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toLocaleString(undefined, { maximumFractionDigits: digits })} ${unit} · ${Math.round(bearingDegrees) % 360}°`;
}
