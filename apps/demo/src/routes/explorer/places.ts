import type { HistogramPlotInstance, ParallelPlotInstance, ScatterPlotInstance } from '@matthiaslettl/m-charts';

import type { Range, TableColumn } from '../../data/explorerTable.ts';
import { toRectangle, type Places, type Point, type Rect } from './dragBoxes.ts';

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
      if (frame === null) return null;
      const ranges = getRanges();
      const toX = (value: number) => frame.xCssPx + toShare(value, ranges.x) * frame.widthCssPx;
      const toY = (value: number) => frame.yCssPx + (1 - toShare(value, ranges.y)) * frame.heightCssPx;
      return area.points !== undefined
        ? { points: area.points.map((point) => ({ xCssPx: toX(point.x), yCssPx: toY(point.y) })), shape: 'lasso' }
        : toRectangle(toX(area.x!.min), toY(area.y!.max), toX(area.x!.max), toY(area.y!.min));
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

/** A drag takes all bars that it passes, at any height, so that low bars are as easy to select as high ones. */
export function getHistogramPlaces(plot: HistogramPlotInstance, id: string, column: TableColumn): Places {
  const getFrame = () => plot.commands.getLayout().plotRects[0] ?? null;
  const getRange = () => plot.commands.getStateSnapshot().viewport.subplotById.x!.x;
  return {
    getFrame,
    place({ x }) {
      const frame = getFrame();
      if (frame === null || x === undefined) return null;
      const range = getRange();
      const [left, right] = [x.min, x.max].map((value) => frame.xCssPx + toShare(value, range) * frame.widthCssPx) as [number, number];
      return toRectangle(left, frame.yCssPx, right, frame.yCssPx + frame.heightCssPx);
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
      if (!axis) return null;
      const [top, bottom] = [y!.max, y!.min].map((value) => axis.top + (1 - toShare(value, axis.range)) * axis.height) as [number, number];
      return toRectangle(axis.x - AXIS_BOX_PX / 2, top, axis.x + AXIS_BOX_PX / 2, bottom);
    },
    read({ from, plotId, to }) {
      const axis = getAxis(plotId);
      if (axis === null || Math.abs(from.yCssPx - to.yCssPx) < MIN_DRAG_PX) return null;
      const read = (point: Point) => toValue(1 - (point.yCssPx - axis.top) / axis.height, axis.range);
      return { id, y: { key: plotId, ...sort(read(from), read(to)) } };
    },
  };
}
