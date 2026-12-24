import type {
  HistogramOverlayDescriptor, HistogramPlotInstance, LinePlotInstance, ScatterOverlayDescriptor, ScatterPlotInstance,
} from '@matthiaslettl/m-charts';

const SVG = 'http://www.w3.org/2000/svg';

/** Draws the box while someone drags, lassos, and reference lines. Style them with the class names. */
export function drawOverlays(plot: HistogramPlotInstance | LinePlotInstance | ScatterPlotInstance): void {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'overlays');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none';
  plot.overlayElement.append(svg);

  const add = (name: string, kind: string, attributes: Record<string, number | string>) => {
    const element = document.createElementNS(SVG, name);
    element.setAttribute('class', kind);
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
    svg.append(element);
  };
  const draw = (overlays: readonly (HistogramOverlayDescriptor | ScatterOverlayDescriptor)[]) => {
    svg.replaceChildren();
    for (const overlay of overlays) {
      if (overlay.kind === 'rectangle-zoom' || overlay.kind === 'rectangle-selection') {
        const { heightCssPx: height, widthCssPx: width, xCssPx: x, yCssPx: y } = overlay.rect;
        add('rect', overlay.kind, { height, width, x, y });
      } else if (overlay.kind === 'lasso') {
        add('polygon', overlay.kind, { points: overlay.points.map((point) => `${point.xCssPx},${point.yCssPx}`).join(' ') });
      } else if (overlay.kind === 'reference-line') {
        for (const { xCssPx: x, y1CssPx: y1, y2CssPx: y2 } of overlay.segments) add('line', overlay.kind, { x1: x, x2: x, y1, y2 });
      }
    }
  };
  draw(plot.commands.getOverlays());
  // All three charts report changes in the same way.
  (plot as ScatterPlotInstance).on('overlaychange', ({ overlays }) => draw(overlays));
}
