import type { ClientDataView } from '../../client-data-view/core/types.js';
import { defineRows, RowList } from '../../client-data-view/core/rowList.js';
import { combineRowMasks, createRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import { createLinkHistory, hasPositionalRows, registerLinkAdapter, type LinkGesture } from '../../client-data-view/core/linkAdapter.js';
import type { XyColumns, XySelectionEvent } from '../core/index.js';
import { createBrushSearch, type BrushSearch } from '../core/brushSearch.js';
import { createRowSearch, getXySelectionPolygonBounds, limitToValues } from '../core/selection.js';
import { axisHits, type XyAxisShape } from '../core/axisSelection.js';
import { runNow } from '../../plot-engine/core/rowWork.js';
import { getSelectionInput, hasOwnSelection } from './selectionState.js';
import type { XyBrushEvent } from './events.js';
import type { XyPlotInstance } from './types.js';

/** A rectangle, or the outline `points` with their bounds as `x` and `y`. */
export interface XyLinkShape extends XyAxisShape {
  readonly plotId: string;
}

/** @internal */
export function registerXyLink(plot: XyPlotInstance, { getColumns, readAggregates, setHighlight, view }: {
  readonly view: ClientDataView;
  getColumns(): XyColumns;
  /** Reads a shape from what is drawn instead of single rows, or returns null. */
  readAggregates?(shape: XyLinkShape): (() => RowMask) | null;
  setHighlight(rows: RowMask | null): void;
}): void {
  const getRowCount = () => getColumns().x.length;
  if (!hasPositionalRows(getColumns().sourceIndex)) return;

  /** For the brush that is moving at the moment. */
  let brush: { readonly columns: Pick<XyColumns, 'x' | 'y'>; readonly key: string; readonly search: BrushSearch } | null = null;

  function endBrush(): void {
    brush?.search.dispose();
    brush = null;
  }

  /** Finds the rows inside a shape, also the ones other plots hide at the moment. */
  function readShape(shape: XyLinkShape, isMoving = false): () => RowMask {
    return readAggregates?.(shape) ?? (() => selectPoints(shape, isMoving));
  }

  function selectPoints(input: XyLinkShape, isMoving: boolean): RowMask {
    const { plotId, points, x, y, yKeys } = input;
    const columns = getColumns();
    const found = yKeys.flatMap((yKey) => {
      const values = columns.y[yKey];
      const bounds = points === undefined ? { x, y } : getXySelectionPolygonBounds({ points, yKey });
      if (values === undefined || bounds === null) return [];
      // Projected lassos already carry the visible bounds and the original outline.
      const shape = input.yAxisId === undefined ? { points, x: bounds.x, y: bounds.y } : input;
      if (isMoving && yKeys.length === 1) return [limitToValues(findBrush(columns, plotId, yKey).find(shape), columns, yKey)];
      const search = createRowSearch(columns, values, shape);
      search.run(search.start, search.end);
      return [runNow(axisHits(search.rows, columns, input, yKey))];
    });
    return found.length === 1 ? found[0]! : found.reduce((rows, next) => combineRowMasks(rows, next, 'union'), createRowMask([], getRowCount()));
  }

  function findBrush(columns: XyColumns, plotId: string, yKey: string): BrushSearch {
    const key = JSON.stringify([plotId, yKey]);
    if (brush?.key !== key || brush.columns.x !== columns.x || brush.columns.y[yKey] !== columns.y[yKey]) {
      endBrush();
      const { x, yByPlot } = plot.commands.getStateSnapshot().viewport;
      brush = { columns, key, search: createBrushSearch(columns, columns.y[yKey]!, { x, y: yByPlot[plotId] ?? { max: 1, min: 0 } }) };
    }
    return brush.search;
  }

  function readSelection(event: XySelectionEvent): LinkGesture {
    const { filters, kind } = event;
    const shape = filters.at(-1);
    const filtered = view.evaluate().metrics.activeRowCount < getRowCount();
    const input = getSelectionInput(event);
    const rows = input?.rows;
    if (rows !== undefined) return { kind, known: true, rows: () => rows };
    if (!filtered || shape === undefined) {
      const { sourceIndices } = input ?? event;
      return { kind, known: true, rows: () => createRowMask(sourceIndices, getRowCount()) };
    }
    const { plotId, points, ranges, yKey, yKeys = [yKey] } = shape;
    return { kind, rows: readShape({ plotId, points, x: ranges.x, y: ranges.y, yKeys }) };
  }

  function readPreview(event: XyBrushEvent): LinkGesture | null {
    const { range, selectionKind = 'replace', target: { plotId, yKey, yKeys = [yKey] } } = event;
    if (range?.x === undefined || range.y === undefined) return null;
    if (range.yAxes) {
      const shapes = range.yAxes;
      return { kind: selectionKind, rows: () => shapes.reduce((rows, shape) =>
        combineRowMasks(rows, selectPoints({ ...shape, plotId }, false), 'union'), createRowMask([], getRowCount())) };
    }
    const { points, x, y } = range;
    return { kind: selectionKind, rows: readShape({ plotId, points, x, y, yKeys }, true) };
  }

  const history = createLinkHistory();
  plot.on('selectionchange', (event) => {
    endBrush();
    history.add(readSelection(event), getSelectionInput(event)?.continues ?? false);
  });

  registerLinkAdapter(plot, {
    clear: () => { plot.commands.clearSelection(); },
    getSelection: () => hasOwnSelection(plot) ? history.get() : null,
    observe(listener) {
      const subscriptions = [
        plot.on('brushstart', ({ defaultAction, target: { plotId, yKey, yKeys = [yKey], yAxisId } }) => {
          // Maps share this adapter, but look for the marks on the screen.
          if (defaultAction === 'select' && yAxisId === undefined && 'yByPlot' in plot.commands.getStateSnapshot().viewport && yKeys.length === 1 && getColumns().y[yKeys[0]!] !== undefined) {
            findBrush(getColumns(), plotId, yKeys[0]!).prepare();
          }
        }),
        plot.on('brushpreview', (event) => {
          const gesture = event.defaultAction === 'select' ? readPreview(event) : null;
          if (gesture !== null) listener.preview(gesture);
        }),
        plot.on('brushcancel', (event) => {
          endBrush();
          if (event.defaultAction === 'select') listener.cancel();
        }),
        history.listen(listener),
        plot.use(() => toDisposable(() => listener.dispose())),
        toDisposable(endBrush),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    get rowCount() { return getRowCount(); },
    setHighlight,
    showSelection(rows) {
      const visible = combineRowMasks(rows, view.evaluate().activeMask, 'intersect');
      plot.update(defineRows({}, 'selectedSourceIndices', new RowList(visible, getRowCount())));
    },
    view,
  });
}
