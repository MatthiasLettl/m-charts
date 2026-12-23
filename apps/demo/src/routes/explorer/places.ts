import type { HistogramPlotInstance, MapPlotInstance, ParallelPlotInstance, ScatterPlotInstance } from '@matthiaslettl/m-charts';

import type { Range, TableColumn } from '../../data/explorerTable.ts';
import { toRectangle, type Places, type Point, type Rect, type Shape } from './dragBoxes.ts';

const MIN_DRAG_PX = 4;
/** Boxes on the axes of parallel coordinates, wide enough for a finger to see. */
const AXIS_BOX_PX = 36;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const sort = (a: number, b: number): Range => ({ max: Math.max(a, b), min: Math.min(a, b) });
const toShare = (value: number, { max, min }: Range) => (value - min) / (max - min);
const toValue = (share: number, { max, min }: Range) => min + clamp(share, 0, 1) * (max - min);

export function getScatterPlaces(plot: ScatterPlotInstance, id: string, x: TableColumn, y: TableColumn): Places {
  const getFrame = () => plot.commands.getLayout().plotRects[0] ?? null;
  const getRanges = () => {
    const { viewport } = plot.commands.getStateSnapshot();
    return { x: viewport.x, y: viewport.yByPlot.y! };
  };
  const toData = ({ xCssPx, yCssPx }: Point, frame: Rect) => {
    const ranges = getRanges();
    return {
      x: toValue((xCssPx - frame.xCssPx) / frame.widthCssPx, ranges.x),
      y: toValue(1 - (yCssPx - frame.yCssPx) / frame.heightCssPx, ranges.y),
    };
  };
  return {
    getFrame,
    place(area) {
      const frame = getFrame();
      if (frame === null) return [];
      const ranges = getRanges();
      const toY = (value: number) => frame.yCssPx + (1 - toShare(value, ranges.y)) * frame.heightCssPx;
      // An area from a map can go on at the other end of the axis.
      const { turn } = area.x!;
      return (turn === undefined ? [0] : [-turn, 0, turn]).map((shift): Shape => {
        const toX = (value: number) => frame.xCssPx + toShare(value + shift, ranges.x) * frame.widthCssPx;
        return area.points !== undefined
          ? { points: area.points.map((point) => ({ xCssPx: toX(point.x), yCssPx: toY(point.y) })), shape: 'lasso' }
          : toRectangle(toX(area.x!.min), toY(area.y!.max), toX(area.x!.max), toY(area.y!.min));
      });
    },
    read({ from, outline, to }) {
      const frame = getFrame();
      if (frame === null) return null;
      const points = (outline ?? [from, to]).map((point) => toData(point, frame));
      const isShort = outline !== null ? outline.length < 3
        : Math.abs(from.xCssPx - to.xCssPx) < MIN_DRAG_PX || Math.abs(from.yCssPx - to.yCssPx) < MIN_DRAG_PX;
      if (isShort) return null;
      const bound = (values: readonly number[]) => sort(Math.min(...values), Math.max(...values));
      return {
        id, x: { key: x.key, ...bound(points.map((point) => point.x)) }, y: { key: y.key, ...bound(points.map((point) => point.y)) },
        ...(outline === null ? {} : { points }),
      };
    },
  };
}

/** Parts of each side of a box. Straight lines on a table of degrees are curves on a turned map or a globe. */
const SIDE_PARTS = 8;
/** Width of the world at zoom 0. */
const TILE_PX = 512;

const splitSides = (corners: readonly Point[]): readonly Point[] => corners.flatMap((corner, index) => {
  const next = corners[(index + 1) % corners.length]!;
  return Array.from({ length: SIDE_PARTS }, (_, part) => ({
    xCssPx: corner.xCssPx + (next.xCssPx - corner.xCssPx) * part / SIDE_PARTS, yCssPx: corner.yCssPx + (next.yCssPx - corner.yCssPx) * part / SIDE_PARTS,
  }));
});

