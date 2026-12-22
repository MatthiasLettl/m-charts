import type { ClientDataView } from '../../client-data-view/core/types.js';
import { combineRowMasks, createRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import { createLinkHistory, hasPositionalRows, registerLinkAdapter, type LinkGesture } from '../../client-data-view/core/linkAdapter.js';
import { getBinIndex } from '../core/aggregation.js';
import {
  isFastScatterPointInPolygon, selectFastScatterSourceIndicesInBounds, selectFastScatterSourceIndicesInPolygon,
  type FastScatterHeatmapSubplotAggregation, type FastScatterPointColumns, type FastScatterSelectionEvent,
} from '../core/index.js';
import { getScatterSelectionInput, hasScatterOwnSelection } from './createScatterEngine.js';
import type { FastScatterBrushEvent } from './scatterEvents.js';
import type { FastScatterPlotInstance } from './types.js';

interface Shape {
  readonly plotId: string;
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  readonly x: { readonly max: number; readonly min: number };
  readonly y: { readonly max: number; readonly min: number };
  readonly yKey: string;
}

type Grid = Pick<
  FastScatterHeatmapSubplotAggregation, 'xBinCount' | 'xBinSize' | 'xRange' | 'yBinCount' | 'yBinSize' | 'yRange'
>;

/** @internal */
export function registerScatterLink(plot: FastScatterPlotInstance, { getColumns, setHighlight, view }: {
  readonly view: ClientDataView;
  getColumns(): FastScatterPointColumns;
  setHighlight(rows: RowMask | null): void;
}): void {
  const rowCount = getColumns().x.length;
  if (!hasPositionalRows(getColumns().sourceIndex)) return;

  /**
   * Finds the rows inside a shape, also the ones other plots hide at the
   * moment. A heat map can have other cells by the time they are needed.
   */
  function readShape(shape: Shape): () => RowMask {
    const aggregation = plot.commands.getAggregation();
    if (aggregation?.kind === 'heatmap') {
      const cells = aggregation.subplots.find(({ plotId }) => plotId === shape.plotId);
      if (cells === undefined) return () => createRowMask([], rowCount);
      // Without the counts of the cells, which would stay in memory.
      const { xBinCount, xBinSize, xRange, yBinCount, yBinSize, yRange } = cells;
      const grid = { xBinCount, xBinSize, xRange, yBinCount, yBinSize, yRange };
      return () => selectCells(grid, shape);
    }
    return () => selectPoints(shape);
  }

  function selectPoints({ points, x, y, yKey }: Shape): RowMask {
    const columns = { ...getColumns(), activeMask: undefined };
    return createRowMask(points === undefined
      ? selectFastScatterSourceIndicesInBounds(columns, { x, y, yKey })
      : selectFastScatterSourceIndicesInPolygon(columns, { points, yKey }).sourceIndices, rowCount);
  }

  /** A heat map selects the whole cells whose center is inside the shape. */
  function selectCells(cells: Grid, { points, x, y, yKey }: Shape): RowMask {
    const { xBinCount, xBinSize, xRange, yBinCount, yBinSize, yRange } = cells;
    const selected = Uint8Array.from({ length: xBinCount * yBinCount }, (_, cell) => {
      const center = {
        x: xRange.min + (cell % xBinCount + 0.5) * xBinSize,
        y: yRange.min + (Math.floor(cell / xBinCount) + 0.5) * yBinSize,
      };
      const inside = points === undefined
        ? center.x >= x.min && center.x <= x.max && center.y >= y.min && center.y <= y.max
        : isFastScatterPointInPolygon(center, points);
      return inside ? 1 : 0;
    });
    const columns = getColumns();
    const rows = new Uint32Array(Math.ceil(rowCount / 32));
    for (let row = 0; row < rowCount; row += 1) {
      const xValue = columns.x[row]!;
      const yValue = columns.y[yKey]![row]!;
      if (!(xValue >= xRange.min && xValue <= xRange.max && yValue >= yRange.min && yValue <= yRange.max)) continue;
      const cell = getBinIndex(yValue, yRange, yBinCount) * xBinCount + getBinIndex(xValue, xRange, xBinCount);
      if (selected[cell] === 1) rows[row >>> 5]! |= 1 << (row & 31);
    }
    return rows;
  }

  function readSelection(event: FastScatterSelectionEvent): LinkGesture {
    const { filters, kind } = event;
    const shape = filters.at(-1);
    const filtered = view.evaluate().metrics.activeRowCount < rowCount;
    const { rows, sourceIndices = event.sourceIndices } = getScatterSelectionInput(event) ?? {};
    if (rows !== undefined) return { kind, known: true, rows: () => rows };
    if (!filtered || shape === undefined) {
      return { kind, known: true, rows: () => createRowMask(sourceIndices, rowCount) };
    }
    const { plotId, points, ranges, yKey } = shape;
    return { kind, rows: readShape({ plotId, points, x: ranges.x, y: ranges.y, yKey }) };
  }

  function readPreview(event: FastScatterBrushEvent): LinkGesture | null {
    const { range, selectionKind = 'replace', target: { plotId, yKey } } = event;
    if (range?.x === undefined || range.y === undefined) return null;
    const { points, x, y } = range;
    return { kind: selectionKind, rows: readShape({ plotId, points, x, y, yKey }) };
  }

  const history = createLinkHistory();
  plot.on('selectionchange', (event) => {
    history.add(readSelection(event), getScatterSelectionInput(event)?.continues ?? false);
  });

  registerLinkAdapter(plot, {
    clear: () => { plot.commands.clearSelection(); },
    getSelection: () => hasScatterOwnSelection(plot) ? history.get() : null,
    observe(listener) {
      const subscriptions = [
        plot.on('brushpreview', (event) => {
          const gesture = event.defaultAction === 'select' ? readPreview(event) : null;
          if (gesture !== null) listener.preview(gesture);
        }),
        plot.on('brushcancel', (event) => {
          if (event.defaultAction === 'select') listener.cancel();
        }),
        history.listen(listener),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    rowCount,
    setHighlight,
    showSelection(rows) {
      const visible = combineRowMasks(rows, view.evaluate().activeMask, 'intersect');
      plot.update({ selectedSourceIndices: rowMaskToIndices(visible) });
    },
    view,
  });
}
