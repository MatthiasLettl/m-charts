import type { ClientDataView } from '../../client-data-view/core/types.js';
import { combineRowMasks, type RowMask } from '../../client-data-view/core/rowMask.js';
import { disposeAll, toDisposable } from '../../plot-engine/core/disposable.js';
import { objectKey, registerLinkAdapter, type LinkGesture, type LinkRange } from '../../client-data-view/core/linkAdapter.js';
import {
  normalizeParallelBrushIntervals, type ParallelActiveBrushInterval, type ParallelBrushIntervals, type ParallelBuffers,
} from '../core/index.js';
import type { ParallelFastPlotInstance } from './types.js';

/** Previews snap to this many steps of the axis. The committed brush is exact. */
const AXIS_STEP_COUNT = 1024;

/** @internal */
export function registerParallelLink(plot: ParallelFastPlotInstance, { getBuffers, view }: {
  readonly view: ClientDataView;
  getBuffers(): ParallelBuffers;
}): void {
  const rowCount = getBuffers().recordCount;

  const normalize = (intervals: ParallelBrushIntervals) =>
    normalizeParallelBrushIntervals(intervals, getBuffers().axisOrder);

  /** Rows inside a brush on every brushed axis, also rows that are hidden at the moment. */
  function selectBrushes(brushes: readonly ParallelActiveBrushInterval[]): RowMask {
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
        required: { key: JSON.stringify(others), rows: () => selectBrushes(others) },
      }),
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
      kind: 'replace',
      range: axis === undefined || dragged.length === 0
        ? undefined
        : { ...getRange(axis, brushes), steps: mergeSteps(dragged, getSteps(axis)) },
      rows: () => selectBrushes(brushes),
    };
  }

  const getCommitted = () => plot.commands.getStateSnapshot().brush.brushIntervals;

  registerLinkAdapter(plot, {
    clear: () => plot.commands.clearBrushes(),
    getRanges: (name) => getBuffers().axisOrder
      .filter((axis) => name === undefined || axis === name)
      .map((axis) => getRange(axis, normalize(getCommitted()))),
    getSelection() {
      const brushes = normalize(getCommitted());
      return brushes.length === 0 ? null : { kind: 'replace', rows: () => selectBrushes(brushes) };
    },
    observe(listener) {
      let committed = getCommitted();
      const subscriptions = [
        plot.on('brushpreview', (event) => {
          if (event.defaultAction === 'select') listener.preview(createGesture(event.brushIntervals, committed));
        }),
        plot.on('brushcancel', (event) => {
          if (event.defaultAction === 'select') listener.cancel();
        }),
        plot.on('brushcommit', (event) => {
          if (event.defaultAction !== 'select') return;
          // The plot repeats its brushes after a change of the visible rows.
          const repeated = JSON.stringify(normalize(event.brushIntervals)) === JSON.stringify(normalize(committed));
          committed = event.brushIntervals;
          if (repeated) listener.cancel();
          else listener.commit(createGesture(committed, committed));
        }),
        plot.use(() => toDisposable(() => listener.dispose())),
      ];
      return toDisposable(() => disposeAll(subscriptions));
    },
    rowCount,
    // The plot selects the visible rows inside its brushes by itself.
    setHighlight() {},
    showSelection: (rows) => plot.commands.setSelectedSourceIndices(rows),
    view,
  });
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
