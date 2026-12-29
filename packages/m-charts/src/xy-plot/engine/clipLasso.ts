import type { XyPlotRect } from '../core/transforms.js';
import type { XyCssPoint } from './overlays.js';

/** Clip the closed outline, including the edge back to its start. Moving each vertex to the nearest
 * edge instead would also move the part of a diagonal inside the plot. */
export function clipLasso(points: XyCssPoint[], rect: XyPlotRect): XyCssPoint[] {
  const { xCssPx: x, yCssPx: y, widthCssPx, heightCssPx } = rect;
  for (const [key, edge, sign] of [
    ['xCssPx', x, 1], ['xCssPx', x + widthCssPx, -1],
    ['yCssPx', y, 1], ['yCssPx', y + heightCssPx, -1],
  ] as const) {
    if (points.every((point) => (point[key] - edge) * sign >= 0)) continue;
    const clipped: XyCssPoint[] = [];
    let previous = points.at(-1)!;
    for (const point of points) {
      const inside = (point[key] - edge) * sign >= 0;
      if (inside !== ((previous[key] - edge) * sign >= 0)) {
        const t = (edge - previous[key]) / (point[key] - previous[key]);
        const other = key === 'xCssPx' ? 'yCssPx' : 'xCssPx';
        const cross = previous[other] + t * (point[other] - previous[other]);
        clipped.push(key === 'xCssPx' ? { xCssPx: edge, yCssPx: cross } : { xCssPx: cross, yCssPx: edge });
      }
      if (inside) clipped.push(point);
      previous = point;
    }
    points = clipped;
  }
  return points;
}
