import type { ClientDataView } from '../../client-data-view/core/types.js';
import { combineRowMasks, createRowMask, rowMaskToIndices, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import { createLinkHistory, hasPositionalRows, registerLinkAdapter, type LinkGesture } from '../../client-data-view/core/linkAdapter.js';
import {
  selectXySourceIndicesInBounds, selectXySourceIndicesInPolygon, type XyColumns, type XySelectionEvent,
} from '../core/index.js';
import { getSelectionInput, hasOwnSelection } from './selectionState.js';
import type { XyBrushEvent } from './events.js';
import type { XyPlotInstance } from './types.js';

/** A rectangle, or the outline `points` with their bounds as `x` and `y`. */
export interface XyLinkShape {
  readonly plotId: string;
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  readonly x: { readonly max: number; readonly min: number };
  readonly y: { readonly max: number; readonly min: number };
  readonly yKeys: readonly string[];
}

/** @internal */
export function registerXyLink(plot: XyPlotInstance, { getColumns, readAggregates, setHighlight, view }: {
  readonly view: ClientDataView;
  getColumns(): XyColumns;
  /** Reads a shape from what is drawn instead of single rows, or returns null. */
  readAggregates?(shape: XyLinkShape): (() => RowMask) | null;
  setHighlight(rows: RowMask | null): void;
}): void {
  const rowCount = getColumns().x.length;
  if (!hasPositionalRows(getColumns().sourceIndex)) return;

  /** Finds the rows inside a shape, also the ones other plots hide at the moment. */
  function readShape(shape: XyLinkShape): () => RowMask {
    return readAggregates?.(shape) ?? (() => selectPoints(shape));
  }

  function selectPoints({ points, x, y, yKeys }: XyLinkShape): RowMask {
    const columns = { ...getColumns(), activeMask: undefined };
    return yKeys
      .map((yKey) => createRowMask(points === undefined
        ? selectXySourceIndicesInBounds(columns, { x, y, yKey })
        : selectXySourceIndicesInPolygon(columns, { points, yKey }).sourceIndices, rowCount))
      .reduce((rows, next) => combineRowMasks(rows, next, 'union'), createRowMask([], rowCount));
  }

  function readSelection(event: XySelectionEvent): LinkGesture {
    const { filters, kind } = event;
    const shape = filters.at(-1);
    const filtered = view.evaluate().metrics.activeRowCount < rowCount;
    const { rows, sourceIndices = event.sourceIndices } = getSelectionInput(event) ?? {};
    if (rows !== undefined) return { kind, known: true, rows: () => rows };
    if (!filtered || shape === undefined) {
      return { kind, known: true, rows: () => createRowMask(sourceIndices, rowCount) };
    }
    const { plotId, points, ranges, yKey, yKeys = [yKey] } = shape;
    return { kind, rows: readShape({ plotId, points, x: ranges.x, y: ranges.y, yKeys }) };
  }

  function readPreview(event: XyBrushEvent): LinkGesture | null {
    const { range, selectionKind = 'replace', target: { plotId, yKey, yKeys = [yKey] } } = event;
    if (range?.x === undefined || range.y === undefined) return null;
    const { points, x, y } = range;
    return { kind: selectionKind, rows: readShape({ plotId, points, x, y, yKeys }) };
  }

  const history = createLinkHistory();
  plot.on('selectionchange', (event) => {
    history.add(readSelection(event), getSelectionInput(event)?.continues ?? false);
  });

  registerLinkAdapter(plot, {
    clear: () => { plot.commands.clearSelection(); },
    getSelection: () => hasOwnSelection(plot) ? history.get() : null,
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
