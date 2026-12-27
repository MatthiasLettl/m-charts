import { getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import { waitFor, type RowWork } from '../../plot-engine/core/rowWork.js';
import { getRowMaskCount } from '../../client-data-view/core/rowMask.js';
import { filterBubblePlaces, findBubblePlaces, type BubblePlaces, type RepeatedRowFinder } from './bubblePlaces.js';
import { canCullOnGpu, measureBubbles, type AllBubbles } from './bubbleLayer.js';
import {
  arrangeBubbles, collectBubbles, countSelectedPlaces, createPixelGrid, filterBubbles, getBounds, selectBubbles,
  type BubbleColumns, type BubbleCounter, type BubbleCounts, type BubbleSelection, type BubbleView, type FoundBubbles, type PixelGrid,
} from './bubbles.js';
import { estimateVisibleScatterPoints } from './densityOverview.js';
import { SelectedRows, type SelectionBits } from './selectionBits.js';

/** Asking the graphics card takes longer for fewer rows. */
const MIN_HELP_ROWS = 2 ** 20;
const EVERYTHING = { max: Number.MAX_VALUE, min: -Number.MAX_VALUE };

/** What the graphics card can do for bubbles. */
export interface BubbleHelp {
  readonly countBubbles: BubbleCounter;
  readonly findRepeatedRows: RepeatedRowFinder;
}

export interface CollectedBubbles {
  /** The bubbles of all views, if there are few enough. */
  readonly all: AllBubbles | null;
  readonly bubbles: BubbleCounts;
  /** Marks at least the rows of all places that have several ones. */
  readonly shared?: Uint32Array;
}

type AllCounts = AllBubbles & BubbleCounts;

interface Entry {
  /** All bubbles without a selection, unless there are too many to keep. */
  all?: AllCounts;
  /** Whether there are too many. */
  isLarge?: boolean;
  /** The last view of too many. Other colors, for example, do not change it. */
  last?: { readonly bits: Uint32Array | undefined; readonly bubbles: BubbleCounts; readonly view: string };
  places?: BubblePlaces;
  selected?: { all?: AllCounts; readonly bits: Uint32Array; counts?: BubbleSelection };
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
    columns: BubbleColumns, yValues: ArrayLike<number>, selected: Rows | undefined, view: BubbleView, help?: BubbleHelp,
  ): RowWork<CollectedBubbles> {
    let entry = this.entries.get(view.yKey);
    if (entry === undefined) this.entries.set(view.yKey, entry = {});
    const selection = selected === undefined || getRowsCount(selected) === 0 ? null : yield* this.selectedRows.find(selected, columns);
    if (selection === null) entry.selected = undefined;
    else if (entry.selected?.bits !== selection.bitset) entry.selected = { bits: selection.bitset };
    if (help !== undefined && this.keepsAll && columns.x.length >= MIN_HELP_ROWS) {
      const found = yield* this.collectWithHelp(columns, yValues, selection, view, entry, help.countBubbles);
      if (found !== null) return found;
    }

    const places = entry.places ??= yield* this.findPlaces(columns, yValues, view.yKey, help?.findRepeatedRows);
    if (entry.selected !== undefined) {
      entry.selected.counts ??= yield* countSelectedPlaces(columns, yValues, places, entry.selected.bits);
    }
    if (!this.keepsAll || places.count + places.singleCount > view.limit) {
      const bubbles = yield* collectBubbles(columns, yValues, places, entry.selected?.counts ?? null, view);
      return { all: null, bubbles, shared: places.isShared };
    }
    // The bubbles of a whole view share their memory with these, and an app can transfer them to a worker.
    if (entry.all === undefined || isTransferred(entry.all)) {
      entry.all = toAll(yield* collectBubbles(
        columns, yValues, places, null, { ...view, hoverRows: [], xRange: EVERYTHING, yRange: EVERYTHING },
      ));
      if (entry.selected !== undefined) entry.selected.all = undefined;
      yield;
    }
    let { all } = entry;
    if (entry.selected !== undefined) {
      if (entry.selected.all && isTransferred(entry.selected.all)) entry.selected.all = undefined;
      entry.selected.all ??= { ...all, ...yield* selectBubbles(all, places, entry.selected.counts!) };
      all = entry.selected.all;
    }
    return { ...yield* showSome(all, columns, yValues, view), shared: places.isShared };
  }

  /** Null when the graphics card cannot tell. */
  private *collectWithHelp(
    columns: BubbleColumns, yValues: ArrayLike<number>, selection: SelectionBits | null, view: BubbleView, entry: Entry, count: BubbleCounter,
  ): RowWork<CollectedBubbles | null> {
    const { limit, yKey } = view;
    function* ask({ xRange, yRange }: Pick<BubbleView, 'xRange' | 'yRange'>, grid: PixelGrid | null): RowWork<(FoundBubbles & { isCut: boolean }) | null> {
      let isWanted = true;
      try {
        return yield* waitFor(count({
          bounds: getBounds({ xRange, yRange }), grid, limit, selection, x: columns.x, yKey, yValues,
          rowEstimate: estimateVisibleScatterPoints({ activeMask: columns.activeMask, x: columns.x, y: { [yKey]: yValues } }, yKey, xRange, yRange),
        }, () => isWanted));
      } finally {
        isWanted = false;
      }
    }
    const known = entry.selected ?? entry;
    let all = known.all && !isTransferred(known.all) ? known.all : undefined;
    let inView: BubbleCounts | null = null;
    const viewKey = JSON.stringify(view);
    if (all === undefined && entry.last?.view === viewKey && entry.last.bits === entry.selected?.bits && !isTransferred(entry.last.bubbles)) {
      inView = entry.last.bubbles;
    } else if (all === undefined) {
      // With few bubbles, those of another selection are already known. Then the next views need all of them, too.
      let found = entry.all === undefined ? yield* ask(view, createPixelGrid(view, selection !== null)) : null;
      if (found === null && entry.all === undefined) return null;
      if (found !== null) {
        inView = yield* arrangeBubbles(columns, yValues, found);
        entry.isLarge ||= found.total > limit;
      }
      if (!entry.isLarge && found?.isCut !== false) {
        found = yield* ask({ xRange: EVERYTHING, yRange: EVERYTHING }, null);
        if (found === null) return null;
        entry.isLarge = found.total > limit;
        if (!entry.isLarge) all = toAll(yield* arrangeBubbles(columns, yValues, found));
      } else if (!entry.isLarge) all = toAll(inView!);
      known.all = all;
      if (inView !== null) entry.last = { bits: entry.selected?.bits, bubbles: inView, view: viewKey };
    }
    return all === undefined ? inView && { all: null, bubbles: inView } : yield* showSome(all, columns, yValues, view);
  }

  private *findPlaces(
    columns: BubbleColumns, yValues: ArrayLike<number>, yKey: string, finder: RepeatedRowFinder | undefined,
  ): RowWork<BubblePlaces> {
    const { knownPlaces } = this;
    if (knownPlaces === undefined) return yield* findBubblePlaces(columns, yValues);
    const { activeMask, x } = columns;
    let all = knownPlaces.get(yKey);
    if (all === undefined) {
      const repeated = yield* waitFor(x.length < MIN_HELP_ROWS ? null : finder?.(yKey, x, yValues) ?? null);
      all = yield* findBubblePlaces({ x }, yValues, repeated);
      knownPlaces.set(yKey, all);
    }
    return activeMask === undefined || getRowMaskCount(activeMask) === x.length ? all : yield* filterBubblePlaces(all, activeMask, x, yValues);
  }
}

const toAll = (bubbles: BubbleCounts): AllCounts => ({ ...bubbles, ...measureBubbles(bubbles) });

function* showSome(all: AllCounts, columns: BubbleColumns, yValues: ArrayLike<number>, view: BubbleView): RowWork<CollectedBubbles> {
  const bubbles = yield* filterBubbles(all, columns, yValues, view);
  return { all: (yield* canCullOnGpu(all, view.xRange, view.yRange)) ? all : null, bubbles };
}

function isTransferred({ aggregateCount, centerX, centerY, counts, selectedCounts }: BubbleCounts): boolean {
  return [centerX, centerY, counts, selectedCounts].some(({ length }) => length < aggregateCount);
}
