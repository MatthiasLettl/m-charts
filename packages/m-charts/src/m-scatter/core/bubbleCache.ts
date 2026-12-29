import { getRowsCount, type Rows } from '../../client-data-view/core/rowList.js';
import { waitFor, type RowWork } from '../../plot-engine/core/rowWork.js';
import { countMaskedRows } from '../../client-data-view/core/rowMask.js';
import { filterBubblePlaces, findBubblePlaces, type BubblePlaces, type RepeatedRowFinder } from './bubblePlaces.js';
import { canCullOnGpu, measureBubbles, type AllBubbles } from './bubbleLayer.js';
import {
  arrangeBubbles, collectBubbles, countSelectedPlaces, createPixelGrid, filterBubbles, getBounds, moveHover, selectBubbles,
  type BubbleColumns, type BubbleCounter, type BubbleCounts, type BubbleQuery, type BubbleSelection, type BubbleView, type FoundBubbles,
} from './bubbles.js';
import { estimateVisibleScatterPoints } from './densityOverview.js';
import { GrowingBubbles } from './growingBubbles.js';
import { SelectedRows, type SelectionBits, type SelectionKey } from './selectionBits.js';
import type { FastScatterRange } from './types.js';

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
  selected?: { all?: AllCounts; readonly bits: Uint32Array; counts?: BubbleSelection; readonly key: SelectionKey };
  /** The rows of a stream before new ones came. */
  earlier?: Entry | undefined;
  growing?: GrowingBubbles | undefined;
  /** Set once somebody asks for the bubbles of so many rows. */
  rowCount?: number;
}

/** What stays the same while the view changes, by Y column. */
export class BubbleCache {
  private readonly entries = new Map<string, Entry>();

  /** `knownPlaces` keeps the places of all rows by Y column, for the next filter. */
  constructor(
    private readonly keepsAll = true, private readonly selectedRows = new SelectedRows(),
    private readonly knownPlaces?: Map<string, BubblePlaces>, earlier?: BubbleCache,
  ) {
    // Whoever still counts the rows before the new ones finishes that, and the next count goes on from there.
    for (const [yKey, entry] of earlier?.entries ?? []) {
      this.entries.set(yKey, { earlier: entry.rowCount === undefined ? entry.earlier : entry });
    }
  }

