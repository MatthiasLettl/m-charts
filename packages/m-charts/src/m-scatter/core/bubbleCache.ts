import { getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import { waitFor, type RowWork } from '../../plot-engine/core/rowWork.js';
import { getRowMaskCount } from '../../client-data-view/core/rowMask.js';
import { filterBubblePlaces, findBubblePlaces, type BubblePlaces, type RepeatedRowFinder } from './bubblePlaces.js';
import { canCullOnGpu, measureBubbles, type AllBubbles } from './bubbleLayer.js';
import {
  collectBubbles, countSelectedPlaces, filterBubbles, selectBubbles,
  type BubbleColumns, type BubbleCounts, type BubbleSelection, type BubbleView,
} from './bubbles.js';
import { SelectedRows } from './selectionBits.js';

/** Asking the graphics card takes longer for fewer rows. */
const MIN_FINDER_ROWS = 2 ** 20;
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

  /** `knownPlaces` keeps the places of all rows by Y column, for the next filter. */
  constructor(
    private readonly keepsAll = true, private readonly selectedRows = new SelectedRows(),
    private readonly knownPlaces?: Map<string, BubblePlaces>,
  ) {}

  *collect(
    columns: BubbleColumns, yValues: ArrayLike<number>, selected: Rows | undefined, view: BubbleView, finder?: RepeatedRowFinder,
  ): RowWork<{ all: AllBubbles | null; bubbles: BubbleCounts; places: BubblePlaces }> {
    const entry = this.entries.get(view.yKey) ?? { places: yield* this.findPlaces(columns, yValues, view.yKey, finder) };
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

  private *findPlaces(
    columns: BubbleColumns, yValues: ArrayLike<number>, yKey: string, finder: RepeatedRowFinder | undefined,
  ): RowWork<BubblePlaces> {
    const { knownPlaces } = this;
    if (knownPlaces === undefined) return yield* findBubblePlaces(columns, yValues);
    const { activeMask, x } = columns;
    let all = knownPlaces.get(yKey);
    if (all === undefined) {
      const repeated = yield* waitFor(x.length < MIN_FINDER_ROWS ? null : finder?.(yKey, x, yValues) ?? null);
      all = yield* findBubblePlaces({ x }, yValues, repeated);
      knownPlaces.set(yKey, all);
    }
    return activeMask === undefined || getRowMaskCount(activeMask) === x.length ? all : yield* filterBubblePlaces(all, activeMask, x, yValues);
  }
}

function isTransferred({ aggregateCount, centerX, centerY, counts, selectedCounts }: AllCounts): boolean {
  return [centerX, centerY, counts, selectedCounts].some(({ length }) => length < aggregateCount);
}
