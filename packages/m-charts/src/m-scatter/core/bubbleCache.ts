import { getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import { findBubblePlaces, type BubblePlaces } from './bubblePlaces.js';
import { canCullOnGpu, measureBubbles, type AllBubbles } from './bubbleLayer.js';
import {
  collectBubbles, countSelectedPlaces, filterBubbles, selectBubbles,
  type BubbleColumns, type BubbleCounts, type BubbleSelection, type BubbleView,
} from './bubbles.js';
import { SelectedRows } from './selectionBits.js';

const EVERYTHING = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE };

type AllCounts = AllBubbles & BubbleCounts;

interface Entry {
  /** All bubbles without a selection, unless there are too many to keep. */
  all?: AllCounts;
  readonly places: BubblePlaces;
  selected?: { all?: AllCounts; readonly selection: BubbleSelection };
}

/** What stays the same while the view changes, by Y column. */
export class BubbleCache {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly keepsAll = true, private readonly selectedRows = new SelectedRows()) {}

  *collect(
    columns: BubbleColumns, yValues: ArrayLike<number>, selected: Rows | undefined, view: BubbleView,
  ): Generator<void, { all: AllBubbles | null; bubbles: BubbleCounts; places: BubblePlaces }> {
    const entry = this.entries.get(view.yKey) ?? { places: yield* findBubblePlaces(columns, yValues) };
    this.entries.set(view.yKey, entry);
    const { places } = entry;
    if (selected === undefined || getRowsCount(selected) === 0) entry.selected = undefined;
    else {
      const { bitset } = yield* this.selectedRows.find(selected, columns);
      if (entry.selected?.selection.bits !== bitset) {
        entry.selected = { selection: yield* countSelectedPlaces(columns, yValues, places, bitset) };
      }
    }
    const selection = entry.selected?.selection ?? null;
    if (!this.keepsAll || places.count + places.singleCount > view.limit) {
      return { all: null, bubbles: yield* collectBubbles(columns, yValues, places, selection, view), places };
    }
    // The bubbles of a whole view share their memory with these, and an app can transfer them to a worker.
    if (entry.all === undefined || isTransferred(entry.all)) {
      const bubbles = yield* collectBubbles(
        columns, yValues, places, null, { ...view, hoverRows: [], xRange: EVERYTHING, yRange: EVERYTHING },
      );
      entry.all = { ...bubbles, ...measureBubbles(bubbles) };
      if (entry.selected !== undefined) entry.selected.all = undefined;
      yield;
    }
    let { all } = entry;
    if (entry.selected !== undefined) {
      if (entry.selected.all && isTransferred(entry.selected.all)) entry.selected.all = undefined;
      entry.selected.all ??= { ...all, ...yield* selectBubbles(all, entry.selected.selection) };
      all = entry.selected.all;
    }
    const bubbles = yield* filterBubbles(all, columns, yValues, view);
    return { all: (yield* canCullOnGpu(all, view.xRange, view.yRange)) ? all : null, bubbles, places };
  }
}

function isTransferred({ aggregateCount, centerX, centerY, counts, selectedCounts }: AllCounts): boolean {
  return [centerX, centerY, counts, selectedCounts].some(({ length }) => length < aggregateCount);
}