  *collect(
    columns: BubbleColumns, yValues: ArrayLike<number>, selected: Rows | undefined, view: BubbleView, help?: BubbleHelp,
  ): RowWork<CollectedBubbles> {
    let entry = this.entries.get(view.yKey);
    if (entry === undefined) this.entries.set(view.yKey, entry = {});
    const selection = selected === undefined || getRowsCount(selected) === 0 ? null : yield* this.selectedRows.find(selected, columns);
    const key = this.selectedRows.getKey(selected);
    if (selection === null) entry.selected = undefined;
    else if (entry.selected?.bits !== selection.bitset) entry.selected = { bits: selection.bitset, key };
    entry.rowCount = columns.x.length;
    if (this.keepsAll) yield* extendAll(entry, columns, yValues, view, help);
    if (help !== undefined && this.keepsAll && columns.x.length >= MIN_HELP_ROWS) {
      const found = yield* this.collectWithHelp(columns, yValues, selection, view, entry, help.countBubbles);
      if (found !== null) return found;
    }
    const known = entry.selected ?? entry;
    if (entry.growing !== undefined && known.all !== undefined) return yield* showSome(known.all, columns, yValues, view);

    const places = entry.places ??= yield* this.findPlaces(columns, yValues, view.yKey, help?.findRepeatedRows);
    if (entry.selected !== undefined) {
      entry.selected.counts ??= yield* countSelectedPlaces(columns, yValues, places, entry.selected.bits);
    }
    entry.isLarge = places.count + places.singleCount > view.limit;
    if (!this.keepsAll || entry.isLarge) {
      // Other colors change nothing about them, and a hovered row only their marks.
      const bubbles = findLast(entry, view)
        ?? keepLast(entry, view, yield* collectBubbles(columns, yValues, places, entry.selected?.counts ?? null, { ...view, hoverRows: [] }));
      return { all: null, bubbles: moveHover(bubbles, columns, yValues, view.hoverRows), shared: places.isShared };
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
    const estimate = (xRange: FastScatterRange, yRange: FastScatterRange) => estimateVisibleScatterPoints(
      { activeMask: columns.activeMask, x: columns.x, y: { [yKey]: yValues } }, yKey, xRange, yRange,
    );
    const ask = ({ xRange, yRange }: Pick<BubbleView, 'xRange' | 'yRange'>, grid: BubbleQuery['grid']) => askElsewhere(count, {
      bounds: getBounds({ xRange, yRange }), filter: entry, grid, isFiltered: columns.activeMask !== undefined, limit,
      rowEstimate: estimate(xRange, yRange), selection, visibleEstimate: estimate(EVERYTHING, EVERYTHING), x: columns.x, yKey, yValues,
    });
    const known = entry.selected ?? entry;
    let all = known.all && !isTransferred(known.all) ? known.all : undefined;
    let inView = all === undefined ? findLast(entry, view) : null;
    if (all === undefined && inView === null) {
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
      if (inView !== null) keepLast(entry, view, inView);
    }
    if (all !== undefined) return yield* showSome(all, columns, yValues, view);
    return inView && { all: null, bubbles: moveHover(inView, columns, yValues, view.hoverRows) };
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
    return activeMask === undefined || countMaskedRows(activeMask, x.length) === x.length ? all : yield* filterBubblePlaces(all, activeMask, x, yValues);
  }
}

function* askElsewhere(count: BubbleCounter, query: BubbleQuery): RowWork<(FoundBubbles & { isCut: boolean }) | null> {
  let isWanted = true;
  try {
    return yield* waitFor(count(query, () => isWanted));
  } finally {
    isWanted = false;
  }
}

/** Finds all bubbles of a stream from those of its first rows. */
function* extendAll(entry: Entry, columns: BubbleColumns, yValues: ArrayLike<number>, { limit, yKey }: BubbleView, help: BubbleHelp | undefined): RowWork<void> {
  const known = entry.selected ?? entry;
  if (known.all !== undefined && !isTransferred(known.all)) return;
  // Those with a selection have the same places.
  const getAll = ({ all, selected }: Entry) => all ?? selected?.all;
  let { earlier } = entry;
  while (earlier !== undefined && earlier.growing === undefined && getAll(earlier) === undefined && !earlier.isLarge) ({ earlier } = earlier);
  entry.earlier = undefined;
  // New rows only add places.
  entry.isLarge ||= earlier?.isLarge;
  if (entry.isLarge) return;
  const first = earlier && getAll(earlier);
  entry.growing ??= earlier?.growing ?? (first && new GrowingBubbles(first, earlier!.rowCount!));
  const { growing, selected } = entry;
  if (growing === undefined) return;
  const all = growing.isTransferred ? null : yield* growing.add({
    columns, countElsewhere: help && ((start) => askElsewhere(help.countBubbles, {
      bounds: getBounds({ xRange: EVERYTHING, yRange: EVERYTHING }), filter: entry, grid: null, isFiltered: true, limit,
      rowEstimate: columns.x.length - start, selection: null, start, visibleEstimate: columns.x.length - start, x: columns.x, yKey, yValues,
    })), limit, selection: selected ?? null, yValues,
  });
  if (all === null) {
    entry.growing = undefined;
    entry.isLarge = !growing.isTransferred;
    return;
  }
  known.all = toAll(all);
  if (selected !== undefined) entry.all = { ...known.all, selectedCounts: new Uint32Array(all.aggregateCount) };
}

const getViewKey = (view: BubbleView) => JSON.stringify({ ...view, hoverRows: [] });

/** The bubbles of the view before, if only the hovered rows are others now. */
function findLast({ last, selected }: Entry, view: BubbleView): BubbleCounts | null {
  return last !== undefined && last.bits === selected?.bits && last.view === getViewKey(view) && !isTransferred(last.bubbles) ? last.bubbles : null;
}

function keepLast(entry: Entry, view: BubbleView, bubbles: BubbleCounts): BubbleCounts {
  entry.last = { bits: entry.selected?.bits, bubbles, view: getViewKey(view) };
  return bubbles;
}

const toAll = (bubbles: BubbleCounts): AllCounts => ({ ...bubbles, ...measureBubbles(bubbles) });

function* showSome(all: AllCounts, columns: BubbleColumns, yValues: ArrayLike<number>, view: BubbleView): RowWork<CollectedBubbles> {
  const bubbles = yield* filterBubbles(all, columns, yValues, view);
  return { all: (yield* canCullOnGpu(all, view.xRange, view.yRange)) ? all : null, bubbles };
}

function isTransferred({ aggregateCount, centerX, centerY, counts, selectedCounts }: BubbleCounts): boolean {
  return [centerX, centerY, counts, selectedCounts].some(({ length }) => length < aggregateCount);
}
