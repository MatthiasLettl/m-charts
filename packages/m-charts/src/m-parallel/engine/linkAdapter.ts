import type { ClientDataView } from '../../client-data-view/core/types.js';
import { combineRowMasks, createRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import {
  createLinkHistory, equalRows, getVisibleLinkedRows, isVisibleLinkedRows, objectKey, registerLinkAdapter,
  type LinkGesture, type LinkRange,
} from '../../client-data-view/core/linkAdapter.js';
import {
  normalizeParallelBrushIntervals, type ParallelActiveBrushInterval, type ParallelBrushIntervals, type ParallelBuffers,
} from '../core/index.js';
import { isExplicitParallelSelection } from './createParallelEngine.js';
import type { ParallelFastPlotInstance } from './types.js';

/** Previews snap to this many steps of the axis. The committed brush is exact. */
const AXIS_STEP_COUNT = 1024;

/** @internal */
export function registerParallelLink(plot: ParallelFastPlotInstance, { getBuffers, repeatsBrushes, setHighlight, view }: {
  readonly view: ClientDataView;
  getBuffers(): ParallelBuffers;
  /** Whether a change of the visible rows sets the brushes that the plot has already. */
  repeatsBrushes(): boolean;
  setHighlight(rows: RowMask | null): void;
}): { selectBrushesAgain(): void } {
  const rowCount = getBuffers().recordCount;

  const normalize = (intervals: ParallelBrushIntervals) =>
    normalizeParallelBrushIntervals(intervals, getBuffers().axisOrder);

  /** Rows inside a brush on every brushed axis, also rows that are hidden at the moment. */
  function findRows(brushes: readonly ParallelActiveBrushInterval[]): RowMask {
    let result: RowMask | null = null;
    for (const axis of new Set(brushes.map((brush) => brush.parameter))) {
      const values = getBuffers().rawValuesByAxis[axis]!;
      const mask = new Uint32Array(Math.ceil(rowCount / 32));
      for (const { max, min, parameter } of brushes) {
        if (parameter !== axis) continue;
        for (let row = 0; row < rowCount; row += 1) {
          const value = values[row]!;
          if (value >= min && value <= max) mask[row >>> 5]! |= 1 << (row & 31);
        }
      }
      result = result === null ? mask : combineRowMasks(result, mask, 'intersect');
    }
    return result ?? new Uint32Array(Math.ceil(rowCount / 32));
  }

  function getSteps(axis: string) {
    const { max, min } = getBuffers().domainsByAxis[axis]!;
    const scale = max > min ? AXIS_STEP_COUNT / (max - min) : 0;
    const toStep = (value: number) =>
      Math.max(0, Math.min(AXIS_STEP_COUNT - 1, Math.floor((value - min) * scale)));
    return { max, min, toStep };
  }

  /** A range along one axis. The brushes on the other axes stay as they are. */
  function getRange(axis: string, brushes: readonly ParallelActiveBrushInterval[]): LinkRange {
    const values = getBuffers().rawValuesByAxis[axis]!;
    const { max, min, toStep } = getSteps(axis);
    const others = brushes.filter((brush) => brush.parameter !== axis);
    return {
      dimension: {
        createSteps() {
          const steps = new Int16Array(rowCount);
          for (let row = 0; row < rowCount; row += 1) {
            const value = values[row]!;
            steps[row] = value >= min && value <= max ? toStep(value) : -1;
          }
          return steps;
        },
        key: JSON.stringify([axis, objectKey(values), min, max]),
        stepCount: AXIS_STEP_COUNT,
      },
      ...(others.length === 0 ? {} : {
        required: { key: JSON.stringify(others), rows: () => findRows(others) },
      }),
    };
  }

  /** The brushes end within steps. Undefined when they reach values that no step has. */
  function createExactTest(axis: string, brushes: readonly ParallelActiveBrushInterval[]): NonNullable<LinkGesture['range']>['exact'] {
    const values = getBuffers().rawValuesByAxis[axis]!;
    const { max, min, toStep } = getSteps(axis);
    if (brushes.some((brush) => brush.min < min || brush.max > max)) return undefined;
    return {
      matches: (row) => brushes.some((brush) => values[row]! >= brush.min && values[row]! <= brush.max),
      partialSteps: brushes.flatMap((brush) => [toStep(brush.min), toStep(brush.max)]),
    };
  }

  function createGesture(intervals: ParallelBrushIntervals, committed: ParallelBrushIntervals): LinkGesture {
    const brushes = normalize(intervals);
    const before = normalize(committed);
    const onAxis = (all: typeof brushes, axis: string) =>
      JSON.stringify(all.filter((brush) => brush.parameter === axis));
    const changed = getBuffers().axisOrder.filter((axis) => onAxis(brushes, axis) !== onAxis(before, axis));
    const axis = changed.length === 1 ? changed[0]! : undefined;
    const dragged = brushes.filter((brush) => brush.parameter === axis);
    return {
      keepEmpty: brushes.length > 0,
      kind: 'replace',
      range: axis === undefined || dragged.length === 0
        ? undefined
        : { ...getRange(axis, brushes), exact: createExactTest(axis, dragged), steps: mergeSteps(dragged, getSteps(axis)) },
      rows: () => findRows(brushes),
    };
  }

  const history = createLinkHistory();
  // The state of the plot has the brushes of a preview as well.
  let committed = plot.commands.getStateSnapshot().brush.brushIntervals;
  const hasBrushes = () => normalize(committed).length > 0;
  /** Rows of the latest command, unless brushes or an option selected others since. */
  let commandRows: Uint32Array | undefined;
  let replacing = false;
  if (hasBrushes()) history.add(createGesture(committed, committed), false);

  function selectBrushes(): void {
    commandRows = undefined;
    history.add(createGesture(committed, committed), false);
  }

  /** Rows replace the brushes, as a plot has one selection. */
  function showRows(rows: Uint32Array): void {
    replacing = true;
    try {
      if (hasBrushes()) plot.commands.clearBrushes();
      plot.commands.setSelectedSourceIndices(rows);
    } finally { replacing = false; }
  }

  plot.on('brushcommit', (event) => {
    if (event.defaultAction !== 'select') return;
    const same = JSON.stringify(normalize(event.brushIntervals)) === JSON.stringify(normalize(committed));
    committed = event.brushIntervals;
    if (replacing || (same && repeatsBrushes())) return;
    // No brushes can still remove the rows of a command or of the link.
    if (same && commandRows === undefined && hasBrushes()) history.cancel();
    else selectBrushes();
  });
  plot.on('selectionchange', (event) => {
    if (replacing) return;
    const { sourceIndices } = event;
    if (isExplicitParallelSelection(event)) {
      commandRows = sourceIndices;
      history.add({ kind: 'replace', known: true, rows: () => createRowMask(sourceIndices, rowCount) }, false);
    } else if (commandRows !== undefined && !isVisibleLinkedRows(sourceIndices) && !equalRows(sourceIndices, commandRows)) {
      commandRows = undefined;
      history.reset();
      // The plot selected the rows of its brushes again.
      if (hasBrushes()) selectBrushes();
    }
  });

  registerLinkAdapter(plot, {
    clear() {
      const own = history.get();
      const { brush, selectedSourceIndices } = plot.commands.getStateSnapshot();
      // Also brushes of a preview, and rows that other plots hide.
      if (selectedSourceIndices.length > 0 || normalize(brush.brushIntervals).length > 0 || own?.keepEmpty ||
        own?.rows().some((word) => word !== 0)) plot.commands.clearBrushes();
    },
    getRanges: (name) => getBuffers().axisOrder
      .filter((axis) => name === undefined || axis === name)
      .map((axis) => getRange(axis, normalize(committed))),
    getSelection: () => history.get(),
    observe(listener) {
      if (commandRows !== undefined && hasBrushes()) showRows(commandRows);
      const subscriptions = [
        plot.on('brushpreview', (event) => {
          if (event.defaultAction === 'select') listener.preview(createGesture(event.brushIntervals, committed));
        }),
        plot.on('brushcancel', (event) => {
          if (event.defaultAction === 'select') listener.cancel();
        }),
        // A command does not remove the brushes of a plot without a link.
        history.listen({ ...listener, commit(gesture) {
          if (commandRows !== undefined && hasBrushes()) showRows(commandRows);
          listener.commit(gesture);
        } }),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    rowCount,
    setHighlight,
    showSelection(rows) {
      showRows(getVisibleLinkedRows(rows, view.evaluate().activeMask));
      commandRows = undefined;
      history.reset();
    },
    view,
  });
  return {
    selectBrushesAgain() {
      if (commandRows === undefined && hasBrushes()) selectBrushes();
    },
  };
}

function mergeSteps(
  brushes: readonly ParallelActiveBrushInterval[],
  { max, min, toStep }: { max: number; min: number; toStep(value: number): number },
): (readonly [number, number])[] {
  const runs: [number, number][] = [];
  const ranges = brushes
    .filter((brush) => brush.max >= min && brush.min <= max)
    .map((brush): [number, number] => [toStep(brush.min), toStep(brush.max) + 1])
    .sort((left, right) => left[0] - right[0]);
  for (const range of ranges) {
    const last = runs.at(-1);
    // Overlapping brushes must not count a row twice.
    if (last !== undefined && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else runs.push(range);
  }
  return runs;
}