export function getMapPlaces({ commands }: MapPlotInstance, id: string, x: TableColumn, y: TableColumn): Places {
  const [originX, originY] = [x.origin ?? 0, y.origin ?? 0];
  return {
    getFrame() {
      const { heightCssPx, widthCssPx } = commands.getLayout();
      return { heightCssPx, widthCssPx, xCssPx: 0, yCssPx: 0 };
    },
    place({ points, x: across, y: up }) {
      const { bearing, center, pitch, zoom } = commands.getStateSnapshot().viewport;
      const isUpright = points === undefined && bearing === 0 && pitch === 0;
      const outline = (points ?? [
        { x: across!.min, y: up!.max }, { x: across!.max, y: up!.max }, { x: across!.max, y: up!.min }, { x: across!.min, y: up!.min },
      ]).map((point) => ({ x: point.x + originX, y: point.y + originY }));
      const toShape = (corners: readonly Point[]): Shape => (isUpright
        ? toRectangle(corners[0]!.xCssPx, corners[0]!.yCssPx, corners[2]!.xCssPx, corners[2]!.yCssPx) : { points: corners, shape: 'lasso' });
      const middle = (across!.min + across!.max) / 2 + originX;
      const nearest = Math.round((center.x - middle) / 360);
      if (pitch > 0) {
        // Every position shows where it is closest to the center, so an area that reaches around the world has no outline.
        const corners = outline.map((point) => commands.project(point));
        return outline.every((point) => Math.abs(point.x + nearest * 360 - center.x) < 180) && corners.every(({ visible }) => visible)
          ? [toShape(corners)] : [];
      }
      const { heightCssPx, widthCssPx } = commands.getLayout();
      const degree = TILE_PX * 2 ** zoom / 360;
      const [cos, sin] = [Math.cos(bearing * Math.PI / 180), Math.sin(bearing * Math.PI / 180)];
      // On all copies of the world, like the selected rows.
      return [-2, -1, 0, 1, 2].flatMap((copy) => {
        const corners = outline.map((point) => {
          const place = commands.project({ x: center.x, y: point.y });
          const east = (point.x + (nearest + copy) * 360 - center.x) * degree;
          return { xCssPx: place.xCssPx + east * cos, yCssPx: place.yCssPx - east * sin };
        });
        const isInView = corners.some(({ xCssPx }) => xCssPx > 0) && corners.some(({ xCssPx }) => xCssPx < widthCssPx) &&
          corners.some(({ yCssPx }) => yCssPx > 0) && corners.some(({ yCssPx }) => yCssPx < heightCssPx);
        return isInView ? [toShape(corners)] : [];
      });
    },
    read({ from, outline, to }) {
      const isShort = outline !== null ? outline.length < 3
        : Math.abs(from.xCssPx - to.xCssPx) < MIN_DRAG_PX || Math.abs(from.yCssPx - to.yCssPx) < MIN_DRAG_PX;
      if (isShort) return null;
      const { bearing, pitch } = commands.getStateSnapshot().viewport;
      const isBox = outline === null && bearing === 0 && pitch === 0;
      const corners = [from, { xCssPx: to.xCssPx, yCssPx: from.yCssPx }, to, { xCssPx: from.xCssPx, yCssPx: to.yCssPx }];
      const points = (outline ?? splitSides(corners)).map((point) => commands.unproject(point.xCssPx, point.yCssPx));
      if (points.some((point) => point === null)) return null;
      const places = points as { readonly x: number; readonly y: number }[];
      let last = places[0]!.x;
      // From point to point, because the whole area can be wider than half of the world.
      const unwrapped = places.map((point) => {
        last = point.x + Math.round((last - point.x) / 360) * 360;
        return { x: last - originX, y: point.y - originY };
      });
      const bound = (values: readonly number[]) => sort(Math.min(...values), Math.max(...values));
      return {
        id, x: { key: x.key, turn: 360, ...bound(unwrapped.map((point) => point.x)) }, y: { key: y.key, ...bound(unwrapped.map((point) => point.y)) },
        ...(isBox ? {} : { points: unwrapped }),
      };
    },
  };
}

/** A drag takes all bars that it passes, at any height, so that low bars are as easy to select as high ones. */
export function getHistogramPlaces(plot: HistogramPlotInstance, id: string, column: TableColumn): Places {
  const getFrame = () => plot.commands.getLayout().plotRects[0] ?? null;
  const getRange = () => plot.commands.getStateSnapshot().viewport.subplotById.x!.x;
  return {
    getFrame,
    place({ x }) {
      const frame = getFrame();
      if (frame === null || x === undefined) return [];
      const range = getRange();
      const [left, right] = [x.min, x.max].map((value) => frame.xCssPx + toShare(value, range) * frame.widthCssPx) as [number, number];
      return [toRectangle(left, frame.yCssPx, right, frame.yCssPx + frame.heightCssPx)];
    },
    read({ from, to }) {
      const frame = getFrame();
      if (frame === null || Math.abs(from.xCssPx - to.xCssPx) < MIN_DRAG_PX) return null;
      const range = getRange();
      const read = (point: Point) => toValue((point.xCssPx - frame.xCssPx) / frame.widthCssPx, range);
      const { max, min } = sort(read(from), read(to));
      const bins = plot.commands.getStateSnapshot().aggregation.subplots.flatMap((subplot) => subplot.bins.map(({ descriptor }) => descriptor));
      const passed = bins.filter((bin) => bin.max > min && bin.min < max);
      if (passed.length === 0) return null;
      const last = passed.at(-1)!;
      return { id, x: { isOpen: last !== bins.at(-1), key: column.key, max: last.max, min: passed[0]!.min } };
    },
  };
}

export function getParallelPlaces(plot: ParallelPlotInstance, host: HTMLElement, id: string, axes: readonly TableColumn[]): Places {
  const byKey = new Map(axes.map((column) => [column.key, column]));
  const getAxis = (key: string) => {
    // The axis elements know their place, whatever the margins are.
    const guide = host.parentElement!.querySelector(`.parallel-fast-axis-guide[data-axis="${CSS.escape(key)}"]`);
    if (guide === null) return null;
    const outer = host.getBoundingClientRect();
    const { height, left, top, width } = guide.getBoundingClientRect();
    const { domain } = byKey.get(key)!;
    const range = plot.commands.getStateSnapshot().axisViewports[key] ?? domain;
    return { height, range, top: top - outer.top, x: left + width / 2 - outer.left };
  };
  return {
    getFrame() {
      const axis = getAxis(axes[0]!.key);
      return axis && {
        heightCssPx: axis.height, widthCssPx: host.clientWidth + AXIS_BOX_PX, xCssPx: -AXIS_BOX_PX / 2, yCssPx: axis.top,
      };
    },
    place({ y }) {
      const axis = y && getAxis(y.key);
      if (!axis) return [];
      const [top, bottom] = [y!.max, y!.min].map((value) => axis.top + (1 - toShare(value, axis.range)) * axis.height) as [number, number];
      return [toRectangle(axis.x - AXIS_BOX_PX / 2, top, axis.x + AXIS_BOX_PX / 2, bottom)];
    },
    read({ from, plotId, to }) {
      const axis = getAxis(plotId);
      if (axis === null || Math.abs(from.yCssPx - to.yCssPx) < MIN_DRAG_PX) return null;
      const read = (point: Point) => toValue(1 - (point.yCssPx - axis.top) / axis.height, axis.range);
      return { id, y: { key: plotId, ...sort(read(from), read(to)) } };
    },
  };
}
