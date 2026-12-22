import type { ClientDataView } from '../../client-data-view/core/types.js';
import { createRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import { hasPositionalRows, registerLinkAdapter, type LinkGesture } from '../../client-data-view/core/linkAdapter.js';
import {
  selectFastScatterSourceIndicesInBounds, selectFastScatterSourceIndicesInPolygon,
  type FastScatterPointColumns, type FastScatterSelectionEvent,
} from '../core/index.js';
import { getScatterSelectionRows } from './createScatterEngine.js';
import type { FastScatterBrushEvent } from './scatterEvents.js';
import type { FastScatterPlotInstance } from './types.js';

interface Shape {
  readonly points?: readonly { readonly x: number; readonly y: number }[];
  readonly x: { readonly max: number; readonly min: number };
  readonly y: { readonly max: number; readonly min: number };
  readonly yKey: string;
}

/** @internal */
export function registerScatterLink(plot: FastScatterPlotInstance, { getColumns, setHighlight, view }: {
  readonly view: ClientDataView;
  getColumns(): FastScatterPointColumns;
  setHighlight(rows: RowMask | null): void;
}): void {
  const rowCount = getColumns().x.length;
  if (!hasPositionalRows(getColumns().sourceIndex)) return;

  /** Rows inside a shape, also the ones other plots hide at the moment. */
  function selectShape({ points, x, y, yKey }: Shape): RowMask {
    const columns = { ...getColumns(), activeMask: undefined };
    return createRowMask(points === undefined
      ? selectFastScatterSourceIndicesInBounds(columns, { x, y, yKey })
      : selectFastScatterSourceIndicesInPolygon(columns, { points, yKey }).sourceIndices, rowCount);
  }

  function readSelection(event: FastScatterSelectionEvent): LinkGesture {
    const { filters, kind, sourceIndices } = event;
    const shape = filters.at(-1);
    const filtered = view.evaluate().metrics.activeRowCount < rowCount;
    const rows = getScatterSelectionRows(event);
    if (rows !== undefined) return { kind, rows: () => rows };
    return {
      kind,
      rows: () => filtered && shape !== undefined
        ? selectShape({ points: shape.points, x: shape.ranges.x, y: shape.ranges.y, yKey: shape.yKey })
        : createRowMask(sourceIndices, rowCount),
    };
  }

  function readPreview(event: FastScatterBrushEvent): LinkGesture | null {
    const { range, selectionKind = 'replace', target: { yKey } } = event;
    if (range?.x === undefined || range.y === undefined) return null;
    const { points, x, y } = range;
    return { kind: selectionKind, rows: () => selectShape({ points, x, y, yKey }) };
  }

  registerLinkAdapter(plot, {
    clear: () => { plot.commands.clearSelection(); },
    getSelection() {
      const rows = plot.commands.getStateSnapshot().selectedSourceIndices;
      return rows.length === 0 ? null : { kind: 'replace', rows: () => createRowMask(rows, rowCount) };
    },
    observe(listener) {
      const subscriptions = [
        plot.on('brushpreview', (event) => {
          const gesture = event.defaultAction === 'select' ? readPreview(event) : null;
          if (gesture !== null) listener.preview(gesture);
        }),
        plot.on('brushcancel', (event) => {
          if (event.defaultAction === 'select') listener.cancel();
        }),
        plot.on('selectionchange', (event) => listener.commit(readSelection(event))),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    rowCount,
    setHighlight,
    showSelection: (rows) => plot.update({ selectedSourceIndices: rows }),
    view,
  });
}
