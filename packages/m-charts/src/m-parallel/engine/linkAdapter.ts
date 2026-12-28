import { getValueRows } from '../../client-data-view/core/formulaColumn.js';
import { getStreamGate } from '../../client-data-view/core/streamGate.js';
import type { ClientDataView } from '../../client-data-view/core/types.js';
import { createLinkSteps, NO_STEP } from '../../client-data-view/core/linkSteps.js';
import { createRowMask, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import type { NumberKernel } from '../../plot-engine/core/rowKernels.js';
import type { RowWork } from '../../plot-engine/core/rowWork.js';
import {
  createLinkHistory, equalRows, isVisibleLinkedRows, limitRows, objectKey, registerLinkAdapter,
  type LinkGesture, type LinkRange,
} from '../../client-data-view/core/linkAdapter.js';
import {
  normalizeParallelBrushIntervals, type ParallelActiveBrushInterval, type ParallelBrushIntervals, type ParallelBuffers,
} from '../core/index.js';
import { BrushSelection, findNewBrushedRows } from '../core/brushSelection.js';
import { isNumericColumn } from '../core/columnRange.js';
import { MarkedRows } from '../core/markedRows.js';
import { getParallelInternals, isExplicitParallelSelection } from './createParallelEngine.js';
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
  const getRowCount = () => getBuffers().recordCount;

  const normalize = (intervals: ParallelBrushIntervals) =>
    normalizeParallelBrushIntervals(intervals, getBuffers().axisOrder);

  /** The rows that have a value on all of these axes. */
  const getRows = (axes: readonly string[], buffers = getBuffers()) => getValueRows(buffers, axes.map((axis) => buffers.rawValuesByAxis[axis]));

  /** Rows inside a brush on every brushed axis, also rows that are hidden at the moment. */
  function findRows(brushes: readonly ParallelActiveBrushInterval[]): RowMask {
    if (brushes.length === 0) return new Uint32Array(Math.ceil(getRowCount() / 32));
    const intervals: Record<string, ParallelActiveBrushInterval[]> = {};
    for (const brush of brushes) (intervals[brush.parameter] ??= []).push(brush);
    const selection = new BrushSelection(getBuffers(), intervals);
    selection.run(Infinity);
    return limitRows(selection.rows, getRows(Object.keys(intervals)));
  }

  const getSteps = (axis: string) => cutAxis(getBuffers().domainsByAxis[axis]!);

  function findNewRows(brushes: readonly ParallelActiveBrushInterval[], first: number, rowCount: number): RowMask {
    const buffers = getStreamGate<ParallelBuffers>(plot)!.readRows(rowCount);
    const shown = getRows(brushes.map(({ parameter }) => parameter), buffers);
    return limitRows(findNewBrushedRows(buffers, brushes, first), shown && shown.subarray(first >>> 5));
  }

  /** A range along one axis. The brushes on the other axes stay as they are. */
  function getRange(axis: string, brushes: readonly ParallelActiveBrushInterval[]): LinkRange {
    const values = getBuffers().rawValuesByAxis[axis]!;
    const steps = getSteps(axis);
    const shown = getRows([axis]);
    const others = brushes.filter((brush) => brush.parameter !== axis);
    return {
      dimension: {
        createSteps: () => createAxisSteps(values, steps, shown),
        key: JSON.stringify([axis, objectKey(values), objectKey(shown), steps.min, steps.max]),
        stepCount: AXIS_STEP_COUNT,
        values,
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
      selectNew: (first, rowCount) => findNewRows(brushes, first, rowCount),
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
  function showRows(rows: MarkedRows): void {
    replacing = true;
    try {
      if (hasBrushes()) plot.commands.clearBrushes();
      getParallelInternals(plot).selectRows(rows);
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
    // Reading the rows of a brush lists them.
    if (replacing || (commandRows === undefined && !isExplicitParallelSelection(event))) return;
    const { sourceIndices } = event;
    if (isExplicitParallelSelection(event)) {
      commandRows = sourceIndices;
      history.add({ kind: 'replace', known: true, rows: () => createRowMask(sourceIndices, getRowCount()) }, false);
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
      const { brush, selection } = plot.commands.getStateSnapshot();
      // Also brushes of a preview, and rows that other plots hide.
      if (selection.selectedCount > 0 || normalize(brush.brushIntervals).length > 0 || own?.keepEmpty ||
        own?.rows().some((word) => word !== 0)) plot.commands.clearBrushes();
    },
    getRanges: (name) => getBuffers().axisOrder
      .filter((axis) => name === undefined || axis === name)
      .map((axis) => getRange(axis, normalize(committed))),
    getSelection: () => history.get(),
    observe(listener) {
      if (commandRows !== undefined && hasBrushes()) showRows(MarkedRows.list(commandRows));
      const subscriptions = [
        plot.on('brushpreview', (event) => {
          if (event.defaultAction === 'select') listener.preview(createGesture(event.brushIntervals, committed));
        }),
        plot.on('brushcancel', (event) => {
          if (event.defaultAction === 'select') listener.cancel();
        }),
        // A command does not remove the brushes of a plot without a link.
        history.listen({ ...listener, commit(gesture) {
          if (commandRows !== undefined && hasBrushes()) showRows(MarkedRows.list(commandRows));
          listener.commit(gesture);
        } }),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    get rowCount() { return getRowCount(); },
    setHighlight,
    showSelection(rows) {
      showRows(MarkedRows.linked(rows, view.evaluate().activeMask, getRowCount()));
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

interface AxisSteps {
  readonly max: number;
  readonly min: number;
  readonly scale: number;
  toStep(value: number): number;
}

/** @internal */
export function cutAxis({ max, min }: { readonly max: number; readonly min: number }): AxisSteps {
  const scale = max > min ? AXIS_STEP_COUNT / (max - min) : 0;
  return { max, min, scale, toStep: (value) => Math.max(0, Math.min(AXIS_STEP_COUNT - 1, Math.floor((value - min) * scale))) };
}

/** @internal */
export function createAxisSteps(values: ArrayLike<number>, axis: AxisSteps, shown: RowMask | null = null): RowWork<Int16Array> {
  const { max, min, toStep } = axis;
  return createLinkSteps(Int16Array, values, getStepNumber(values, axis), (steps, from, to) => {
    for (let row = from; row < to; row += 1) {
      const value = values[row]!;
      steps[row] = value >= min && value <= max ? toStep(value) : -1;
    }
  }, shown);
}

/** The calculation of `toStep`, with `NO_STEP` outside of the axis. Null when only a loop can read the column. */
function getStepNumber(values: ArrayLike<number>, { max, min, scale }: AxisSteps): NumberKernel | null {
  if (!isNumericColumn(values)) return null;
  const number = (value: number): NumberKernel => ({ op: 'number', value });
  const position: NumberKernel = { numbers: [{ numbers: [{ op: 'column', values }, number(min)], op: 'subtract' }, number(scale)], op: 'multiply' };
  const step: NumberKernel = { numbers: [{ numbers: [{ number: position, op: 'floor' }, number(AXIS_STEP_COUNT - 1)], op: 'min' }, number(0)], op: 'max' };
  return { number: step, op: 'pick', otherwise: number(NO_STEP), rows: { max, min, op: 'range', values } };
}

function mergeSteps(brushes: readonly ParallelActiveBrushInterval[], { max, min, toStep }: AxisSteps): (readonly [number, number])[] {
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
